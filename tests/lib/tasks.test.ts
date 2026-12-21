import { afterEach, beforeEach, expect, test } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { all, get, run } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import { listTaskViews } from "@/lib/project-data";
import { addMember } from "@/lib/projects";
import {
  addChecklistItem, createTask, deleteChecklistItem, getTaskRow, listDeletedTasks, moveTask, purgeDeletedTasks,
  restoreTask, setCompleted, setTaskFile, softDeleteTask, transferTask, updateChecklistItem, updateTask,
} from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import { updateUser } from "@/lib/users";
import { insertRawTask, makeProject, makeUser, resetDb } from "../helpers/db";

const uploadRoot = mkdtempSync(path.join(tmpdir(), "wztodo-tasks-"));
process.env.UPLOAD_DIR = uploadRoot;

beforeEach(resetDb);
afterEach(() => rmSync(uploadRoot, { recursive: true, force: true }));

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

/** 소유자 + 멤버 한 명이 있는 프로젝트. */
async function setup() {
  const owner = await makeUser({ name: "소유자" });
  const member = await makeUser({ name: "멤버" });
  const project = await makeProject(owner, [member]);
  return {
    owner, member, ...project,
    ownerAccess: await accessOf(project.projectId, owner),
    memberAccess: await accessOf(project.projectId, member),
  };
}

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

async function positions(stageId: string) {
  const rows = await all<{ id: string; position: number }>(
    "SELECT id, position FROM tasks WHERE stage_id = ? AND deleted_at IS NULL ORDER BY position", stageId,
  );
  return rows;
}

test("member can create with title only", async () => {
  const { memberAccess, member, stageIds, projectId } = await setup();
  const id = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "  제목만  " }));

  const row = await getTaskRow(id);
  expect(row).toMatchObject({
    project_id: projectId, stage_id: stageIds.todo, author_id: member.id, title: "제목만", content: "",
    link_url: null, file_id: null, due_date: null, completed_at: null, position: 0,
    last_editor_id: member.id, deleted_at: null,
  });
  expect(row?.last_edited_at).toBe(row?.created_at);

  const second = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "둘째" }));
  expect((await getTaskRow(second))?.position).toBe(1);
});

test("create validates title, link, due date, stage and attachment size", async () => {
  const { memberAccess, stageIds } = await setup();
  const base = { stageId: stageIds.todo, title: "할 일" };

  expect(await createTask(memberAccess, { ...base, title: "   " })).toMatchObject({ ok: false, status: 400 });
  expect(await createTask(memberAccess, { ...base, title: "가".repeat(201) })).toMatchObject({ ok: false, status: 400 });
  expect((await createTask(memberAccess, { ...base, title: "가".repeat(200) })).ok).toBe(true);
  expect(await createTask(memberAccess, { ...base, linkUrl: "javascript:alert(1)" })).toMatchObject({ ok: false, status: 400 });
  expect(await createTask(memberAccess, { ...base, dueDate: "2026-02-31" })).toMatchObject({ ok: false, status: 400 });
  expect(await createTask(memberAccess, { ...base, dueDate: "내일" })).toMatchObject({ ok: false, status: 400 });
  expect(await createTask(memberAccess, { ...base, stageId: "no-such-stage" })).toMatchObject({ ok: false, status: 404 });
  const tooBig = { name: "큰.bin", type: "application/octet-stream", bytes: Buffer.alloc(50 * 1024 * 1024 + 1) };
  expect(await createTask(memberAccess, { ...base, file: tooBig })).toMatchObject({ ok: false, status: 400 });
  expect(await all("SELECT id FROM tasks")).toHaveLength(1);

  const good = ok(await createTask(memberAccess, { ...base, linkUrl: "https://example.com/a", dueDate: "2026-12-31" }));
  expect(await getTaskRow(good)).toMatchObject({ link_url: "https://example.com/a", due_date: "2026-12-31" });
});

test("a stage of another project is not a valid target", async () => {
  const { memberAccess } = await setup();
  const other = await makeProject(await makeUser());
  expect(await createTask(memberAccess, { stageId: other.stageIds.todo, title: "x" })).toMatchObject({ ok: false, status: 404 });
});

test("creating in the 완료 card leaves the task open (only a check completes it)", async () => {
  const { memberAccess, stageIds } = await setup();
  const id = ok(await createTask(memberAccess, { stageId: stageIds.done, title: "검수 대기" }));
  expect(await getTaskRow(id)).toMatchObject({ stage_id: stageIds.done, completed_at: null, completed_by: null });
});

