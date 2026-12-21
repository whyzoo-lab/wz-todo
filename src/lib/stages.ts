import { randomUUID } from "node:crypto";
import { all, get, lockProject, run, transaction } from "@/lib/db";
import { recordAction } from "@/lib/project-data";
import type { ProjectAccess } from "@/lib/types";

// 단계(스테이지). 단계를 만들고 고치고 옮기는 일은 프로젝트에 접근할 수 있는 사람(멤버 또는 사이트 관리자) 누구나 한다 —
// getProjectAccess 가 null 이 아니라는 것 자체가 그 조건이라 여기서는 따로 권한을 보지 않는다.
// position 은 같은 열(grid_col) 안에서의 순서다(0부터).

const DEFAULT_COLOR = "#64748b";

/** 단계 색: `#rrggbb`. 라우트 검증에 쓴다. */
export const STAGE_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

// 프로젝트 행을 먼저 잠가 같은 프로젝트의 단계 변경이 동시에 일어나도 순서 번호가 겹치지 않게 한다.
// 잠금은 db.ts 한 곳에 있다. 여러 모듈이 여기서 가져가므로 그대로 다시 내보낸다.
export { lockProject };

type StageRow = { id: string; grid_col: number; position: number };

async function findStage(projectId: string, stageId: string) {
  return get<StageRow>("SELECT id, grid_col, position FROM stages WHERE id = ? AND project_id = ?", stageId, projectId);
}

/** 열 안의 position 을 0..n-1 로 다시 매긴다(이미 맞으면 건드리지 않는다). */
async function compactColumn(projectId: string, gridCol: number) {
  const rows = await all<{ id: string; position: number }>(
    "SELECT id, position FROM stages WHERE project_id = ? AND grid_col = ? ORDER BY position, id", projectId, gridCol,
  );
  for (const [index, row] of rows.entries()) {
    if (row.position !== index) await run("UPDATE stages SET position = ? WHERE id = ?", index, row.id);
  }
}

/** 단계가 속한 프로젝트. 라우트가 권한을 보기 전에 어느 프로젝트인지 알아내는 데 쓴다. */
export async function getStageProjectId(stageId: string): Promise<string | null> {
  const row = await get<{ project_id: string }>("SELECT project_id FROM stages WHERE id = ?", stageId);
  return row?.project_id ?? null;
}

/** gridCol 을 주면 그 열의 맨 아래에, 안 주면 맨 오른쪽에 새 열로 만든다. */
export async function createStage(
  access: ProjectAccess,
  input: { name: string; color?: string; gridCol?: number },
): Promise<string> {
  const id = randomUUID();
  await transaction(async () => {
    await lockProject(access.projectId);
    let gridCol = input.gridCol;
    if (gridCol === undefined) {
      const last = await get<{ m: number | null }>("SELECT MAX(grid_col) AS m FROM stages WHERE project_id = ?", access.projectId);
      gridCol = last?.m === null || last?.m === undefined ? 0 : last.m + 1;
    }
    const bottom = await get<{ m: number | null }>(
      "SELECT MAX(position) AS m FROM stages WHERE project_id = ? AND grid_col = ?", access.projectId, gridCol,
    );
    const position = bottom?.m === null || bottom?.m === undefined ? 0 : bottom.m + 1;
    await run(
      "INSERT INTO stages (id, project_id, name, color, position, grid_col, is_done) VALUES (?, ?, ?, ?, ?, ?, 0)",
      id, access.projectId, input.name.trim(), input.color ?? DEFAULT_COLOR, position, gridCol,
    );
  });
  await recordAction(access.projectId, access.user, "단계를 추가했습니다", "stage", id);
  return id;
}

type StagePatch = { name?: string; color?: string };
type StageMove = { gridCol: number; index: number };

