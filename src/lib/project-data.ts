import { randomUUID } from "node:crypto";
import { all, get, run, transaction } from "@/lib/db";
import { notifyProject } from "@/lib/events";
import { listMessages } from "@/lib/discussion";
import { isProjectFavorite } from "@/lib/favorites";
import { listLabels, readLabelState, restoreLabelState, type LabelSnapshot } from "@/lib/labels";
import { canDeleteComment, canDeleteTask, canManageProject, canViewTaskHistory } from "@/lib/permissions";
import { listMembers } from "@/lib/projects";
import { supportsRealtimePush } from "@/lib/runtime";
import { lockProject } from "@/lib/stages";
import type {
  ActivityView,
  ChecklistItem, CommentView, ProjectAccess, ProjectPayload, SessionUser, StageView, TaskResult, TaskView, UserRef,
} from "@/lib/types";

// 화면용 데이터: 프로젝트 payload, 활동 기록(audit), 스냅숏(되돌리기), 접속 표시.
// 도메인 모듈(projects·stages·tasks·task-revisions·discussion)은 변경이 커밋된 뒤 recordAction 을 부른다 —
// 이 모듈도 그 모듈들의 읽기 함수(listMembers·listMessages·lockProject)를 쓰므로 서로를 가리키지만,
// 모두 함수 안에서만 쓰여 모듈 평가 순서와 무관하다. next/headers 를 쓰지 않는다.

/** 마지막 자동 스냅숏 뒤 이 시간이 지나야 새 자동 스냅숏을 만든다. */
export const AUTO_SNAPSHOT_INTERVAL_MS = 10 * 60_000;
export const MAX_AUTO_SNAPSHOTS = 40;
/** 스냅숏으로 되돌리기 직전에 자동으로 남기는 스냅숏의 이름. */
export const RESTORE_SAFETY_LABEL = "되돌리기 직전 자동 저장";
export const MAX_AUDIT_ENTRIES = 500;
/** 활동 기록 한 쪽의 줄 수. */
export const ACTIVITY_PAGE_SIZE = 50;

const UNKNOWN_USER = "알 수 없음";
const SNAPSHOT_LABEL_MAX = 100;
const SNAPSHOT_VERSION = 2; // 2: 라벨(labels·taskLabels)을 담는다. 1 은 라벨이 없다 — 되돌려도 라벨은 그대로.

const now = () => new Date().toISOString();
const fail = (status: 400 | 403 | 404, error: string): { ok: false; status: 400 | 403 | 404; error: string } => ({ ok: false, status, error });

// 활동 기록 + 자동 스냅숏 -------------------------------------------------------------------

/**
 * 변경이 **커밋된 뒤에** 부른다. audit 한 줄을 남기고(프로젝트당 최근 500개만 보관), 마지막 자동 스냅숏이 10분 지났으면
 * 자동 스냅숏을 하나 만들고(최대 40개), 마지막에 프로젝트 화면들에 알린다.
 * 이미 커밋된 요청을 실패시키면 안 되므로 기록이 실패해도 던지지 않고 로그만 남긴다(알림은 그래도 보낸다).
 */
