import { randomUUID } from "node:crypto";
import { all, get, run, transaction } from "@/lib/db";
import { isLabelColor } from "@/lib/label-colors";
import { recordAction } from "@/lib/project-data";
import { lockProject } from "@/lib/stages";
import { recordRevisionIfNeeded } from "@/lib/task-revisions";
import type { LabelView, ProjectAccess, TaskResult } from "@/lib/types";

// 라벨(Trello 색 라벨): 프로젝트마다 이름(0~30자)+색(10가지) 목록이 있고, 할 일에 여러 개를 붙인다. next/headers 를 쓰지 않는다.
// - 라벨 정의(만들기·고치기·지우기)는 멤버 누구나 한다. 활동 기록·화면 갱신만 하고 알림은 보내지 않는다.
// - 할 일에 붙이기·떼기(setTaskLabels)는 할 일 "수정"이다: 이력(직전 라벨 id)을 남기고, 라우트가 "update" 로 알린다.
// - 프로젝트 간 이동·스냅숏에서 쓰는 도우미(transferTaskLabels·readLabelState·restoreLabelState)도 여기 둔다.

export const LABEL_NAME_MAX = 30;
export const LABELS_PER_PROJECT_MAX = 50;

const LABEL_NOT_FOUND = "라벨을 찾을 수 없습니다.";
const TASK_NOT_FOUND = "할 일을 찾을 수 없습니다.";
const COLOR_ERROR = "라벨 색을 확인해 주세요.";

const fail = (status: 400 | 404, error: string): { ok: false; status: 400 | 404; error: string } => ({ ok: false, status, error });
const done = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

type LabelRow = { id: string; project_id: string; name: string; color: string; position: number; created_at: string };

const toView = (row: Pick<LabelRow, "id" | "name" | "color" | "position">): LabelView =>
  ({ id: row.id, name: row.name, color: row.color, position: row.position });

function normalizeName(name: string): TaskResult<string> {
  const trimmed = name.trim();
  if (trimmed.length > LABEL_NAME_MAX) return fail(400, `라벨 이름은 ${LABEL_NAME_MAX}자까지 쓸 수 있습니다.`);
  return done(trimmed);
}

/** 이 프로젝트의 라벨(순서대로). */
export async function listLabels(projectId: string): Promise<LabelView[]> {
  const rows = await all<LabelRow>(
    "SELECT id, name, color, position FROM project_labels WHERE project_id = ? ORDER BY position, created_at, id", projectId,
  );
  return rows.map(toView);
}

/** 라벨이 속한 프로젝트(없으면 null). 라우트가 권한을 보기 전에 쓴다(requireLabel). */
export async function getLabelProjectId(labelId: string): Promise<string | null> {
  const row = await get<{ project_id: string }>("SELECT project_id FROM project_labels WHERE id = ?", labelId);
  return row?.project_id ?? null;
}

async function loadLabel(access: ProjectAccess, labelId: string) {
  return get<LabelRow>("SELECT * FROM project_labels WHERE id = ? AND project_id = ?", labelId, access.projectId);
}

/** 멤버 누구나. 맨 끝에 더한다. 이름은 비어도 된다(색만 있는 라벨). */
export async function createLabel(access: ProjectAccess, input: { name: string; color: string }): Promise<TaskResult<string>> {
  const name = normalizeName(input.name);
  if (!name.ok) return name;
  if (!isLabelColor(input.color)) return fail(400, COLOR_ERROR);
  const id = randomUUID();
  const result = await transaction(async (): Promise<TaskResult<string>> => {
    await lockProject(access.projectId);
    const stats = await get<{ n: number; m: number | null }>(
      "SELECT COUNT(*) AS n, MAX(position) AS m FROM project_labels WHERE project_id = ?", access.projectId,
    );
    if (Number(stats?.n ?? 0) >= LABELS_PER_PROJECT_MAX) return fail(400, `라벨은 프로젝트마다 ${LABELS_PER_PROJECT_MAX}개까지 만들 수 있습니다.`);
    const position = stats?.m === null || stats?.m === undefined ? 0 : Number(stats.m) + 1;
    await run(
      "INSERT INTO project_labels (id, project_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id, access.projectId, name.value, input.color, position, new Date().toISOString(),
    );
    return done(id);
  });
  if (result.ok) await recordAction(access.projectId, access.user, "라벨을 만들었습니다", "label", id, { name: name.value, color: input.color });
  return result;
}

