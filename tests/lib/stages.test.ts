import { beforeEach, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { all, get, run } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import { changeStage, createStage, deleteStage, getStageProjectId, moveStage, updateStage } from "@/lib/stages";
import { insertRawTask, makeProject, makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

async function setup() {
  const owner = await makeUser();
  const project = await makeProject(owner);
  const access = (await getProjectAccess(project.projectId, owner))!;
  return { owner, access, ...project };
}

async function column(projectId: string, gridCol: number) {
  return all<{ id: string; name: string; position: number }>(
    "SELECT id, name, position FROM stages WHERE project_id = ? AND grid_col = ? ORDER BY position", projectId, gridCol,
  );
}

test("createStage appends to the given column, or opens a new one at the end", async () => {
  const { access, projectId } = await setup();

  const stacked = await createStage(access, { name: " 검토 ", color: "#ff0000", gridCol: 1 });
  expect(await get("SELECT name, color, grid_col, position, is_done FROM stages WHERE id = ?", stacked))
    .toEqual({ name: "검토", color: "#ff0000", grid_col: 1, position: 1, is_done: 0 });

  const fresh = await createStage(access, { name: "보류" });
  expect(await get("SELECT color, grid_col, position FROM stages WHERE id = ?", fresh))
    .toEqual({ color: "#64748b", grid_col: 3, position: 0 });

  expect((await column(projectId, 1)).map((s) => s.name)).toEqual(["진행 중", "검토"]);
});

test("a site admin who is not a member may edit stages", async () => {
  const { projectId, stageIds } = await setup();
  const admin = await makeUser({ role: "admin" });
  const access = (await getProjectAccess(projectId, admin))!;
  expect(access.membership).toBeNull();
  await updateStage(access, stageIds.todo, { name: "백로그" });
  expect((await get<{ name: string }>("SELECT name FROM stages WHERE id = ?", stageIds.todo))!.name).toBe("백로그");
});

test("updateStage changes only the given fields and stays inside its project", async () => {
  const { access, stageIds } = await setup();
  expect(await updateStage(access, stageIds.doing, { color: "#123456" })).toBe(true);
  expect(await get("SELECT name, color FROM stages WHERE id = ?", stageIds.doing))
    .toEqual({ name: "진행 중", color: "#123456" });

  // 다른 프로젝트의 단계는 고칠 수 없다.
  const otherOwner = await makeUser();
  const other = await makeProject(otherOwner);
  expect(await updateStage(access, other.stageIds.todo, { name: "침입" })).toBe(false);
  expect((await get<{ name: string }>("SELECT name FROM stages WHERE id = ?", other.stageIds.todo))!.name).toBe("할 일");
  expect(await getStageProjectId(other.stageIds.todo)).toBe(other.projectId);
  expect(await getStageProjectId(randomUUID())).toBeNull();
});

test("deleting a stage with live tasks is refused", async () => {
  const { owner, access, projectId, stageIds } = await setup();
  const live = await insertRawTask({ projectId, stageId: stageIds.doing, authorId: owner.id });

  expect(await deleteStage(access, stageIds.doing)).toEqual({ ok: false, error: "할 일이 남아 있는 단계는 지울 수 없습니다." });
  expect(await all("SELECT 1 FROM stages WHERE id = ?", stageIds.doing)).toHaveLength(1);

  // 완료된 할 일도 삭제 표시가 없으면 남아 있는 것이다.
  await insertRawTask({ projectId, stageId: stageIds.done, authorId: owner.id, completedAt: new Date().toISOString() });
  expect((await deleteStage(access, stageIds.done)).ok).toBe(false);

  // 휴지통(삭제 표시) 할 일만 남으면 지워지고, 그 할 일들은 position 이 가장 앞인 단계로 옮겨진다.
  await run("UPDATE tasks SET deleted_at = ? WHERE id = ?", new Date().toISOString(), live);
  const trashed = await insertRawTask({ projectId, stageId: stageIds.doing, authorId: owner.id, deletedAt: new Date().toISOString() });
  expect(await deleteStage(access, stageIds.doing)).toEqual({ ok: true });
  expect(await all("SELECT 1 FROM stages WHERE id = ?", stageIds.doing)).toHaveLength(0);
  for (const id of [live, trashed]) {
    expect((await get<{ stage_id: string }>("SELECT stage_id FROM tasks WHERE id = ?", id))!.stage_id).toBe(stageIds.todo);
  }
});

test("deleteStage keeps the last stage and rejects unknown stages", async () => {
  const { access, projectId, stageIds } = await setup();
  expect(await deleteStage(access, randomUUID())).toEqual({ ok: false, error: "단계를 찾을 수 없습니다." });
  expect((await deleteStage(access, stageIds.todo)).ok).toBe(true);
  expect((await deleteStage(access, stageIds.doing)).ok).toBe(true);
  expect(await deleteStage(access, stageIds.done)).toEqual({ ok: false, error: "마지막 단계는 지울 수 없습니다." });
  expect(await all("SELECT 1 FROM stages WHERE project_id = ?", projectId)).toHaveLength(1);
});

test("deleting a stage closes the gap in its column", async () => {
  const { access, projectId } = await setup();
  const a = await createStage(access, { name: "A", gridCol: 0 });
  await createStage(access, { name: "B", gridCol: 0 });
  await createStage(access, { name: "C", gridCol: 0 });
  await deleteStage(access, a);
  expect((await column(projectId, 0)).map((s) => [s.name, s.position])).toEqual([["할 일", 0], ["B", 1], ["C", 2]]);
});

test("moveStage renumbers positions inside the target grid column", async () => {
  const { access, projectId, stageIds } = await setup();
  const x = await createStage(access, { name: "X", gridCol: 0 });
  const y = await createStage(access, { name: "Y", gridCol: 0 });
  expect((await column(projectId, 0)).map((s) => s.name)).toEqual(["할 일", "X", "Y"]);

  // 같은 열 안에서 맨 앞으로.
  expect(await moveStage(access, y, { gridCol: 0, index: 0 })).toBe(true);
  expect((await column(projectId, 0)).map((s) => [s.name, s.position])).toEqual([["Y", 0], ["할 일", 1], ["X", 2]]);

  // 다른 열의 가운데로: 대상 열은 0..n-1 로 다시 매겨지고 원래 열의 빈틈도 메워진다.
  expect(await moveStage(access, x, { gridCol: 1, index: 0 })).toBe(true);
  expect((await column(projectId, 1)).map((s) => [s.name, s.position])).toEqual([["X", 0], ["진행 중", 1]]);
  expect((await column(projectId, 0)).map((s) => [s.name, s.position])).toEqual([["Y", 0], ["할 일", 1]]);

  // 범위를 넘는 index 는 끝으로, 아직 없는 열로 옮기면 새 열이 생긴다.
  expect(await moveStage(access, stageIds.todo, { gridCol: 1, index: 99 })).toBe(true);
  expect((await column(projectId, 1)).map((s) => [s.name, s.position])).toEqual([["X", 0], ["진행 중", 1], ["할 일", 2]]);
  expect(await moveStage(access, y, { gridCol: 7, index: 0 })).toBe(true);
  expect((await column(projectId, 7)).map((s) => [s.name, s.position])).toEqual([["Y", 0]]);
  expect(await column(projectId, 0)).toEqual([]);
});

test("moveStage refuses stages from another project", async () => {
  const { access } = await setup();
  const other = await makeProject(await makeUser());
  expect(await moveStage(access, other.stageIds.todo, { gridCol: 0, index: 0 })).toBe(false);
});

test("changeStage edits and moves in one call, and touches nothing for a foreign stage", async () => {
  const { access, projectId, stageIds } = await setup();
  expect(await changeStage(access, stageIds.done, { name: "마감", color: "#111111" }, { gridCol: 0, index: 0 })).toBe(true);
  expect((await column(projectId, 0)).map((s) => s.name)).toEqual(["마감", "할 일"]);
  expect(await get("SELECT color FROM stages WHERE id = ?", stageIds.done)).toEqual({ color: "#111111" });
  expect(await column(projectId, 2)).toHaveLength(0);

  const other = await makeProject(await makeUser());
  expect(await changeStage(access, other.stageIds.todo, { name: "침입" }, { gridCol: 0, index: 0 })).toBe(false);
  expect((await get<{ name: string; grid_col: number }>("SELECT name, grid_col FROM stages WHERE id = ?", other.stageIds.todo)))
    .toEqual({ name: "할 일", grid_col: 0 });
});
