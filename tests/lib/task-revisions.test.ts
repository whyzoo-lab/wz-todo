import { beforeEach, expect, test } from "vitest";
import { all, get } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import { removeMember } from "@/lib/projects";
import { listTaskRevisions, recordRevisionIfNeeded, REVISION_WINDOW_MS, restoreTaskRevision } from "@/lib/task-revisions";
import {
  addChecklistItem, createTask, deleteChecklistItem, getTaskRow, moveTask, setCompleted, softDeleteTask,
  updateChecklistItem, updateTask,
} from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import { updateUser } from "@/lib/users";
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

/**
 * A(작성자·소유자), B(멤버), 관리자, 그리고 A 가 만든 할 일 "v0".
 * at(m) 은 만든 시각에서 한 시간 뒤를 기준으로 m 분 떨어진 시각이다 — 만든 직후의 창에 걸리지 않게 한다.
 */
async function setup() {
  const a = await makeUser({ name: "에이" });
  const b = await makeUser({ name: "비" });
  const admin = await makeUser({ name: "관리자", role: "admin" });
  const project = await makeProject(a, [b]);
  const aAccess = await accessOf(project.projectId, a);
  const bAccess = await accessOf(project.projectId, b);
  const adminAccess = await accessOf(project.projectId, admin);
  const taskId = ok(await createTask(aAccess, { stageId: project.stageIds.todo, title: "v0" }));
  const base = Date.now() + 60 * MIN;
  const at = (minutes: number) => new Date(base + minutes * MIN);
  return { a, b, admin, ...project, aAccess, bAccess, adminAccess, taskId, at };
}

/** 오래된 이력부터 제목만. */
async function revisionTitles(taskId: string) {
  const rows = await all<{ title: string }>("SELECT title FROM task_revisions WHERE task_id = ? ORDER BY created_at, id", taskId);
  return rows.map((row) => row.title);
}

test("same editor within 5 minutes keeps one revision", async () => {
  const { aAccess, taskId, at } = await setup();
  ok(await updateTask(aAccess, taskId, { title: "v1" }, at(0)));
  ok(await updateTask(aAccess, taskId, { title: "v2" }, at(2)));
  ok(await updateTask(aAccess, taskId, { title: "v3" }, at(4)));
  expect(await revisionTitles(taskId)).toEqual(["v0"]);
  expect((await getTaskRow(taskId))?.title).toBe("v3");
});

test("same editor after 5 minutes starts a new revision", async () => {
  const { aAccess, taskId, at } = await setup();
  expect(REVISION_WINDOW_MS).toBe(5 * MIN);
  ok(await updateTask(aAccess, taskId, { title: "v1" }, at(0)));
  ok(await updateTask(aAccess, taskId, { title: "v2" }, at(4)));
  // 마지막으로 고친 지 정확히 5분이면 창 밖이다.
  ok(await updateTask(aAccess, taskId, { title: "v3" }, at(9)));
  expect(await revisionTitles(taskId)).toEqual(["v0", "v2"]);
});

test("alternating editors create one revision per streak", async () => {
  const { a, b, aAccess, bAccess, taskId, at } = await setup();
  ok(await updateTask(aAccess, taskId, { title: "A의 결과" }, at(0)));
  ok(await updateTask(bAccess, taskId, { title: "B의 결과" }, at(1)));
  ok(await updateTask(aAccess, taskId, { title: "A의 두 번째" }, at(2)));

  const revisions = ok(await listTaskRevisions(aAccess, taskId));
  expect(revisions).toHaveLength(3);
  // 최근 것부터: 각 이력은 그 편집 직전 상태, 곧 직전 사람의 결과이고 그 사람이 editor 다.
  expect(revisions.map((r) => r.title)).toEqual(["B의 결과", "A의 결과", "v0"]);
  expect(revisions.map((r) => r.editor.id)).toEqual([b.id, a.id, a.id]);
  expect(revisions.map((r) => r.editor.name)).toEqual(["비", "에이", "에이"]);
});

