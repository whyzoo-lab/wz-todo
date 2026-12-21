import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addDays, dueBucket, todayInSeoul } from "@/lib/dates";
import { all, get, run } from "@/lib/db";
import { addComment, deleteComment, postMessage } from "@/lib/discussion";
import { subscribeProject } from "@/lib/events";
import { getProjectAccess } from "@/lib/permissions";
import {
  ACTIVITY_PAGE_SIZE, createSnapshot, getProjectPayload, listActivity, listSnapshots, recordAction, restoreSnapshot,
} from "@/lib/project-data";
import { addMember } from "@/lib/projects";
import { createStage, deleteStage, updateStage } from "@/lib/stages";
import {
  addChecklistItem, createTask, moveTask, setCompleted, softDeleteTask, transferTask, updateTask,
} from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import { updateUser } from "@/lib/users";
import { makeProject, makeUser, resetDb } from "../helpers/db";

const uploadRoot = mkdtempSync(path.join(tmpdir(), "wztodo-pdata-"));
process.env.UPLOAD_DIR = uploadRoot;

beforeEach(resetDb);
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(uploadRoot, { recursive: true, force: true });
});

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

/** 소유자 + 멤버 둘(앨리스·밥)이 있는 프로젝트. */
async function setup() {
  const owner = await makeUser({ name: "소유자" });
  const alice = await makeUser({ name: "앨리스" });
  const bob = await makeUser({ name: "밥" });
  const project = await makeProject(owner, [alice, bob]);
  // 프로젝트를 만들며 쌓인 활동 기록·스냅숏은 비운다 — 각 테스트가 자기 동작만 센다.
  await run("DELETE FROM audit_logs");
  await run("DELETE FROM project_snapshots");
  return {
    owner, alice, bob, ...project,
    ownerAccess: await accessOf(project.projectId, owner),
    aliceAccess: await accessOf(project.projectId, alice),
    bobAccess: await accessOf(project.projectId, bob),
  };
}

const autoCount = async (projectId: string) =>
  (await get<{ n: number }>("SELECT COUNT(*) AS n FROM project_snapshots WHERE project_id = ? AND kind = 'auto'", projectId))!.n;

// 날짜 -----------------------------------------------------------------------------------

