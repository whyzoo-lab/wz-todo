import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, clearRateLimit, clientIp, rateLimitedShared, releaseRateLimitHit, reserveRateLimitHit } from "@/lib/http";
import { rejectCrossSite } from "@/lib/route-guards";
import { setUserSession } from "@/lib/session";
import { emailSchema, PASSWORD_INPUT_MAX, toSessionUser, verifyLogin } from "@/lib/users";

const schema = z.object({ email: emailSchema, password: z.string().min(1).max(PASSWORD_INPUT_MAX) });

const WINDOW_MS = 10 * 60_000;
const TOO_MANY = "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.";

export async function POST(request: Request) {
  // 다른 사이트의 폼이 공격자 계정으로 로그인시키지 못하게(login CSRF).
  const crossSite = await rejectCrossSite(request);
  if (crossSite) return crossSite;
  const ip = clientIp(request);
  // IP 별로는 성공·실패 모두 센다 — 사무실처럼 공인 IP 하나를 여럿이 같이 쓰는 곳을 생각해 넉넉하게.
  if (await rateLimitedShared(`login:${ip}`, 30, WINDOW_MS)) return apiError(TOO_MANY, 429);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("이메일과 비밀번호를 확인해 주세요.");
  // 계정 제한은 **틀린 비밀번호만** 센다 — 모든 시도를 세면 이메일만 아는 사람이 틀린 값을 계속 보내 주인을 잠가 둘 수 있다.
  // (이메일, IP) 는 엄격하게 막고, 여러 IP 로 흩어진 대입은 이메일 전체의 넉넉한 한도로 막는다.
  // 비밀번호를 확인하기 **전에** 두 곳에 자리를 잡고, 틀린 게 아니면 돌려준다 — 보고 나서 기록하면 동시에 보낸 요청이 모두 통과한다.
  const email = parsed.data.email;
  const pairKey = `login-fail:${email}|${ip}`;
  const pairHit = await reserveRateLimitHit(pairKey, 10, WINDOW_MS);
  if (!pairHit) return apiError(TOO_MANY, 429);
  const accountHit = await reserveRateLimitHit(`login-fail:${email}`, 50, WINDOW_MS);
  if (!accountHit) {
    await releaseRateLimitHit(pairHit);
    return apiError(TOO_MANY, 429);
  }
  const releaseBoth = async () => {
    await releaseRateLimitHit(pairHit);
    await releaseRateLimitHit(accountHit);
  };
  let result: Awaited<ReturnType<typeof verifyLogin>>;
  try {
    result = await verifyLogin(email, parsed.data.password);
  } catch (error) {
    // 서버 오류는 틀린 비밀번호가 아니다.
    await releaseBoth().catch(() => {});
    throw error;
  }
  if (!result.ok) {
    // 승인 대기·비활성은 비밀번호가 맞은 것이라 실패로 세지 않는다.
    if (result.reason === "pending" || result.reason === "disabled") await releaseBoth();
    if (result.reason === "pending") return apiError("가입 승인 대기 중입니다. 관리자 승인 후 로그인할 수 있습니다.", 403, "PENDING");
    if (result.reason === "disabled") return apiError("비활성화된 계정입니다. 관리자에게 문의해 주세요.", 403, "DISABLED");
    return apiError("이메일 또는 비밀번호가 올바르지 않습니다.", 401);
  }
  // 성공하면 그 (이메일, IP) 의 실패 기록은 비우고, 계정 한도에서는 잡아 둔 한 칸만 돌려준다(다른 IP 의 실패는 남는다).
  await clearRateLimit(pairKey);
  await releaseRateLimitHit(accountHit);
  // 비밀번호를 확인한 그 행의 버전으로 — 그 사이 재설정이 있었다면 그 버전을 받지 않는다.
  await setUserSession({ id: result.user.id, sessionVersion: Number(result.user.session_version) });
  return NextResponse.json({ ok: true, user: toSessionUser(result.user) });
}