test("create stores an attached file under the project", async () => {
  const { memberAccess, stageIds, projectId } = await setup();
  const id = ok(await createTask(memberAccess, {
    stageId: stageIds.todo, title: "첨부", file: { name: "../메모.txt", type: "text/plain", bytes: Buffer.from("hello") },
  }));
  const file = await get<{ id: string; project_id: string; original_name: string; stored_name: string; mime_type: string; size_bytes: number }>(
    "SELECT f.* FROM files f JOIN tasks t ON t.file_id = f.id WHERE t.id = ?", id,
  );
  expect(file).toMatchObject({ project_id: projectId, original_name: "메모.txt", mime_type: "text/plain", size_bytes: 5 });
  expect(existsSync(path.join(uploadRoot, file!.stored_name))).toBe(true);
});

test("create with a pasted image (title '이미지') shows the picture as the task's image file", async () => {
  const { memberAccess, stageIds } = await setup();
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const id = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "이미지", file: { name: "image.png", type: "image/png", bytes: png } }));
  const [view] = await listTaskViews(memberAccess, [id]);
  expect(view).toMatchObject({ title: "이미지", file: { name: "image.png", type: "image/png", size: png.length } });
});

test("non-member access is impossible", async () => {
  const { projectId } = await setup();
  const outsider = await makeUser();
  // 접근 판정이 null 이라 라우트(requireProject)는 404 로 막고, 이 모듈의 함수는 호출할 access 자체를 얻을 수 없다.
  expect(await getProjectAccess(projectId, outsider)).toBeNull();
});

test("any member can edit another member's task", async () => {
  const { memberAccess, ownerAccess, owner, member, stageIds } = await setup();
  const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "원래 제목" }));

  const result = ok(await updateTask(memberAccess, id, {
    title: "고친 제목", content: "내용", linkUrl: "https://example.com", dueDate: "2026-11-05", assigneeIds: [owner.id, member.id],
  }));
  expect(result.newlyAssigned.sort()).toEqual([owner.id, member.id].sort());
  const row = await getTaskRow(id);
  expect(row).toMatchObject({
    title: "고친 제목", content: "내용", link_url: "https://example.com/", due_date: "2026-11-05",
    author_id: owner.id, last_editor_id: member.id,
  });
  const assignees = await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", id);
  expect(assignees.map((a) => a.user_id).sort()).toEqual([owner.id, member.id].sort());

  // 담당을 줄이면 새로 지정된 사람은 없다. 마감·링크는 null 로 지운다.
  const shrink = ok(await updateTask(memberAccess, id, { assigneeIds: [member.id], dueDate: null, linkUrl: null }));
  expect(shrink.newlyAssigned).toEqual([]);
  expect(await getTaskRow(id)).toMatchObject({ due_date: null, link_url: null });
  expect(await all("SELECT user_id FROM task_assignees WHERE task_id = ?", id)).toHaveLength(1);
});

test("a no-op patch leaves the task untouched", async () => {
  const { memberAccess, ownerAccess, stageIds } = await setup();
  const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "그대로" }));
  const before = await getTaskRow(id);
  expect(ok(await updateTask(memberAccess, id, { title: "그대로", content: "" }))).toEqual({ changed: false, newlyAssigned: [] });
  expect(await getTaskRow(id)).toEqual(before);
  expect(ok(await updateTask(memberAccess, id, { content: "새 내용" }))).toEqual({ changed: true, newlyAssigned: [] });
});

test("assignees must be project members", async () => {
  const { memberAccess, stageIds, member } = await setup();
  const stranger = await makeUser();

  const create = await createTask(memberAccess, { stageId: stageIds.todo, title: "x", assigneeIds: [stranger.id] });
  expect(create).toEqual({ ok: false, status: 400, error: "프로젝트 멤버만 담당자로 지정할 수 있습니다." });
  expect(await all("SELECT id FROM tasks")).toHaveLength(0);

  const id = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "y", assigneeIds: [member.id] }));
  const update = await updateTask(memberAccess, id, { assigneeIds: [member.id, stranger.id] });
  expect(update).toEqual({ ok: false, status: 400, error: "프로젝트 멤버만 담당자로 지정할 수 있습니다." });
  expect(await all("SELECT user_id FROM task_assignees WHERE task_id = ?", id)).toHaveLength(1);
});

