import { beforeEach, expect, test } from "vitest";
import { all, get, run } from "@/lib/db";
import {
  addComment, deleteComment, deleteMessage, getCommentProjectId, getMessageProjectId, listMessages, postMessage,
} from "@/lib/discussion";
import { getProjectAccess } from "@/lib/permissions";
import { createTask, softDeleteTask } from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import { makeProject, makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

/** 소유자 + 멤버 둘 + (멤버가 아닌) 사이트 관리자가 있는 프로젝트와 할 일 하나. */
async function setup() {
  const owner = await makeUser({ name: "소유자" });
  const writer = await makeUser({ name: "작성자" });
  const other = await makeUser({ name: "다른멤버" });
  const admin = await makeUser({ name: "관리자", role: "admin" });
  const project = await makeProject(owner, [writer, other]);
  const ownerAccess = await accessOf(project.projectId, owner);
  const writerAccess = await accessOf(project.projectId, writer);
  const otherAccess = await accessOf(project.projectId, other);
  const adminAccess = await accessOf(project.projectId, admin);
  const taskId = ok(await createTask(ownerAccess, { stageId: project.stageIds.todo, title: "할 일" }));
  return { owner, writer, other, admin, ...project, taskId, ownerAccess, writerAccess, otherAccess, adminAccess };
}

test("comment needs 1..2000 chars", async () => {
  const { writerAccess, writer, taskId } = await setup();

  expect(await addComment(writerAccess, taskId, "")).toMatchObject({ ok: false, status: 400 });
  expect(await addComment(writerAccess, taskId, "   \n ")).toMatchObject({ ok: false, status: 400 });
  expect(await addComment(writerAccess, taskId, "가".repeat(2001))).toMatchObject({ ok: false, status: 400 });
  expect(await all("SELECT id FROM task_comments")).toHaveLength(0);

  const id = ok(await addComment(writerAccess, taskId, "  첫 댓글  "));
  expect(await get("SELECT * FROM task_comments WHERE id = ?", id)).toMatchObject({ task_id: taskId, author_id: writer.id, content: "첫 댓글" });
  expect((await addComment(writerAccess, taskId, "가".repeat(2000))).ok).toBe(true);
  expect(await all("SELECT id FROM task_comments")).toHaveLength(2);
});

test("comments need a live task of this project; a non-member admin may comment", async () => {
  const { writerAccess, adminAccess, admin, taskId, ownerAccess, stageIds } = await setup();

  expect(await addComment(writerAccess, "no-such-task", "안녕")).toMatchObject({ ok: false, status: 404 });

  const otherOwner = await makeUser();
  const otherProject = await makeProject(otherOwner);
  const otherAccess = await accessOf(otherProject.projectId, otherOwner);
  const foreignTask = ok(await createTask(otherAccess, { stageId: otherProject.stageIds.todo, title: "남의 것" }));
  expect(await addComment(writerAccess, foreignTask, "안녕")).toMatchObject({ ok: false, status: 404 });

  const trashed = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: "지울 것" }));
  ok(await softDeleteTask(ownerAccess, trashed));
  expect(await addComment(writerAccess, trashed, "안녕")).toMatchObject({ ok: false, status: 404 });

  expect(adminAccess.membership).toBeNull();
  const id = ok(await addComment(adminAccess, taskId, "관리자 확인"));
  expect(await get("SELECT author_id FROM task_comments WHERE id = ?", id)).toMatchObject({ author_id: admin.id });
});

test("only comment author, owner or admin can delete a comment", async () => {
  const { writerAccess, otherAccess, ownerAccess, adminAccess, taskId } = await setup();
  const mine = async () => ok(await addComment(writerAccess, taskId, "내 댓글"));
  const exists = async (id: string) => Boolean(await get("SELECT id FROM task_comments WHERE id = ?", id));

  let id = await mine();
  expect(await deleteComment(otherAccess, id)).toMatchObject({ ok: false, status: 403 });
  expect(await exists(id)).toBe(true);
  ok(await deleteComment(writerAccess, id));
  expect(await exists(id)).toBe(false);

  id = await mine();
  ok(await deleteComment(ownerAccess, id));
  expect(await exists(id)).toBe(false);

  id = await mine();
  ok(await deleteComment(adminAccess, id));
  expect(await exists(id)).toBe(false);

  expect(await deleteComment(writerAccess, id)).toMatchObject({ ok: false, status: 404 });
});

test("a comment cannot be deleted through another project or on a trashed task", async () => {
  const { writerAccess, ownerAccess, taskId } = await setup();
  const id = ok(await addComment(writerAccess, taskId, "댓글"));
  expect(await getCommentProjectId(id)).toBe(writerAccess.projectId);
  expect(await getCommentProjectId("no-such")).toBeNull();

  const stranger = await makeUser();
  const foreign = await makeProject(stranger);
  expect(await deleteComment(await accessOf(foreign.projectId, stranger), id)).toMatchObject({ ok: false, status: 404 });

  ok(await softDeleteTask(ownerAccess, taskId));
  expect(await deleteComment(writerAccess, id)).toMatchObject({ ok: false, status: 404 });
});

