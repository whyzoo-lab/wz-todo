/**
 * Which deployment shape we are running in.
 *
 * Two things behave differently on serverless: the SSE stream is backed by an in-process
 * EventEmitter (invisible to other instances), and the rate limiter keeps its counters in
 * memory (so N instances multiply every limit by N). Both are fine on a single long-lived
 * server and both need a different answer on Vercel.
 */
export function isServerless() {
  // Vercel sets VERCEL=1 on every deployment; the override exists so self-hosters running
  // multiple app instances behind a load balancer can opt into the same behaviour.
  return process.env.VERCEL === "1" || process.env.SERVERLESS === "1";
}

/** Push updates only work when one process serves every subscriber for a board. */
export function supportsRealtimePush() {
  return !isServerless();
}

/** DATABASE_URL 이 PostgreSQL 주소인지(`postgres://` 또는 `postgresql://`). 앱이 쓰는 DB 는 PostgreSQL 뿐이다. */
export function isPostgresUrl(url: string | undefined) {
  return /^postgres(ql)?:\/\//.test((url ?? "").trim());
}

/**
 * 운영(NODE_ENV=production)에서 설정이 틀리면 서버를 띄우지 않는다.
 * - SESSION_SECRET 이 비었거나 32자보다 짧으면: 로그인 때 가서야 오류가 나면 "떠 있는데 아무도 로그인 못 하는" 배포가 된다.
 * - DATABASE_URL 이 PostgreSQL 주소가 아니면: 드라이버는 첫 요청 때에야 실패한다. 기동 때 바로 멈춰 배포에서 드러나게 한다.
 */
export function assertProductionConfig(env: Record<string, string | undefined> = process.env) {
  if (env.NODE_ENV !== "production") return;
  if ((env.SESSION_SECRET ?? "").length < 32) {
    throw new Error("SESSION_SECRET 이 비었거나 32자보다 짧아 서버를 시작하지 않습니다. 예: openssl rand -base64 48");
  }
  if (!isPostgresUrl(env.DATABASE_URL)) {
    throw new Error("DATABASE_URL 에 PostgreSQL 주소가 없어 서버를 시작하지 않습니다.");
  }
}