/** 멤버 누구나. 이름·색을 바꾼다. 바뀐 게 없으면 아무것도 쓰지 않는다. */
export async function updateLabel(
  access: ProjectAccess,
  labelId: string,
  patch: { name?: string; color?: string },
): Promise<TaskResult<{ changed: boolean }>> {
  let name: string | undefined;
  if (patch.name !== undefined) {
    const parsed = normalizeName(patch.name);
    if (!parsed.ok) return parsed;
    name = parsed.value;
  }
  if (patch.color !== undefined && !isLabelColor(patch.color)) return fail(400, COLOR_ERROR);
  const label = await loadLabel(access, labelId);
  if (!label) return fail(404, LABEL_NOT_FOUND);
  const nextName = name ?? label.name;
  const nextColor = patch.color ?? label.color;
  if (nextName === label.name && nextColor === label.color) return done({ changed: false });
  await run("UPDATE project_labels SET name = ?, color = ? WHERE id = ? AND project_id = ?", nextName, nextColor, labelId, access.projectId);
  await recordAction(access.projectId, access.user, "라벨을 고쳤습니다", "label", labelId, { name: nextName, color: nextColor });
  return done({ changed: true });
}

/** 멤버 누구나. 붙어 있던 할 일에서도 떨어진다(CASCADE). 이력·알림은 남기지 않는다(정의 변경). */
export async function deleteLabel(access: ProjectAccess, labelId: string): Promise<TaskResult> {
  // 같은 프로젝트의 라벨 붙이기(setTaskLabels)와 줄을 세운다 — 확인한 라벨이 붙이는 사이 사라져 FK 오류가 나지 않게.
  const result = await transaction(async (): Promise<TaskResult<string>> => {
    await lockProject(access.projectId);
    const label = await loadLabel(access, labelId);
    if (!label) return fail(404, LABEL_NOT_FOUND);
    await run("DELETE FROM project_labels WHERE id = ? AND project_id = ?", labelId, access.projectId);
    return done(label.name);
  });
  if (!result.ok) return result;
  await recordAction(access.projectId, access.user, "라벨을 지웠습니다", "label", labelId, { name: result.value });
  return done(undefined);
}

/** 할 일에 붙은 라벨 id(라벨 순서). */
export async function taskLabelIds(taskId: string): Promise<string[]> {
  const rows = await all<{ label_id: string }>(
    `SELECT tl.label_id FROM task_labels tl JOIN project_labels l ON l.id = tl.label_id
      WHERE tl.task_id = ? ORDER BY l.position, l.created_at, l.id`,
    taskId,
  );
  return rows.map((row) => row.label_id);
}

/**
 * 멤버 누구나. 할 일의 라벨을 정확히 labelIds 로 맞춘다(중복은 하나로). 이 프로젝트의 라벨이 아닌 id 가 있으면 400.
 * 바뀌면 다른 수정처럼 직전 상태를 이력으로 남기고 마지막 수정자를 갱신한다. 알림("update")은 라우트가 changed 를 보고 보낸다.
 */
export async function setTaskLabels(
  access: ProjectAccess,
  taskId: string,
  labelIds: string[],
  when: Date = new Date(),
): Promise<TaskResult<{ changed: boolean }>> {
  const wanted = [...new Set(labelIds)];
  const result = await transaction(async (): Promise<TaskResult<{ changed: boolean }>> => {
    await lockProject(access.projectId);
    if (wanted.length > 0) {
      const known = await all<{ id: string }>(
        `SELECT id FROM project_labels WHERE project_id = ? AND id IN (${wanted.map(() => "?").join(", ")})`, access.projectId, ...wanted,
      );
      if (known.length !== wanted.length) return fail(400, "이 프로젝트의 라벨만 붙일 수 있습니다.");
    }
    const task = await get<{ id: string }>(
      "SELECT id FROM tasks WHERE id = ? AND project_id = ? AND deleted_at IS NULL", taskId, access.projectId,
    );
    if (!task) return fail(404, TASK_NOT_FOUND);
    const before = await taskLabelIds(taskId);
    const added = wanted.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !wanted.includes(id));
    if (added.length === 0 && removed.length === 0) return done({ changed: false });

    const at = when.toISOString();
    await recordRevisionIfNeeded(taskId, access.user.id, when); // 쓰기 전에: 고치기 직전 라벨을 이력으로
    for (const id of removed) await run("DELETE FROM task_labels WHERE task_id = ? AND label_id = ?", taskId, id);
    for (const id of added) await run("INSERT INTO task_labels (task_id, label_id) VALUES (?, ?)", taskId, id);
    await run("UPDATE tasks SET last_editor_id = ?, last_edited_at = ?, updated_at = ? WHERE id = ?", access.user.id, at, at, taskId);
    return done({ changed: true });
  });
  if (result.ok && result.value.changed) await recordAction(access.projectId, access.user, "할 일의 라벨을 바꿨습니다", "task", taskId);
  return result;
}

// 프로젝트 간 이동 ---------------------------------------------------------------------

