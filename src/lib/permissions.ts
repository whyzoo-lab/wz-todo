import { all, get } from "@/lib/db";
import type { MemberRole, ProjectAccess, SessionUser } from "@/lib/types";

// 이 파일은 next/headers 를 쓰지 않는다 — 테스트와 서버 로직 어디서나 부를 수 있다.

/**
 * 프로젝트 접근 판정. 프로젝트가 없거나, 멤버도 사이트 관리자도 아니면 null.
 * 사이트 관리자는 멤버가 아니어도 모든 프로젝트에 들어가며 membership 은 null 이다.
 */
export async function getProjectAccess(projectId: string, user: SessionUser | null): Promise<ProjectAccess | null> {
  if (!user) return null;
  const project = await get<{ id: string }>("SELECT id FROM projects WHERE id = ?", projectId);
  if (!project) return null;
  const member = await get<{ role: MemberRole }>(
    "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?", projectId, user.id,
  );
  const isSiteAdmin = user.role === "admin";
  if (!member && !isSiteAdmin) return null;
  return { projectId, user, membership: member?.role ?? null, isSiteAdmin };
}

export function isMember(access: ProjectAccess): boolean {
  return access.membership !== null;
}

/** 프로젝트 설정·멤버·단계 관리: 소유자 또는 사이트 관리자. */
export function canManageProject(access: ProjectAccess): boolean {
  return access.membership === "owner" || access.isSiteAdmin;
}

/**
 * 쓴 것 지우기: 쓴 사람·소유자·관리자. 할 일·댓글·프로젝트 대화 메시지가 모두 이 규칙이다.
 * 부르는 쪽은 무엇을 지우는지 드러나게 아래 이름 있는 별칭을 쓴다 — 한 가지만 규칙을 바꿀 때는 그 별칭만 따로 떼어 낸다.
 */
export function canDeleteAuthored(access: ProjectAccess, row: { author_id: string }): boolean {
  return row.author_id === access.user.id || canManageProject(access);
}

/** 할 일 삭제: 작성자·소유자·관리자. */
export const canDeleteTask = canDeleteAuthored;

/** 수정 이력 보기: 작성자·관리자. 소유자라도 작성자가 아니면 볼 수 없다. */
export function canViewTaskHistory(access: ProjectAccess, task: { author_id: string }): boolean {
  return task.author_id === access.user.id || access.isSiteAdmin;
}

/** 할 일 댓글 삭제: 작성자·소유자·관리자. */
export const canDeleteComment = canDeleteAuthored;

/** 프로젝트 대화 메시지 삭제: 쓴 사람·소유자·관리자. */
export const canDeleteMessage = canDeleteAuthored;

/**
 * 담당자로 둘 수 있는 사람만 골라 돌려준다(ids 순서, 중복 없이): 이 프로젝트 멤버이면서 승인된(active) 회원.
 * 비활성·대기 회원은 새로 담당이 될 수 없다. 다만 taskId 를 주면 그 할 일에 이미 담당인 사람은 그대로 둘 수 있다
 * (비활성이 된 담당자가 남아 있어도 다른 담당자를 더하는 수정이 막히지 않게).
 */
export async function assignableAmong(projectId: string, ids: string[], taskId: string | null = null): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await all<{ user_id: string }>(
    `SELECT m.user_id FROM project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ? AND m.user_id IN (${unique.map(() => "?").join(", ")})
        AND (u.status = 'active' OR m.user_id IN (SELECT a.user_id FROM task_assignees a WHERE a.task_id = ?))`,
    projectId, ...unique, taskId,
  );
  const allowed = new Set(rows.map((row) => row.user_id));
  return unique.filter((id) => allowed.has(id));
}
