// 테스트용 PostgreSQL. `npm run db:test` 가 이 주소로 docker 컨테이너 wztodo-pg 를 띄운다.
export const TEST_DB_HOST = "127.0.0.1";
export const TEST_DB_PORT = "55450";
export const TEST_DATABASE_URL = `postgres://postgres:dev@${TEST_DB_HOST}:${TEST_DB_PORT}/postgres?sslmode=disable`;

/** DATABASE_URL 을 따로 주지 않으면 테스트용 DB 를 쓴다. */
export function testDatabaseUrl(env: Record<string, string | undefined> = process.env) {
  return env.DATABASE_URL?.trim() || TEST_DATABASE_URL;
}

// resetDb 는 모든 행을 지운다. 엉뚱한 DB 를 가리키면 데이터가 날아가므로, 허용된 테스트 DB 가 아니면 멈춘다.
// 문자열 포함 검사로는 "other-host/127.0.0.1:55450" 같은 주소를 거르지 못한다 — URL 을 파싱해 호스트와 포트를 정확히 비교한다.
export function assertAllowedTestDb(databaseUrl: string, env: Record<string, string | undefined> = process.env) {
  let allowed = false;
  try {
    const url = new URL(databaseUrl);
    allowed = url.hostname === TEST_DB_HOST && url.port === TEST_DB_PORT;
  } catch {
    allowed = false;
  }
  if (!allowed && env.WZTODO_TEST_DB_OK !== "1") {
    throw new Error(
      `DATABASE_URL 이 테스트용 DB(${TEST_DB_HOST}:${TEST_DB_PORT})가 아닙니다. 테스트는 모든 행을 지우므로 실행하지 않습니다. ` +
        "정말 이 DB 를 비워도 된다면 WZTODO_TEST_DB_OK=1 을 함께 지정하세요.",
    );
  }
}
