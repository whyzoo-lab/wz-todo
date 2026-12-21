import { randomUUID } from "node:crypto";
import path from "node:path";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments";
import { all, get, run, transaction } from "@/lib/db";
import { safeHttpUrl } from "@/lib/http";
import { transferTaskLabels } from "@/lib/labels";
import { assignableAmong, canDeleteTask, getProjectAccess } from "@/lib/permissions";
import { recordAction } from "@/lib/project-data";
import { lockProject } from "@/lib/stages";
import { removeUpload, safeMimeType, storedNameFor, writeUpload } from "@/lib/storage";
import { recordRevisionIfNeeded } from "@/lib/task-revisions";
import type { DeletedTaskView, ProjectAccess, TaskResult } from "@/lib/types";
import { ATTACHMENT_TOO_LARGE, PROJECT_STORAGE_FULL, PROJECT_STORAGE_LIMIT_BYTES } from "@/lib/upload-limits";

// 할 일 도메인: 등록·수정·담당·마감·체크리스트·이동·완료·삭제·복구·프로젝트 간 이동.
// next/headers 를 쓰지 않는다. 호출하는 쪽은 이미 프로젝트에 접근할 수 있는 사람(ProjectAccess)이다 —
// 그래서 멤버 누구나 하는 일(등록·수정·이동·완료·체크리스트)은 따로 권한을 보지 않는다.
// 변경이 커밋된 뒤에는 recordAction 으로 활동 기록을 남기고 화면에 알린다(기록이 실패해도 요청은 실패하지 않는다).
// position 은 한 단계 안의 순서(0..n-1, 삭제 표시된 것은 세지 않는다).

/** 첨부 한도는 화면과 함께 쓰려고 attachments.ts 에, 그 문구는 upload-limits.ts 에 둔다. */
export { MAX_ATTACHMENT_BYTES };
/** 삭제 표시된 할 일을 실제로 지우기까지의 날수. */
export const PURGE_AFTER_DAYS = 30;

const TITLE_MAX = 200;
const CONTENT_MAX = 5000;
const LINK_MAX = 1000;
const CHECKLIST_TEXT_MAX = 200;
const DAY_MS = 86_400_000;

export type TaskRow = {
  id: string; project_id: string; stage_id: string; author_id: string;
  title: string; content: string; link_url: string | null; file_id: string | null; due_date: string | null;
  completed_at: string | null; completed_by: string | null; position: number;
  last_editor_id: string | null; last_edited_at: string | null; deleted_at: string | null; deleted_by: string | null;
  created_at: string; updated_at: string;
};

const now = () => new Date().toISOString();
const fail = (status: 400 | 403 | 404 | 409, error: string): { ok: false; status: 400 | 403 | 404 | 409; error: string } => ({ ok: false, status, error });
const done = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
const okVoid = done<void>(undefined);

const TASK_NOT_FOUND = "할 일을 찾을 수 없습니다.";
const STAGE_NOT_FOUND = "단계를 찾을 수 없습니다.";
const PROJECT_NOT_FOUND = "프로젝트를 찾을 수 없습니다.";
const ITEM_NOT_FOUND = "체크리스트 항목을 찾을 수 없습니다.";
const ASSIGNEE_ERROR = "프로젝트 멤버만 담당자로 지정할 수 있습니다.";
const DELETE_DENIED = "작성자·프로젝트 소유자·관리자만 지울 수 있습니다.";

/** 삭제 표시 포함. 라우트가 권한을 보기 전에 어느 프로젝트의 할 일인지 알아내는 데도 쓴다. */
export async function getTaskRow(taskId: string): Promise<TaskRow | undefined> {
  return get<TaskRow>("SELECT * FROM tasks WHERE id = ?", taskId);
}

/** 체크리스트 항목이 속한 프로젝트(항목이 없으면 null). 라우트가 권한을 보기 전에 쓴다. */
export async function getChecklistItemProjectId(itemId: string): Promise<string | null> {
  const row = await get<{ project_id: string }>(
    "SELECT t.project_id FROM task_checklist_items i JOIN tasks t ON t.id = i.task_id WHERE i.id = ?", itemId,
  );
  return row?.project_id ?? null;
}

/** 이 프로젝트의, 삭제 표시되지 않은 할 일. */
async function loadLiveTask(access: ProjectAccess, taskId: string) {
  return get<TaskRow>(
    "SELECT * FROM tasks WHERE id = ? AND project_id = ? AND deleted_at IS NULL", taskId, access.projectId,
  );
}

async function findStage(projectId: string, stageId: string) {
  return get<{ id: string }>("SELECT id FROM stages WHERE id = ? AND project_id = ?", stageId, projectId);
}

type UploadedFile = { name: string; type: string; bytes: Buffer };

