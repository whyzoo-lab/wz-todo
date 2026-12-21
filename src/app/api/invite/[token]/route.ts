import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, clientIp, rateLimitedShared } from "@/lib/http";
import { acceptInvitation, getInvitationByToken, signupWithInvitation } from "@/lib/invitations";
import { notifyAfterCommit, notifyInviteSignup } from "@/lib/notify";
import { rejectCrossSite } from "@/lib/route-guards";
import { getSessionUser, setUserSession } from "@/lib/session";

// 초대 링크(로그인 없이 부른다). 토큰이 맞을 때만 정보를 준다. 토큰은 로그에 남기지 않는다.

type Context = { params: Promise<{ token: string }> };

const signupSchema = z.object({ name: z.string().max(200), password: z.string().max(200) });

const tooMany = () => apiError("요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.", 429);

/** 초대 정보: 프로젝트 이름·초대받은 이메일·초대한 사람·만료·그 이메일 계정(none/exists/pending/unavailable — 비활성은 밝히지 않는다), 아니면 상태만. */
export async function GET(request: Request, context: Context) {
  if (await rateLimitedShared(`invite-view:${clientIp(request)}`, 60, 10 * 60_000)) return tooMany();
  const info = await getInvitationByToken((await context.params).token);
  if (!info) return apiError("초대를 찾을 수 없어요. 링크를 다시 확인해 주세요.", 404);
  if (info.status !== "pending") return NextResponse.json({ status: info.status, projectTitle: info.projectTitle });
  const { status, projectTitle, email, inviterName, expiresAt, account } = info;
  return NextResponse.json({ status, projectTitle, email, inviterName, expiresAt, account });
}

/**
 * 로그인한 상태면 초대를 받고, 아니면 `{ name, password }` 로 초대받은 이메일 계정을 만들어(바로 활성) 로그인시킨다.
 * 새 계정은 관리자 승인을 거치지 않으므로 사이트 관리자 모두에게 알린다(커밋 뒤, 실패해도 가입은 그대로).
 */
export async function POST(request: Request, context: Context) {
  const crossSite = await rejectCrossSite(request);
  if (crossSite) return crossSite;
  if (await rateLimitedShared(`invite-accept:${clientIp(request)}`, 10, 10 * 60_000)) return tooMany();
  const { token } = await context.params;

  const user = await getSessionUser();
  if (user) {
    const accepted = await acceptInvitation(token, user);
    if (!accepted.ok) return apiError(accepted.error, accepted.status);
    return NextResponse.json({ ok: true, projectId: accepted.value.projectId });
  }

  const parsed = signupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("이름과 비밀번호를 확인해 주세요.");
  const created = await signupWithInvitation(token, parsed.data);
  if (!created.ok) return apiError(created.error, created.status);
  const { projectId, userId, name, email, inviterId } = created.value;
  await notifyAfterCommit(() => notifyInviteSignup({ projectId, user: { id: userId, name, email }, inviterId }));
  await setUserSession({ id: created.value.userId });
  return NextResponse.json({ ok: true, projectId: created.value.projectId }, { status: 201 });
}
