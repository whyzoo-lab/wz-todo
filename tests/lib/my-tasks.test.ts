import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { run } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import { listMyTasks } from "@/lib/my-tasks";
import { createTask, setCompleted, softDeleteTask } from "@/lib/tasks";
import { updateUser } from "@/lib/users";
import { addComment } from "@/lib/discussion";
import type { SessionUser, TaskResult } from "@/lib/types";
import { insertRawTask, makeProject, makeUser, resetDb } from "../helpers/db";

const uploadRoot = mkdtempSync(path.join(tmpdir(), "wztodo-mytasks-"));
process.env.UPLOAD_DIR = uploadRoot;

beforeEach(resetDb);
afterEach(() => rmSync(uploadRoot, { recursive: true, force: true }));

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

// 서울 2026-10-26 12:00 — "오늘" 은 2026-10-26.
const NOW = new Date("2026-10-26T03:00:00Z");

test("my tasks only from projects I am a member of, grouped and ordered", async () => {
  const me = await makeUser({ name: "나" });
  const other = await makeUser({ name: "남" });
  const alpha = await makeProject(other, [me]);
  const beta = await makeProject(me);
  const strangers = await makeProject(other); // 나는 멤버가 아니다
  await run("UPDATE projects SET title = ? WHERE id = ?", "알파", alpha.projectId);
  await run("UPDATE projects SET title = ? WHERE id = ?", "베타", beta.projectId);

  const myAlpha = await accessOf(alpha.projectId, me);
  const myBeta = await accessOf(beta.projectId, me);
  const otherAlpha = await accessOf(alpha.projectId, other);
  const make = async (access: typeof myAlpha, stageId: string, title: string, dueDate: string | null, assignees: string[] = [me.id]) =>
    ok(await createTask(access, { stageId, title, dueDate, assigneeIds: assignees }));

  // 일부러 뒤섞인 순서로 만든다.
  const none = await make(myAlpha, alpha.stageIds.todo, "없음", null);
  const later = await make(myAlpha, alpha.stageIds.doing, "나중", "2026-11-02"); // +7
  const weekEnd = await make(myBeta, beta.stageIds.todo, "이번 주 끝", "2026-11-01"); // +6
  const weekSoon = await make(myAlpha, alpha.stageIds.todo, "이번 주 처음", "2026-10-27");
  const today = await make(myBeta, beta.stageIds.doing, "오늘", "2026-10-26");
  const overdueOld = await make(myAlpha, alpha.stageIds.todo, "오래 지남", "2026-10-01");
  const overdueNew = await make(myBeta, beta.stageIds.todo, "어제 지남", "2026-10-25");

  // 제외되어야 하는 것들
  const finished = await make(myAlpha, alpha.stageIds.todo, "끝냄", "2026-10-20");
  ok(await setCompleted(myAlpha, finished, true));
  const trashed = await make(myAlpha, alpha.stageIds.todo, "지움", "2026-10-20");
  ok(await softDeleteTask(myAlpha, trashed));
  await make(otherAlpha, alpha.stageIds.todo, "남의 것", "2026-10-20", [other.id]);
  // 담당자가 없고 마감이 있는 내 할 일은 내 몫이다(작성자).
  const unassigned = await make(myAlpha, alpha.stageIds.todo, "담당 없음", "2026-10-20", []);
  // 멤버가 아닌 프로젝트에 남아 있는 담당 지정은 보이지 않는다.
  await insertRawTask({ projectId: strangers.projectId, stageId: strangers.stageIds.todo, authorId: other.id, title: "남의 프로젝트", assigneeIds: [me.id] });

  const rows = await listMyTasks(me, NOW);
  expect(rows.map((r) => r.task.id)).toEqual([overdueOld, unassigned, overdueNew, today, weekSoon, weekEnd, later, none]);
  expect(rows.map((r) => r.bucket)).toEqual(["overdue", "overdue", "overdue", "today", "week", "week", "later", "none"]);
  expect(rows.map((r) => r.unassigned)).toEqual([false, true, false, false, false, false, false, false]);
  expect(rows[0]).toMatchObject({ projectId: alpha.projectId, projectTitle: "알파", stageName: "할 일" });
  expect(rows[3]).toMatchObject({ projectId: beta.projectId, projectTitle: "베타", stageName: "진행 중" });
  expect(rows.find((r) => r.task.id === later)!.stageName).toBe("진행 중");
});