/** 올린 파일의 files 행. 저장 이름(storedName)의 실제 파일은 이미 써 둔 뒤다. */
async function insertFileRow(projectId: string, fileId: string, storedName: string, file: UploadedFile, at: string) {
  await run(
    `INSERT INTO files (id, project_id, original_name, stored_name, mime_type, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    fileId, projectId, path.basename(file.name).slice(0, 255) || "file", storedName, safeMimeType(file.type), file.bytes.length, at,
  );
}

/**
 * addBytes 를 더 올리면 프로젝트의 첨부 합계가 상한(PROJECT_STORAGE_LIMIT_BYTES)을 넘는지. 휴지통에 있는 할 일의 첨부도 디스크에 있으므로 센다.
 * replacingTaskId 를 주면 그 할 일의 지금 첨부는 바꾸면서 지워지므로 빼고 센다.
 * 라우트가 파일을 쓰기 전에 본다. 잠그지 않으므로 동시에 올린 몇 개만큼은 넘을 수 있다(회원별 업로드 횟수 제한이 그 수를 묶는다).
 * 프로젝트 간 이동(transferTask)도 받는 프로젝트를 잠근 채 이것으로 본다 — 디스크는 늘지 않지만 받는 쪽 합계가 상한을 넘지 않게.
 */
export async function projectStorageFull(projectId: string, addBytes: number, replacingTaskId: string | null = null): Promise<boolean> {
  const row = await get<{ n: number | string }>(
    `SELECT COALESCE(SUM(size_bytes), 0) AS n FROM files
      WHERE project_id = ? AND id NOT IN (SELECT file_id FROM tasks WHERE id = ? AND file_id IS NOT NULL)`,
    projectId, replacingTaskId ?? "",
  );
  return Number(row?.n ?? 0) + addBytes > PROJECT_STORAGE_LIMIT_BYTES;
}

async function bottomPosition(stageId: string): Promise<number> {
  const row = await get<{ m: number | null }>(
    "SELECT MAX(position) AS m FROM tasks WHERE stage_id = ? AND deleted_at IS NULL", stageId,
  );
  return row?.m === null || row?.m === undefined ? 0 : row.m + 1;
}

/** 단계 안의 position 을 0..n-1 로 다시 매긴다(이미 맞으면 건드리지 않는다). */
async function compactStage(stageId: string) {
  const rows = await all<{ id: string; position: number }>(
    "SELECT id, position FROM tasks WHERE stage_id = ? AND deleted_at IS NULL ORDER BY position, created_at, id", stageId,
  );
  for (const [index, row] of rows.entries()) {
    if (row.position !== index) await run("UPDATE tasks SET position = ? WHERE id = ?", index, row.id);
  }
}

// 입력 검사 ---------------------------------------------------------------------------

type Fields = { title?: string; content?: string; link_url?: string | null; due_date?: string | null };

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function normalizeFields(input: {
  title?: string; content?: string; linkUrl?: string | null; dueDate?: string | null;
}): TaskResult<Fields> {
  const fields: Fields = {};
  if (input.title !== undefined) {
    const title = input.title.trim();
    if (!title) return fail(400, "제목을 입력해 주세요.");
    if (title.length > TITLE_MAX) return fail(400, `제목은 ${TITLE_MAX}자까지 쓸 수 있습니다.`);
    fields.title = title;
  }
  if (input.content !== undefined) {
    const content = input.content.trim();
    if (content.length > CONTENT_MAX) return fail(400, `내용은 ${CONTENT_MAX}자까지 쓸 수 있습니다.`);
    fields.content = content;
  }
  if (input.linkUrl !== undefined) {
    const raw = input.linkUrl?.trim() ?? "";
    if (raw.length > LINK_MAX) return fail(400, "링크가 너무 깁니다.");
    const link = raw ? safeHttpUrl(raw) : null;
    if (raw && !link) return fail(400, "링크는 http 또는 https 주소만 사용할 수 있습니다.");
    fields.link_url = link;
  }
  if (input.dueDate !== undefined) {
    if (input.dueDate !== null && !isCalendarDate(input.dueDate)) return fail(400, "마감일은 YYYY-MM-DD 형식의 날짜여야 합니다.");
    fields.due_date = input.dueDate;
  }
  return done(fields);
}

/**
 * 담당자 id 를 중복 없이 돌려준다. 담당자로 둘 수 없는 사람(멤버가 아니거나 승인된 회원이 아닌 사람)이 있으면 null.
 * taskId 를 주면 그 할 일에 이미 담당인 사람은 비활성이어도 남겨 둘 수 있다(assignableAmong).
 */
async function checkAssignees(projectId: string, ids: string[], taskId: string | null = null): Promise<string[] | null> {
  const unique = [...new Set(ids)];
  const allowed = await assignableAmong(projectId, unique, taskId);
  return allowed.length === unique.length ? unique : null;
}

// 등록 ---------------------------------------------------------------------------------

export async function createTask(
  access: ProjectAccess,
  input: {
    stageId: string; title: string; content?: string; linkUrl?: string | null; dueDate?: string | null;
    assigneeIds?: string[]; file?: UploadedFile;
  },
): Promise<TaskResult<string>> {
  const parsed = normalizeFields({ title: input.title, content: input.content, linkUrl: input.linkUrl, dueDate: input.dueDate });
  if (!parsed.ok) return parsed;
  const fields = parsed.value;
  if (input.file && input.file.bytes.length > MAX_ATTACHMENT_BYTES) return fail(400, ATTACHMENT_TOO_LARGE);
  const stage = await findStage(access.projectId, input.stageId);
  if (!stage) return fail(404, STAGE_NOT_FOUND);
  const assignees = await checkAssignees(access.projectId, input.assigneeIds ?? []);
  if (!assignees) return fail(400, ASSIGNEE_ERROR);

  const id = randomUUID();
  const at = now();
  const fileId = input.file ? randomUUID() : null;
  const storedName = input.file && fileId ? storedNameFor(fileId, input.file.name) : null;
  // 파일을 먼저 쓰고 행을 넣는다. 행 넣기가 실패하면 올린 파일을 지워 고아를 남기지 않는다.
  if (input.file && storedName) await writeUpload(storedName, input.file.bytes, safeMimeType(input.file.type));
  try {
    await transaction(async () => {
      await lockProject(access.projectId);
      if (input.file && fileId && storedName) await insertFileRow(access.projectId, fileId, storedName, input.file, at);
      await run(
        `INSERT INTO tasks (id, project_id, stage_id, author_id, title, content, link_url, file_id, due_date,
                            completed_at, completed_by, position, last_editor_id, last_edited_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, access.projectId, stage.id, access.user.id, fields.title!, fields.content ?? "", fields.link_url ?? null, fileId,
        fields.due_date ?? null, null, null,
        await bottomPosition(stage.id), access.user.id, at, at, at,
      );
      for (const userId of assignees) await run("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)", id, userId);
    });
  } catch (error) {
    if (storedName) await removeUpload(storedName);
    throw error;
  }
  await recordAction(access.projectId, access.user, "할 일을 추가했습니다", "task", id, { title: fields.title });
  return done(id);
}