test("todayInSeoul uses Asia/Seoul", () => {
  expect(todayInSeoul(new Date("2026-10-26T16:00:00Z"))).toBe("2026-10-27");
  expect(todayInSeoul(new Date("2026-10-26T14:59:59Z"))).toBe("2026-10-26");
  expect(todayInSeoul(new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01");
});

test("addDays does calendar math across month and year ends", () => {
  expect(addDays("2026-10-26", 6)).toBe("2026-11-01");
  expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
});

test("dueBucket boundaries", () => {
  const today = "2026-10-26";
  expect(dueBucket("2026-10-25", today)).toBe("overdue");
  expect(dueBucket("2026-10-26", today)).toBe("today");
  expect(dueBucket("2026-10-27", today)).toBe("week");
  expect(dueBucket("2026-11-01", today)).toBe("week"); // today + 6
  expect(dueBucket("2026-11-02", today)).toBe("later"); // today + 7
  expect(dueBucket(null, today)).toBe("none");
});

// payload --------------------------------------------------------------------------------

test("payload hides deleted tasks and computes per-task permissions", async () => {
  const { owner, alice, bob, projectId, stageIds, ownerAccess, aliceAccess, bobAccess } = await setup();
  const aliceTask = ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "앨리스 것", assigneeIds: [bob.id], dueDate: "2026-11-05" }));
  const bobTask = ok(await createTask(bobAccess, { stageId: stageIds.todo, title: "밥 것" }));
  const gone = ok(await createTask(bobAccess, { stageId: stageIds.doing, title: "지운 것" }));
  ok(await addChecklistItem(aliceAccess, aliceTask, "항목"));
  const comment = ok(await addComment(bobAccess, aliceTask, "밥의 댓글"));
  ok(await softDeleteTask(bobAccess, gone));
  ok(await postMessage(aliceAccess, "안녕하세요"));

  const asBob = await getProjectPayload(bobAccess);
  expect(asBob.tasks.map((t) => t.id).sort()).toEqual([aliceTask, bobTask].sort());
  expect(asBob.tasks.find((t) => t.id === gone)).toBeUndefined();

  const aliceView = asBob.tasks.find((t) => t.id === aliceTask)!;
  expect(aliceView).toMatchObject({
    title: "앨리스 것", stageId: stageIds.todo, author: { id: alice.id, name: "앨리스" }, dueDate: "2026-11-05",
    assignees: [{ id: bob.id, name: "밥" }], completedAt: null, completedBy: null, file: null,
    canDelete: false, canViewHistory: false,
  });
  expect(aliceView.checklist).toMatchObject([{ text: "항목", done: false, position: 0 }]);
  expect(aliceView.comments).toMatchObject([{ id: comment, content: "밥의 댓글", author: { id: bob.id, name: "밥" }, canDelete: true }]);
  expect(asBob.tasks.find((t) => t.id === bobTask)).toMatchObject({ canDelete: true, canViewHistory: true });

  // 작성자 본인 / 소유자(작성자 아님) / 사이트 관리자
  const asAlice = await getProjectPayload(aliceAccess);
  expect(asAlice.tasks.find((t) => t.id === aliceTask)).toMatchObject({ canDelete: true, canViewHistory: true });
  expect(asAlice.tasks.find((t) => t.id === bobTask)).toMatchObject({ canDelete: false, canViewHistory: false });
  expect(asAlice.tasks.find((t) => t.id === aliceTask)!.comments[0].canDelete).toBe(false);

  const asOwner = await getProjectPayload(ownerAccess);
  expect(asOwner.tasks.every((t) => t.canDelete)).toBe(true);
  expect(asOwner.tasks.every((t) => !t.canViewHistory)).toBe(true); // 소유자라도 작성자가 아니면 이력은 못 본다
  expect(asOwner.tasks.find((t) => t.id === aliceTask)!.comments[0].canDelete).toBe(true);

  const admin = await makeUser({ role: "admin" });
  const asAdmin = await getProjectPayload(await accessOf(projectId, admin));
  expect(asAdmin.tasks.every((t) => t.canDelete && t.canViewHistory)).toBe(true);
  expect(asAdmin.viewer).toEqual({ userId: admin.id, membership: null, isSiteAdmin: true, canManage: true, isFavorite: false });

  // 나머지 구성
  expect(asBob.project.id).toBe(projectId);
  expect(asBob.stages.map((s) => s.name)).toEqual(["할 일", "진행 중", "완료"]);
  expect(asBob.members.map((m) => m.name).sort()).toEqual(["밥", "소유자", "앨리스"].sort());
  expect(asBob.members[0]).toMatchObject({ id: owner.id, role: "owner", email: owner.email });
  expect(asBob.messages).toMatchObject([{ content: "안녕하세요", author: { id: alice.id }, canDelete: false }]);
  expect(asBob.viewer).toEqual({ userId: bob.id, membership: "member", isSiteAdmin: false, canManage: false, isFavorite: false });
  expect(typeof asBob.realtime).toBe("boolean");
});

test("payload orders stages by column then position and tasks by position", async () => {
  const { ownerAccess, stageIds } = await setup();
  const stacked = await createStage(ownerAccess, { name: "검토", gridCol: 1 }); // 열 1 의 두 번째
  const first = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "첫째" }));
  const second = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "둘째" }));
  ok(await moveTask(ownerAccess, second, { stageId: stageIds.todo, targetTaskId: first, placement: "before" }));

  const payload = await getProjectPayload(ownerAccess);
  expect(payload.stages.map((s) => s.id)).toEqual([stageIds.todo, stageIds.doing, stacked, stageIds.done]);
  expect(payload.tasks.map((t) => t.title)).toEqual(["둘째", "첫째"]);
});

