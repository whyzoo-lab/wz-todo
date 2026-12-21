import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, rateLimitedShared, resultResponse } from "@/lib/http";
import { deliverInvitationMail, invitationResponse, inviteByEmail, listInvitations, resolveAppOrigin, settleInvitationMail } from "@/lib/invitations";
import { notifyAfterCommit, notifyInvite } from "@/lib/notify";
import { canManageProject } from "@/lib/permissions";
import { requireProject } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({ email: z.string().max(320) });

/** 아직 받지 않은 초대 목록(관리자만). */
export async function GET(_request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  return resultResponse(await listInvitations(access), (invitations) => ({ invitations }));
}

/**
 * 이메일로 초대(관리자만, 한 사람이 시간당 30번까지). 승인된 계정이 있으면 바로 멤버로 넣고 알림 + 안내 메일,
 * 그 밖(계정 없음·승인 대기·비활성)은 초대장 + 링크 메일. 메일은 커밋 뒤에 보내고(최대 15초), 실패해도(상한 기록 오류 포함) 초대는 남는다 —
 * 응답의 `sent` 로 알린다. 가입 링크(`link`)는 사이트 관리자가 메일을 못 보냈을 때만 준다("링크 복사"). 소유자에게는 주지 않는다
 * (아무 회원이나 소유자가 될 수 있다 — invitationResponse). 바로 추가된 멤버면 `link` 는 프로젝트 주소다.
 * 메일 상한(24시간: 사이트 전체 INVITE_MAIL_DAILY_LIMIT, 초대한 사람별 INVITE_MAIL_PER_INVITER_DAILY_LIMIT, 주소별 3통)에 걸리면
 * 보내지 않고 `skipped` 로 까닭을 준다(초대는 그대로).
 * 이 이메일로 가입 승인을 기다리는 계정이 있으면 `pendingApproval` — 멤버로 넣지 않고 초대장을 만들었다(승인 뒤 링크로 참여).
 */
export async function POST(request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  if (!canManageProject(access)) return apiError("멤버를 초대할 권한이 없습니다.", 403);
  if (await rateLimitedShared(`invite:${access.user.id}`, 30, 60 * 60_000)) {
    return apiError("초대를 너무 많이 보냈어요. 잠시 후 다시 시도해 주세요.", 429);
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("이메일 주소를 확인해 주세요.");
  const origin = resolveAppOrigin(process.env, request.url);
  if (!origin) return apiError("초대 링크 주소(APP_ORIGIN)가 설정되지 않아 초대할 수 없습니다. 관리자에게 알려 주세요.", 500);

  const result = await inviteByEmail(access, parsed.data.email, { origin });
  if (!result.ok) return apiError(result.error, result.status);
  const outcome = result.value;
  if (outcome.kind === "member-added") {
    await notifyAfterCommit(() => notifyInvite({ projectId: access.projectId, actor: access.user, inviteeId: outcome.userId }));
  }
  const mail = await deliverInvitationMail(outcome, access.user);
  // 다시 보내기의 새 링크가 아무에게도 가지 않았으면 옛 링크를 살린다. 이미 초대는 커밋됐으니 실패해도 응답은 그대로 준다.
  await settleInvitationMail(outcome, mail, access).catch((error) => {
    console.error("보내지 못한 초대의 옛 링크를 되살리지 못했습니다.", error instanceof Error ? error.message : "알 수 없는 오류");
  });
  return NextResponse.json(invitationResponse(outcome, mail, access), { status: 201 });
}