test("my tasks at the same due date follow position, and carry full task views", async () => {
  const me = await makeUser({ name: "나" });
  const project = await makeProject(me);
  const access = await accessOf(project.projectId, me);
  const second = ok(await createTask(access, { stageId: project.stageIds.todo, title: "둘째", dueDate: "2026-10-30", assigneeIds: [me.id] }));
  const first = ok(await createTask(access, { stageId: project.stageIds.doing, title: "첫째", dueDate: "2026-10-30", assigneeIds: [me.id] }));
  ok(await addComment(access, first, "댓글"));
  await run("UPDATE tasks SET position = 5 WHERE id = ?", second);

  const rows = await listMyTasks(me, NOW);
  expect(rows.map((r) => r.task.id)).toEqual([first, second]); // 같은 마감일이면 position(0 < 5) 순
  expect(rows[0].task).toMatchObject({
    title: "첫째", assignees: [{ id: me.id, name: "나" }], canDelete: true, canViewHistory: true, labelIds: [],
    comments: [{ content: "댓글", canDelete: true }],
  });
});

test("my tasks is empty without assignments and does not depend on the process timezone", async () => {
  const me = await makeUser();
  expect(await listMyTasks(me, NOW)).toEqual([]);

  const project = await makeProject(me);
  const access = await accessOf(project.projectId, me);
  const id = ok(await createTask(access, { stageId: project.stageIds.todo, title: "경계", dueDate: "2026-10-27", assigneeIds: [me.id] }));
  // 서울로는 이미 10-27 이 된 순간(UTC 로는 10-26): 마감일은 "오늘" 이다.
  expect((await listMyTasks(me, new Date("2026-10-26T15:30:00Z")))[0]).toMatchObject({ task: { id }, bucket: "today" });
  expect((await listMyTasks(me, new Date("2026-10-26T14:30:00Z")))[0]).toMatchObject({ task: { id }, bucket: "week" });
});

test("listMyTasks: 마감이 없는 담당자 없는 일은 빠진다", async () => {
  const me = await makeUser();
  const project = await makeProject(me);
  const access = await accessOf(project.projectId, me);
  ok(await createTask(access, { stageId: project.stageIds.todo, title: "마감 없음" }));
  expect(await listMyTasks(me, NOW)).toEqual([]);
});

test("listMyTasks: 담당자가 비활성뿐이면 작성자의 몫, 활성 담당자가 있으면 아니다", async () => {
  const me = await makeUser({ name: "나" });
  const gone = await makeUser({ name: "그만둔 사람" });
  const active = await makeUser({ name: "일하는 사람" });
  const project = await makeProject(me, [gone, active]);
  const access = await accessOf(project.projectId, me);
  const onlyGone = ok(await createTask(access, { stageId: project.stageIds.todo, title: "그만둔 사람 것", dueDate: "2026-10-27", assigneeIds: [gone.id] }));
  ok(await createTask(access, { stageId: project.stageIds.todo, title: "둘 다", dueDate: "2026-10-27", assigneeIds: [gone.id, active.id] }));
  await updateUser(gone.id, { status: "disabled" });

  const rows = await listMyTasks(me, NOW);
  expect(rows.map((r) => r.task.id)).toEqual([onlyGone]);
  expect(rows[0].unassigned).toBe(true);
  // 활성 담당자에게는 그대로 간다.
  expect((await listMyTasks(active, NOW)).map((r) => r.task.title)).toEqual(["둘 다"]);
});

test("listMyTasks: 작성자가 멤버에서 빠지면 나오지 않는다", async () => {
  const owner = await makeUser();
  const me = await makeUser();
  const project = await makeProject(owner, [me]);
  const access = await accessOf(project.projectId, me);
  ok(await createTask(access, { stageId: project.stageIds.todo, title: "내가 만든 것", dueDate: "2026-10-27" }));
  expect(await listMyTasks(me, NOW)).toHaveLength(1);
  await run("DELETE FROM project_members WHERE project_id = ? AND user_id = ?", project.projectId, me.id);
  expect(await listMyTasks(me, NOW)).toEqual([]);
});
