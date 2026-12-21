import { beforeEach, expect, test } from "vitest";
import { all, get, run } from "@/lib/db";
import {
  createLabel, deleteLabel, getLabelProjectId, LABEL_NAME_MAX, LABELS_PER_PROJECT_MAX, listLabels, setTaskLabels, updateLabel,
} from "@/lib/labels";
import { notifyTaskChange } from "@/lib/notify";
import { getProjectAccess } from "@/lib/permissions";
import { createSnapshot, getProjectPayload, restoreSnapshot } from "@/lib/project-data";
import { listTaskRevisions, restoreTaskRevision } from "@/lib/task-revisions";
import { createTask, getTaskRow, transferTask } from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import { makeProject, makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

const MIN = 60_000;

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

/** 소유자 A, 멤버 B(관리 권한 없음), 멤버가 아닌 C, 그리고 A 가 만든 할 일. at(m) 은 한 시간 뒤 기준 m 분. */
async function setup() {
  const a = await makeUser({ name: "에이" });
  const b = await makeUser({ name: "비" });
  const c = await makeUser({ name: "씨" });
  const project = await makeProject(a, [b]);
  const aAccess = await accessOf(project.projectId, a);
  const bAccess = await accessOf(project.projectId, b);
  const taskId = ok(await createTask(aAccess, { stageId: project.stageIds.todo, title: "보고서" }));
  const base = Date.now() + 60 * MIN;
  const at = (minutes: number) => new Date(base + minutes * MIN);
  return { a, b, c, ...project, aAccess, bAccess, taskId, at };
}

const taskLabelIds = async (taskId: string) =>
  (await all<{ label_id: string }>("SELECT label_id FROM task_labels WHERE task_id = ? ORDER BY label_id", taskId)).map((row) => row.label_id).sort();
const notificationCount = async () => (await get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications"))!.n;

// 라벨 정의 ----------------------------------------------------------------------------

test("any member creates, renames, recolors and deletes labels (no manage permission needed), in position order", async () => {
  const { projectId, bAccess } = await setup();
  const red = ok(await createLabel(bAccess, { name: " 긴급 ", color: "red" }));
  const blank = ok(await createLabel(bAccess, { name: "", color: "green" }));
  expect(await listLabels(projectId)).toEqual([
    { id: red, name: "긴급", color: "red", position: 0 },
    { id: blank, name: "", color: "green", position: 1 },
  ]);

  expect(ok(await updateLabel(bAccess, red, { name: "아주 급함", color: "orange" }))).toEqual({ changed: true });
  expect(ok(await updateLabel(bAccess, red, { name: "아주 급함" }))).toEqual({ changed: false });
  expect((await listLabels(projectId))[0]).toMatchObject({ name: "아주 급함", color: "orange" });

  ok(await deleteLabel(bAccess, red));
  expect((await listLabels(projectId)).map((label) => label.id)).toEqual([blank]);
});

test("label input is validated: name up to 30 chars, color must be one of the 10 keys", async () => {
  const { aAccess } = await setup();
  expect(await createLabel(aAccess, { name: "가".repeat(LABEL_NAME_MAX + 1), color: "red" })).toMatchObject({ ok: false, status: 400 });
  expect(await createLabel(aAccess, { name: "x", color: "#ff0000" })).toMatchObject({ ok: false, status: 400 });
  expect((await createLabel(aAccess, { name: "가".repeat(LABEL_NAME_MAX), color: "red" })).ok).toBe(true);
  const id = ok(await createLabel(aAccess, { name: "x", color: "blue" }));
  expect(await updateLabel(aAccess, id, { color: "teal" })).toMatchObject({ ok: false, status: 400 });
  expect(await updateLabel(aAccess, id, { name: "가".repeat(LABEL_NAME_MAX + 1) })).toMatchObject({ ok: false, status: 400 });
});

test("a project holds at most LABELS_PER_PROJECT_MAX labels", async () => {
  const { aAccess } = await setup();
  for (let i = 0; i < LABELS_PER_PROJECT_MAX; i += 1) ok(await createLabel(aAccess, { name: `L${i}`, color: "gray" }));
  expect(await createLabel(aAccess, { name: "하나 더", color: "gray" })).toMatchObject({ ok: false, status: 400 });
});

test("labels of another project are hidden: non-members get no access (route 404), other projects' access gets 404", async () => {
  const { aAccess, c, projectId } = await setup();
  const id = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  // requireLabel = getLabelProjectId → getProjectAccess. 멤버가 아니면 null(404).
  expect(await getLabelProjectId(id)).toBe(projectId);
  expect(await getLabelProjectId("no-such-label")).toBeNull();
  expect(await getProjectAccess(projectId, c)).toBeNull();

  const other = await makeProject(c);
  const cAccess = await accessOf(other.projectId, c);
  expect(await updateLabel(cAccess, id, { name: "가로채기" })).toMatchObject({ ok: false, status: 404 });
  expect(await deleteLabel(cAccess, id)).toMatchObject({ ok: false, status: 404 });
  expect((await listLabels(projectId))[0].name).toBe("긴급");
});

test("label definition changes notify nobody", async () => {
  const { aAccess } = await setup();
  const before = await notificationCount();
  const id = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  ok(await updateLabel(aAccess, id, { name: "급함" }));
  ok(await deleteLabel(aAccess, id));
  expect(await notificationCount()).toBe(before);
});

// 할 일에 붙이기 ------------------------------------------------------------------------

test("setTaskLabels sets the exact set, ignores duplicates, and reports whether anything changed", async () => {
  const { aAccess, bAccess, taskId, at } = await setup();
  const red = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  const blue = ok(await createLabel(aAccess, { name: "디자인", color: "blue" }));
  expect(ok(await setTaskLabels(bAccess, taskId, [red, blue, red], at(0)))).toEqual({ changed: true });
  expect(await taskLabelIds(taskId)).toEqual([red, blue].sort());
  expect(ok(await setTaskLabels(bAccess, taskId, [blue, red], at(1)))).toEqual({ changed: false });
  expect(ok(await setTaskLabels(bAccess, taskId, [blue], at(2)))).toEqual({ changed: true });
  expect(await taskLabelIds(taskId)).toEqual([blue]);
  const row = await getTaskRow(taskId);
  expect(row?.last_editor_id).toBe(bAccess.user.id);
});

test("setTaskLabels rejects labels from another project (or unknown ids) and leaves the task alone", async () => {
  const { aAccess, a, taskId } = await setup();
  const mine = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  const other = await makeProject(a);
  const foreign = ok(await createLabel(await accessOf(other.projectId, a), { name: "남의 것", color: "blue" }));
  expect(await setTaskLabels(aAccess, taskId, [mine, foreign])).toMatchObject({ ok: false, status: 400 });
  expect(await setTaskLabels(aAccess, taskId, ["no-such-label"])).toMatchObject({ ok: false, status: 400 });
  expect(await taskLabelIds(taskId)).toEqual([]);
  expect(await setTaskLabels(aAccess, "no-such-task", [mine])).toMatchObject({ ok: false, status: 404 });
});

test("setTaskLabels leaves a revision of the previous labels and is notified as an update", async () => {
  const { aAccess, bAccess, a, taskId, at } = await setup();
  const red = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  // B 가 고치기 시작하면(다른 사람) 직전 상태(라벨 없음)가 이력으로 남는다.
  ok(await setTaskLabels(bAccess, taskId, [red], at(0)));
  const revision = await get<{ labels_json: string | null }>("SELECT labels_json FROM task_revisions WHERE task_id = ? ORDER BY created_at DESC", taskId);
  expect(revision?.labels_json).toBe("[]");
  // 라우트가 하는 대로: 바뀌었으면 "update" 로 알린다 → 작성자 A 가 "수정했어요" 알림을 받는다.
  await notifyTaskChange({ actor: bAccess.user, taskId, verbs: ["update"], at: at(0) });
  const rows = await all<{ user_id: string; body: string }>("SELECT user_id, body FROM notifications WHERE task_id = ?", taskId);
  expect(rows).toEqual([{ user_id: a.id, body: "비님이 '보고서'를 수정했어요" }]);
});

test("deleting a label removes it from every task", async () => {
  const { aAccess, taskId } = await setup();
  const red = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  ok(await setTaskLabels(aAccess, taskId, [red]));
  ok(await deleteLabel(aAccess, red));
  expect(await taskLabelIds(taskId)).toEqual([]);
});

test("the project payload carries labels in order and each task's labelIds in label order", async () => {
  const { aAccess, taskId } = await setup();
  const red = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  const blue = ok(await createLabel(aAccess, { name: "디자인", color: "blue" }));
  ok(await setTaskLabels(aAccess, taskId, [blue, red]));
  const payload = await getProjectPayload(aAccess);
  expect(payload.labels.map((label) => label.id)).toEqual([red, blue]);
  expect(payload.tasks.find((task) => task.id === taskId)?.labelIds).toEqual([red, blue]);
});

// 이력 되돌리기 ------------------------------------------------------------------------

test("restoring a revision brings labels back (skipping labels deleted since)", async () => {
  const { aAccess, bAccess, taskId, at } = await setup();
  const red = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  const blue = ok(await createLabel(aAccess, { name: "디자인", color: "blue" }));
  const green = ok(await createLabel(aAccess, { name: "보류", color: "green" }));
  ok(await setTaskLabels(aAccess, taskId, [red, blue, green], at(0)));
  ok(await setTaskLabels(bAccess, taskId, [], at(1))); // 이력: A 가 붙인 세 라벨
  ok(await deleteLabel(aAccess, green));

  const revisions = ok(await listTaskRevisions(aAccess, taskId));
  const withLabels = revisions.find((revision) => (revision.labels ?? []).length > 0)!;
  expect(withLabels.labels?.map((label) => label.name)).toEqual(["긴급", "디자인"]);
  ok(await restoreTaskRevision(aAccess, taskId, withLabels.id, at(2)));
  expect(await taskLabelIds(taskId)).toEqual([red, blue].sort());
});

test("old revisions recorded before labels existed still restore and leave labels as they are", async () => {
  const { aAccess, taskId, at } = await setup();
  const red = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  ok(await setTaskLabels(aAccess, taskId, [red], at(0)));
  await run(
    `INSERT INTO task_revisions (id, task_id, editor_id, title, content, assignees_json, checklist_json, created_at)
     VALUES ('old-rev', ?, ?, '옛 제목', '', '[]', '[]', ?)`,
    taskId, aAccess.user.id, new Date(Date.now() - 86_400_000).toISOString(),
  );
  const old = ok(await listTaskRevisions(aAccess, taskId)).find((revision) => revision.id === "old-rev")!;
  expect(old.labels).toBeNull();
  ok(await restoreTaskRevision(aAccess, taskId, "old-rev", at(1)));
  expect((await getTaskRow(taskId))?.title).toBe("옛 제목");
  expect(await taskLabelIds(taskId)).toEqual([red]);
});

// 프로젝트 간 이동 ---------------------------------------------------------------------

test("transfer keeps labels whose name matches a target label (trimmed, case-insensitive) and drops the rest", async () => {
  const { a, aAccess, taskId } = await setup();
  const urgent = ok(await createLabel(aAccess, { name: "Urgent", color: "red" }));
  const design = ok(await createLabel(aAccess, { name: "디자인", color: "blue" }));
  const plainGreen = ok(await createLabel(aAccess, { name: "", color: "green" }));
  const plainRed = ok(await createLabel(aAccess, { name: "", color: "red" }));
  ok(await setTaskLabels(aAccess, taskId, [urgent, design, plainGreen, plainRed]));

  const target = await makeProject(a);
  const tAccess = await accessOf(target.projectId, a);
  const targetUrgent = ok(await createLabel(tAccess, { name: "  urgent ", color: "purple" }));
  const targetPlainGreen = ok(await createLabel(tAccess, { name: "", color: "green" }));
  ok(await createLabel(tAccess, { name: "", color: "blue" }));

  ok(await transferTask(aAccess, taskId, { projectId: target.projectId, stageId: target.stageIds.todo }));
  // 이름 있는 라벨은 이름으로, 이름 없는 라벨은 같은 색의 이름 없는 라벨로 옮긴다.
  expect(await taskLabelIds(taskId)).toEqual([targetUrgent, targetPlainGreen].sort());
});

// 스냅숏 -------------------------------------------------------------------------------

test("restoring a snapshot restores label definitions and which tasks carry them", async () => {
  const { aAccess, projectId, taskId } = await setup();
  const red = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  ok(await setTaskLabels(aAccess, taskId, [red]));
  const snapshotId = await createSnapshot(projectId, "라벨 있음", "final");

  ok(await updateLabel(aAccess, red, { name: "바뀐 이름", color: "gray" }));
  const extra = ok(await createLabel(aAccess, { name: "나중 라벨", color: "blue" }));
  ok(await setTaskLabels(aAccess, taskId, [extra]));
  ok(await deleteLabel(aAccess, red));

  ok(await restoreSnapshot(aAccess, snapshotId));
  expect(await listLabels(projectId)).toEqual([{ id: red, name: "긴급", color: "red", position: 0 }]);
  expect(await taskLabelIds(taskId)).toEqual([red]);
});

test("restoring a snapshot taken before labels existed leaves labels untouched", async () => {
  const { aAccess, projectId, taskId } = await setup();
  const snapshotId = await createSnapshot(projectId, "옛 스냅숏", "final");
  const row = await get<{ state_json: string }>("SELECT state_json FROM project_snapshots WHERE id = ?", snapshotId);
  const state = JSON.parse(row!.state_json) as Record<string, unknown>;
  delete state.labels;
  delete state.taskLabels;
  await run("UPDATE project_snapshots SET state_json = ? WHERE id = ?", JSON.stringify(state), snapshotId);

  const red = ok(await createLabel(aAccess, { name: "긴급", color: "red" }));
  ok(await setTaskLabels(aAccess, taskId, [red]));
  ok(await restoreSnapshot(aAccess, snapshotId));
  expect((await listLabels(projectId)).map((label) => label.id)).toEqual([red]);
  expect(await taskLabelIds(taskId)).toEqual([red]);
});
