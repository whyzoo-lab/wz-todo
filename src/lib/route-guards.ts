import { headers } from "next/headers";
import { getCommentProjectId, getMessageProjectId } from "@/lib/discussion";
import { apiError, isUsableId } from "@/lib/http";
import { getInvitationProjectId } from "@/lib/invitations";
import { getLabelProjectId } from "@/lib/labels";
import { getProjectAccess } from "@/lib/permissions";
import { isCrossSiteRequest } from "@/lib/same-origin";
import { getSessionUser } from "@/lib/session";
import { getChecklistItemProjectId, getTaskRow, type TaskRow } from "@/lib/tasks";
import type { ProjectAccess, SessionUser } from "@/lib/types";

// 라우트용 관문. 통과하면 값을, 막히면 그대로 돌려줄 Response 를 반환한다.
//   const user = await requireUser();
//   if (user instanceof Response) return user;
// 주소에서 받은 id 가 쓸 수 없는 값(NUL·제어 문자, 200자 초과)이면 DB 에 묻지 않고 없는 것과 같은 404 다(isUsableId).

/**
 * 다른 사이트에서 온 상태 변경 요청이면 403 Response, 아니면 null(same-origin.ts).
 * `request` 를 주면 메서드까지 본다 — 관문이 없는 로그인·가입·로그아웃이 그렇게 부른다. 없으면 지금 요청의 헤더만 본다.
 */
export async function rejectCrossSite(request?: Request): Promise<Response | null> {
  const list = request?.headers ?? (await headers());
  let host = list.get("host");
  if (!host && request) {
    try { host = new URL(request.url).host; } catch { host = null; }
  }
  const crossSite = isCrossSiteRequest({
    method: request?.method,
    origin: list.get("origin"),
    secFetchSite: list.get("sec-fetch-site"),
    host,
    appOrigin: process.env.APP_ORIGIN,
  });
  return crossSite ? apiError("다른 사이트에서 보낸 요청은 받을 수 없습니다.", 403, "CROSS_SITE") : null;
}

export async function requireUser(): Promise<SessionUser | Response> {
  const crossSite = await rejectCrossSite();
  if (crossSite) return crossSite;
  const user = await getSessionUser();
  return user ?? apiError("로그인이 필요합니다.", 401);
}

export async function requireAdmin(): Promise<SessionUser | Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  return user.role === "admin" ? user : apiError("관리자만 접근할 수 있습니다.", 403);
}

/** 프로젝트가 없는 것과 접근할 수 없는 것을 구분하지 않는다(둘 다 404) — 존재 여부를 흘리지 않는다. */
export async function requireProject(projectId: string): Promise<ProjectAccess | Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const access = isUsableId(projectId) ? await getProjectAccess(projectId, user) : null;
  return access ?? apiError("프로젝트를 찾을 수 없습니다.", 404);
}

/**
 * 할 일 id 로 프로젝트를 찾아 접근 권한을 확인한다. 없는 할 일과 접근할 수 없는 프로젝트는 같은 404 다.
 * 삭제 표시된 할 일도 돌려준다 — 그것을 어떻게 다룰지는 tasks.ts 의 각 함수가 정한다.
 */
export async function requireTask(taskId: string): Promise<{ access: ProjectAccess; task: TaskRow } | Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const task = isUsableId(taskId) ? await getTaskRow(taskId) : null;
  const access = task ? await getProjectAccess(task.project_id, user) : null;
  return task && access ? { access, task } : apiError("할 일을 찾을 수 없습니다.", 404);
}

/** 체크리스트 항목 id 로 프로젝트를 찾아 접근 권한을 확인한다(없는 항목과 접근 불가는 같은 404). */
export async function requireChecklistItem(itemId: string): Promise<ProjectAccess | Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const projectId = isUsableId(itemId) ? await getChecklistItemProjectId(itemId) : null;
  const access = projectId ? await getProjectAccess(projectId, user) : null;
  return access ?? apiError("체크리스트 항목을 찾을 수 없습니다.", 404);
}

/** 라벨 id 로 프로젝트를 찾아 접근 권한을 확인한다(없는 라벨과 접근 불가는 같은 404). 라벨 관리는 멤버 누구나 한다. */
export async function requireLabel(labelId: string): Promise<ProjectAccess | Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const projectId = isUsableId(labelId) ? await getLabelProjectId(labelId) : null;
  const access = projectId ? await getProjectAccess(projectId, user) : null;
  return access ?? apiError("라벨을 찾을 수 없습니다.", 404);
}

/** 댓글 id 로 프로젝트를 찾아 접근 권한을 확인한다(없는 댓글과 접근 불가는 같은 404). */
export async function requireComment(commentId: string): Promise<ProjectAccess | Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const projectId = isUsableId(commentId) ? await getCommentProjectId(commentId) : null;
  const access = projectId ? await getProjectAccess(projectId, user) : null;
  return access ?? apiError("댓글을 찾을 수 없습니다.", 404);
}

/** 프로젝트 메시지 id 로 프로젝트를 찾아 접근 권한을 확인한다(없는 메시지와 접근 불가는 같은 404). */
export async function requireMessage(messageId: string): Promise<ProjectAccess | Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const projectId = isUsableId(messageId) ? await getMessageProjectId(messageId) : null;
  const access = projectId ? await getProjectAccess(projectId, user) : null;
  return access ?? apiError("메시지를 찾을 수 없습니다.", 404);
}

/** 초대 id 로 프로젝트를 찾아 접근 권한을 확인한다(없는 초대와 접근 불가는 같은 404). 관리 권한은 invitations.ts 가 본다. */
export async function requireInvitation(invitationId: string): Promise<ProjectAccess | Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const projectId = isUsableId(invitationId) ? await getInvitationProjectId(invitationId) : null;
  const access = projectId ? await getProjectAccess(projectId, user) : null;
  return access ?? apiError("초대를 찾을 수 없어요.", 404);
}
