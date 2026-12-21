import { afterEach, beforeEach, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { all, get, run } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import {
  addMember, createProject, deleteProject, listMembers, listProjects, ProjectRuleError, removeMember, updateProject,
} from "@/lib/projects";
import { writeUpload } from "@/lib/storage";
import type { SessionUser } from "@/lib/types";
import { insertRawTask, makeProject, makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

test("createProject makes owner membership and three default stages, last one is done", async () => {
  const owner = await makeUser();
  const projectId = await createProject(owner, { title: "  새 프로젝트 ", description: "설명" });

  const project = await get<{ title: string; description: string; created_by: string }>(
    "SELECT title, description, created_by FROM projects WHERE id = ?", projectId,
  );
  expect(project).toEqual({ title: "새 프로젝트", description: "설명", created_by: owner.id });

  expect(await all("SELECT user_id, role FROM project_members WHERE project_id = ?", projectId))
    .toEqual([{ user_id: owner.id, role: "owner" }]);

  const stages = await all<{ name: string; color: string; position: number; grid_col: number; is_done: number }>(
    "SELECT name, color, position, grid_col, is_done FROM stages WHERE project_id = ? ORDER BY grid_col", projectId,
  );
  expect(stages).toEqual([
    { name: "할 일", color: "#64748b", position: 0, grid_col: 0, is_done: 0 },
    { name: "진행 중", color: "#3b82f6", position: 0, grid_col: 1, is_done: 0 },
    { name: "완료", color: "#22c55e", position: 0, grid_col: 2, is_done: 1 },
  ]);
});

test("listProjects mine vs all", async () => {
  const alice = await makeUser();
  const bob = await makeUser();
  const admin = await makeUser({ role: "admin" });
  const a = await makeProject(alice, [bob]);
  const b = await makeProject(bob);
  const c = await makeProject(alice);
  await insertRawTask({ projectId: a.projectId, stageId: a.stageIds.todo, authorId: alice.id });
  await insertRawTask({ projectId: a.projectId, stageId: a.stageIds.todo, authorId: alice.id });
  await insertRawTask({ projectId: a.projectId, stageId: a.stageIds.done, authorId: alice.id, completedAt: new Date().toISOString() });
  await insertRawTask({ projectId: a.projectId, stageId: a.stageIds.todo, authorId: alice.id, deletedAt: new Date().toISOString() });

  const bobMine = await listProjects(bob, "mine");
  expect(bobMine.map((p) => p.id).sort()).toEqual([a.projectId, b.projectId].sort());
  const summary = bobMine.find((p) => p.id === a.projectId)!;
  expect(summary).toMatchObject({ memberCount: 2, openTaskCount: 2, isMember: true });
  expect(Object.keys(summary).sort()).toEqual(
    ["background", "description", "id", "isFavorite", "isMember", "memberCount", "openTaskCount", "title", "updatedAt"],
  );

  // 일반 회원이 all 을 요청해도 내 프로젝트만 돌려준다.
  expect((await listProjects(bob, "all")).map((p) => p.id).sort()).toEqual([a.projectId, b.projectId].sort());

  // 관리자: mine 은 멤버인 것만(없음), all 은 전부이고 멤버가 아닌 것은 isMember=false.
  expect(await listProjects(admin, "mine")).toEqual([]);
  const adminAll = await listProjects(admin, "all");
  expect(adminAll.map((p) => p.id).sort()).toEqual([a.projectId, b.projectId, c.projectId].sort());
  expect(adminAll.every((p) => p.isMember === false)).toBe(true);
});

test("addMember ignores pending and disabled users", async () => {
  const owner = await makeUser();
  const pending = await makeUser({ status: "pending" });
  const disabled = await makeUser({ status: "disabled" });
  const active = await makeUser();
  const { projectId } = await makeProject(owner);
  const access = await accessOf(projectId, owner);

  expect(await addMember(access, pending.id)).toBe(false);
  expect(await addMember(access, disabled.id)).toBe(false);
  expect(await addMember(access, randomUUID())).toBe(false);
  expect((await listMembers(projectId)).map((m) => m.id)).toEqual([owner.id]);

  expect(await addMember(access, active.id)).toBe(true);
  expect(await addMember(access, active.id)).toBe(false); // 이미 멤버면 무시
  expect(await addMember(access, owner.id)).toBe(false); // 소유자를 일반 멤버로 덮어쓰지 않는다
  const members = await listMembers(projectId);
  expect(members.map((m) => [m.id, m.role])).toEqual([[owner.id, "owner"], [active.id, "member"]]);
  expect(members[1]).toEqual({ id: active.id, name: active.name, email: active.email, role: "member" });
});

test("removing a member drops access, assignments and future notifications", async () => {
  const owner = await makeUser();
  const bob = await makeUser();
  const carol = await makeUser();
  const other = await makeProject(owner, [bob]);
  const { projectId, stageIds } = await makeProject(owner, [bob, carol]);
  const task = await insertRawTask({ projectId, stageId: stageIds.todo, authorId: owner.id, assigneeIds: [bob.id, carol.id] });
  const otherTask = await insertRawTask({ projectId: other.projectId, stageId: other.stageIds.todo, authorId: owner.id, assigneeIds: [bob.id] });

  await removeMember(await accessOf(projectId, owner), bob.id);

  expect(await getProjectAccess(projectId, bob)).toBeNull();
  const assignees = await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", task);
  expect(assignees.map((r) => r.user_id)).toEqual([carol.id]);
  // 다른 프로젝트의 담당 지정과 멤버십은 그대로다.
  expect(await all("SELECT 1 FROM task_assignees WHERE task_id = ? AND user_id = ?", otherTask, bob.id)).toHaveLength(1);
  expect(await getProjectAccess(other.projectId, bob)).not.toBeNull();
});

test("last owner cannot be removed", async () => {
  const owner = await makeUser();
  const member = await makeUser();
  const { projectId } = await makeProject(owner, [member]);
  const access = await accessOf(projectId, owner);

  await expect(removeMember(access, owner.id)).rejects.toThrow(ProjectRuleError);
  await expect(removeMember(access, owner.id)).rejects.toThrow("마지막 소유자는 제외할 수 없습니다.");
  expect((await listMembers(projectId)).map((m) => m.id)).toEqual([owner.id, member.id]);

  // 소유자가 둘이면 한 명은 나갈 수 있다.
  await run("UPDATE project_members SET role = 'owner' WHERE project_id = ? AND user_id = ?", projectId, member.id);
  await removeMember(access, owner.id);
  expect((await listMembers(projectId)).map((m) => m.id)).toEqual([member.id]);

  // 멤버가 아닌 사람을 빼는 것은 조용히 무시한다.
  await removeMember(await accessOf(projectId, member), randomUUID());
});

test("members who may not manage cannot change the project", async () => {
  const owner = await makeUser();
  const member = await makeUser();
  const target = await makeUser();
  const { projectId } = await makeProject(owner, [member]);
  const memberAccess = await accessOf(projectId, member);
  await expect(addMember(memberAccess, target.id)).rejects.toThrow("권한이 없습니다.");
  await expect(removeMember(memberAccess, owner.id)).rejects.toThrow("권한이 없습니다.");
  await expect(updateProject(memberAccess, { title: "바꿈" })).rejects.toThrow("권한이 없습니다.");
  await expect(deleteProject(memberAccess)).rejects.toThrow("권한이 없습니다.");
});

test("updateProject changes only the given fields", async () => {
  const owner = await makeUser();
  const { projectId } = await makeProject(owner);
  const access = await accessOf(projectId, owner);
  const before = await get<{ title: string; updated_at: string }>("SELECT title, updated_at FROM projects WHERE id = ?", projectId);
  await new Promise((resolve) => setTimeout(resolve, 5));

  await updateProject(access, { description: "새 설명", background: "ocean" });
  const row = await get<{ title: string; description: string; background: string; updated_at: string }>(
    "SELECT title, description, background, updated_at FROM projects WHERE id = ?", projectId,
  );
  expect(row).toMatchObject({ title: before!.title, description: "새 설명", background: "ocean" });
  expect(row!.updated_at > before!.updated_at).toBe(true);

  await updateProject(access, { title: " 새 이름 " });
  expect((await get<{ title: string }>("SELECT title FROM projects WHERE id = ?", projectId))!.title).toBe("새 이름");
});

let uploadRoot = "";
beforeEach(() => { uploadRoot = mkdtempSync(path.join(tmpdir(), "wztodo-up-")); process.env.UPLOAD_DIR = uploadRoot; });
afterEach(() => { rmSync(uploadRoot, { recursive: true, force: true }); delete process.env.UPLOAD_DIR; });

test("deleteProject removes rows and uploaded files", async () => {
  const owner = await makeUser();
  const keep = await makeProject(owner);
  const { projectId, stageIds } = await makeProject(owner);
  const fileId = randomUUID();
  const storedName = `${fileId}.txt`;
  await writeUpload(storedName, Buffer.from("hello"));
  await run(
    "INSERT INTO files (id, project_id, original_name, stored_name, mime_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    fileId, projectId, "a.txt", storedName, "text/plain", 5, new Date().toISOString(),
  );
  await insertRawTask({ projectId, stageId: stageIds.todo, authorId: owner.id, fileId, assigneeIds: [owner.id] });
  expect(existsSync(path.join(uploadRoot, storedName))).toBe(true);

  await deleteProject(await accessOf(projectId, owner));

  expect(existsSync(path.join(uploadRoot, storedName))).toBe(false);
  expect(await all("SELECT 1 FROM projects WHERE id = ?", projectId)).toHaveLength(0);
  for (const table of ["stages", "tasks", "files", "project_members"]) {
    expect(await all(`SELECT 1 FROM ${table} WHERE project_id = ?`, projectId)).toHaveLength(0);
  }
  expect(await all("SELECT 1 FROM task_assignees")).toHaveLength(0);
  // 다른 프로젝트는 건드리지 않는다.
  expect(await getProjectAccess(keep.projectId, owner)).not.toBeNull();
});