test("snapshots only for managers", async () => {
  const { ownerAccess, aliceAccess, stageIds } = await setup();
  ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "하나" }));

  const asAlice = await getProjectPayload(aliceAccess);
  expect(asAlice.snapshots).toEqual([]);

  const asOwner = await getProjectPayload(ownerAccess);
  expect(asOwner.snapshots).toMatchObject([{ kind: "auto", label: "할 일을 추가했습니다" }]);
  expect(Object.keys(asOwner.snapshots[0]).sort()).toEqual(["createdAt", "id", "kind", "label"]); // state_json 은 싣지 않는다
});

// 활동 기록 ------------------------------------------------------------------------------

test("listActivity: 일반 멤버도 본다", async () => {
  const { aliceAccess, bobAccess, stageIds, alice } = await setup();
  ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "하나" }));
  expect(await listActivity(bobAccess)).toMatchObject([{ actorName: alice.name, action: "할 일을 추가했습니다" }]);
});

test("listActivity: 할 일 제목은 이 프로젝트의 지워지지 않은 일만", async () => {
  const { owner, ownerAccess, stageIds } = await setup();
  const other = await makeProject(owner);
  const kept = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "남은 일" }));
  const gone = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "지운 일" }));
  const moved = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "옮긴 일" }));
  ok(await softDeleteTask(ownerAccess, gone));
  ok(await transferTask(ownerAccess, moved, { projectId: other.projectId, stageId: other.stageIds.todo }));

  const entries = await listActivity(ownerAccess);
  const titleOf = (id: string) => entries.filter((entry) => entry.task?.id === id).map((entry) => entry.task?.title);
  expect(titleOf(kept)).toEqual(["남은 일"]);
  expect(titleOf(gone)).toEqual([]);
  expect(titleOf(moved)).toEqual([]);
  expect(entries.filter((entry) => entry.task === null)).toHaveLength(entries.length - 1);
});

test("listActivity: 체크리스트·댓글 기록은 details.taskId 로 제목을 찾는다", async () => {
  const { ownerAccess, stageIds } = await setup();
  const task = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "보고서" }));
  ok(await addChecklistItem(ownerAccess, task, "항목"));
  ok(await addComment(ownerAccess, task, "확인 부탁해요"));
  const entries = await listActivity(ownerAccess);
  expect(entries.filter((entry) => entry.task?.title === "보고서")).toHaveLength(3);
});

test("listActivity: details_json 이 깨져도 줄은 나오고 task 는 null", async () => {
  const { owner, ownerAccess, projectId } = await setup();
  await recordAction(projectId, owner, "체크리스트 항목을 고쳤습니다", "checklist", "item-1", { taskId: "t1" });
  await run("UPDATE audit_logs SET details_json = 'not-json' WHERE project_id = ?", projectId);
  expect(await listActivity(ownerAccess)).toMatchObject([{ action: "체크리스트 항목을 고쳤습니다", task: null }]);
});