test("revision stores the state before the streak", async () => {
  const { a, b, aAccess, bAccess, taskId, at } = await setup();
  ok(await updateTask(aAccess, taskId, {
    title: "처음", content: "처음 내용", linkUrl: "https://example.com/old", dueDate: "2026-11-01", assigneeIds: [a.id],
  }, at(-30)));
  const first = ok(await addChecklistItem(aAccess, taskId, "하나", at(-29)));
  ok(await addChecklistItem(aAccess, taskId, "둘", at(-29)));
  ok(await updateChecklistItem(aAccess, first, { done: true }, at(-29)));

  // B 의 한 묶음: 글·담당·마감·체크리스트를 이어서 고친다 → 이력은 하나, 묶음이 시작되기 직전 상태.
  ok(await updateTask(bAccess, taskId, { title: "바뀜", content: "바뀐 내용", linkUrl: null, dueDate: null, assigneeIds: [b.id] }, at(0)));
  ok(await addChecklistItem(bAccess, taskId, "셋", at(1)));
  ok(await updateChecklistItem(bAccess, first, { done: false, text: "하나!" }, at(2)));
  const items = await all<{ id: string }>("SELECT id FROM task_checklist_items WHERE task_id = ? ORDER BY position", taskId);
  ok(await deleteChecklistItem(bAccess, items[1].id, at(3)));

  const revisions = ok(await listTaskRevisions(aAccess, taskId));
  expect(revisions).toHaveLength(2); // A 의 묶음 직전(v0) + B 의 묶음 직전
  expect(revisions[1]).toMatchObject({ title: "v0", content: "", linkUrl: null, dueDate: null, assignees: [], checklist: [] });
  expect(revisions[0]).toMatchObject({
    title: "처음", content: "처음 내용", linkUrl: "https://example.com/old", dueDate: "2026-11-01",
    assignees: [{ id: a.id, name: "에이" }], checklist: [{ text: "하나", done: true }, { text: "둘", done: false }],
    editor: { id: a.id },
  });
  expect(revisions[0].createdAt).toBe(at(-29).toISOString());
});

test("each checklist mutation records the state before it", async () => {
  const { aAccess, bAccess, taskId, at } = await setup();
  const item = ok(await addChecklistItem(bAccess, taskId, "항목", at(0)));
  ok(await updateChecklistItem(aAccess, item, { done: true }, at(10)));
  ok(await deleteChecklistItem(bAccess, item, at(20)));
  const rows = ok(await listTaskRevisions(aAccess, taskId));
  expect(rows.map((r) => r.checklist)).toEqual([
    [{ text: "항목", done: true }], [{ text: "항목", done: false }], [],
  ]);
});

test("moving, completing and no-op edits do not create revisions", async () => {
  const { aAccess, bAccess, taskId, stageIds, at } = await setup();
  ok(await moveTask(bAccess, taskId, { stageId: stageIds.doing }));
  ok(await setCompleted(bAccess, taskId, true));
  expect(await revisionTitles(taskId)).toEqual([]);
  ok(await updateTask(aAccess, taskId, { title: "그대로" }, at(0)));
  ok(await updateTask(aAccess, taskId, { title: "그대로" }, at(30))); // 바뀐 것이 없으면 아무것도 남기지 않는다
  expect(await revisionTitles(taskId)).toEqual(["v0"]);
});

test("recordRevisionIfNeeded reports whether it wrote and always stamps the editor", async () => {
  const { a, b, taskId, at } = await setup();
  expect(await recordRevisionIfNeeded(taskId, a.id, at(0))).toBe(true);
  expect(await recordRevisionIfNeeded(taskId, a.id, at(1))).toBe(false);
  expect(await recordRevisionIfNeeded(taskId, a.id, at(2), true)).toBe(true); // 강제
  expect(await recordRevisionIfNeeded(taskId, b.id, at(3))).toBe(true);
  expect(
    await get("SELECT id FROM tasks WHERE id = ? AND last_editor_id = ? AND last_edited_at = ?", taskId, b.id, at(3).toISOString()),
  ).toBeTruthy();
  expect(await recordRevisionIfNeeded("no-such-task", a.id, at(0))).toBe(false);
});