test("a disabled member cannot be newly assigned but may stay on a task they already have", async () => {
  const { owner, ownerAccess, stageIds, member } = await setup();
  const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "y", assigneeIds: [member.id] }));
  await updateUser(member.id, { status: "disabled" });

  const create = await createTask(ownerAccess, { stageId: stageIds.todo, title: "x", assigneeIds: [member.id] });
  expect(create).toEqual({ ok: false, status: 400, error: "프로젝트 멤버만 담당자로 지정할 수 있습니다." });
  // 이미 담당이던 사람은 목록에 남아도 된다(다른 담당자를 더하는 수정이 막히지 않게).
  expect(ok(await updateTask(ownerAccess, id, { assigneeIds: [member.id, owner.id] }))).toEqual({ changed: true, newlyAssigned: [owner.id] });
  // 한 번 빠지면 다시 넣을 수 없다.
  ok(await updateTask(ownerAccess, id, { assigneeIds: [owner.id] }));
  expect(await updateTask(ownerAccess, id, { assigneeIds: [owner.id, member.id] })).toEqual({
    ok: false, status: 400, error: "프로젝트 멤버만 담당자로 지정할 수 있습니다.",
  });
});

test("a task of another project or a deleted task cannot be edited", async () => {
  const { memberAccess, ownerAccess, stageIds } = await setup();
  const otherOwner = await makeUser();
  const other = await makeProject(otherOwner);
  const otherAccess = await accessOf(other.projectId, otherOwner);
  const foreign = ok(await createTask(otherAccess, { stageId: other.stageIds.todo, title: "남의 것" }));
  expect(await updateTask(memberAccess, foreign, { title: "침범" })).toMatchObject({ ok: false, status: 404 });

  const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "지울 것" }));
  ok(await softDeleteTask(ownerAccess, id));
  expect(await updateTask(memberAccess, id, { title: "되살림" })).toMatchObject({ ok: false, status: 404 });
  expect(await setCompleted(memberAccess, id, true)).toMatchObject({ ok: false, status: 404 });
  expect(await moveTask(memberAccess, id, { stageId: stageIds.doing })).toMatchObject({ ok: false, status: 404 });
});

test("moving into or out of the 완료 card never changes completion", async () => {
  const { memberAccess, ownerAccess, member, stageIds } = await setup();
  const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "이동" }));

  expect(ok(await moveTask(memberAccess, id, { stageId: stageIds.done }))).toEqual({ stageChanged: true });
  expect(await getTaskRow(id)).toMatchObject({ stage_id: stageIds.done, completed_at: null, completed_by: null });

  // 검수자가 체크해 완료한 할 일은 다른 카드로 옮겨도 완료 그대로다.
  ok(await setCompleted(memberAccess, id, true));
  expect(ok(await moveTask(memberAccess, id, { stageId: stageIds.doing }))).toEqual({ stageChanged: true });
  const row = await getTaskRow(id);
  expect(row).toMatchObject({ stage_id: stageIds.doing, completed_by: member.id });
  expect(row?.completed_at).not.toBeNull();
});

test("a task checked done elsewhere stays done when it moves between open stages", async () => {
  const { memberAccess, stageIds } = await setup();
  const id = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "체크됨" }));
  ok(await setCompleted(memberAccess, id, true));
  expect(ok(await moveTask(memberAccess, id, { stageId: stageIds.doing }))).toEqual({ stageChanged: true });
  expect((await getTaskRow(id))?.completed_at).not.toBeNull();
});

test("checking done does not move the task", async () => {
  const { memberAccess, member, stageIds } = await setup();
  const id = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "체크" }));

  expect(ok(await setCompleted(memberAccess, id, true))).toEqual({ changed: true });
  let row = await getTaskRow(id);
  expect(row).toMatchObject({ stage_id: stageIds.todo, completed_by: member.id });
  expect(row?.completed_at).not.toBeNull();
  expect(ok(await setCompleted(memberAccess, id, true))).toEqual({ changed: false }); // 이미 완료

  ok(await setCompleted(memberAccess, id, false));
  row = await getTaskRow(id);
  expect(row).toMatchObject({ stage_id: stageIds.todo, completed_at: null, completed_by: null });
});

test("only author, owner or admin can delete", async () => {
  const { memberAccess, ownerAccess, projectId, member, stageIds } = await setup();
  const third = await makeUser();
  const mine = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "내 것" }));
  const owners = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "소유자 것" }));
  await addMember(ownerAccess, third.id);
  const thirdAccess = await accessOf(projectId, third);

  // 다른 멤버는 못 지운다
  expect(await softDeleteTask(memberAccess, owners)).toEqual({
    ok: false, status: 403, error: "작성자·프로젝트 소유자·관리자만 지울 수 있습니다.",
  });
  expect(await softDeleteTask(thirdAccess, mine)).toMatchObject({ ok: false, status: 403 });
  expect((await getTaskRow(owners))?.deleted_at).toBeNull();

  // 작성자 본인·소유자·관리자는 지운다
  expect((await softDeleteTask(memberAccess, mine)).ok).toBe(true);
  expect((await getTaskRow(mine))).toMatchObject({ deleted_by: member.id });
  const byOwner = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "소유자가 지울 것" }));
  expect((await softDeleteTask(ownerAccess, byOwner)).ok).toBe(true);
  const admin = await makeUser({ role: "admin" });
  const adminAccess = await accessOf(projectId, admin);
  expect((await softDeleteTask(adminAccess, owners)).ok).toBe(true);

  // 이미 지워진 것은 없는 것과 같다
  expect(await softDeleteTask(ownerAccess, mine)).toMatchObject({ ok: false, status: 404 });
});

