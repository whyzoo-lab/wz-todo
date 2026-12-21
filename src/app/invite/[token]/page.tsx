import type { Metadata } from "next";
import { headers } from "next/headers";
import { InviteAccept, type InviteView } from "@/components/InviteAccept";
import { clientIp, rateLimitedShared } from "@/lib/http";
import { getInvitationByToken } from "@/lib/invitations";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = { title: "프로젝트 초대", robots: { index: false, follow: false } };

/** 초대 메일의 링크(로그인 없이 연다). 토큰이 맞을 때만 프로젝트·이메일을 보여 준다. */
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // 공개 주소라 API 와 같은 칸으로 횟수를 센다.
  const limited = await rateLimitedShared(`invite-view:${clientIp({ headers: await headers() })}`, 60, 10 * 60_000);
  const [info, user] = limited ? [null, null] : await Promise.all([getInvitationByToken(token), getSessionUser()]);

  let view: InviteView;
  if (limited) view = { status: "limited" };
  else if (!info) view = { status: "missing" };
  else if (info.status === "pending") {
    view = {
      status: "pending", projectTitle: info.projectTitle, email: info.email, inviterName: info.inviterName, expiresAt: info.expiresAt,
      account: info.account,
    };
  } else view = { status: info.status, projectTitle: info.projectTitle };

  return <InviteAccept token={token} view={view} viewer={user ? { name: user.name, email: user.email } : null} />;
}