test("history is visible to author and admin only", async () => {
  const owner = await makeUser({ name: "소유자" });
  const author = await makeUser({ name: "작성자" });
  const other = await makeUser({ name: "다른 멤버" });
  const admin = await makeUser({ name: "관리자", role: "admin" });
  const { projectId, stageIds } = await makeProject(owner, [author, other]);
  const authorAccess = await accessOf(projectId, author);
  const ownerAccess = await accessOf(projectId, owner);
  const otherAccess = await accessOf(projectId, other);
  const adminAccess = await accessOf(projectId, admin);
  const taskId = ok(await createTask(authorAccess, { stageId: stageIds.todo, title: "v0" }));
  ok(await updateTask(otherAccess, taskId, { title: "수정" }, new Date(Date.now() + 60 * MIN)));

  expect(ok(await listTaskRevisions(authorAccess, taskId))).toHaveLength(1);
  expect(ok(await listTaskRevisions(adminAccess, taskId))).toHaveLength(1);
  const denied = { ok: false, status: 403, error: "수정 이력은 작성자와 관리자만 볼 수 있습니다." };
  // 소유자라도 작성자가 아니면 볼 수 없고, 고친 멤버도 마찬가지다.
  expect(await listTaskRevisions(ownerAccess, taskId)).toEqual(denied);
  expect(await listTaskRevisions(otherAccess, taskId)).toEqual(denied);
});

test("a missing task is 404", async () => {
  const { aAccess } = await setup();
  expect(await listTaskRevisions(aAccess, "no-such-task")).toMatchObject({ ok: false, status: 404 });
  expect(await restoreTaskRevision(aAccess, "no-such-task", "x")).toMatchObject({ ok: false, status: 404 });
});

test("restore writes the old content and records the current state first", async () => {
  const { a, b, aAccess, bAccess, taskId, at } = await setup();
  ok(await updateTask(aAccess, taskId, {
    title: "원본", content: "원본 내용", linkUrl: "https://example.com/o", dueDate: "2026-12-01", assigneeIds: [a.id],
  }, at(-30)));
  ok(await addChecklistItem(aAccess, taskId, "원본 항목", at(-30)));
  // B 가 전부 고친다.
  ok(await updateTask(bAccess, taskId, { title: "B판", content: "B 내용", linkUrl: null, dueDate: null, assigneeIds: [b.id] }, at(0)));
  ok(await addChecklistItem(bAccess, taskId, "B 항목", at(0)));

  const before = ok(await listTaskRevisions(aAccess, taskId));
  const original = before.find((r) => r.title === "원본")!;
  expect(original).toBeTruthy();

  ok(await restoreTaskRevision(aAccess, taskId, original.id, at(1)));
  expect(await getTaskRow(taskId)).toMatchObject({
    title: "원본", content: "원본 내용", link_url: "https://example.com/o", due_date: "2026-12-01", last_editor_id: a.id,
  });
  const assignees = await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", taskId);
  expect(assignees.map((r) => r.user_id)).toEqual([a.id]);
  const items = await all<{ text: string; done: number; position: number }>(
    "SELECT text, done, position FROM task_checklist_items WHERE task_id = ? ORDER BY position", taskId,
  );
  expect(items).toEqual([{ text: "원본 항목", done: 0, position: 0 }]);

  // 되돌리기 직전(B판)이 이력에 남았고, 되돌린 이력 자체도 그대로 있다.
  const after = ok(await listTaskRevisions(aAccess, taskId));
  expect(after).toHaveLength(before.length + 1);
  expect(after[0]).toMatchObject({
    title: "B판", content: "B 내용", linkUrl: null, dueDate: null, assignees: [{ id: b.id }],
    checklist: [{ text: "원본 항목", done: false }, { text: "B 항목", done: false }], editor: { id: b.id },
  });
  expect(after.some((r) => r.id === original.id)).toBe(true);
});

test("restore forces a revision even inside the same editor's window", async () => {
  const { aAccess, taskId, at } = await setup();
  ok(await updateTask(aAccess, taskId, { title: "v1" }, at(0)));
  const [first] = ok(await listTaskRevisions(aAccess, taskId)); // v0
  ok(await updateTask(aAccess, taskId, { title: "v2" }, at(1))); // 같은 묶음
  expect(ok(await listTaskRevisions(aAccess, taskId))).toHaveLength(1);

  ok(await restoreTaskRevision(aAccess, taskId, first.id, at(2)));
  const revisions = ok(await listTaskRevisions(aAccess, taskId));
  expect(revisions.map((r) => r.title)).toEqual(["v2", "v0"]);
  expect((await getTaskRow(taskId))?.title).toBe("v0");
});