test("deleting closes the gap in the column", async () => {
  const { ownerAccess, stageIds } = await setup();
  const ids = [];
  for (const title of ["a", "b", "c"]) ids.push(ok(await createTask(ownerAccess, { stageId: stageIds.todo, title })));
  ok(await softDeleteTask(ownerAccess, ids[1]));
  expect((await positions(stageIds.todo)).map((r) => [r.id, r.position])).toEqual([[ids[0], 0], [ids[2], 1]]);
});

test("deleted task disappears but admin can restore", async () => {
  const { ownerAccess, memberAccess, projectId, stageIds } = await setup();
  const keep = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "남는 것" }));
  const id = ok(await createTask(ownerAccess, {
    stageId: stageIds.todo, title: "지우는 것", content: "지울 **내용**", linkUrl: "https://example.com/a", dueDate: "2026-11-02",
  }));
  ok(await softDeleteTask(ownerAccess, id));

  expect((await positions(stageIds.todo)).map((r) => r.id)).toEqual([keep]);
  expect(await getTaskRow(id)).toMatchObject({ deleted_by: ownerAccess.user.id });

  // 소유자·일반 멤버는 목록도 복구도 못 한다
  expect(await listDeletedTasks(ownerAccess)).toMatchObject({ ok: false, status: 403 });
  expect(await restoreTask(ownerAccess, id)).toEqual({ ok: false, status: 403, error: "관리자만 복구할 수 있습니다." });
  expect(await restoreTask(memberAccess, id)).toMatchObject({ ok: false, status: 403 });

  const admin = await makeUser({ role: "admin" });
  const adminAccess = await accessOf(projectId, admin);
  const deleted = ok(await listDeletedTasks(adminAccess));
  expect(deleted).toHaveLength(1);
  expect(deleted[0]).toMatchObject({ id, title: "지우는 것", author: { id: ownerAccess.user.id }, deletedBy: { id: ownerAccess.user.id } });
  // 휴지통에서 내용을 볼 수 있게 내용·링크·마감도 싣는다
  expect(deleted[0]).toMatchObject({ content: "지울 **내용**", linkUrl: "https://example.com/a", dueDate: "2026-11-02" });

  expect((await restoreTask(adminAccess, id)).ok).toBe(true);
  expect(await getTaskRow(id)).toMatchObject({ deleted_at: null, deleted_by: null });
  // 복구된 할 일은 단계 맨 아래로 돌아온다
  expect((await positions(stageIds.todo)).map((r) => r.id)).toEqual([keep, id]);
  expect(ok(await listDeletedTasks(adminAccess))).toEqual([]);
  expect(await restoreTask(adminAccess, id)).toMatchObject({ ok: false, status: 404 });
});

test("deleted tasks are listed newest first", async () => {
  const { ownerAccess, projectId, stageIds } = await setup();
  const older = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "먼저" }));
  const newer = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "나중" }));
  ok(await softDeleteTask(ownerAccess, older));
  ok(await softDeleteTask(ownerAccess, newer));
  await run("UPDATE tasks SET deleted_at = ? WHERE id = ?", "2026-01-01T00:00:00.000Z", older);
  await run("UPDATE tasks SET deleted_at = ? WHERE id = ?", "2026-01-02T00:00:00.000Z", newer);
  const adminAccess = await accessOf(projectId, await makeUser({ role: "admin" }));
  expect(ok(await listDeletedTasks(adminAccess)).map((t) => t.id)).toEqual([newer, older]);
});

