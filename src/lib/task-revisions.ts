import { randomUUID } from "node:crypto";
import { all, get, lockProject, run, transaction } from "@/lib/db";
import { assignableAmong, canViewTaskHistory } from "@/lib/permissions";
import { recordAction } from "@/lib/project-data";
import type { LabelView, ProjectAccess, RevisionView, TaskResult, UserRef } from "@/lib/types";

// 할 일 수정 이력: 고치기 직전 상태를 남기되, 같은 사람이 5분 안에 이어서 고친 것은 하나로 묶는다.
// 이동·완료·댓글은 이력을 만들지 않는다(tasks.ts 의 그 함수들은 recordRevisionIfNeeded 를 부르지 않는다).
// next/headers 를 쓰지 않는다. 이 모듈은 tasks.ts 를 가져오지 않는다(tasks.ts 가 이 모듈을 부른다).

/** 같은 사람이 마지막으로 고친 뒤 이 시간 안에 다시 고치면 이력을 새로 남기지 않는다. */
export const REVISION_WINDOW_MS = 5 * 60_000;

const HISTORY_DENIED = "수정 이력은 작성자와 관리자만 볼 수 있습니다.";
const RESTORE_DENIED = "작성자와 관리자만 되돌릴 수 있습니다.";
const TASK_NOT_FOUND = "할 일을 찾을 수 없습니다.";
const REVISION_NOT_FOUND = "수정 이력을 찾을 수 없습니다.";
const UNKNOWN_USER = "알 수 없음";

const fail = (status: 403 | 404, error: string): { ok: false; status: 403 | 404; error: string } => ({ ok: false, status, error });

type ChecklistSnapshot = { text: string; done: boolean }[];

/**
 * 고치기 **직전** 상태를 이력으로 남길지 정하고, 남긴다. 남겼으면 true.
 * 편집 트랜잭션 안에서, 아무것도 쓰기 전에 불러야 한다(그래야 이력이 고치기 전 상태가 되고, 이력과 편집이 함께 커밋된다).
 *
 * - 마지막으로 고친 사람이 editorId 이고 at 이 그 시각의 5분 안이면 남기지 않는다(같은 묶음).
 * - force 이면 창과 상관없이 남긴다(되돌리기).
 * - 이력의 editor·createdAt 은 그 내용을 만든 사람과 시각(= 이 편집 직전의 last_editor_id·last_edited_at)이다.
 * - 어느 쪽이든 할 일의 last_editor_id·last_edited_at 을 editorId·at 으로 갱신한다.
 */