/**
 * 단계의 이름·색·완료 여부를 고치고(patch), 이어서 gridCol 열의 index 번째로 옮긴다(move; 범위를 넘으면 끝).
 * 둘 다 주면 한 트랜잭션에서 처리한다 — 하나만 반영된 채로 남지 않는다. 대상 열은 0..n-1 로 다시 매기고,
 * 다른 열에서 왔다면 떠난 열의 빈틈도 메운다. 이 프로젝트의 단계가 아니면 false.
 */
export async function changeStage(
  access: ProjectAccess,
  stageId: string,
  patch: StagePatch,
  move?: StageMove,
): Promise<boolean> {
  const outcome = await transaction(async () => {
    await lockProject(access.projectId);
    const stage = await findStage(access.projectId, stageId);
    if (!stage) return null;

    const sets: string[] = [];
    const values: (string | number)[] = [];
    if (patch.name !== undefined) { sets.push("name = ?"); values.push(patch.name.trim()); }
    if (patch.color !== undefined) { sets.push("color = ?"); values.push(patch.color); }
    if (sets.length > 0) {
      await run(`UPDATE stages SET ${sets.join(", ")} WHERE id = ? AND project_id = ?`, ...values, stageId, access.projectId);
    }

    if (move) {
      const others = await all<{ id: string }>(
        "SELECT id FROM stages WHERE project_id = ? AND grid_col = ? AND id <> ? ORDER BY position, id",
        access.projectId, move.gridCol, stageId,
      );
      const order = others.map((row) => row.id);
      order.splice(Math.min(Math.max(Math.trunc(move.index), 0), order.length), 0, stageId);
      for (const [position, id] of order.entries()) {
        await run("UPDATE stages SET grid_col = ?, position = ? WHERE id = ?", move.gridCol, position, id);
      }
      if (stage.grid_col !== move.gridCol) await compactColumn(access.projectId, stage.grid_col);
    }
    return { edited: sets.length > 0, moved: Boolean(move) };
  });
  if (!outcome) return false;
  if (outcome.edited || outcome.moved) {
    const action = outcome.edited && outcome.moved ? "단계를 수정하고 옮겼습니다" : outcome.moved ? "단계를 옮겼습니다" : "단계를 수정했습니다";
    await recordAction(access.projectId, access.user, action, "stage", stageId);
  }
  return true;
}

/** 이 프로젝트의 단계가 아니면 false. */
export async function updateStage(access: ProjectAccess, stageId: string, patch: StagePatch): Promise<boolean> {
  return changeStage(access, stageId, patch);
}

/** 이 프로젝트의 단계가 아니면 false. */
export async function moveStage(access: ProjectAccess, stageId: string, to: StageMove): Promise<boolean> {
  return changeStage(access, stageId, {}, to);
}

/**
 * 할 일이 남아 있는 단계, 그리고 프로젝트의 마지막 단계는 지우지 않는다.
 * 휴지통(삭제 표시) 할 일만 있으면 지우고, 그 할 일들은 가장 앞 단계(열·position 순)로 옮긴다.
 */
export async function deleteStage(
  access: ProjectAccess,
  stageId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await transaction(async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    await lockProject(access.projectId);
    const stage = await findStage(access.projectId, stageId);
    if (!stage) return { ok: false, error: "단계를 찾을 수 없습니다." };
    const live = await get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM tasks WHERE stage_id = ? AND deleted_at IS NULL", stageId,
    );
    if ((live?.n ?? 0) > 0) return { ok: false, error: "할 일이 남아 있는 단계는 지울 수 없습니다." };
    const first = await get<{ id: string }>(
      "SELECT id FROM stages WHERE project_id = ? AND id <> ? ORDER BY grid_col, position, id LIMIT 1", access.projectId, stageId,
    );
    if (!first) return { ok: false, error: "마지막 단계는 지울 수 없습니다." };
    await run("UPDATE tasks SET stage_id = ? WHERE stage_id = ?", first.id, stageId);
    await run("DELETE FROM stages WHERE id = ?", stageId);
    await compactColumn(access.projectId, stage.grid_col);
    return { ok: true };
  });
  if (result.ok) await recordAction(access.projectId, access.user, "단계를 지웠습니다", "stage", stageId);
  return result;
}