test("purge removes tasks deleted more than 30 days ago only", async () => {
  const { owner, projectId, stageIds, ownerAccess } = await setup();
  const now = new Date("2026-10-26T12:00:00.000Z");
  const days = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

  const old = await insertRawTask({ projectId, stageId: stageIds.todo, authorId: owner.id, title: "31일", deletedAt: days(31) });
  const recent = await insertRawTask({ projectId, stageId: stageIds.todo, authorId: owner.id, title: "29일", deletedAt: days(29) });
  const live = await insertRawTask({ projectId, stageId: stageIds.todo, authorId: owner.id, title: "살아 있음" });
  // 31일 된 할 일에 딸린 것들(담당·체크리스트·파일)도 함께 사라진다
  await run("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)", old, owner.id);
  await run("INSERT INTO task_checklist_items (id, task_id, text, done, position, created_at) VALUES (?, ?, 'x', 0, 0, ?)", "ck1", old, days(40));
  const withFile = ok(await createTask(ownerAccess, {
    stageId: stageIds.todo, title: "파일", file: { name: "a.txt", type: "text/plain", bytes: Buffer.from("a") },
  }));
  const fileRow = (await get<{ id: string; stored_name: string }>(
    "SELECT f.id, f.stored_name FROM files f JOIN tasks t ON t.file_id = f.id WHERE t.id = ?", withFile,
  ))!;
  await run("UPDATE tasks SET deleted_at = ? WHERE id = ?", days(45), withFile);
  expect(existsSync(path.join(uploadRoot, fileRow.stored_name))).toBe(true);

  expect(await purgeDeletedTasks(now)).toBe(2);

  const left = (await all<{ id: string }>("SELECT id FROM tasks")).map((r) => r.id).sort();
  expect(left).toEqual([recent, live].sort());
  expect(await all("SELECT 1 FROM task_assignees WHERE task_id = ?", old)).toHaveLength(0);
  expect(await all("SELECT 1 FROM task_checklist_items WHERE task_id = ?", old)).toHaveLength(0);
  expect(await get("SELECT id FROM files WHERE id = ?", fileRow.id)).toBeUndefined();
  expect(existsSync(path.join(uploadRoot, fileRow.stored_name))).toBe(false);

  // 두 번째는 지울 것이 없다
  expect(await purgeDeletedTasks(now)).toBe(0);
});

test("transfer drops assignees who are not members of the target", async () => {
  const { owner, member, ownerAccess, stageIds, projectId } = await setup();
  const target = await makeProject(owner); // member 는 대상 프로젝트 멤버가 아니다
  const id = ok(await createTask(ownerAccess, {
    stageId: stageIds.doing, title: "옮길 것", assigneeIds: [owner.id, member.id],
    file: { name: "a.txt", type: "text/plain", bytes: Buffer.from("a") },
  }));
  await run("INSERT INTO task_comments (id, task_id, author_id, content, created_at) VALUES ('c1', ?, ?, '댓글', ?)", id, owner.id, new Date().toISOString());
  const stay = ok(await createTask(ownerAccess, { stageId: stageIds.doing, title: "남는 것" }));
  const second = ok(await createTask(ownerAccess, { stageId: stageIds.doing, title: "뒤에 있는 것" }));

  expect(ok(await transferTask(ownerAccess, id, { projectId: target.projectId, stageId: target.stageIds.todo }))).toEqual({ removedAssignees: [member.id] });

  expect(await getTaskRow(id)).toMatchObject({ project_id: target.projectId, stage_id: target.stageIds.todo, position: 0 });
  expect((await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", id)).map((a) => a.user_id)).toEqual([owner.id]);
  expect(await get("SELECT id FROM task_comments WHERE task_id = ?", id)).toBeTruthy();
  const file = await get<{ project_id: string }>("SELECT f.project_id FROM files f JOIN tasks t ON t.file_id = f.id WHERE t.id = ?", id);
  expect(file?.project_id).toBe(target.projectId);
  // 떠난 단계의 빈틈은 메워진다
  expect((await positions(stageIds.doing)).map((r) => r.id)).toEqual([stay, second]);
  expect(projectId).not.toBe(target.projectId);
});

test("transfer needs access to the target and a stage that belongs to it", async () => {
  const { memberAccess, ownerAccess, member, stageIds } = await setup();
  const elsewhere = await makeProject(await makeUser());
  const id = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "x" }));

  expect(await transferTask(memberAccess, id, { projectId: elsewhere.projectId, stageId: elsewhere.stageIds.todo }))
    .toMatchObject({ ok: false, status: 404 });

  const mine = await makeProject(member);
  expect(await transferTask(memberAccess, id, { projectId: mine.projectId, stageId: elsewhere.stageIds.todo }))
    .toMatchObject({ ok: false, status: 404 });
  expect(await transferTask(memberAccess, id, { projectId: memberAccess.projectId, stageId: stageIds.doing }))
    .toMatchObject({ ok: false, status: 400 });
  expect((await getTaskRow(id))?.project_id).toBe(ownerAccess.projectId);
});

test("transfer keeps completion whichever card it lands in", async () => {
  const { owner, ownerAccess, stageIds } = await setup();
  const target = await makeProject(owner);
  const open = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "완료 카드로" }));
  ok(await transferTask(ownerAccess, open, { projectId: target.projectId, stageId: target.stageIds.done }));
  expect((await getTaskRow(open))?.completed_at).toBeNull();

  const checked = ok(await createTask(ownerAccess, { stageId: stageIds.done, title: "검수 끝" }));
  ok(await setCompleted(ownerAccess, checked, true));
  ok(await transferTask(ownerAccess, checked, { projectId: target.projectId, stageId: target.stageIds.todo }));
  expect((await getTaskRow(checked))?.completed_at).not.toBeNull();
});