export async function recordRevisionIfNeeded(taskId: string, editorId: string, at: Date, force = false): Promise<boolean> {
  // 같은 할 일을 동시에 고치는 두 요청이 같은 "직전 상태"를 보지 않도록 행을 먼저 잠근다.
  await run("UPDATE tasks SET last_editor_id = last_editor_id WHERE id = ?", taskId);
  const task = await get<{
    author_id: string; title: string; content: string; link_url: string | null; due_date: string | null;
    last_editor_id: string | null; last_edited_at: string | null; created_at: string;
  }>(
    `SELECT author_id, title, content, link_url, due_date, last_editor_id, last_edited_at, created_at
       FROM tasks WHERE id = ?`,
    taskId,
  );
  if (!task) return false;

  const lastEditedAt = task.last_edited_at ? Date.parse(task.last_edited_at) : Number.NaN;
  const sameStreak = !force && task.last_editor_id === editorId && at.getTime() - lastEditedAt < REVISION_WINDOW_MS;

  if (!sameStreak) {
    const assignees = await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY user_id", taskId);
    const checklist = await all<{ text: string; done: number }>(
      "SELECT text, done FROM task_checklist_items WHERE task_id = ? ORDER BY position, created_at, id", taskId,
    );
    const labels = await all<{ label_id: string }>("SELECT label_id FROM task_labels WHERE task_id = ? ORDER BY label_id", taskId);
    await run(
      `INSERT INTO task_revisions (id, task_id, editor_id, title, content, link_url, due_date, assignees_json, checklist_json, labels_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), taskId, task.last_editor_id ?? task.author_id, task.title, task.content, task.link_url, task.due_date,
      JSON.stringify(assignees.map((row) => row.user_id)),
      JSON.stringify(checklist.map((row): ChecklistSnapshot[number] => ({ text: row.text, done: Boolean(row.done) }))),
      JSON.stringify(labels.map((row) => row.label_id)),
      task.last_edited_at ?? task.created_at,
    );
  }
  await run("UPDATE tasks SET last_editor_id = ?, last_edited_at = ? WHERE id = ?", editorId, at.toISOString(), taskId);
  return !sameStreak;
}

function parseJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/**
 * 같은 프로젝트의 할 일. 삭제 표시된 할 일은 휴지통(관리자만 보고 복구한다) 몫이라 기본은 찾지 않는다(작성자도 404).
 * includeDeleted 는 휴지통의 "이력" 보기에서 사이트 관리자에게만 켠다 — 되돌리기는 언제나 지워지지 않은 할 일만 한다.
 */
async function findTask(access: ProjectAccess, taskId: string, includeDeleted = false) {
  return get<{ id: string; author_id: string }>(
    `SELECT id, author_id FROM tasks WHERE id = ? AND project_id = ?${includeDeleted ? "" : " AND deleted_at IS NULL"}`, taskId, access.projectId,
  );
}

/** 라벨을 기록하기 전의 이력은 labels_json 이 NULL 이다 → null(그때 라벨을 모른다). */
const parseLabelIds = (json: string | null): string[] | null => (json === null ? null : parseJson<string[]>(json, []));

function labelsOf(ids: string[] | null, projectLabels: LabelView[]): LabelView[] | null {
  if (ids === null) return null;
  const wanted = new Set(ids);
  return projectLabels.filter((label) => wanted.has(label.id));
}

/** 작성자·관리자만. 삭제 표시된 할 일은 사이트 관리자만(휴지통에서). 가장 최근 이력부터. */
export async function listTaskRevisions(access: ProjectAccess, taskId: string): Promise<TaskResult<RevisionView[]>> {
  const task = await findTask(access, taskId, access.isSiteAdmin);
  if (!task) return fail(404, TASK_NOT_FOUND);
  if (!canViewTaskHistory(access, task)) return fail(403, HISTORY_DENIED);

  const rows = await all<{
    id: string; editor_id: string; editor_name: string | null; created_at: string; title: string; content: string;
    link_url: string | null; due_date: string | null; assignees_json: string; checklist_json: string; labels_json: string | null;
  }>(
    `SELECT r.id, r.editor_id, u.name AS editor_name, r.created_at, r.title, r.content, r.link_url, r.due_date,
            r.assignees_json, r.checklist_json, r.labels_json
       FROM task_revisions r LEFT JOIN users u ON u.id = r.editor_id
      WHERE r.task_id = ?
      ORDER BY r.created_at DESC, r.id`,
    taskId,
  );

  const assigneeIds = rows.map((row) => parseJson<string[]>(row.assignees_json, []));
  const wanted = [...new Set(assigneeIds.flat())];
  const names = new Map<string, string>();
  if (wanted.length > 0) {
    const users = await all<{ id: string; name: string }>(
      `SELECT id, name FROM users WHERE id IN (${wanted.map(() => "?").join(", ")})`, ...wanted,
    );
    for (const user of users) names.set(user.id, user.name);
  }
  // 라벨은 지금 이 프로젝트에 있는 것만 보인다(그 뒤 지운 라벨은 이름을 알 수 없다). 프로젝트 라벨 순서로.
  const projectLabels = await all<LabelView>(
    "SELECT id, name, color, position FROM project_labels WHERE project_id = ? ORDER BY position, created_at, id", access.projectId,
  );

  return {
    ok: true,
    value: rows.map((row, index): RevisionView => ({
      id: row.id,
      editor: { id: row.editor_id, name: row.editor_name ?? UNKNOWN_USER },
      createdAt: row.created_at,
      title: row.title,
      content: row.content,
      linkUrl: row.link_url,
      dueDate: row.due_date,
      // 지금은 없는 회원은 이름을 알 수 없어 뺀다.
      assignees: assigneeIds[index].flatMap((id): UserRef[] => (names.has(id) ? [{ id, name: names.get(id)! }] : [])),
      checklist: parseJson<ChecklistSnapshot>(row.checklist_json, []),
      labels: labelsOf(parseLabelIds(row.labels_json), projectLabels),
    })),
  };
}

/**
 * 작성자·관리자만. 이력의 제목·내용·링크·마감·담당·체크리스트·라벨을 지금 할 일에 되쓴다.
 * 라벨은 지금도 이 프로젝트에 있는 것만 다시 붙고, 라벨을 기록하기 전의 이력이면 라벨은 그대로 둔다.
 * 되쓰기 전의 현재 상태는 창과 상관없이 이력에 남는다(되돌리기도 이력에 남는다).
 * 지금은 프로젝트 멤버가 아닌 담당자는 조용히 뺀다. 삭제 표시된 할 일은 되돌릴 수 없다.
 * newlyAssigned 는 되돌리면서 다시 담당이 된 사람(알림용).
 */
export async function restoreTaskRevision(
  access: ProjectAccess,
  taskId: string,
  revisionId: string,
  at: Date = new Date(),
): Promise<TaskResult<{ newlyAssigned: string[] }>> {
  const result = await transaction(async (): Promise<TaskResult<{ newlyAssigned: string[] }>> => {
    // 담당·체크리스트·라벨을 통째로 다시 쓴다 — 다른 수정(updateTask·체크리스트)과 같은 "프로젝트 → 할 일 행" 순서로 줄 선다.
    await lockProject(access.projectId);
    const task = await findTask(access, taskId);
    if (!task) return fail(404, TASK_NOT_FOUND);
    if (!canViewTaskHistory(access, task)) return fail(403, RESTORE_DENIED);
    const revision = await get<{
      title: string; content: string; link_url: string | null; due_date: string | null; assignees_json: string; checklist_json: string;
      labels_json: string | null;
    }>(
      "SELECT title, content, link_url, due_date, assignees_json, checklist_json, labels_json FROM task_revisions WHERE id = ? AND task_id = ?",
      revisionId, taskId,
    );
    if (!revision) return fail(404, REVISION_NOT_FOUND);

    await recordRevisionIfNeeded(taskId, access.user.id, at, true);
    const stamp = at.toISOString();
    await run(
      "UPDATE tasks SET title = ?, content = ?, link_url = ?, due_date = ?, updated_at = ? WHERE id = ?",
      revision.title, revision.content, revision.link_url, revision.due_date, stamp, taskId,
    );

    const wanted = [...new Set(parseJson<string[]>(revision.assignees_json, []))];
    // 지금 멤버이면서 승인된 회원만 다시 담당이 된다(지금 담당인 사람은 그대로 둘 수 있다).
    const keep = new Set(await assignableAmong(access.projectId, wanted, taskId));
    const before = new Set((await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", taskId)).map((row) => row.user_id));
    const restored = wanted.filter((id) => keep.has(id));
    await run("DELETE FROM task_assignees WHERE task_id = ?", taskId);
    for (const userId of restored) {
      await run("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)", taskId, userId);
    }

    await run("DELETE FROM task_checklist_items WHERE task_id = ?", taskId);
    for (const [position, item] of parseJson<ChecklistSnapshot>(revision.checklist_json, []).entries()) {
      await run(
        "INSERT INTO task_checklist_items (id, task_id, text, done, position, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        randomUUID(), taskId, item.text, item.done ? 1 : 0, position, stamp,
      );
    }

    const labelIds = parseLabelIds(revision.labels_json);
    if (labelIds !== null) {
      const unique = [...new Set(labelIds)];
      const existing = unique.length === 0 ? [] : await all<{ id: string }>(
        `SELECT id FROM project_labels WHERE project_id = ? AND id IN (${unique.map(() => "?").join(", ")})`, access.projectId, ...unique,
      );
      await run("DELETE FROM task_labels WHERE task_id = ?", taskId);
      for (const { id } of existing) await run("INSERT INTO task_labels (task_id, label_id) VALUES (?, ?)", taskId, id);
    }
    return { ok: true, value: { newlyAssigned: restored.filter((id) => !before.has(id)) } };
  });
  if (result.ok) await recordAction(access.projectId, access.user, "할 일을 이전 내용으로 되돌렸습니다", "task", taskId, { revisionId });
  return result;
}
