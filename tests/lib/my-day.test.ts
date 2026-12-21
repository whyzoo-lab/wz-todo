import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { all, get } from "@/lib/db";
import { setInMyDay } from "@/lib/my-day";
import { listMyTasks } from "@/lib/my-tasks";
import { getProjectAccess } from "@/lib/permissions";
import { listTaskViews } from "@/lib/project-data";
import { addMember, removeMember } from "@/lib/projects";
import { createTask, restoreTask, setCompleted, softDeleteTask } from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import { makeProject, makeUser, resetDb } from "../helpers/db";

const uploadRoot = mkdtempSync(path.join(tmpdir(), "wztodo-myday-"));
process.env.UPLOAD_DIR = uploadRoot;

beforeEach(resetDb);
afterEach(() => rmSync(uploadRoot, { recursive: true, force: true }));

const NOW = new Date("2026-11-03T03:00:00.000Z");

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

/** 소유자가 만든, 담당도 마감도 없는 할 일 하나와 그 프로젝트의 멤버(나). */
async function setup() {
  const owner = await makeUser({ name: "소유자" });
  const me = await makeUser({ name: "나" });
  const project = await makeProject(owner, [me]);
  const ownerAccess = await accessOf(project.projectId, owner);
  const myAccess = await accessOf(project.projectId, me);
  const taskId = ok(await createTask(ownerAccess, { stageId: project.stageIds.todo, title: "보고서" }));
  return { owner, me, ...project, ownerAccess, myAccess, taskId };
}

const myTaskIds = async (user: SessionUser) => (await listMyTasks(user, NOW)).map((row) => row.task.id);

test("setInMyDay: 여러 번 해도 같다", async () => {
  const s = await setup();
  ok(await setInMyDay(s.myAccess, s.taskId, true));
  ok(await setInMyDay(s.myAccess, s.taskId, true));
  expect(await all("SELECT task_id FROM my_day_tasks")).toHaveLength(1);
  ok(await setInMyDay(s.myAccess, s.taskId, false));
  ok(await setInMyDay(s.myAccess, s.taskId, false));
  expect(await all("SELECT task_id FROM my_day_tasks")).toHaveLength(0);
});

test("setInMyDay: 멤버가 아닌 사이트 관리자는 403", async () => {
  const s = await setup();
  const admin = await makeUser({ role: "admin" });
  const access = await accessOf(s.projectId, admin);
  expect(await setInMyDay(access, s.taskId, true)).toMatchObject({ ok: false, status: 403 });
});

test("setInMyDay: 남이 맡은 일도 담을 수 있고 내 할 일에 나온다", async () => {
  const s = await setup();
  expect(await myTaskIds(s.me)).toEqual([]);
  ok(await setInMyDay(s.myAccess, s.taskId, true));
  expect(await myTaskIds(s.me)).toEqual([s.taskId]);
  expect((await listMyTasks(s.me, NOW))[0].task.inToday).toBe(true);
});

test("inToday: 담은 사람만 true", async () => {
  const s = await setup();
  ok(await setInMyDay(s.myAccess, s.taskId, true));
  expect((await listTaskViews(s.myAccess))[0].inToday).toBe(true);
  expect((await listTaskViews(s.ownerAccess))[0].inToday).toBe(false);
  expect(await myTaskIds(s.owner)).toEqual([]);
});

test("setInMyDay: 알림·활동 기록을 만들지 않는다", async () => {
  const s = await setup();
  const before = await get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs");
  ok(await setInMyDay(s.myAccess, s.taskId, true));
  expect(await get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs")).toEqual(before);
  expect(await all("SELECT id FROM notifications")).toEqual([]);
});

test("끝낸 일은 목록에서 빠지고 다시 열면 돌아온다", async () => {
  const s = await setup();
  ok(await setInMyDay(s.myAccess, s.taskId, true));
  ok(await setCompleted(s.myAccess, s.taskId, true));
  expect(await myTaskIds(s.me)).toEqual([]);
  ok(await setCompleted(s.myAccess, s.taskId, false));
  expect(await myTaskIds(s.me)).toEqual([s.taskId]);
});

test("지운 일은 빠지고 복구하면 돌아온다", async () => {
  const s = await setup();
  ok(await setInMyDay(s.myAccess, s.taskId, true));
  ok(await softDeleteTask(s.ownerAccess, s.taskId));
  expect(await myTaskIds(s.me)).toEqual([]);
  const admin = await makeUser({ role: "admin" });
  ok(await restoreTask(await accessOf(s.projectId, admin), s.taskId));
  expect(await myTaskIds(s.me)).toEqual([s.taskId]);
});

test("setInMyDay: 지운 일·다른 프로젝트의 일은 담지도 빼지도 못한다(404), 담아 둔 행은 그대로", async () => {
  const s = await setup();
  ok(await setInMyDay(s.myAccess, s.taskId, true));
  ok(await softDeleteTask(s.ownerAccess, s.taskId));
  expect(await setInMyDay(s.myAccess, s.taskId, true)).toMatchObject({ ok: false, status: 404 });
  expect(await setInMyDay(s.myAccess, s.taskId, false)).toMatchObject({ ok: false, status: 404 });
  expect(await all("SELECT task_id FROM my_day_tasks")).toHaveLength(1);

  const other = await makeProject(s.owner, [s.me]);
  const otherTask = ok(await createTask(await accessOf(other.projectId, s.owner), { stageId: other.stageIds.todo, title: "남의 일" }));
  expect(await setInMyDay(s.myAccess, otherTask, true)).toMatchObject({ ok: false, status: 404 });
  expect(await setInMyDay(s.myAccess, "no-such-task", true)).toMatchObject({ ok: false, status: 404 });
  expect(await all("SELECT task_id FROM my_day_tasks")).toHaveLength(1);
});

test("멤버에서 빠지면 사라지고 다시 멤버가 되면 돌아온다", async () => {
  const s = await setup();
  ok(await setInMyDay(s.myAccess, s.taskId, true));
  await removeMember(s.ownerAccess, s.me.id);
  expect(await myTaskIds(s.me)).toEqual([]);
  await addMember(s.ownerAccess, s.me.id);
  expect(await myTaskIds(s.me)).toEqual([s.taskId]);
});