test("reorder within a stage keeps positions contiguous", async () => {
  const { memberAccess, stageIds } = await setup();
  const ids: string[] = [];
  for (const title of ["a", "b", "c", "d"]) ids.push(ok(await createTask(memberAccess, { stageId: stageIds.todo, title })));
  const [ia, ib, ic, id] = ids;

  // d 를 b 앞으로
  expect(ok(await moveTask(memberAccess, id, { stageId: stageIds.todo, targetTaskId: ib, placement: "before" })))
    .toEqual({ stageChanged: false });
  expect((await positions(stageIds.todo)).map((r) => r.id)).toEqual([ia, id, ib, ic]);

  // a 를 c 뒤로
  ok(await moveTask(memberAccess, ia, { stageId: stageIds.todo, targetTaskId: ic, placement: "after" }));
  expect((await positions(stageIds.todo)).map((r) => r.id)).toEqual([id, ib, ic, ia]);

  // 대상 없이 같은 단계 → 맨 아래
  ok(await moveTask(memberAccess, id, { stageId: stageIds.todo }));
  const rows = await positions(stageIds.todo);
  expect(rows.map((r) => r.id)).toEqual([ib, ic, ia, id]);
  expect(rows.map((r) => r.position)).toEqual([0, 1, 2, 3]);

  // 다른 단계 가운데로 넣으면 양쪽 단계 모두 0..n-1
  const x = ok(await createTask(memberAccess, { stageId: stageIds.doing, title: "x" }));
  const y = ok(await createTask(memberAccess, { stageId: stageIds.doing, title: "y" }));
  ok(await moveTask(memberAccess, ic, { stageId: stageIds.doing, targetTaskId: y, placement: "before" }));
  expect((await positions(stageIds.doing)).map((r) => [r.id, r.position])).toEqual([[x, 0], [ic, 1], [y, 2]]);
  expect((await positions(stageIds.todo)).map((r) => [r.id, r.position])).toEqual([[ib, 0], [ia, 1], [id, 2]]);
});

test("move rejects a target task that is not in the destination stage", async () => {
  const { memberAccess, stageIds } = await setup();
  const a = ok(await createTask(memberAccess, { stageId: stageIds.todo, title: "a" }));
  const b = ok(await createTask(memberAccess, { stageId: stageIds.doing, title: "b" }));
  expect(await moveTask(memberAccess, a, { stageId: stageIds.todo, targetTaskId: b })).toMatchObject({ ok: false, status: 404 });
  expect(await moveTask(memberAccess, a, { stageId: "nope" })).toMatchObject({ ok: false, status: 404 });
  expect(await moveTask(memberAccess, a, { stageId: stageIds.todo, targetTaskId: a })).toMatchObject({ ok: false, status: 404 });
});

test("checklist add, toggle, edit, reorder and delete keep positions contiguous", async () => {
  const { memberAccess, ownerAccess, member, stageIds } = await setup();
  const task = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "체크리스트" }));
  const one = ok(await addChecklistItem(memberAccess, task, " 첫째 "));
  const two = ok(await addChecklistItem(memberAccess, task, "둘째"));
  const three = ok(await addChecklistItem(memberAccess, task, "셋째"));
  expect(await addChecklistItem(memberAccess, task, "  ")).toMatchObject({ ok: false, status: 400 });
  expect(await addChecklistItem(memberAccess, task, "가".repeat(201))).toMatchObject({ ok: false, status: 400 });

  const items = () => all<{ id: string; text: string; done: number; position: number }>(
    "SELECT id, text, done, position FROM task_checklist_items WHERE task_id = ? ORDER BY position", task,
  );
  expect((await items()).map((i) => [i.id, i.text, i.position])).toEqual([[one, "첫째", 0], [two, "둘째", 1], [three, "셋째", 2]]);
  expect(await getTaskRow(task)).toMatchObject({ last_editor_id: member.id });

  expect(ok(await updateChecklistItem(memberAccess, two, { done: true, text: "둘째 수정" }))).toEqual({ changed: true, contentChanged: true, taskId: task, completion: null });
  expect((await items())[1]).toMatchObject({ text: "둘째 수정", done: 1 });
  expect(ok(await updateChecklistItem(memberAccess, two, { done: true }))).toEqual({ changed: false, contentChanged: false, taskId: task, completion: null });
  ok(await updateChecklistItem(memberAccess, two, { done: false }));
  expect((await items())[1].done).toBe(0);

  // 순서만 바꾸면 바뀐 것이지만 내용(글·완료)은 그대로다 — 알림을 보내지 않는 기준.
  expect(ok(await updateChecklistItem(memberAccess, three, { position: 0 }))).toEqual({ changed: true, contentChanged: false, taskId: task, completion: null });
  expect((await items()).map((i) => [i.id, i.position])).toEqual([[three, 0], [one, 1], [two, 2]]);
  ok(await updateChecklistItem(memberAccess, three, { position: 99 }));
  expect((await items()).map((i) => [i.id, i.position])).toEqual([[one, 0], [two, 1], [three, 2]]);

  expect(ok(await deleteChecklistItem(memberAccess, one))).toEqual({ taskId: task });
  expect((await items()).map((i) => [i.id, i.position])).toEqual([[two, 0], [three, 1]]);
  expect(await deleteChecklistItem(memberAccess, one)).toMatchObject({ ok: false, status: 404 });
  expect(await updateChecklistItem(memberAccess, one, { done: true })).toMatchObject({ ok: false, status: 404 });
});

