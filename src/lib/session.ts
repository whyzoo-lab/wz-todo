import { cookies } from "next/headers";
import { readSessionToken, SESSION_MAX_AGE, signSessionToken } from "@/lib/session-token";
import { getUserById } from "@/lib/users";
import type { SessionUser } from "@/lib/types";

// next/headers 를 쓰는 lib 은 이 파일과 route-guards.ts 뿐이다.
// 테스트가 부르는 모듈(permissions.ts 등)은 이 파일을 import 하지 않는다. 토큰 자체는 session-token.ts.

const SESSION_COOKIE = "wztodo_session";

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // strict 는 푸시 알림을 눌러 앱을 여는 탐색에서 쿠키가 빠질 수 있어 lax 로 둔다.
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

/**
 * 이 기기에 세션 쿠키를 둔다. 토큰에는 세션 버전을 담는다 — 로그인·가입 때, 그리고 내 비밀번호·이메일을 바꾼 뒤
 * (버전이 올라 이 기기의 예전 토큰도 끝났으므로) 지금 기기의 로그인을 이어 가려고 다시 부른다.
 * `sessionVersion` 을 주면 그 값으로 서명한다: 버전을 올린 쪽이 돌려준 값(RETURNING)이나 로그인 때 확인한 행의 값을 넘겨,
 * 그사이 다른 곳이 올린 버전(관리자 재설정 등)이 새 토큰에 흡수되지 않게 한다. 없으면(새로 만든 계정) DB 에서 읽는다.
 */
export async function setUserSession(user: { id: string; sessionVersion?: number }): Promise<void> {
  const sessionVersion = user.sessionVersion ?? Number((await getUserById(user.id))?.session_version ?? 0);
  const token = await signSessionToken({ id: user.id, sessionVersion });
  (await cookies()).set(SESSION_COOKIE, token, cookieOptions(SESSION_MAX_AGE));
}

/** 쿠키의 회원을 매번 DB 로 다시 확인한다 — 비활성화·권한 변경·세션 버전(다른 기기 로그아웃)이 바로 반영된다. */
export async function getSessionUser(): Promise<SessionUser | null> {
  return readSessionToken((await cookies()).get(SESSION_COOKIE)?.value);
}

export async function clearSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}