export async function recordAction(
  projectId: string,
  actor: SessionUser,
  action: string,
  entityType: string,
  entityId?: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  try {
    await run(
      `INSERT INTO audit_logs (id, project_id, actor_id, actor_name, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), projectId, actor.id, actor.name, action, entityType, entityId ?? null, JSON.stringify(details), now(),
    );
    await run(
      `DELETE FROM audit_logs WHERE project_id = ? AND id NOT IN (
         SELECT id FROM audit_logs WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?)`,
      projectId, projectId, MAX_AUDIT_ENTRIES,
    );
    await autoSnapshotIfDue(projectId, action);
  } catch (error) {
    console.error("활동 기록을 남기지 못했습니다.", error);
  }
  try {
    notifyProject(projectId);
  } catch (error) {
    console.error("화면 갱신을 알리지 못했습니다.", error);
  }
}

/** 기록이 가리키는 할 일 id: 할 일 기록이면 entity_id, 체크리스트·댓글 기록이면 details 의 taskId. 없거나 읽을 수 없으면 null. */
function activityTaskId(row: { entity_type: string; entity_id: string | null; details_json: string }): string | null {
  if (row.entity_type === "task") return row.entity_id;
  try {
    const { taskId } = JSON.parse(row.details_json) as { taskId?: unknown };
    return typeof taskId === "string" ? taskId : null;
  } catch {
    return null;
  }
}

/**
 * 활동 기록을 최근 것부터. before 는 앞 쪽에서 마지막으로 받은 줄의 id(그보다 오래된 것을 준다, 이 프로젝트의 것이 아니면 빈 목록).
 * 제목은 이 프로젝트의 지워지지 않은 할 일만 싣는다 — 지운 일(휴지통은 관리자만)이나 옮겨 간 일(그쪽 프로젝트 멤버가 아닐 수 있다)의 제목을 드러내지 않는다.
 */
export async function listActivity(a: ProjectAccess, opts: { before?: string; limit?: number } = {}): Promise<ActivityView[]> {
  const limit = opts.limit ?? ACTIVITY_PAGE_SIZE;
  const columns = "id, actor_name, action, entity_type, entity_id, details_json, created_at";
  type Row = { id: string; actor_name: string; action: string; entity_type: string; entity_id: string | null; details_json: string; created_at: string };
  let rows: Row[];
  if (opts.before === undefined) {
    rows = await all<Row>(`SELECT ${columns} FROM audit_logs WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`, a.projectId, limit);
  } else {
    const cursor = await get<{ id: string; created_at: string }>("SELECT id, created_at FROM audit_logs WHERE id = ? AND project_id = ?", opts.before, a.projectId);
    if (!cursor) return [];
    rows = await all<Row>(
      `SELECT ${columns} FROM audit_logs
        WHERE project_id = ? AND (created_at < ? OR (created_at = ? AND id < ?))
        ORDER BY created_at DESC, id DESC LIMIT ?`,
      a.projectId, cursor.created_at, cursor.created_at, cursor.id, limit,
    );
  }

  const taskIds = [...new Set(rows.flatMap((row) => activityTaskId(row) ?? []))];
  const titles = new Map<string, string>();
  if (taskIds.length > 0) {
    const tasks = await all<{ id: string; title: string }>(
      `SELECT id, title FROM tasks WHERE project_id = ? AND deleted_at IS NULL AND id IN (${taskIds.map(() => "?").join(", ")})`,
      a.projectId, ...taskIds,
    );
    for (const task of tasks) titles.set(task.id, task.title);
  }
  return rows.map((row) => {
    const taskId = activityTaskId(row);
    const title = taskId ? titles.get(taskId) : undefined;
    return {
      id: row.id, actorName: row.actor_name, action: row.action, createdAt: row.created_at,
      task: taskId && title !== undefined ? { id: taskId, title } : null,
    };
  });
}

// 스냅숏 -------------------------------------------------------------------------------------

type SnapshotState = {
  version: number;
  stages: { id: string; name: string; color: string; position: number; grid_col: number; is_done: number }[];
  tasks: {
    id: string; stage_id: string; author_id: string; title: string; content: string; link_url: string | null;
    file_id: string | null; due_date: string | null; completed_at: string | null; completed_by: string | null;
    position: number; last_editor_id: string | null; last_edited_at: string | null; created_at: string; updated_at: string;
  }[];
  assignees: { task_id: string; user_id: string }[];
  checklist: { id: string; task_id: string; text: string; done: number; position: number; created_at: string }[];
  comments: { id: string; task_id: string; author_id: string; content: string; created_at: string }[];
} & Partial<LabelSnapshot>;

/**
 * 되돌릴 수 있는 상태: 단계·라벨과, 삭제 표시되지 않은 할 일(담당·체크리스트·댓글·라벨 포함). 이력·알림·메시지는 담지 않는다.
 * 한 트랜잭션에서 프로젝트를 잠그고 읽는다 — 읽는 사이 다른 변경이 끼어들어 없는 단계를 가리키는 스냅숏이 생기지 않게.
 * (이미 트랜잭션 안이면 그 트랜잭션에 합류한다.)
 */
function readState(projectId: string): Promise<SnapshotState> {
  return transaction(async () => {
    await lockProject(projectId);
    return readStateLocked(projectId);
  });
}

async function readStateLocked(projectId: string): Promise<SnapshotState> {
  const live = "t.project_id = ? AND t.deleted_at IS NULL";
  return {
    version: SNAPSHOT_VERSION,
    stages: await all("SELECT id, name, color, position, grid_col, is_done FROM stages WHERE project_id = ? ORDER BY grid_col, position, id", projectId),
    tasks: await all(
      `SELECT t.id, t.stage_id, t.author_id, t.title, t.content, t.link_url, t.file_id, t.due_date, t.completed_at, t.completed_by,
              t.position, t.last_editor_id, t.last_edited_at, t.created_at, t.updated_at
         FROM tasks t WHERE ${live} ORDER BY t.stage_id, t.position, t.id`,
      projectId,
    ),
    assignees: await all(
      `SELECT a.task_id, a.user_id FROM task_assignees a JOIN tasks t ON t.id = a.task_id WHERE ${live} ORDER BY a.task_id, a.user_id`, projectId,
    ),
    checklist: await all(
      `SELECT i.id, i.task_id, i.text, i.done, i.position, i.created_at FROM task_checklist_items i JOIN tasks t ON t.id = i.task_id
        WHERE ${live} ORDER BY i.task_id, i.position, i.id`,
      projectId,
    ),
    comments: await all(
      `SELECT c.id, c.task_id, c.author_id, c.content, c.created_at FROM task_comments c JOIN tasks t ON t.id = c.task_id
        WHERE ${live} ORDER BY c.task_id, c.created_at, c.id`,
      projectId,
    ),
    ...(await readLabelState(projectId)),
  };
}

async function pruneAutoSnapshots(projectId: string) {
  await run(
    `DELETE FROM project_snapshots WHERE project_id = ? AND kind = 'auto' AND id NOT IN (
       SELECT id FROM project_snapshots WHERE project_id = ? AND kind = 'auto' ORDER BY created_at DESC, id DESC LIMIT ?)`,
    projectId, projectId, MAX_AUTO_SNAPSHOTS,
  );
}

/** 지금 상태를 스냅숏으로 저장한다. 자동(auto)은 프로젝트당 최근 40개만 남기고, 직접 저장(final)은 지우지 않는다. */
export async function createSnapshot(projectId: string, label: string, kind: "auto" | "final"): Promise<string> {
  const id = randomUUID();
  await run(
    "INSERT INTO project_snapshots (id, project_id, label, kind, state_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    id, projectId, label.slice(0, SNAPSHOT_LABEL_MAX), kind, JSON.stringify(await readState(projectId)), now(),
  );
  if (kind === "auto") await pruneAutoSnapshots(projectId);
  return id;
}

async function autoSnapshotIfDue(projectId: string, label: string) {
  const cutoff = new Date(Date.now() - AUTO_SNAPSHOT_INTERVAL_MS).toISOString();
  const recent = "SELECT 1 FROM project_snapshots WHERE project_id = ? AND kind = 'auto' AND created_at > ?";
  if (await get(recent, projectId, cutoff)) return;
  // 상태를 읽는 사이 다른 요청이 먼저 만들었을 수 있으므로, 넣는 문장 안에서 한 번 더 확인한다.
  await run(
    `INSERT INTO project_snapshots (id, project_id, label, kind, state_json, created_at)
     SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), 'auto', CAST(? AS TEXT), CAST(? AS TEXT)
      WHERE NOT EXISTS (${recent})`,
    randomUUID(), projectId, label.slice(0, SNAPSHOT_LABEL_MAX), JSON.stringify(await readState(projectId)), now(),
    projectId, cutoff,
  );
  await pruneAutoSnapshots(projectId);
}

/** 가장 최근 것부터. 상태(state_json)는 싣지 않는다. */
export async function listSnapshots(projectId: string): Promise<ProjectPayload["snapshots"]> {
  const rows = await all<{ id: string; label: string; kind: "auto" | "final"; created_at: string }>(
    "SELECT id, label, kind, created_at FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC, id DESC", projectId,
  );
  return rows.map((row) => ({ id: row.id, label: row.label, kind: row.kind, createdAt: row.created_at }));
}

function parseState(json: string): SnapshotState | null {
  try {
    const state = JSON.parse(json) as Partial<SnapshotState>;
    const lists = [state.stages, state.tasks, state.assignees, state.checklist, state.comments];
    return lists.every(Array.isArray) ? (state as SnapshotState) : null;
  } catch {
    return null;
  }
}

/**
 * 소유자·관리자만. 단계와 (삭제 표시되지 않은) 할 일·담당·체크리스트·댓글을 스냅숏 시점으로 바꾼다.
 * - 할 일은 같은 id 로 되살아나고, 그 사이 지워졌어도 돌아온다. 다른 프로젝트로 옮겨 간 할 일은 건드리지 않는다.
 * - 스냅숏에 없는 지금의 할 일은 삭제 표시만 한다(행과 수정 이력은 남는다). 스냅숏 전에 이미 지운 것은 그대로다.
 * - 수정 이력·알림·프로젝트 메시지는 건드리지 않는다. 첨부 파일은 스냅숏의 것이 아직 있을 때만 되돌리고, 아니면 지금 것을 둔다.
 * - 스냅숏에 없는 지금의 단계는 지운다(거기 있던 삭제 표시 할 일은 가장 앞 단계로 옮긴다). 지금은 멤버가 아닌(또는 비활성인) 담당자는 뺀다.
 * - 라벨 정의와 되살린 할 일의 라벨도 스냅숏대로(스냅숏에 없는 라벨은 지운다). 라벨이 생기기 전의 스냅숏이면 라벨은 그대로 둔다.
 * - 바꾸기 전에 지금 상태를 "되돌리기 직전 자동 저장"(final)으로 남긴다 — 되돌리기 자체를 되돌릴 수 있다.
 */
export async function restoreSnapshot(a: ProjectAccess, snapshotId: string): Promise<TaskResult> {
  if (!canManageProject(a)) return fail(403, "스냅숏은 프로젝트 소유자와 관리자만 되돌릴 수 있습니다.");
  const result = await transaction(async (): Promise<TaskResult> => {
    await lockProject(a.projectId);
    const snapshot = await get<{ state_json: string }>(
      "SELECT state_json FROM project_snapshots WHERE id = ? AND project_id = ?", snapshotId, a.projectId,
    );
    if (!snapshot) return fail(404, "스냅숏을 찾을 수 없습니다.");
    const state = parseState(snapshot.state_json);
    if (!state) return fail(400, "스냅숏을 읽을 수 없습니다.");
    if (state.stages.length === 0) return fail(400, "단계가 없는 스냅숏은 되돌릴 수 없습니다.");

    // 바꾸기 전에 지금 상태를 지우지 않는 스냅숏(final)으로 남긴다 — 그 사이 남들이 한 일을 잃지 않고, 이 되돌리기도 되돌릴 수 있게.
    await createSnapshot(a.projectId, RESTORE_SAFETY_LABEL, "final");
    const at = now();
    await restoreStages(a.projectId, state);
    const restoredIds = await restoreTasks(a, state, at);
    await restoreLabelState(a.projectId, state, restoredIds);
    await dropStagesNotInSnapshot(a.projectId, state);
    return { ok: true, value: undefined };
  });
  if (result.ok) await recordAction(a.projectId, a.user, "스냅숏으로 되돌렸습니다", "snapshot", snapshotId);
  return result;
}

async function currentStageIds(projectId: string): Promise<string[]> {
  return (await all<{ id: string }>("SELECT id FROM stages WHERE project_id = ?", projectId)).map((row) => row.id);
}

/** 스냅숏의 단계를 넣거나 갱신한다(지워진 단계는 되살린다). 스냅숏에 없는 단계는 할 일을 옮긴 뒤에 지운다. */
async function restoreStages(projectId: string, state: SnapshotState) {
  const existing = new Set(await currentStageIds(projectId));
  for (const stage of state.stages) {
    if (existing.has(stage.id)) {
      await run(
        "UPDATE stages SET name = ?, color = ?, position = ?, grid_col = ?, is_done = ? WHERE id = ? AND project_id = ?",
        stage.name, stage.color, stage.position, stage.grid_col, stage.is_done, stage.id, projectId,
      );
    } else {
      await run(
        "INSERT INTO stages (id, project_id, name, color, position, grid_col, is_done) VALUES (?, ?, ?, ?, ?, ?, ?)",
        stage.id, projectId, stage.name, stage.color, stage.position, stage.grid_col, stage.is_done,
      );
    }
  }
}

async function dropStagesNotInSnapshot(projectId: string, state: SnapshotState) {
  const keep = new Set(state.stages.map((stage) => stage.id));
  const first = [...state.stages].sort((x, y) => x.grid_col - y.grid_col || x.position - y.position)[0];
  for (const id of await currentStageIds(projectId)) {
    if (keep.has(id)) continue;
    await run("UPDATE tasks SET stage_id = ? WHERE stage_id = ?", first.id, id);
    await run("DELETE FROM stages WHERE id = ? AND project_id = ?", id, projectId);
  }
}

/** 되살린 할 일 id 를 돌려준다(라벨을 다시 붙일 때 쓴다). */
async function restoreTasks(a: ProjectAccess, state: SnapshotState, at: string): Promise<Set<string>> {
  const projectId = a.projectId;
  const inProject = new Map(
    (await all<{ id: string; deleted_at: string | null }>("SELECT id, deleted_at FROM tasks WHERE project_id = ?", projectId))
      .map((row) => [row.id, row.deleted_at]),
  );
  const fileIds = new Set((await all<{ id: string }>("SELECT id FROM files WHERE project_id = ?", projectId)).map((row) => row.id));
  // 담당은 지금 멤버이면서 승인된 회원만 되살린다. 지금도 그 할 일의 담당인 사람은 비활성이어도 그대로 둔다(할 일 수정과 같은 규칙).
  const memberIds = new Set(
    (await all<{ user_id: string }>(
      "SELECT m.user_id FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? AND u.status = 'active'", projectId,
    )).map((row) => row.user_id),
  );
  const currentPairs = new Set(
    (await all<{ task_id: string; user_id: string }>(
      `SELECT a.task_id, a.user_id FROM task_assignees a JOIN tasks t ON t.id = a.task_id
         JOIN project_members m ON m.project_id = t.project_id AND m.user_id = a.user_id WHERE t.project_id = ?`, projectId,
    )).map((row) => `${row.task_id}:${row.user_id}`),
  );

  const restoredIds = new Set<string>();
  for (const task of state.tasks) {
    const exists = inProject.has(task.id);
    // 다른 프로젝트로 옮겨 간 할 일은 그쪽 것이다.
    if (!exists && (await get("SELECT 1 FROM tasks WHERE id = ?", task.id))) continue;
    const fileId = task.file_id && fileIds.has(task.file_id) ? task.file_id : null;
    if (exists) {
      await run(
        `UPDATE tasks SET stage_id = ?, title = ?, content = ?, link_url = ?, file_id = COALESCE(?, file_id), due_date = ?,
                completed_at = ?, completed_by = ?, position = ?, last_editor_id = ?, last_edited_at = ?,
                deleted_at = NULL, deleted_by = NULL, updated_at = ?
          WHERE id = ? AND project_id = ?`,
        task.stage_id, task.title, task.content, task.link_url, fileId, task.due_date, task.completed_at, task.completed_by,
        task.position, task.last_editor_id, task.last_edited_at, at, task.id, projectId,
      );
    } else {
      await run(
        `INSERT INTO tasks (id, project_id, stage_id, author_id, title, content, link_url, file_id, due_date, completed_at, completed_by,
                            position, last_editor_id, last_edited_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        task.id, projectId, task.stage_id, task.author_id, task.title, task.content, task.link_url, fileId, task.due_date,
        task.completed_at, task.completed_by, task.position, task.last_editor_id, task.last_edited_at, task.created_at, at,
      );
    }
    restoredIds.add(task.id);
    await run("DELETE FROM task_assignees WHERE task_id = ?", task.id);
    await run("DELETE FROM task_checklist_items WHERE task_id = ?", task.id);
    await run("DELETE FROM task_comments WHERE task_id = ?", task.id);
  }

  for (const row of state.assignees) {
    if (restoredIds.has(row.task_id) && (memberIds.has(row.user_id) || currentPairs.has(`${row.task_id}:${row.user_id}`))) {
      await run("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)", row.task_id, row.user_id);
    }
  }
  for (const item of state.checklist) {
    if (!restoredIds.has(item.task_id)) continue;
    await run(
      "INSERT INTO task_checklist_items (id, task_id, text, done, position, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      item.id, item.task_id, item.text, item.done, item.position, item.created_at,
    );
  }
  for (const comment of state.comments) {
    if (!restoredIds.has(comment.task_id)) continue;
    await run(
      "INSERT INTO task_comments (id, task_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?)",
      comment.id, comment.task_id, comment.author_id, comment.content, comment.created_at,
    );
  }

  // 스냅숏에 없는 지금의 할 일은 삭제 표시만 한다(스냅숏 전에 이미 지운 것은 그대로 둔다).
  for (const [id, deletedAt] of inProject) {
    if (deletedAt === null && !restoredIds.has(id)) {
      await run("UPDATE tasks SET deleted_at = ?, deleted_by = ? WHERE id = ?", at, a.user.id, id);
    }
  }
  return restoredIds;
}