// 수정 ---------------------------------------------------------------------------------

/**
 * 멤버 누구나 고친다. 바뀐 것이 없으면 아무것도 쓰지 않는다(이력도 남기지 않는다). changed 는 무엇이든 바뀌었는지,
 * newlyAssigned 는 이번에 새로 담당이 된 사람(둘 다 알림용). when 은 테스트에서 시각을 정하는 데 쓴다.
 */
export async function updateTask(
  access: ProjectAccess,
  taskId: string,
  patch: { title?: string; content?: string; linkUrl?: string | null; dueDate?: string | null; assigneeIds?: string[] },
  when: Date = new Date(),
): Promise<TaskResult<{ changed: boolean; newlyAssigned: string[] }>> {
  const parsed = normalizeFields(patch);
  if (!parsed.ok) return parsed;
  const assignees = patch.assigneeIds === undefined ? undefined : await checkAssignees(access.projectId, patch.assigneeIds, taskId);
  if (assignees === null) return fail(400, ASSIGNEE_ERROR);

  const result = await transaction(async (): Promise<TaskResult<{ changed: boolean; newlyAssigned: string[] }>> => {
    // 같은 할 일을 동시에 고치는 요청을 줄 세운다 — 담당 목록(before)을 잠근 뒤에 읽어야 같은 사람을 두 번 넣지 않는다.
    await lockProject(access.projectId);
    const task = await loadLiveTask(access, taskId);
    if (!task) return fail(404, TASK_NOT_FOUND);

    const changed = (Object.entries(parsed.value) as [keyof Fields, string | null][]).filter(([key, value]) => task[key] !== value);
    const before = (await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", taskId)).map((row) => row.user_id);
    const newlyAssigned = assignees ? assignees.filter((userId) => !before.includes(userId)) : [];
    const removed = assignees ? before.filter((userId) => !assignees.includes(userId)) : [];
    if (changed.length === 0 && newlyAssigned.length === 0 && removed.length === 0) return done({ changed: false, newlyAssigned: [] });

    const at = when.toISOString();
    await recordRevisionIfNeeded(taskId, access.user.id, when); // 쓰기 전에: 고치기 직전 상태를 이력으로
    if (changed.length > 0) {
      await run(
        `UPDATE tasks SET ${changed.map(([key]) => `${key} = ?`).join(", ")}, last_editor_id = ?, last_edited_at = ?, updated_at = ? WHERE id = ?`,
        ...changed.map(([, value]) => value), access.user.id, at, at, taskId,
      );
    } else {
      await touchEdit(access, taskId, at);
    }
    for (const userId of removed) await run("DELETE FROM task_assignees WHERE task_id = ? AND user_id = ?", taskId, userId);
    for (const userId of newlyAssigned) await run("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)", taskId, userId);
    return done({ changed: true, newlyAssigned });
  });
  if (result.ok && result.value.changed) await recordAction(access.projectId, access.user, "할 일을 수정했습니다", "task", taskId);
  return result;
}

/**
 * 멤버 누구나 첨부 파일을 바꾸거나(file) 지운다(null). 이전 파일은 행과 실제 파일 모두 커밋 뒤에 지운다.
 * 첨부 자체는 이력에 담지 않지만, 다른 수정처럼 직전 상태를 이력으로 남기고 마지막 수정자를 갱신한다.
 * 첨부가 없는데 지우려는 경우처럼 바뀌는 게 없으면 아무것도 쓰지 않는다(changed: false).
 */
export async function setTaskFile(
  access: ProjectAccess,
  taskId: string,
  file: UploadedFile | null,
  when: Date = new Date(),
): Promise<TaskResult<{ changed: boolean }>> {
  if (file && file.bytes.length > MAX_ATTACHMENT_BYTES) return fail(400, ATTACHMENT_TOO_LARGE);
  // 없는 할 일에는 파일을 올리지 않는다. 트랜잭션 안에서 한 번 더 본다(그 사이 지워졌을 수 있다).
  if (!(await loadLiveTask(access, taskId))) return fail(404, TASK_NOT_FOUND);

  const fileId = file ? randomUUID() : null;
  const storedName = file && fileId ? storedNameFor(fileId, file.name) : null;
  // 새 파일을 먼저 쓰고 행을 바꾼다. 바꾸지 못하면 올린 파일을 지워 고아를 남기지 않는다.
  if (file && storedName) await writeUpload(storedName, file.bytes, safeMimeType(file.type));

  // 성공하면 바뀌었는지와 지워야 할 이전 파일의 저장 이름(없으면 null)을 담는다.
  let result: TaskResult<{ changed: boolean; oldStoredName: string | null }>;
  try {
    result = await transaction(async (): Promise<TaskResult<{ changed: boolean; oldStoredName: string | null }>> => {
      await lockProject(access.projectId); // 다른 수정과 같은 순서(프로젝트 → 할 일 행)로 잠근다
      const task = await loadLiveTask(access, taskId);
      if (!task) return fail(404, TASK_NOT_FOUND);
      if (!file && !task.file_id) return done({ changed: false, oldStoredName: null });
      const at = when.toISOString();
      await recordRevisionIfNeeded(taskId, access.user.id, when);
      if (file && fileId && storedName) await insertFileRow(access.projectId, fileId, storedName, file, at);
      const old = task.file_id
        ? await get<{ stored_name: string }>("SELECT stored_name FROM files WHERE id = ?", task.file_id)
        : undefined;
      await run("UPDATE tasks SET file_id = ? WHERE id = ?", fileId, taskId);
      if (task.file_id) await run("DELETE FROM files WHERE id = ?", task.file_id);
      await touchEdit(access, taskId, at);
      return done({ changed: true, oldStoredName: old?.stored_name ?? null });
    });
  } catch (error) {
    if (storedName) await removeUpload(storedName);
    throw error;
  }
  if (!result.ok) {
    if (storedName) await removeUpload(storedName);
    return result;
  }
  // 행이 바뀐 뒤에 이전 파일을 지운다 — 반대 순서로 하다 실패하면 파일 없는 첨부가 남는다.
  if (result.value.oldStoredName) await removeUpload(result.value.oldStoredName);
  if (result.value.changed) {
    await recordAction(access.projectId, access.user, file ? "첨부 파일을 바꿨습니다" : "첨부 파일을 지웠습니다", "task", taskId);
  }
  return done({ changed: result.value.changed });
}

/** 완료 체크만 바꾼다 — 단계는 움직이지 않는다. 이미 그 상태이면 그대로 둔다(changed: false). */
export async function setCompleted(access: ProjectAccess, taskId: string, isDone: boolean): Promise<TaskResult<{ changed: boolean }>> {
  const result = await transaction(async (): Promise<TaskResult<{ changed: boolean }>> => {
    await lockProject(access.projectId); // 동시에 체크해도 한 번만 바뀐다(활동 기록·알림도 한 번)
    const task = await loadLiveTask(access, taskId);
    if (!task) return fail(404, TASK_NOT_FOUND);
    if (Boolean(task.completed_at) === isDone) return done({ changed: false });
    const at = now();
    await run(
      "UPDATE tasks SET completed_at = ?, completed_by = ?, updated_at = ? WHERE id = ?",
      isDone ? at : null, isDone ? access.user.id : null, at, taskId,
    );
    return done({ changed: true });
  });
  if (result.ok && result.value.changed) {
    await recordAction(access.projectId, access.user, isDone ? "할 일을 완료했습니다" : "완료를 취소했습니다", "task", taskId);
  }
  return result;
}

// 이동 ---------------------------------------------------------------------------------

export type MoveOutcome = { stageChanged: boolean };

/**
 * 할 일을 stageId 단계의 targetTaskId 앞/뒤로 옮긴다(대상이 없으면 맨 아래). 양쪽 단계를 0..n-1 로 다시 매긴다.
 * 완료 상태는 건드리지 않는다 — "완료" 카드에 넣어도 체크(setCompleted)해야 완료다(이름은 얼마든지 바뀌고, 최종 확인은 사람이 한다).
 */
export async function moveTask(
  access: ProjectAccess,
  taskId: string,
  to: { stageId: string; targetTaskId?: string; placement?: "before" | "after" },
): Promise<TaskResult<MoveOutcome>> {
  let wrote = false; // 제자리에 놓은 것처럼 바뀐 게 없으면 활동 기록을 남기지 않는다
  const result = await transaction(async (): Promise<TaskResult<MoveOutcome>> => {
    await lockProject(access.projectId);
    const task = await loadLiveTask(access, taskId);
    if (!task) return fail(404, TASK_NOT_FOUND);
    const dest = await findStage(access.projectId, to.stageId);
    if (!dest) return fail(404, STAGE_NOT_FOUND);

    const others = await all<{ id: string; position: number }>(
      "SELECT id, position FROM tasks WHERE stage_id = ? AND deleted_at IS NULL AND id <> ? ORDER BY position, created_at, id", dest.id, taskId,
    );
    const currentPosition = new Map(others.map((row) => [row.id, row.position]));
    const order = others.map((row) => row.id);
    let insertAt = order.length;
    if (to.targetTaskId) {
      const targetIndex = order.indexOf(to.targetTaskId);
      if (targetIndex < 0) return fail(404, "이동할 위치의 할 일을 찾을 수 없습니다.");
      insertAt = targetIndex + (to.placement === "after" ? 1 : 0);
    }
    order.splice(insertAt, 0, taskId);

    const stageChanged = task.stage_id !== dest.id;
    for (const [position, id] of order.entries()) {
      if (id !== taskId && currentPosition.get(id) !== position) {
        await run("UPDATE tasks SET position = ? WHERE id = ?", position, id);
        wrote = true;
      }
    }
    const newPosition = order.indexOf(taskId);
    if (stageChanged || task.position !== newPosition) {
      await run("UPDATE tasks SET stage_id = ?, position = ?, updated_at = ? WHERE id = ?", dest.id, newPosition, now(), taskId);
      wrote = true;
    }
    if (stageChanged) await compactStage(task.stage_id);
    return done({ stageChanged });
  });
  if (result.ok && wrote) {
    await recordAction(
      access.projectId, access.user,
      result.value.stageChanged ? "할 일을 다른 단계로 옮겼습니다" : "할 일의 순서를 바꿨습니다", "task", taskId,
    );
  }
  return result;
}

// 체크리스트 ---------------------------------------------------------------------------
// 체크리스트도 이력 대상이라, 세 함수 모두 바뀌는 게 있을 때 쓰기 전에 recordRevisionIfNeeded 를 부른다. when 은 테스트에서 시각을 정하는 데 쓴다.
// 세 함수 모두 먼저 프로젝트를 잠근다 — 항목 체크와 할 일 완료 동기화가 동시에 들어와도 차례로 돈다.

function normalizeItemText(text: string): TaskResult<string> {
  const trimmed = text.trim();
  if (!trimmed) return fail(400, "항목 내용을 입력해 주세요.");
  if (trimmed.length > CHECKLIST_TEXT_MAX) return fail(400, `항목은 ${CHECKLIST_TEXT_MAX}자까지 쓸 수 있습니다.`);
  return done(trimmed);
}

/** 마지막 수정자·시각 갱신(담당·첨부·체크리스트처럼 tasks 의 칸을 직접 고치지 않는 수정에도 쓴다). */
async function touchEdit(access: ProjectAccess, taskId: string, at: string) {
  await run("UPDATE tasks SET last_editor_id = ?, last_edited_at = ?, updated_at = ? WHERE id = ?", access.user.id, at, at, taskId);
}

async function itemIds(taskId: string): Promise<string[]> {
  const rows = await all<{ id: string }>("SELECT id FROM task_checklist_items WHERE task_id = ? ORDER BY position, created_at, id", taskId);
  return rows.map((row) => row.id);
}

async function renumberItems(ids: string[]) {
  for (const [position, id] of ids.entries()) await run("UPDATE task_checklist_items SET position = ? WHERE id = ?", position, id);
}

export async function addChecklistItem(access: ProjectAccess, taskId: string, text: string, when: Date = new Date()): Promise<TaskResult<string>> {
  const parsed = normalizeItemText(text);
  if (!parsed.ok) return parsed;
  const id = randomUUID();
  const result = await transaction(async (): Promise<TaskResult<string>> => {
    await lockProject(access.projectId);
    const task = await loadLiveTask(access, taskId);
    if (!task) return fail(404, TASK_NOT_FOUND);
    const at = when.toISOString();
    await recordRevisionIfNeeded(taskId, access.user.id, when);
    const last = await get<{ m: number | null }>("SELECT MAX(position) AS m FROM task_checklist_items WHERE task_id = ?", taskId);
    await run(
      "INSERT INTO task_checklist_items (id, task_id, text, done, position, created_at) VALUES (?, ?, ?, 0, ?, ?)",
      id, taskId, parsed.value, last?.m === null || last?.m === undefined ? 0 : last.m + 1, at,
    );
    await touchEdit(access, taskId, at);
    return done(id);
  });
  if (result.ok) await recordAction(access.projectId, access.user, "체크리스트 항목을 추가했습니다", "checklist", result.value, { taskId });
  return result;
}

type ItemRow = { id: string; task_id: string; text: string; done: number };

async function loadLiveItem(access: ProjectAccess, itemId: string) {
  return get<ItemRow>(
    `SELECT i.id, i.task_id, i.text, i.done FROM task_checklist_items i JOIN tasks t ON t.id = i.task_id
      WHERE i.id = ? AND t.project_id = ? AND t.deleted_at IS NULL`,
    itemId, access.projectId,
  );
}

export type ChecklistUpdate = { changed: boolean; contentChanged: boolean; taskId: string; completion: "complete" | "reopen" | null };

/**
 * position 은 그 항목을 놓을 자리(0부터, 범위를 넘으면 맨 끝). 바뀐 게 없으면 아무것도 쓰지 않는다(changed: false).
 * contentChanged 는 글·완료가 바뀌었는지(순서만 바뀌면 false — 알리지 않는다). taskId 는 알림용.
 * 항목 체크가 할 일 완료를 따라 바꾼다(사용자 요청 2026-10-29): 마지막 남은 항목을 체크하면 할 일도 완료(체크한 사람이 완료한 사람),
 * 완료된 할 일의 항목을 하나라도 풀면 다시 미완료. completion 이 그 결과다. 단계는 움직이지 않는다.
 */
export async function updateChecklistItem(
  access: ProjectAccess,
  itemId: string,
  patch: { text?: string; done?: boolean; position?: number },
  when: Date = new Date(),
): Promise<TaskResult<ChecklistUpdate>> {
  let text: string | undefined;
  if (patch.text !== undefined) {
    const parsed = normalizeItemText(patch.text);
    if (!parsed.ok) return parsed;
    text = parsed.value;
  }
  const result = await transaction(async (): Promise<TaskResult<ChecklistUpdate>> => {
    await lockProject(access.projectId);
    const item = await loadLiveItem(access, itemId);
    if (!item) return fail(404, ITEM_NOT_FOUND);
    const order = await itemIds(item.task_id);
    const without = order.filter((id) => id !== itemId);
    const target = patch.position === undefined ? order.indexOf(itemId) : Math.min(Math.max(Math.trunc(patch.position), 0), without.length);
    const textChanged = text !== undefined && text !== item.text;
    const doneChanged = patch.done !== undefined && patch.done !== Boolean(item.done);
    const moved = target !== order.indexOf(itemId);
    if (!textChanged && !doneChanged && !moved) return done({ changed: false, contentChanged: false, taskId: item.task_id, completion: null });

    const at = when.toISOString();
    await recordRevisionIfNeeded(item.task_id, access.user.id, when);
    if (textChanged) await run("UPDATE task_checklist_items SET text = ? WHERE id = ?", text!, itemId);
    if (doneChanged) await run("UPDATE task_checklist_items SET done = ? WHERE id = ?", patch.done ? 1 : 0, itemId);
    if (moved) {
      without.splice(target, 0, itemId);
      await renumberItems(without);
    }
    const completion = doneChanged ? await syncCompletionWithChecklist(access, item.task_id, patch.done === true, at) : null;
    await touchEdit(access, item.task_id, at);
    return done({ changed: true, contentChanged: textChanged || doneChanged, taskId: item.task_id, completion });
  });
  if (result.ok && result.value.changed) {
    const { taskId, completion } = result.value;
    await recordAction(access.projectId, access.user, "체크리스트 항목을 고쳤습니다", "checklist", itemId, { taskId });
    if (completion) await recordAction(access.projectId, access.user, completion === "complete" ? "할 일을 완료했습니다" : "완료를 취소했습니다", "task", taskId);
  }
  return result;
}

/** 항목 하나의 체크가 바뀐 뒤(같은 트랜잭션), 모두 체크됐으면 할 일을 완료하고 하나라도 풀렸으면 완료를 푼다. */
async function syncCompletionWithChecklist(
  access: ProjectAccess, taskId: string, checked: boolean, at: string,
): Promise<"complete" | "reopen" | null> {
  const task = await get<{ completed_at: string | null }>("SELECT completed_at FROM tasks WHERE id = ?", taskId);
  if (!task) return null;
  if (checked) {
    if (task.completed_at) return null;
    const open = await get<{ n: number | string }>("SELECT COUNT(*) AS n FROM task_checklist_items WHERE task_id = ? AND done = 0", taskId);
    if (Number(open?.n) > 0) return null;
    await run("UPDATE tasks SET completed_at = ?, completed_by = ? WHERE id = ?", at, access.user.id, taskId);
    return "complete";
  }
  if (!task.completed_at) return null;
  await run("UPDATE tasks SET completed_at = NULL, completed_by = NULL WHERE id = ?", taskId);
  return "reopen";
}

/** taskId 는 알림용. */
export async function deleteChecklistItem(access: ProjectAccess, itemId: string, when: Date = new Date()): Promise<TaskResult<{ taskId: string }>> {
  const result = await transaction(async (): Promise<TaskResult<{ taskId: string }>> => {
    await lockProject(access.projectId);
    const item = await loadLiveItem(access, itemId);
    if (!item) return fail(404, ITEM_NOT_FOUND);
    const at = when.toISOString();
    await recordRevisionIfNeeded(item.task_id, access.user.id, when);
    await run("DELETE FROM task_checklist_items WHERE id = ?", itemId);
    await renumberItems(await itemIds(item.task_id));
    await touchEdit(access, item.task_id, at);
    return done({ taskId: item.task_id });
  });
  if (result.ok) await recordAction(access.projectId, access.user, "체크리스트 항목을 지웠습니다", "checklist", itemId, { taskId: result.value.taskId });
  return result;
}

// 삭제·복구·정리 -----------------------------------------------------------------------

/** 작성자·소유자·관리자만. 행은 남기고 삭제 표시만 한다(30일 뒤 purgeDeletedTasks 가 지운다). */
export async function softDeleteTask(access: ProjectAccess, taskId: string): Promise<TaskResult> {
  const result = await transaction(async (): Promise<TaskResult> => {
    await lockProject(access.projectId);
    const task = await loadLiveTask(access, taskId);
    if (!task) return fail(404, TASK_NOT_FOUND);
    if (!canDeleteTask(access, task)) return fail(403, DELETE_DENIED);
    await run("UPDATE tasks SET deleted_at = ?, deleted_by = ? WHERE id = ?", now(), access.user.id, taskId);
    await compactStage(task.stage_id);
    return okVoid;
  });
  if (result.ok) await recordAction(access.projectId, access.user, "할 일을 지웠습니다", "task", taskId);
  return result;
}

/** 관리자만. 원래 단계의 맨 아래로 돌아온다. */
export async function restoreTask(access: ProjectAccess, taskId: string): Promise<TaskResult> {
  if (!access.isSiteAdmin) return fail(403, "관리자만 복구할 수 있습니다.");
  const result = await transaction(async (): Promise<TaskResult> => {
    await lockProject(access.projectId);
    const task = await get<TaskRow>(
      "SELECT * FROM tasks WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL", taskId, access.projectId,
    );
    if (!task) return fail(404, TASK_NOT_FOUND);
    await run(
      "UPDATE tasks SET deleted_at = NULL, deleted_by = NULL, position = ?, updated_at = ? WHERE id = ?",
      await bottomPosition(task.stage_id), now(), taskId,
    );
    return okVoid;
  });
  if (result.ok) await recordAction(access.projectId, access.user, "할 일을 복구했습니다", "task", taskId);
  return result;
}

/** 관리자만. 가장 최근에 지운 것부터. */
export async function listDeletedTasks(access: ProjectAccess): Promise<TaskResult<DeletedTaskView[]>> {
  if (!access.isSiteAdmin) return fail(403, "관리자만 볼 수 있습니다.");
  const rows = await all<{
    id: string; title: string; content: string; link_url: string | null; due_date: string | null; deleted_at: string;
    author_id: string; author_name: string; deleted_by: string | null; deleted_by_name: string | null;
  }>(
    `SELECT t.id, t.title, t.content, t.link_url, t.due_date, t.deleted_at, t.author_id, a.name AS author_name,
            t.deleted_by, d.name AS deleted_by_name
       FROM tasks t JOIN users a ON a.id = t.author_id LEFT JOIN users d ON d.id = t.deleted_by
      WHERE t.project_id = ? AND t.deleted_at IS NOT NULL
      ORDER BY t.deleted_at DESC, t.id`,
    access.projectId,
  );
  return done(rows.map((row) => ({
    id: row.id,
    title: row.title,
    content: row.content,
    linkUrl: row.link_url,
    dueDate: row.due_date,
    author: { id: row.author_id, name: row.author_name },
    deletedAt: row.deleted_at,
    deletedBy: row.deleted_by && row.deleted_by_name ? { id: row.deleted_by, name: row.deleted_by_name } : null,
  })));
}

/**
 * 삭제 표시된 지 30일이 지난 할 일을 실제로 지운다(담당·체크리스트·이력·댓글은 CASCADE, 첨부 파일은 행과 실제 파일 모두).
 * 실제로 지운 개수를 돌려준다. at 을 받아 시각을 테스트에서 정할 수 있다.
 * 할 일마다 따로 커밋하고, 커밋하자마자 그 첨부 파일을 지운다 — 뒤의 한 건이 실패해도 앞서 지운 행의 파일이 고아로 남지 않는다.
 * 한 건이 실패하면 로그만 남기고 다음 건으로 넘어간다(그 할 일과 첨부는 그대로 남아 다음 정리 때 다시 본다).
 */
export async function purgeDeletedTasks(at: Date): Promise<number> {
  const cutoff = new Date(at.getTime() - PURGE_AFTER_DAYS * DAY_MS).toISOString();
  const expired = await all<{ id: string; file_id: string | null }>(
    "SELECT id, file_id FROM tasks WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY deleted_at, id", cutoff,
  );
  let purged = 0;
  for (const task of expired) {
    let storedName: string | null;
    try {
      storedName = await transaction(async () => {
        const file = task.file_id
          ? await get<{ stored_name: string }>("SELECT stored_name FROM files WHERE id = ?", task.file_id)
          : undefined;
        await run("DELETE FROM tasks WHERE id = ?", task.id);
        if (task.file_id) await run("DELETE FROM files WHERE id = ?", task.file_id);
        return file?.stored_name ?? null;
      });
    } catch (error) {
      console.error(`[purge] 할 일 ${task.id} 을 지우지 못했습니다`, error);
      continue;
    }
    purged += 1;
    // 행이 지워진 뒤에 파일을 지운다 — 반대 순서로 하다 실패하면 파일 없는 첨부가 남는다.
    if (storedName) await removeUpload(storedName);
  }
  return purged;
}

// 프로젝트 간 이동 ---------------------------------------------------------------------

/**
 * 할 일을 다른 프로젝트의 단계 맨 아래로 옮긴다. 호출한 사람이 대상 프로젝트에도 접근할 수 있어야 한다.
 * 대상의 멤버가 아닌 담당자는 빠지고, 첨부 파일의 프로젝트도 따라 옮긴다. 이력·댓글·체크리스트는 그대로 따라간다.
 * 라벨은 대상 프로젝트에 같은 이름(이름 없는 라벨은 같은 색)의 라벨이 있으면 그것으로 바꿔 붙고, 없으면 떨어진다(labels.ts).
 * removedAssignees 는 그렇게 빠진 담당자(알림용: 원래 프로젝트의 "삭제" 푸시를 받는다).
 */
export async function transferTask(
  access: ProjectAccess,
  taskId: string,
  target: { projectId: string; stageId: string },
): Promise<TaskResult<{ removedAssignees: string[] }>> {
  if (target.projectId === access.projectId) return fail(400, "같은 프로젝트로는 옮길 수 없습니다.");
  const targetAccess = await getProjectAccess(target.projectId, access.user);
  if (!targetAccess) return fail(404, PROJECT_NOT_FOUND);

  const result = await transaction(async (): Promise<TaskResult<{ removedAssignees: string[] }>> => {
    // 두 프로젝트를 같은 순서(id 순)로 잠가 서로 반대로 옮기는 두 요청이 맞물려 멈추지 않게 한다.
    for (const projectId of [access.projectId, target.projectId].sort()) await lockProject(projectId);
    const task = await loadLiveTask(access, taskId);
    if (!task) return fail(404, TASK_NOT_FOUND);
    const dest = await findStage(target.projectId, target.stageId);
    if (!dest) return fail(404, STAGE_NOT_FOUND);
    // 받는 프로젝트의 첨부 용량. 새 바이트를 받는 게 아니므로 413 이 아니라 409(TaskResult 의 상태 범위)로 거절한다.
    if (task.file_id) {
      const file = await get<{ size_bytes: number }>("SELECT size_bytes FROM files WHERE id = ?", task.file_id);
      if (file && (await projectStorageFull(target.projectId, Number(file.size_bytes)))) return fail(409, PROJECT_STORAGE_FULL);
    }

    const removed = await all<{ user_id: string }>(
      `SELECT user_id FROM task_assignees WHERE task_id = ?
         AND user_id NOT IN (SELECT user_id FROM project_members WHERE project_id = ?) ORDER BY user_id`,
      taskId, target.projectId,
    );
    await run(
      `DELETE FROM task_assignees WHERE task_id = ?
         AND user_id NOT IN (SELECT user_id FROM project_members WHERE project_id = ?)`,
      taskId, target.projectId,
    );
    await run(
      "UPDATE tasks SET project_id = ?, stage_id = ?, position = ?, updated_at = ? WHERE id = ?",
      target.projectId, dest.id, await bottomPosition(dest.id), now(), taskId,
    );
    if (task.file_id) await run("UPDATE files SET project_id = ? WHERE id = ?", target.projectId, task.file_id);
    await transferTaskLabels(taskId, target.projectId);
    await compactStage(task.stage_id);
    return done({ removedAssignees: removed.map((row) => row.user_id) });
  });
  if (result.ok) {
    await recordAction(access.projectId, access.user, "할 일을 다른 프로젝트로 옮겼습니다", "task", taskId, { toProjectId: target.projectId });
    await recordAction(target.projectId, access.user, "다른 프로젝트에서 할 일을 가져왔습니다", "task", taskId, { fromProjectId: access.projectId });
  }
  return result;
}
