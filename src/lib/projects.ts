import { randomUUID } from "node:crypto";
import { all, get, lockProject, run, transaction } from "@/lib/db";
import { notifyProject } from "@/lib/events";
import { canManageProject } from "@/lib/permissions";
import { recordAction } from "@/lib/project-data";
import { removeUpload } from "@/lib/storage";
import type { MemberRole, MemberView, ProjectAccess, ProjectSummary, SessionUser } from "@/lib/types";

// 프로젝트와 멤버십. 단계는 stages.ts. next/headers 를 쓰지 않는다.

/** 규칙 때문에 할 수 없는 일(예: 마지막 소유자 제외). 라우트는 이것을 409 로 돌려준다. */
export class ProjectRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectRuleError";
  }
}

const now = () => new Date().toISOString();

// 새 프로젝트의 기본 단계. 열(grid_col) 하나에 단계 하나씩이라 position 은 모두 0 이다.
const DEFAULT_STAGES = [
  { name: "할 일", color: "#64748b", isDone: 0 },
  { name: "진행 중", color: "#3b82f6", isDone: 0 },
  { name: "완료", color: "#22c55e", isDone: 1 },
];

function assertCanManage(access: ProjectAccess) {
  if (!canManageProject(access)) throw new Error("프로젝트를 관리할 권한이 없습니다.");
}

export async function createProject(user: SessionUser, input: { title: string; description?: string }): Promise<string> {
  const id = randomUUID();
  const at = now();
  await transaction(async () => {
    await run(
      "INSERT INTO projects (id, title, description, background, created_by, created_at, updated_at) VALUES (?, ?, ?, 'default', ?, ?, ?)",
      id, input.title.trim(), (input.description ?? "").trim(), user.id, at, at,
    );
    await run("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)", id, user.id, at);
    for (const [column, stage] of DEFAULT_STAGES.entries()) {
      await run(
        "INSERT INTO stages (id, project_id, name, color, position, grid_col, is_done) VALUES (?, ?, ?, ?, 0, ?, ?)",
        randomUUID(), id, stage.name, stage.color, column, stage.isDone,
      );
    }
  });
  return id;
}

type SummaryRow = {
  id: string; title: string; description: string; background: string; updated_at: string;
  member_count: number; open_task_count: number; is_member: number; is_favorite: number;
};

/**
 * `all` 은 사이트 관리자만 — 일반 회원이 요청해도 내 프로젝트만 돌려준다.
 * 보는 사람이 별표한 프로젝트가 먼저, 그 안에서(그리고 나머지도) 최근에 바뀐 순.
 */
export async function listProjects(user: SessionUser, scope: "mine" | "all"): Promise<ProjectSummary[]> {
  const everything = scope === "all" && user.role === "admin";
  const rows = await all<SummaryRow>(
    `SELECT p.id, p.title, p.description, p.background, p.updated_at,
            (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS member_count,
            (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.deleted_at IS NULL AND t.completed_at IS NULL) AS open_task_count,
            (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id AND m.user_id = ?) AS is_member,
            (SELECT COUNT(*) FROM project_favorites f WHERE f.project_id = p.id AND f.user_id = ?) AS is_favorite
       FROM projects p
      ${everything ? "" : "WHERE p.id IN (SELECT project_id FROM project_members WHERE user_id = ?)"}
      ORDER BY is_favorite DESC, p.updated_at DESC, p.title, p.id`,
    ...(everything ? [user.id, user.id] : [user.id, user.id, user.id]),
  );
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    background: row.background,
    memberCount: row.member_count,
    openTaskCount: row.open_task_count,
    isMember: row.is_member > 0,
    updatedAt: row.updated_at,
    isFavorite: Number(row.is_favorite) > 0,
  }));
}

