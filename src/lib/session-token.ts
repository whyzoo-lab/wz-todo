import { SignJWT, jwtVerify } from "jose";
import { getUserById, toSessionUser } from "@/lib/users";
import type { SessionUser } from "@/lib/types";

// 세션 토큰 만들기·읽기. 쿠키(next/headers)는 session.ts 가 다루고, 이 파일은 테스트가 바로 부를 수 있게 순수하게 둔다.

export const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30일

function getSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    if (process.env.NODE_ENV === "production") throw new Error("SESSION_SECRET 은 32자 이상이어야 합니다.");
    return new TextEncoder().encode("development-only-secret-change-me-now");
  }
  return new TextEncoder().encode(secret);
}

/**
 * 회원 id 와 지금 세션 버전(`sv`)을 담은 토큰. 토큰 수명은 쿠키와 같게 — 쿠키를 복사해 가도 30일을 넘겨 쓰지 못한다.
 * 비밀번호·이메일 변경, 비활성화가 버전을 올리면 그 전에 발급한 토큰은 모두 통하지 않는다.
 */
export async function signSessionToken(user: { id: string; sessionVersion: number }): Promise<string> {
  return new SignJWT({ typ: "user", id: user.id, sv: user.sessionVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE}s`)
    .sign(getSecret());
}

/**
 * 토큰의 회원을 매번 DB 로 다시 확인한다 — 승인 상태·권한 변경이 바로 반영되고, 세션 버전이 다르면 null.
 * `sv` 가 없는 토큰(세션 버전 도입 전 발급)은 0 으로 본다: 배포만으로 모두 로그아웃되지 않고, 버전이 한 번이라도 오르면 끝난다.
 */
export async function readSessionToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  let id: unknown;
  let sv: unknown;
  try {
    const { payload } = await jwtVerify(token, getSecret(), { algorithms: ["HS256"] });
    if (payload.typ !== "user") return null;
    id = payload.id;
    sv = payload.sv ?? 0;
  } catch {
    return null;
  }
  if (typeof id !== "string" || typeof sv !== "number") return null;
  const row = await getUserById(id);
  if (!row || row.status !== "active") return null;
  if (Number(row.session_version) !== sv) return null;
  return toSessionUser(row);
}