test("checking the last open checklist item completes the task; unchecking one reopens it", async () => {
  const { memberAccess, ownerAccess, member, stageIds } = await setup();
  const task = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "하위 항목" }));
  const one = ok(await addChecklistItem(ownerAccess, task, "하나"));
  const two = ok(await addChecklistItem(ownerAccess, task, "둘"));
  const completedAt = async () => (await getTaskRow(task))?.completed_at ?? null;

  expect(ok(await updateChecklistItem(memberAccess, one, { done: true })).completion).toBeNull();
  expect(await completedAt()).toBeNull();
  // 마지막 하나를 체크하면 할 일도 완료(체크한 사람이 완료한 사람). 단계는 그대로다.
  expect(ok(await updateChecklistItem(memberAccess, two, { done: true })).completion).toBe("complete");
  expect(await getTaskRow(task)).toMatchObject({ completed_by: member.id, stage_id: stageIds.todo });
  // 하나라도 풀면 다시 미완료.
  expect(ok(await updateChecklistItem(memberAccess, two, { done: false })).completion).toBe("reopen");
  expect(await getTaskRow(task)).toMatchObject({ completed_at: null, completed_by: null });
  // 이름만 고치거나 순서만 바꾸면 완료 상태는 그대로.
  ok(await updateChecklistItem(memberAccess, two, { done: true }));
  expect(ok(await updateChecklistItem(memberAccess, two, { text: "둘 수정", position: 0 })).completion).toBeNull();
  expect(await completedAt()).not.toBeNull();
});

test("a task completed by hand while items are open stays complete until an item is unchecked", async () => {
  const { memberAccess, ownerAccess, stageIds } = await setup();
  const task = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "손으로 완료" }));
  const one = ok(await addChecklistItem(ownerAccess, task, "하나"));
  const two = ok(await addChecklistItem(ownerAccess, task, "둘"));
  ok(await setCompleted(ownerAccess, task, true));
  // 이미 완료된 할 일에서 남은 항목을 체크해도 완료 시각·완료한 사람은 바뀌지 않는다.
  const before = await getTaskRow(task);
  ok(await updateChecklistItem(memberAccess, one, { done: true }));
  expect(ok(await updateChecklistItem(memberAccess, two, { done: true })).completion).toBeNull();
  expect(await getTaskRow(task)).toMatchObject({ completed_at: before?.completed_at, completed_by: before?.completed_by });
});

test("checklist items of another project cannot be touched", async () => {
  const { ownerAccess, stageIds } = await setup();
  const task = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "t" }));
  const item = ok(await addChecklistItem(ownerAccess, task, "항목"));
  const otherOwner = await makeUser();
  const other = await makeProject(otherOwner);
  const otherAccess = await accessOf(other.projectId, otherOwner);
  expect(await updateChecklistItem(otherAccess, item, { done: true })).toMatchObject({ ok: false, status: 404 });
  expect(await deleteChecklistItem(otherAccess, item)).toMatchObject({ ok: false, status: 404 });
  expect(await addChecklistItem(otherAccess, task, "침범")).toMatchObject({ ok: false, status: 404 });
});

const textFile = (name: string, body: string) => ({ name, type: "text/plain", bytes: Buffer.from(body) });

async function fileOf(taskId: string) {
  return get<{ id: string; stored_name: string; original_name: string; project_id: string; size_bytes: number }>(
    "SELECT f.* FROM files f JOIN tasks t ON t.file_id = f.id WHERE t.id = ?", taskId,
  );
}

const storedFiles = () => (existsSync(uploadRoot) ? readdirSync(uploadRoot) : []);