/** 이동할 때 라벨을 맞춰 볼 열쇠: 이름이 있으면 이름(앞뒤 공백 빼고 대소문자 무시), 없으면 색. */
export function labelMatchKey(label: { name: string; color: string }): string {
  const name = label.name.trim().toLocaleLowerCase("ko");
  return name ? `name:${name}` : `color:${label.color}`;
}

/**
 * transferTask 의 트랜잭션 안에서 부른다(할 일의 project_id 를 바꾸기 전이든 뒤든 상관없다).
 * 붙어 있던 라벨마다 대상 프로젝트에서 같은 열쇠(labelMatchKey)의 라벨을 찾아(여럿이면 앞의 것) 바꿔 붙이고, 없으면 뗀다.
 */
export async function transferTaskLabels(taskId: string, targetProjectId: string): Promise<void> {
  const current = await all<{ name: string; color: string }>(
    `SELECT l.name, l.color FROM task_labels tl JOIN project_labels l ON l.id = tl.label_id
      WHERE tl.task_id = ? ORDER BY l.position, l.id`,
    taskId,
  );
  await run("DELETE FROM task_labels WHERE task_id = ?", taskId);
  if (current.length === 0) return;
  const byKey = new Map<string, string>();
  for (const label of await listLabels(targetProjectId)) {
    const key = labelMatchKey(label);
    if (!byKey.has(key)) byKey.set(key, label.id);
  }
  const matched = new Set(current.flatMap((label) => byKey.get(labelMatchKey(label)) ?? []));
  for (const id of matched) await run("INSERT INTO task_labels (task_id, label_id) VALUES (?, ?)", taskId, id);
}

// 스냅숏 -------------------------------------------------------------------------------

export type LabelSnapshot = {
  labels: { id: string; name: string; color: string; position: number; created_at: string }[];
  taskLabels: { task_id: string; label_id: string }[];
};

/** 스냅숏에 담을 라벨 정의와, 삭제 표시되지 않은 할 일에 붙은 라벨(project-data 의 readStateLocked 안에서 부른다). */
export async function readLabelState(projectId: string): Promise<LabelSnapshot> {
  return {
    labels: await all(
      "SELECT id, name, color, position, created_at FROM project_labels WHERE project_id = ? ORDER BY position, id", projectId,
    ),
    taskLabels: await all(
      `SELECT tl.task_id, tl.label_id FROM task_labels tl JOIN tasks t ON t.id = tl.task_id
        WHERE t.project_id = ? AND t.deleted_at IS NULL ORDER BY tl.task_id, tl.label_id`,
      projectId,
    ),
  };
}

/**
 * 스냅숏의 라벨로 되돌린다(restoreSnapshot 의 트랜잭션 안, 할 일을 되살린 뒤에 부른다).
 * 라벨 정의를 스냅숏대로 넣거나 고치고, 스냅숏에 없는 지금의 라벨은 지운다(붙어 있던 할 일에서도 떨어진다).
 * 되살린 할 일(restoredTaskIds)의 라벨은 스냅숏 그대로 다시 붙인다.
 * 라벨이 생기기 전의 스냅숏(labels 가 없다)이면 아무것도 하지 않는다 — 그때 라벨이 어땠는지 모르니 지금 것을 둔다.
 */
export async function restoreLabelState(projectId: string, state: Partial<LabelSnapshot>, restoredTaskIds: Set<string>): Promise<void> {
  if (!Array.isArray(state.labels)) return;
  const existing = new Set(
    (await all<{ id: string }>("SELECT id FROM project_labels WHERE project_id = ?", projectId)).map((row) => row.id),
  );
  const keep = new Set<string>();
  for (const label of state.labels) {
    if (!isLabelColor(label.color)) continue;
    keep.add(label.id);
    if (existing.has(label.id)) {
      await run(
        "UPDATE project_labels SET name = ?, color = ?, position = ? WHERE id = ? AND project_id = ?",
        label.name, label.color, label.position, label.id, projectId,
      );
    } else if (!(await get("SELECT 1 FROM project_labels WHERE id = ?", label.id))) {
      await run(
        "INSERT INTO project_labels (id, project_id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        label.id, projectId, label.name, label.color, label.position, label.created_at,
      );
    } else {
      keep.delete(label.id); // 같은 id 가 다른 프로젝트에 있다(있을 수 없지만 남의 것은 건드리지 않는다).
    }
  }
  for (const id of existing) {
    if (!keep.has(id)) await run("DELETE FROM project_labels WHERE id = ? AND project_id = ?", id, projectId);
  }
  for (const taskId of restoredTaskIds) await run("DELETE FROM task_labels WHERE task_id = ?", taskId);
  for (const row of state.taskLabels ?? []) {
    if (restoredTaskIds.has(row.task_id) && keep.has(row.label_id)) {
      await run("INSERT INTO task_labels (task_id, label_id) VALUES (?, ?) ON CONFLICT DO NOTHING", row.task_id, row.label_id);
    }
  }
}