test("message needs 1..1000 chars and may come from a non-member admin", async () => {
  const { writerAccess, writer, adminAccess, admin, projectId } = await setup();

  expect(await postMessage(writerAccess, "")).toMatchObject({ ok: false, status: 400 });
  expect(await postMessage(writerAccess, "  ")).toMatchObject({ ok: false, status: 400 });
  expect(await postMessage(writerAccess, "가".repeat(1001))).toMatchObject({ ok: false, status: 400 });
  expect(await all("SELECT id FROM project_messages")).toHaveLength(0);

  const id = ok(await postMessage(writerAccess, "  안녕하세요  "));
  expect(await get("SELECT * FROM project_messages WHERE id = ?", id)).toMatchObject({ project_id: projectId, author_id: writer.id, content: "안녕하세요" });
  expect((await postMessage(writerAccess, "가".repeat(1000))).ok).toBe(true);

  const adminId = ok(await postMessage(adminAccess, "관리자 공지"));
  expect(await get("SELECT author_id FROM project_messages WHERE id = ?", adminId)).toMatchObject({ author_id: admin.id });
});

test("message delete rules mirror comments", async () => {
  const { writerAccess, otherAccess, ownerAccess, adminAccess } = await setup();
  const exists = async (id: string) => Boolean(await get("SELECT id FROM project_messages WHERE id = ?", id));

  let id = ok(await postMessage(writerAccess, "내 메시지"));
  expect(await deleteMessage(otherAccess, id)).toMatchObject({ ok: false, status: 403 });
  expect(await exists(id)).toBe(true);
  ok(await deleteMessage(writerAccess, id));
  expect(await exists(id)).toBe(false);

  id = ok(await postMessage(writerAccess, "내 메시지"));
  ok(await deleteMessage(ownerAccess, id));
  expect(await exists(id)).toBe(false);

  id = ok(await postMessage(writerAccess, "내 메시지"));
  ok(await deleteMessage(adminAccess, id));
  expect(await exists(id)).toBe(false);

  expect(await deleteMessage(writerAccess, id)).toMatchObject({ ok: false, status: 404 });
});

test("a message cannot be deleted through another project", async () => {
  const { writerAccess } = await setup();
  const id = ok(await postMessage(writerAccess, "메시지"));
  expect(await getMessageProjectId(id)).toBe(writerAccess.projectId);
  expect(await getMessageProjectId("no-such")).toBeNull();

  const stranger = await makeUser();
  const foreign = await makeProject(stranger);
  expect(await deleteMessage(await accessOf(foreign.projectId, stranger), id)).toMatchObject({ ok: false, status: 404 });
  expect(await get("SELECT id FROM project_messages WHERE id = ?", id)).toBeDefined();
});

test("listMessages returns the latest 200 oldest-first with author names and delete rights", async () => {
  const { writerAccess, otherAccess, writer, projectId } = await setup();
  const base = Date.parse("2026-10-26T01:00:00.000Z");
  for (let i = 0; i < 205; i += 1) {
    ok(await postMessage(i % 2 === 0 ? writerAccess : otherAccess, `메시지 ${i}`, new Date(base + i * 1000)));
  }
  // 다른 프로젝트의 메시지는 섞이지 않는다.
  const stranger = await makeUser();
  const foreign = await makeProject(stranger);
  ok(await postMessage(await accessOf(foreign.projectId, stranger), "남의 프로젝트"));

  const views = await listMessages(writerAccess);
  expect(views).toHaveLength(200);
  expect(views[0].content).toBe("메시지 5");
  expect(views[199].content).toBe("메시지 204");
  expect(views.every((view) => view.content !== "남의 프로젝트")).toBe(true);

  const mineView = views.find((view) => view.content === "메시지 6")!;
  expect(mineView).toMatchObject({ author: { id: writer.id, name: "작성자" }, canDelete: true });
  expect(views.find((view) => view.content === "메시지 7")).toMatchObject({ author: { name: "다른멤버" }, canDelete: false });

  expect(await listMessages(writerAccess, 3)).toHaveLength(3);
  expect(await all("SELECT id FROM project_messages WHERE project_id = ?", projectId)).toHaveLength(205);
});

test("a message from a removed account still lists with a placeholder name", async () => {
  const { writerAccess, projectId } = await setup();
  await run(
    "INSERT INTO project_messages (id, project_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?)",
    "orphan", projectId, "gone-user", "남긴 말", new Date().toISOString(),
  );
  expect((await listMessages(writerAccess))[0]).toMatchObject({ id: "orphan", author: { id: "gone-user", name: "알 수 없음" }, canDelete: false });
});
