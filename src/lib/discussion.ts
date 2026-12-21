import { randomUUID } from "node:crypto";
import { all, get, run, transaction } from "@/lib/db";
import { canDeleteComment, canDeleteMessage } from "@/lib/permissions";
import { recordAction } from "@/lib/project-data";
import type { MessageView, ProjectAccess, TaskResult } from "@/lib/types";

// 토론: 할 일 댓글과 프로젝트 메시지(프로젝트 전체 대화).
// next/headers 를 쓰지 않는다. 호출하는 쪽은 이미 프로젝트에 접근할 수 있는 사람(ProjectAccess)이다 —
// 멤버가 아닌 사이트 관리자도 관리 목적으로 쓸 수 있다. 알림은 notify.ts 가 맡는다.
// 작성자는 author_id 로만 저장하고 이름은 보여 줄 때 users 에서 읽는다.

export const COMMENT_MAX = 2000;
export const MESSAGE_MAX = 1000;
/** 화면에 싣는 메시지 수. */
export const MESSAGE_LIMIT = 200;

const fail = (status: 400 | 403 | 404, error: string): { ok: false; status: 400 | 403 | 404; error: string } => ({ ok: false, status, error });
const done = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
const okVoid = done<void>(undefined);

const TASK_NOT_FOUND = "할 일을 찾을 수 없습니다.";
const COMMENT_NOT_FOUND = "댓글을 찾을 수 없습니다.";
const MESSAGE_NOT_FOUND = "메시지를 찾을 수 없습니다.";
const UNKNOWN_USER = "알 수 없음";

function normalizeText(raw: string, max: number, messages: { empty: string; tooLong: string }): TaskResult<string> {
  const text = raw.trim();
  if (!text) return fail(400, messages.empty);
  if (text.length > max) return fail(400, messages.tooLong);
  return done(text);
}

// 라우트가 권한을 보기 전에 어느 프로젝트에 속하는지 알아내는 데 쓴다 -------------------

/** 댓글이 속한 프로젝트(없으면 null). */
export async function getCommentProjectId(commentId: string): Promise<string | null> {
  const row = await get<{ project_id: string }>(
    "SELECT t.project_id FROM task_comments c JOIN tasks t ON t.id = c.task_id WHERE c.id = ?", commentId,
  );
  return row?.project_id ?? null;
}

/** 메시지가 속한 프로젝트(없으면 null). */
export async function getMessageProjectId(messageId: string): Promise<string | null> {
  const row = await get<{ project_id: string }>("SELECT project_id FROM project_messages WHERE id = ?", messageId);
  return row?.project_id ?? null;
}

// 댓글 ---------------------------------------------------------------------------------

/** 이 프로젝트의, 삭제 표시되지 않은 할 일에만 달 수 있다. */
export async function addComment(access: ProjectAccess, taskId: string, content: string, when: Date = new Date()): Promise<TaskResult<string>> {
  const parsed = normalizeText(content, COMMENT_MAX, { empty: "댓글을 입력해 주세요.", tooLong: "댓글은 2,000자까지 쓸 수 있습니다." });
  if (!parsed.ok) return parsed;
  const id = randomUUID();
  const result = await transaction(async (): Promise<TaskResult<string>> => {
    const task = await get<{ id: string }>(
      "SELECT id FROM tasks WHERE id = ? AND project_id = ? AND deleted_at IS NULL", taskId, access.projectId,
    );
    if (!task) return fail(404, TASK_NOT_FOUND);
    await run(
      "INSERT INTO task_comments (id, task_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?)",
      id, taskId, access.user.id, parsed.value, when.toISOString(),
    );
    return done(id);
  });
  if (result.ok) await recordAction(access.projectId, access.user, "댓글을 달았습니다", "comment", id, { taskId });
  return result;
}

/** 작성자·프로젝트 소유자·관리자만. */
export async function deleteComment(access: ProjectAccess, commentId: string): Promise<TaskResult> {
  const result = await transaction(async (): Promise<TaskResult> => {
    const comment = await get<{ id: string; author_id: string }>(
      `SELECT c.id, c.author_id FROM task_comments c JOIN tasks t ON t.id = c.task_id
        WHERE c.id = ? AND t.project_id = ? AND t.deleted_at IS NULL`,
      commentId, access.projectId,
    );
    if (!comment) return fail(404, COMMENT_NOT_FOUND);
    if (!canDeleteComment(access, comment)) return fail(403, "작성자·프로젝트 소유자·관리자만 지울 수 있습니다.");
    await run("DELETE FROM task_comments WHERE id = ?", commentId);
    return okVoid;
  });
  if (result.ok) await recordAction(access.projectId, access.user, "댓글을 지웠습니다", "comment", commentId);
  return result;
}

// 프로젝트 메시지 ----------------------------------------------------------------------

export async function postMessage(access: ProjectAccess, content: string, when: Date = new Date()): Promise<TaskResult<string>> {
  const parsed = normalizeText(content, MESSAGE_MAX, { empty: "메시지를 입력해 주세요.", tooLong: "메시지는 1,000자까지 쓸 수 있습니다." });
  if (!parsed.ok) return parsed;
  const id = randomUUID();
  await run(
    "INSERT INTO project_messages (id, project_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?)",
    id, access.projectId, access.user.id, parsed.value, when.toISOString(),
  );
  await recordAction(access.projectId, access.user, "프로젝트 대화에 메시지를 남겼습니다", "message", id);
  return done(id);
}

/** 댓글과 같은 규칙: 작성자·프로젝트 소유자·관리자만. */
export async function deleteMessage(access: ProjectAccess, messageId: string): Promise<TaskResult> {
  const message = await get<{ id: string; author_id: string }>(
    "SELECT id, author_id FROM project_messages WHERE id = ? AND project_id = ?", messageId, access.projectId,
  );
  if (!message) return fail(404, MESSAGE_NOT_FOUND);
  if (!canDeleteMessage(access, message)) return fail(403, "작성자·프로젝트 소유자·관리자만 지울 수 있습니다.");
  await run("DELETE FROM project_messages WHERE id = ?", messageId);
  await recordAction(access.projectId, access.user, "프로젝트 대화의 메시지를 지웠습니다", "message", messageId);
  return okVoid;
}

/** 가장 최근 limit 개를 오래된 것부터. 화면용 payload(project-data)가 쓴다. */
export async function listMessages(access: ProjectAccess, limit: number = MESSAGE_LIMIT): Promise<MessageView[]> {
  const rows = await all<{ id: string; author_id: string; author_name: string | null; content: string; created_at: string }>(
    `SELECT m.id, m.author_id, u.name AS author_name, m.content, m.created_at
       FROM project_messages m LEFT JOIN users u ON u.id = m.author_id
      WHERE m.project_id = ?
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ?`,
    access.projectId, limit,
  );
  return rows.reverse().map((row) => ({
    id: row.id,
    author: { id: row.author_id, name: row.author_name ?? UNKNOWN_USER },
    content: row.content,
    createdAt: row.created_at,
    canDelete: canDeleteMessage(access, row),
  }));
}
