import { randomUUID } from "node:crypto";
import { all, getDriver, run } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import { addMember, createProject } from "@/lib/projects";
import { createUser } from "@/lib/users";
import type { SessionUser, UserRole, UserStatus } from "@/lib/types";

// 자식 테이블부터 지운다(FK 가 막지 않도록). DELETE 로 비운다.
const CLEAR_ORDER = [
  "my_day_tasks", "scheduled_runs", "project_favorites", "project_invitations", "invitation_mail_log", "presence", "project_snapshots", "audit_logs", "push_subscriptions", "notifications",
  "project_messages", "task_comments", "task_revisions", "task_checklist_items", "task_assignees", "task_labels", "project_labels",
  "tasks", "files", "stages", "project_members", "projects", "rate_limits", "users",
];

/** 모든 테이블의 행을 지운다. Postgres 테스트는 한 DB 를 같이 쓰므로 테스트 사이마다 부른다. */
export async function resetDb(): Promise<void> {
  const driver = await getDriver();
  for (const table of CLEAR_ORDER) await driver.run(`DELETE FROM ${table}`, []);
}

/** 테스트용 회원을 하나 만든다(기본: 승인된 일반 회원). */
export async function makeUser(
  o: Partial<{ name: string; email: string; role: UserRole; status: UserStatus }> = {},
): Promise<SessionUser> {
  const suffix = randomUUID().slice(0, 8);
  const email = (o.email ?? `user-${suffix}@example.com`).trim().toLowerCase();
  const name = o.name ?? `회원-${suffix}`;
  const role = o.role ?? "member";
  const result = await createUser({ email, name, password: "test-password-1", role, status: o.status ?? "active" });
  if (!result.ok) throw new Error(`makeUser 실패: ${result.error}`);
  return { id: result.id, name, email, role };
}

/**
 * 테스트용 프로젝트: owner 가 만들고 members 가 참여, 기본 단계 3개(할 일/진행 중/완료).
 * 실제 createProject·addMember 를 거치므로 운영과 같은 모양의 데이터가 만들어진다.
 */
export async function makeProject(
  owner: SessionUser,
  members: SessionUser[] = [],
): Promise<{ projectId: string; stageIds: { todo: string; doing: string; done: string } }> {
  const projectId = await createProject(owner, { title: `프로젝트-${randomUUID().slice(0, 8)}` });
  if (members.length > 0) {
    const access = await getProjectAccess(projectId, owner);
    if (!access) throw new Error("makeProject 실패: 소유자 접근 권한이 없습니다.");
    for (const member of members) await addMember(access, member.id);
  }
  const stages = await all<{ id: string; grid_col: number }>(
    "SELECT id, grid_col FROM stages WHERE project_id = ? ORDER BY grid_col", projectId,
  );
  return { projectId, stageIds: { todo: stages[0].id, doing: stages[1].id, done: stages[2].id } };
}

/** tasks 모듈이 생기기 전 테스트용: 할 일 행을 직접 넣는다. */
export async function insertRawTask(
  o: { projectId: string; stageId: string; authorId: string } & Partial<{
    title: string; completedAt: string | null; deletedAt: string | null; assigneeIds: string[]; fileId: string | null; dueDate: string | null;
  }>,
): Promise<string> {
  const id = randomUUID();
  const at = new Date().toISOString();
  await run(
    `INSERT INTO tasks (id, project_id, stage_id, author_id, title, file_id, due_date, completed_at, deleted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, o.projectId, o.stageId, o.authorId, o.title ?? "할 일", o.fileId ?? null, o.dueDate ?? null, o.completedAt ?? null, o.deletedAt ?? null, at, at,
  );
  for (const userId of o.assigneeIds ?? []) {
    await run("INSERT INTO task_assignees (task_id, user_id) VALUES (?, ?)", id, userId);
  }
  return id;
}