// 화면용 payload -----------------------------------------------------------------------------

type TaskJoinRow = {
  id: string; stage_id: string; author_id: string; author_name: string | null; title: string; content: string;
  link_url: string | null; due_date: string | null; completed_at: string | null; completed_by: string | null;
  completed_by_name: string | null; position: number; created_at: string; updated_at: string;
  file_id: string | null; file_name: string | null; file_type: string | null; file_size: number | null;
};

const userRef = (id: string, name: string | null): UserRef => ({ id, name: name ?? UNKNOWN_USER });

function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = groups.get(k);
    if (list) list.push(row); else groups.set(k, [row]);
  }
  return groups;
}

/**
 * 이 프로젝트의, 삭제 표시되지 않은 할 일을 화면용으로 만든다(position 순). onlyIds 를 주면 그 id 만.
 * 할 일마다 canDelete·canViewHistory, 댓글마다 canDelete 를 access 의 권한으로 계산한다.
 */
export async function listTaskViews(access: ProjectAccess, onlyIds?: string[]): Promise<TaskView[]> {
  if (onlyIds && onlyIds.length === 0) return [];
  const idFilter = onlyIds ? ` AND t.id IN (${onlyIds.map(() => "?").join(", ")})` : "";
  const ids = onlyIds ?? [];
  const where = `t.project_id = ? AND t.deleted_at IS NULL${idFilter}`;

  const rows = await all<TaskJoinRow>(
    `SELECT t.id, t.stage_id, t.author_id, au.name AS author_name, t.title, t.content, t.link_url, t.due_date,
            t.completed_at, t.completed_by, cu.name AS completed_by_name, t.position, t.created_at, t.updated_at,
            f.id AS file_id, f.original_name AS file_name, f.mime_type AS file_type, f.size_bytes AS file_size
       FROM tasks t
       LEFT JOIN users au ON au.id = t.author_id
       LEFT JOIN users cu ON cu.id = t.completed_by
       LEFT JOIN files f ON f.id = t.file_id
      WHERE ${where}
      ORDER BY t.position, t.created_at, t.id`,
    access.projectId, ...ids,
  );
  const assignees = groupBy(
    await all<{ task_id: string; user_id: string; name: string }>(
      `SELECT a.task_id, a.user_id, u.name FROM task_assignees a
         JOIN tasks t ON t.id = a.task_id JOIN users u ON u.id = a.user_id
        WHERE ${where} ORDER BY u.name, u.id`,
      access.projectId, ...ids,
    ),
    (row) => row.task_id,
  );
  const checklist = groupBy(
    await all<{ id: string; task_id: string; text: string; done: number; position: number }>(
      `SELECT i.id, i.task_id, i.text, i.done, i.position FROM task_checklist_items i
         JOIN tasks t ON t.id = i.task_id
        WHERE ${where} ORDER BY i.position, i.created_at, i.id`,
      access.projectId, ...ids,
    ),
    (row) => row.task_id,
  );
  const myDay = new Set((await all<{ task_id: string }>(
    "SELECT d.task_id FROM my_day_tasks d JOIN tasks t ON t.id = d.task_id WHERE d.user_id = ? AND t.project_id = ?",
    access.user.id, access.projectId,
  )).map((row) => row.task_id));
  const labels = groupBy(
    await all<{ task_id: string; label_id: string }>(
      `SELECT tl.task_id, tl.label_id FROM task_labels tl
         JOIN tasks t ON t.id = tl.task_id JOIN project_labels l ON l.id = tl.label_id
        WHERE ${where} ORDER BY l.position, l.created_at, l.id`,
      access.projectId, ...ids,
    ),
    (row) => row.task_id,
  );
  const comments = groupBy(
    await all<{ id: string; task_id: string; author_id: string; author_name: string | null; content: string; created_at: string }>(
      `SELECT c.id, c.task_id, c.author_id, u.name AS author_name, c.content, c.created_at FROM task_comments c
         JOIN tasks t ON t.id = c.task_id LEFT JOIN users u ON u.id = c.author_id
        WHERE ${where} ORDER BY c.created_at, c.id`,
      access.projectId, ...ids,
    ),
    (row) => row.task_id,
  );

  return rows.map((row): TaskView => ({
    id: row.id,
    stageId: row.stage_id,
    title: row.title,
    content: row.content,
    linkUrl: row.link_url,
    file: row.file_id && row.file_name !== null
      ? { id: row.file_id, name: row.file_name, type: row.file_type ?? "", size: row.file_size ?? 0 }
      : null,
    author: userRef(row.author_id, row.author_name),
    assignees: (assignees.get(row.id) ?? []).map((a) => userRef(a.user_id, a.name)),
    dueDate: row.due_date,
    completedAt: row.completed_at,
    completedBy: row.completed_by ? userRef(row.completed_by, row.completed_by_name) : null,
    checklist: (checklist.get(row.id) ?? []).map((item): ChecklistItem => ({
      id: item.id, text: item.text, done: Boolean(item.done), position: item.position,
    })),
    comments: (comments.get(row.id) ?? []).map((comment): CommentView => ({
      id: comment.id,
      author: userRef(comment.author_id, comment.author_name),
      content: comment.content,
      createdAt: comment.created_at,
      canDelete: canDeleteComment(access, comment),
    })),
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    canDelete: canDeleteTask(access, row),
    canViewHistory: canViewTaskHistory(access, row),
    labelIds: (labels.get(row.id) ?? []).map((label) => label.label_id),
    inToday: myDay.has(row.id),
  }));
}