export async function updateProject(
  access: ProjectAccess,
  patch: { title?: string; description?: string; background?: string },
): Promise<void> {
  assertCanManage(access);
  const sets: string[] = [];
  const values: string[] = [];
  if (patch.title !== undefined) { sets.push("title = ?"); values.push(patch.title.trim()); }
  if (patch.description !== undefined) { sets.push("description = ?"); values.push(patch.description.trim()); }
  if (patch.background !== undefined) { sets.push("background = ?"); values.push(patch.background); }
  if (sets.length === 0) return;
  await run(`UPDATE projects SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...values, now(), access.projectId);
  await recordAction(access.projectId, access.user, "프로젝트 정보를 수정했습니다", "project", access.projectId);
}

/** 프로젝트와 딸린 행(단계·할 일·댓글·알림 …)은 ON DELETE CASCADE 로 지워지고, 올린 파일은 따로 지운다. */
export async function deleteProject(access: ProjectAccess): Promise<void> {
  assertCanManage(access);
  const files = await all<{ stored_name: string }>("SELECT stored_name FROM files WHERE project_id = ?", access.projectId);
  await run("DELETE FROM projects WHERE id = ?", access.projectId);
  // 행이 지워진 뒤에 파일을 지운다 — 그 반대 순서로 하다 실패하면 파일 없는 첨부가 남는다.
  await Promise.all(files.map((file) => removeUpload(file.stored_name)));
  // 프로젝트가 없어졌으니 활동 기록(프로젝트에 딸린 행)은 남길 수 없다 — 열려 있는 화면에만 알린다.
  notifyProject(access.projectId);
}

/** 소유자 먼저, 그다음 참여 순. */
export async function listMembers(projectId: string): Promise<MemberView[]> {
  const rows = await all<{ id: string; name: string; email: string; role: MemberRole }>(
    `SELECT u.id, u.name, u.email, m.role
       FROM project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ?
      ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.created_at, u.name, u.id`,
    projectId,
  );
  return rows.map((row) => ({ id: row.id, name: row.name, email: row.email, role: row.role }));
}

/**
 * 승인된(active) 회원만 넣는다. 승인 대기·비활성·없는 회원이나 이미 멤버인 사람은 조용히 무시한다.
 * 새로 넣었으면 true(초대 알림용).
 */
export async function addMember(access: ProjectAccess, userId: string): Promise<boolean> {
  assertCanManage(access);
  const user = await get<{ status: string }>("SELECT status FROM users WHERE id = ?", userId);
  if (user?.status !== "active") return false;
  const existing = await get("SELECT 1 AS found FROM project_members WHERE project_id = ? AND user_id = ?", access.projectId, userId);
  if (existing) return false;
  await run(
    "INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?) ON CONFLICT DO NOTHING",
    access.projectId, userId, now(),
  );
  await recordAction(access.projectId, access.user, "멤버를 추가했습니다", "member", userId);
  return true;
}

/**
 * 멤버를 뺀다. 마지막 소유자는 못 뺀다(ProjectRuleError). 이 프로젝트에서 그 사람에게 걸린 담당 지정도 지운다.
 * 멤버가 아닌 사람은 조용히 무시한다.
 */
export async function removeMember(access: ProjectAccess, userId: string): Promise<void> {
  assertCanManage(access);
  const removed = await transaction(async () => {
    // 프로젝트 행을 먼저 잠가 두 소유자를 동시에 빼도 마지막 소유자 검사를 둘 다 통과하지 못하게 한다.
    await lockProject(access.projectId);
    const target = await get<{ role: MemberRole }>(
      "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?", access.projectId, userId,
    );
    if (!target) return false;
    if (target.role === "owner") {
      const owners = await get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND role = 'owner'", access.projectId,
      );
      if ((owners?.n ?? 0) <= 1) throw new ProjectRuleError("마지막 소유자는 제외할 수 없습니다.");
    }
    await run(
      "DELETE FROM task_assignees WHERE user_id = ? AND task_id IN (SELECT id FROM tasks WHERE project_id = ?)",
      userId, access.projectId,
    );
    await run("DELETE FROM presence WHERE project_id = ? AND user_id = ?", access.projectId, userId);
    await run("DELETE FROM project_members WHERE project_id = ? AND user_id = ?", access.projectId, userId);
    return true;
  });
  if (removed) await recordAction(access.projectId, access.user, "멤버를 제외했습니다", "member", userId);
}