test("listActivity: before 로 이어서, 다른 프로젝트의 before 는 빈 목록", async () => {
  const { owner, ownerAccess, projectId } = await setup();
  const other = await makeProject(owner);
  for (let i = 0; i < ACTIVITY_PAGE_SIZE + 10; i += 1) {
    await run(
      "INSERT INTO audit_logs (id, project_id, actor_id, actor_name, action, entity_type, created_at) VALUES (?, ?, ?, ?, ?, 'project', ?)",
      `log-${i}`, projectId, owner.id, "소유자", `기록 ${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i % 3)).toISOString(),
    );
  }
  const first = await listActivity(ownerAccess);
  expect(first).toHaveLength(ACTIVITY_PAGE_SIZE);
  const second = await listActivity(ownerAccess, { before: first[first.length - 1].id });
  expect(second).toHaveLength(10);
  expect(new Set([...first, ...second].map((entry) => entry.id)).size).toBe(ACTIVITY_PAGE_SIZE + 10);

  const otherAccess = await accessOf(other.projectId, owner);
  expect(await listActivity(otherAccess, { before: first[0].id })).toEqual([]);
});

test("recordAction writes an audit row, keeps the newest 500 and never throws", async () => {
  const { owner, projectId } = await setup();
  for (let i = 0; i < 600; i += 1) {
    await run(
      "INSERT INTO audit_logs (id, project_id, actor_id, actor_name, action, entity_type, created_at) VALUES (?, ?, ?, ?, ?, 'task', ?)",
      `old-${i}`, projectId, owner.id, "소유자", "옛 기록", new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    );
  }
  await recordAction(projectId, owner, "할 일을 추가했습니다", "task", "t1", { title: "x" });
  const rows = await all<{ action: string; actor_id: string; entity_type: string; entity_id: string; details_json: string }>(
    "SELECT * FROM audit_logs WHERE project_id = ? ORDER BY created_at DESC, id DESC", projectId,
  );
  expect(rows).toHaveLength(500);
  expect(rows[0]).toMatchObject({ action: "할 일을 추가했습니다", actor_id: owner.id, entity_type: "task", entity_id: "t1" });
  expect(JSON.parse(rows[0].details_json)).toEqual({ title: "x" });

  // 이미 커밋된 요청을 실패시키지 않는다: 없는 프로젝트(FK 위반)여도 던지지 않고 로그만 남긴다.
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(recordAction("missing-project", owner, "x", "task")).resolves.toBeUndefined();
  expect(log).toHaveBeenCalled();
});

test("recordAction tells the project listeners, even when the record itself fails", async () => {
  const { owner, projectId } = await setup();
  const seen = vi.fn();
  const off = subscribeProject(projectId, seen);
  await recordAction(projectId, owner, "무언가 했습니다", "task");
  expect(seen).toHaveBeenCalledTimes(1);

  vi.spyOn(console, "error").mockImplementation(() => {});
  const missing = vi.fn();
  const offMissing = subscribeProject("missing-project", missing);
  await recordAction("missing-project", owner, "x", "task");
  expect(missing).toHaveBeenCalledTimes(1);
  off();
  offMissing();
});

test("auto snapshot at most once per 10 minutes", async () => {
  const { aliceAccess, stageIds, projectId } = await setup();
  ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "하나" }));
  ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "둘" }));
  ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "셋" }));
  expect(await autoCount(projectId)).toBe(1);
  expect(await all("SELECT 1 FROM audit_logs WHERE project_id = ?", projectId)).toHaveLength(3);

  // 9분 전이면 아직, 11분 전이면 새로 만든다.
  await run("UPDATE project_snapshots SET created_at = ? WHERE project_id = ?", new Date(Date.now() - 9 * 60_000).toISOString(), projectId);
  ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "넷" }));
  expect(await autoCount(projectId)).toBe(1);
  await run("UPDATE project_snapshots SET created_at = ? WHERE project_id = ?", new Date(Date.now() - 11 * 60_000).toISOString(), projectId);
  ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "다섯" }));
  expect(await autoCount(projectId)).toBe(2);
});

test("createSnapshot keeps at most 40 auto snapshots and never prunes final ones", async () => {
  const { projectId } = await setup();
  const kept = await createSnapshot(projectId, "수업 끝", "final");
  for (let i = 0; i < 43; i += 1) await createSnapshot(projectId, `자동 ${i}`, "auto");
  expect(await autoCount(projectId)).toBe(40);
  expect((await get<{ n: number }>("SELECT COUNT(*) AS n FROM project_snapshots WHERE kind = 'final'"))!.n).toBe(1);
  expect(await get("SELECT id FROM project_snapshots WHERE id = ?", kept)).toBeTruthy();
  const listed = await listSnapshots(projectId);
  expect(listed).toHaveLength(41);
  expect(listed.map((s) => s.createdAt)).toEqual(listed.map((s) => s.createdAt).sort().reverse()); // 최신순
});

// 스냅숏 되돌리기 ------------------------------------------------------------------------

test("restoreSnapshot brings back stages and tasks but keeps revisions", async () => {
  const { owner, alice, bob, projectId, stageIds, ownerAccess, aliceAccess, bobAccess } = await setup();
  const review = await createStage(ownerAccess, { name: "검토", color: "#ff0000" });
  const alreadyGone = ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "예전에 지움" }));
  ok(await softDeleteTask(aliceAccess, alreadyGone));

  const keep = ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "원래 제목", content: "원래 내용", assigneeIds: [bob.id], dueDate: "2026-11-05" }));
  const moved = ok(await createTask(aliceAccess, { stageId: stageIds.doing, title: "옮겨질 것" }));
  const removedLater = ok(await createTask(aliceAccess, { stageId: review, title: "나중에 지울 것" }));
  ok(await addChecklistItem(aliceAccess, keep, "원래 항목"));
  const commentId = ok(await addComment(bobAccess, keep, "원래 댓글"));
  // 수정 이력을 만든다(5분이 지난 뒤의 수정은 직전 상태를 이력으로 남긴다).
  ok(await updateTask(aliceAccess, keep, { content: "원래 내용2" }, new Date(Date.now() + 10 * 60_000)));
  ok(await updateTask(aliceAccess, keep, { content: "원래 내용" }, new Date(Date.now() + 20 * 60_000)));
  const snapshotId = await createSnapshot(projectId, "수업 전", "final");

  const revisionsBefore = await all<{ id: string }>("SELECT id FROM task_revisions WHERE task_id = ? ORDER BY id", keep);
  expect(revisionsBefore.length).toBeGreaterThan(0);
  ok(await postMessage(bobAccess, "대화는 남는다"));
  await run(
    "INSERT INTO notifications (id, user_id, project_id, kind, title, link, created_at, updated_at) VALUES ('n1', ?, ?, 'task', 't', '/x', ?, ?)",
    alice.id, projectId, new Date().toISOString(), new Date().toISOString(),
  );

  // 스냅숏 이후의 변경: 제목·담당·마감·단계·완료·체크리스트·댓글, 지우기, 새 할 일·새 단계.
  ok(await updateTask(aliceAccess, keep, { title: "바뀐 제목", content: "바뀐 내용", assigneeIds: [alice.id], dueDate: null }, new Date(Date.now() + 30 * 60_000)));
  ok(await moveTask(aliceAccess, keep, { stageId: stageIds.doing }));
  ok(await setCompleted(aliceAccess, keep, true));
  ok(await moveTask(aliceAccess, moved, { stageId: stageIds.done }));
  ok(await softDeleteTask(aliceAccess, removedLater));
  expect(await deleteStage(ownerAccess, review)).toEqual({ ok: true });
  const newStage = await createStage(ownerAccess, { name: "새 단계" });
  const newTask = ok(await createTask(aliceAccess, { stageId: newStage, title: "스냅숏 뒤에 생김" }));
  await run("DELETE FROM task_checklist_items WHERE task_id = ?", keep);
  ok(await deleteComment(ownerAccess, commentId));
  await updateStage(ownerAccess, stageIds.todo, { name: "이름 바뀜", color: "#000000" });

  ok(await restoreSnapshot(ownerAccess, snapshotId));

  // 단계: 스냅숏 시점 그대로(지웠던 검토 단계가 돌아오고 새 단계는 사라진다).
  const stages = await all<{ id: string; name: string; color: string }>(
    "SELECT id, name, color FROM stages WHERE project_id = ? ORDER BY grid_col, position", projectId,
  );
  expect(stages.map((s) => s.name)).toEqual(["할 일", "진행 중", "완료", "검토"]);
  expect(stages.find((s) => s.id === stageIds.todo)).toMatchObject({ name: "할 일", color: "#64748b" });
  expect(stages.find((s) => s.id === review)).toMatchObject({ name: "검토", color: "#ff0000" });
  expect(stages.find((s) => s.id === newStage)).toBeUndefined();

  // 할 일: 같은 id 로 돌아오고 내용·단계·완료·담당·체크리스트·댓글이 스냅숏 시점으로 돌아간다.
  const payload = await getProjectPayload(ownerAccess);
  expect(payload.tasks.map((t) => t.title).sort()).toEqual(["나중에 지울 것", "옮겨질 것", "원래 제목"].sort());
  const restored = payload.tasks.find((t) => t.id === keep)!;
  expect(restored).toMatchObject({
    title: "원래 제목", content: "원래 내용", stageId: stageIds.todo, dueDate: "2026-11-05", completedAt: null,
    assignees: [{ id: bob.id, name: "밥" }],
  });
  expect(restored.checklist).toMatchObject([{ text: "원래 항목" }]);
  expect(restored.comments).toMatchObject([{ id: commentId, content: "원래 댓글" }]);
  expect(payload.tasks.find((t) => t.id === moved)!.stageId).toBe(stageIds.doing);
  expect(payload.tasks.find((t) => t.id === removedLater)!.stageId).toBe(review); // 나중에 지운 것도 같은 id 로 돌아온다

  // 스냅숏 뒤에 생긴 할 일은 삭제 표시가 된다(행과 이력은 남는다). 스냅숏 전에 지운 것은 그대로 지워져 있다.
  const deletedAt = async (id: string) => (await get<{ deleted_at: string | null }>("SELECT deleted_at FROM tasks WHERE id = ?", id))!.deleted_at;
  expect(await deletedAt(newTask)).not.toBeNull();
  expect(await deletedAt(alreadyGone)).not.toBeNull();

  // 이력·알림·메시지는 건드리지 않는다.
  // (스냅숏 뒤의 수정이 남긴 이력도 그대로 있다 — 되돌려도 이력은 지워지지 않는다.)
  const revisionsAfter = await all<{ id: string }>("SELECT id FROM task_revisions WHERE task_id = ? ORDER BY id", keep);
  expect(revisionsAfter).toEqual(expect.arrayContaining(revisionsBefore));
  expect(revisionsAfter.length).toBeGreaterThan(revisionsBefore.length);
  expect(await all("SELECT 1 FROM notifications")).toHaveLength(1);
  expect(await all("SELECT 1 FROM project_messages WHERE content = '대화는 남는다'")).toHaveLength(1);

  // 되돌렸다는 기록이 남는다.
  // (같은 밀리초에 쌓인 기록은 순서가 정해지지 않으므로 맨 앞이 아니라 "있는지"를 본다.)
  expect(await listActivity(ownerAccess)).toContainEqual(
    expect.objectContaining({ actorName: owner.name, action: "스냅숏으로 되돌렸습니다" }),
  );
});

test("restoreSnapshot first saves the current state, so the restore itself can be undone", async () => {
  const { projectId, stageIds, ownerAccess, aliceAccess, bobAccess } = await setup();
  const keep = ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "원래 제목", content: "원래 내용" }));
  const old = await createSnapshot(projectId, "예전", "final");

  // 스냅숏 뒤에 다른 사람이 한 일: 내용 수정·체크리스트·댓글·새 단계와 새 할 일.
  ok(await updateTask(bobAccess, keep, { title: "밥이 고친 제목", content: "밥이 쓴 내용" }));
  ok(await addChecklistItem(bobAccess, keep, "밥의 항목"));
  const commentId = ok(await addComment(bobAccess, keep, "밥의 댓글"));
  const newStage = await createStage(ownerAccess, { name: "새 단계" });
  const newTask = ok(await createTask(bobAccess, { stageId: newStage, title: "밥의 새 할 일" }));

  ok(await restoreSnapshot(ownerAccess, old));
  expect((await getProjectPayload(ownerAccess)).tasks.find((t) => t.id === keep)).toMatchObject({ title: "원래 제목" });
  const safety = (await listSnapshots(projectId)).filter((s) => s.label === "되돌리기 직전 자동 저장");
  expect(safety).toHaveLength(1);
  expect(safety[0].kind).toBe("final");

  // 직전 자동 저장으로 다시 되돌리면 밥이 한 일이 모두 돌아온다.
  ok(await restoreSnapshot(ownerAccess, safety[0].id));
  const payload = await getProjectPayload(ownerAccess);
  const back = payload.tasks.find((t) => t.id === keep)!;
  expect(back).toMatchObject({ title: "밥이 고친 제목", content: "밥이 쓴 내용" });
  expect(back.checklist).toMatchObject([{ text: "밥의 항목" }]);
  expect(back.comments).toMatchObject([{ id: commentId, content: "밥의 댓글" }]);
  expect(payload.stages.map((s) => s.id)).toContain(newStage);
  expect(payload.tasks.find((t) => t.id === newTask)).toMatchObject({ stageId: newStage, title: "밥의 새 할 일" });
});

test("restoreSnapshot does not re-assign a disabled member but leaves one who is still assigned", async () => {
  const { projectId, stageIds, ownerAccess, aliceAccess, alice, bob } = await setup();
  const dropped = ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "밥이 빠질 일", assigneeIds: [bob.id] }));
  const kept = ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "밥이 남을 일", assigneeIds: [bob.id] }));
  const snapshotId = await createSnapshot(projectId, "밥 담당", "final");
  ok(await updateTask(aliceAccess, dropped, { assigneeIds: [alice.id] }));
  await updateUser(bob.id, { status: "disabled" });

  ok(await restoreSnapshot(ownerAccess, snapshotId));
  const assignees = async (taskId: string) =>
    (await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", taskId)).map((row) => row.user_id);
  expect(await assignees(dropped)).toEqual([]);
  expect(await assignees(kept)).toEqual([bob.id]);
});

test("a refused restore saves nothing", async () => {
  const { projectId, ownerAccess } = await setup();
  expect(await restoreSnapshot(ownerAccess, "없는-스냅숏")).toMatchObject({ ok: false, status: 404 });
  expect(await all("SELECT 1 FROM project_snapshots WHERE project_id = ?", projectId)).toHaveLength(0);
});

test("restoreSnapshot is for managers and stays inside its project", async () => {
  const { projectId, ownerAccess, aliceAccess } = await setup();
  const snapshotId = await createSnapshot(projectId, "수업 전", "final");

  expect(await restoreSnapshot(aliceAccess, snapshotId)).toMatchObject({ ok: false, status: 403 });
  expect(await restoreSnapshot(ownerAccess, "nope")).toMatchObject({ ok: false, status: 404 });

  const other = await makeProject(await makeUser());
  const otherSnapshot = await createSnapshot(other.projectId, "남의 것", "final");
  expect(await restoreSnapshot(ownerAccess, otherSnapshot)).toMatchObject({ ok: false, status: 404 });
  expect(await all("SELECT 1 FROM stages WHERE project_id = ?", projectId)).toHaveLength(3);
});

test("restoreSnapshot leaves a task that has moved to another project alone", async () => {
  const { owner, ownerAccess, projectId, stageIds } = await setup();
  const otherProject = await makeProject(owner);
  const task = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "떠날 것" }));
  const snapshotId = await createSnapshot(projectId, "전", "final");

  ok(await transferTask(ownerAccess, task, { projectId: otherProject.projectId, stageId: otherProject.stageIds.todo }));
  ok(await restoreSnapshot(ownerAccess, snapshotId));

  expect(await get("SELECT project_id, deleted_at FROM tasks WHERE id = ?", task)).toEqual({ project_id: otherProject.projectId, deleted_at: null });
});

test("every mutator records its action", async () => {
  const { aliceAccess, ownerAccess, stageIds, projectId } = await setup();
  const task = ok(await createTask(aliceAccess, { stageId: stageIds.todo, title: "하나" }));
  ok(await updateTask(aliceAccess, task, { title: "둘" }));
  ok(await setCompleted(aliceAccess, task, true));
  ok(await moveTask(aliceAccess, task, { stageId: stageIds.doing }));
  ok(await softDeleteTask(aliceAccess, task));
  await updateStage(ownerAccess, stageIds.todo, { name: "새 이름" });
  await addMember(ownerAccess, (await makeUser()).id);

  const actions = (await all<{ action: string }>("SELECT action FROM audit_logs WHERE project_id = ?", projectId)).map((r) => r.action);
  expect(actions).toEqual(expect.arrayContaining([
    "할 일을 추가했습니다", "할 일을 수정했습니다", "할 일을 완료했습니다", "할 일을 다른 단계로 옮겼습니다",
    "할 일을 지웠습니다", "단계를 수정했습니다", "멤버를 추가했습니다",
  ]));
});