test("restore silently drops assignees who are no longer members", async () => {
  const { a, b, aAccess, taskId, at } = await setup();
  ok(await updateTask(aAccess, taskId, { assigneeIds: [a.id, b.id] }, at(0)));
  ok(await updateTask(aAccess, taskId, { title: "다음", assigneeIds: [a.id] }, at(10)));
  const withB = ok(await listTaskRevisions(aAccess, taskId)).find((r) => r.assignees.length === 2)!;
  expect(withB).toBeTruthy();
  await removeMember(aAccess, b.id);

  // a 는 이미 담당이었으므로 새로 담당이 된 사람은 없다.
  expect(ok(await restoreTaskRevision(aAccess, taskId, withB.id, at(20)))).toEqual({ newlyAssigned: [] });
  const assignees = await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", taskId);
  expect(assignees.map((r) => r.user_id)).toEqual([a.id]);
});

test("restore does not re-assign a disabled member", async () => {
  const { a, b, aAccess, taskId, at } = await setup();
  ok(await updateTask(aAccess, taskId, { assigneeIds: [a.id, b.id] }, at(0)));
  ok(await updateTask(aAccess, taskId, { title: "다음", assigneeIds: [a.id] }, at(10)));
  const withB = ok(await listTaskRevisions(aAccess, taskId)).find((r) => r.assignees.length === 2)!;
  await updateUser(b.id, { status: "disabled" });

  expect(ok(await restoreTaskRevision(aAccess, taskId, withB.id, at(20)))).toEqual({ newlyAssigned: [] });
  const assignees = await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", taskId);
  expect(assignees.map((r) => r.user_id)).toEqual([a.id]);
});

test("restore reports assignees it re-added", async () => {
  const { a, b, aAccess, taskId, at } = await setup();
  ok(await updateTask(aAccess, taskId, { assigneeIds: [a.id, b.id] }, at(0)));
  ok(await updateTask(aAccess, taskId, { title: "다음", assigneeIds: [a.id] }, at(10)));
  const withB = ok(await listTaskRevisions(aAccess, taskId)).find((r) => r.assignees.length === 2)!;

  expect(ok(await restoreTaskRevision(aAccess, taskId, withB.id, at(20)))).toEqual({ newlyAssigned: [b.id] });
});

test("restore is for author and admin only, and only for this task's revisions", async () => {
  const { aAccess, bAccess, adminAccess, taskId, stageIds, at } = await setup();
  ok(await updateTask(bAccess, taskId, { title: "B판" }, at(0)));
  const [revision] = ok(await listTaskRevisions(aAccess, taskId));

  expect(await restoreTaskRevision(bAccess, taskId, revision.id, at(1))).toMatchObject({ ok: false, status: 403 });
  expect((await getTaskRow(taskId))?.title).toBe("B판");
  expect(ok(await listTaskRevisions(aAccess, taskId))).toHaveLength(1);

  const otherTask = ok(await createTask(aAccess, { stageId: stageIds.todo, title: "다른 할 일" }));
  expect(await restoreTaskRevision(aAccess, otherTask, revision.id, at(2))).toMatchObject({ ok: false, status: 404 });
  expect(await restoreTaskRevision(aAccess, taskId, "no-such-revision", at(2))).toMatchObject({ ok: false, status: 404 });

  ok(await restoreTaskRevision(adminAccess, taskId, revision.id, at(3)));
  expect((await getTaskRow(taskId))?.title).toBe("v0");
});

test("a deleted task: the admin can still read its history in the trash, the author cannot, and nobody can restore it (404)", async () => {
  const { aAccess, adminAccess, taskId, at } = await setup();
  ok(await updateTask(aAccess, taskId, { title: "v1" }, at(0)));
  const [revision] = ok(await listTaskRevisions(aAccess, taskId));
  ok(await softDeleteTask(aAccess, taskId));
  // 휴지통(관리자만)의 "이력" 단추가 쓰는 길이다.
  expect(ok(await listTaskRevisions(adminAccess, taskId)).map((item) => item.id)).toEqual([revision.id]);
  expect(await listTaskRevisions(aAccess, taskId)).toMatchObject({ ok: false, status: 404 });
  for (const access of [aAccess, adminAccess]) {
    expect(await restoreTaskRevision(access, taskId, revision.id, at(1))).toMatchObject({ ok: false, status: 404 });
  }
  expect((await getTaskRow(taskId))?.title).toBe("v1");
});