/** 프로젝트 보드 한 화면에 필요한 모든 것. 활동 기록과 스냅숏은 소유자·관리자에게만 싣는다. */
export async function getProjectPayload(a: ProjectAccess): Promise<ProjectPayload> {
  const project = await get<{ id: string; title: string; description: string; background: string; created_at: string; updated_at: string }>(
    "SELECT id, title, description, background, created_at, updated_at FROM projects WHERE id = ?", a.projectId,
  );
  if (!project) throw new Error("프로젝트를 찾을 수 없습니다.");
  const canManage = canManageProject(a);

  const stageRows = await all<{ id: string; name: string; color: string; position: number; grid_col: number; is_done: number }>(
    "SELECT id, name, color, position, grid_col, is_done FROM stages WHERE project_id = ? ORDER BY grid_col, position, id", a.projectId,
  );

  return {
    project: {
      id: project.id, title: project.title, description: project.description, background: project.background,
      createdAt: project.created_at, updatedAt: project.updated_at,
    },
    stages: stageRows.map((row): StageView => ({
      id: row.id, name: row.name, color: row.color, position: row.position, gridCol: row.grid_col,
    })),
    tasks: await listTaskViews(a),
    members: await listMembers(a.projectId),
    messages: await listMessages(a),
    labels: await listLabels(a.projectId),
    snapshots: canManage ? await listSnapshots(a.projectId) : [],
    viewer: { userId: a.user.id, membership: a.membership, isSiteAdmin: a.isSiteAdmin, canManage, isFavorite: await isProjectFavorite(a.user.id, a.projectId) },
    realtime: supportsRealtimePush(),
  };
}
