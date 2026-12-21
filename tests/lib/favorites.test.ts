import { beforeEach, expect, test } from "vitest";
import { all, get, getDriver, run } from "@/lib/db";
import { isProjectFavorite, setProjectFavorite } from "@/lib/favorites";
import { getProjectAccess } from "@/lib/permissions";
import { getProjectPayload } from "@/lib/project-data";
import { deleteProject, listProjects, removeMember } from "@/lib/projects";
import { applySchema } from "@/lib/schema";
import type { SessionUser } from "@/lib/types";
import { makeProject, makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

/** 프로젝트 순서를 정한다(updated_at 이 클수록 최근). */
async function touch(projectId: string, at: string) {
  await run("UPDATE projects SET updated_at = ? WHERE id = ?", at, projectId);
}

test("schema: project_favorites 표가 있고, 두 번 적용해도 그대로(멱등)", async () => {
  const d = await getDriver();
  expect((await d.columns("project_favorites")).sort()).toEqual(["created_at", "project_id", "user_id"]);
  await applySchema(d);
  await applySchema(d);
  expect((await d.columns("project_favorites")).length).toBe(3);
});

test("즐겨찾기 켜기·끄기: 여러 번 해도 한 행(멱등), 회원마다 따로", async () => {
  const alice = await makeUser();
  const bob = await makeUser();
  const { projectId } = await makeProject(alice, [bob]);
  const asAlice = await accessOf(projectId, alice);

  await setProjectFavorite(asAlice, true);
  await setProjectFavorite(asAlice, true);
  expect(await all("SELECT user_id FROM project_favorites WHERE project_id = ?", projectId)).toEqual([{ user_id: alice.id }]);
  expect(await isProjectFavorite(alice.id, projectId)).toBe(true);
  expect(await isProjectFavorite(bob.id, projectId)).toBe(false);

  await setProjectFavorite(asAlice, false);
  await setProjectFavorite(asAlice, false);
  expect(await isProjectFavorite(alice.id, projectId)).toBe(false);
  expect(await all("SELECT user_id FROM project_favorites")).toEqual([]);
});

test("listProjects: isFavorite 를 싣고 즐겨찾기한 프로젝트가 먼저(그 안에서는 최근 순)", async () => {
  const alice = await makeUser();
  const bob = await makeUser();
  const a = await makeProject(alice, [bob]);
  const b = await makeProject(alice, [bob]);
  const c = await makeProject(alice, [bob]);
  await touch(a.projectId, "2026-10-01T00:00:00.000Z");
  await touch(b.projectId, "2026-10-02T00:00:00.000Z");
  await touch(c.projectId, "2026-10-03T00:00:00.000Z");

  expect((await listProjects(alice, "mine")).map((p) => p.id)).toEqual([c.projectId, b.projectId, a.projectId]);

  await setProjectFavorite(await accessOf(a.projectId, alice), true);
  await setProjectFavorite(await accessOf(b.projectId, alice), true);
  const mine = await listProjects(alice, "mine");
  expect(mine.map((p) => [p.id, p.isFavorite])).toEqual([
    [b.projectId, true], [a.projectId, true], [c.projectId, false],
  ]);
  // 밥에게는 alice 의 즐겨찾기가 보이지 않는다.
  expect((await listProjects(bob, "mine")).map((p) => p.isFavorite)).toEqual([false, false, false]);
});

test("관리자 '전체'에서도 즐겨찾기가 먼저 — 멤버가 아니어도 들어갈 수 있는 프로젝트라 별표할 수 있다", async () => {
  const owner = await makeUser();
  const admin = await makeUser({ role: "admin" });
  const a = await makeProject(owner);
  const b = await makeProject(owner);
  await touch(a.projectId, "2026-10-01T00:00:00.000Z");
  await touch(b.projectId, "2026-10-02T00:00:00.000Z");
  await setProjectFavorite(await accessOf(a.projectId, admin), true);
  expect((await listProjects(admin, "all")).map((p) => [p.id, p.isFavorite])).toEqual([[a.projectId, true], [b.projectId, false]]);
  expect(await listProjects(admin, "mine")).toEqual([]);
});

test("멤버에서 빠지면 그 즐겨찾기는 목록에 나오지 않는다, 프로젝트를 지우면 행도 지워진다", async () => {
  const owner = await makeUser();
  const bob = await makeUser();
  const { projectId } = await makeProject(owner, [bob]);
  await setProjectFavorite(await accessOf(projectId, bob), true);
  await setProjectFavorite(await accessOf(projectId, owner), true);

  await removeMember(await accessOf(projectId, owner), bob.id);
  expect(await listProjects(bob, "mine")).toEqual([]);

  await deleteProject(await accessOf(projectId, owner));
  expect(await get("SELECT 1 AS found FROM project_favorites WHERE project_id = ?", projectId)).toBeUndefined();
});

test("보드 payload 의 viewer.isFavorite", async () => {
  const owner = await makeUser();
  const { projectId } = await makeProject(owner);
  const access = await accessOf(projectId, owner);
  expect((await getProjectPayload(access)).viewer.isFavorite).toBe(false);
  await setProjectFavorite(access, true);
  expect((await getProjectPayload(access)).viewer.isFavorite).toBe(true);
});
