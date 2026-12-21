import bcrypt from "bcryptjs";

// 운영 비용(10). 테스트(vitest 가 NODE_ENV=test 로 둔다)는 회원을 수없이 만들어 CPU 를 모두 해시에 쓰므로 가장 낮은 값을 쓴다.
const ROUNDS = process.env.NODE_ENV === "test" ? 4 : 10;

// bcryptjs 는 순수 JS 라 한 번에 수십 ms 가 걸린다. 동기 API 는 그동안 프로세스 전체(다른 요청·SSE·정기 작업)를 멈추므로
// 요청을 처리하는 길에서는 비동기(작업을 잘게 나눠 다른 일과 번갈아 돈다)만 쓴다.

/** 동기 해시. 기동 때 한 번 도는 첫 관리자 시드(schema.ts)만 쓴다 — 요청 처리에서는 hashPasswordAsync. */
export function hashPassword(plain: string) {
  return bcrypt.hashSync(plain, ROUNDS);
}

export async function hashPasswordAsync(plain: string): Promise<string> {
  return bcrypt.hash(plain, ROUNDS);
}

export async function verifyPassword(plain: string, hash: string | null | undefined): Promise<boolean> {
  if (!hash) return false;
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}