test("any member can replace and remove a task attachment", async () => {
  const { ownerAccess, memberAccess, member, stageIds, projectId } = await setup();
  const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "첨부", file: textFile("옛.txt", "old") }));
  const old = (await fileOf(id))!;
  expect(existsSync(path.join(uploadRoot, old.stored_name))).toBe(true);

  // 작성자가 아닌 멤버가 바꾼다
  expect(ok(await setTaskFile(memberAccess, id, textFile("새.txt", "brand new")))).toEqual({ changed: true });
  const replaced = (await fileOf(id))!;
  expect(replaced).toMatchObject({ project_id: projectId, original_name: "새.txt", size_bytes: 9 });
  expect(replaced.id).not.toBe(old.id);
  expect(existsSync(path.join(uploadRoot, replaced.stored_name))).toBe(true);
  expect(await get("SELECT id FROM files WHERE id = ?", old.id)).toBeUndefined();
  expect(existsSync(path.join(uploadRoot, old.stored_name))).toBe(false);
  expect(await getTaskRow(id)).toMatchObject({ file_id: replaced.id, last_editor_id: member.id });

  // 지운다
  ok(await setTaskFile(memberAccess, id, null));
  expect((await getTaskRow(id))?.file_id).toBeNull();
  expect(await get("SELECT id FROM files WHERE id = ?", replaced.id)).toBeUndefined();
  expect(storedFiles()).toEqual([]);

  // 없는 걸 또 지워도 오류가 아니다(바뀐 것 없음). 첨부가 없던 할 일에 새로 붙일 수도 있다.
  expect(ok(await setTaskFile(memberAccess, id, null))).toEqual({ changed: false });
  ok(await setTaskFile(memberAccess, id, textFile("다시.txt", "again")));
  expect((await fileOf(id))?.original_name).toBe("다시.txt");
  expect(storedFiles()).toHaveLength(1);
});

test("a site admin who is not a member can change an attachment, and revisions are kept", async () => {
  const { ownerAccess, memberAccess, stageIds, projectId } = await setup();
  const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "첨부" }));
  const admin = await makeUser({ role: "admin" });
  const adminAccess = await accessOf(projectId, admin);
  expect(adminAccess.membership).toBeNull();

  // 다른 사람이 5분 넘게 뒤에 고치면 이전 상태가 이력으로 남는다
  const later = new Date(Date.now() + 10 * 60_000);
  ok(await setTaskFile(memberAccess, id, textFile("a.txt", "a"), later));
  ok(await setTaskFile(adminAccess, id, textFile("b.txt", "b"), new Date(later.getTime() + 10 * 60_000)));
  expect((await fileOf(id))?.original_name).toBe("b.txt");
  expect(await all("SELECT id FROM task_revisions WHERE task_id = ?", id)).toHaveLength(2);
  expect(storedFiles()).toHaveLength(1);
});

test("attachment over 50MB is rejected", async () => {
  const { memberAccess, ownerAccess, stageIds } = await setup();
  const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "첨부", file: textFile("a.txt", "a") }));
  const before = (await fileOf(id))!;
  const tooBig = { name: "큰.bin", type: "application/octet-stream", bytes: Buffer.alloc(50 * 1024 * 1024 + 1) };

  expect(await setTaskFile(memberAccess, id, tooBig)).toMatchObject({ ok: false, status: 400 });
  expect((await fileOf(id))?.id).toBe(before.id);
  expect(await all("SELECT id FROM files")).toHaveLength(1);
  expect(storedFiles()).toEqual([before.stored_name]);

  const limit = { name: "딱.bin", type: "application/octet-stream", bytes: Buffer.alloc(50 * 1024 * 1024) };
  expect((await setTaskFile(memberAccess, id, limit)).ok).toBe(true);
});

test("attachment change needs a live task of this project and leaves no stray upload", async () => {
  const { ownerAccess, memberAccess, stageIds } = await setup();
  const trashed = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "지움" }));
  ok(await softDeleteTask(ownerAccess, trashed));
  const live = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "산 것" }));
  const stranger = await makeUser();
  const foreign = await makeProject(stranger);

  expect(await setTaskFile(memberAccess, "no-such-task", textFile("a.txt", "a"))).toMatchObject({ ok: false, status: 404 });
  expect(await setTaskFile(memberAccess, trashed, textFile("a.txt", "a"))).toMatchObject({ ok: false, status: 404 });
  expect(await setTaskFile(await accessOf(foreign.projectId, stranger), live, textFile("a.txt", "a"))).toMatchObject({ ok: false, status: 404 });
  expect(await setTaskFile(memberAccess, trashed, null)).toMatchObject({ ok: false, status: 404 });
  expect(storedFiles()).toEqual([]);
  expect(await all("SELECT id FROM files")).toHaveLength(0);
});
