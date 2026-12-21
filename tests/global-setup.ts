import pg from "pg";
import { assertAllowedTestDb, testDatabaseUrl } from "./test-db";

// 테스트를 시작하기 전에 테스트용 PostgreSQL 이 떠 있는지 한 번 본다.
// 꺼져 있으면 모든 테스트가 연결 오류로 줄줄이 실패하므로, 그 전에 무엇을 하면 되는지 한 줄로 알려 주고 멈춘다.
export default async function checkTestDatabase() {
  const url = testDatabaseUrl();
  assertAllowedTestDb(url);
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  try {
    await client.connect();
    await client.query("SELECT 1");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const failure = new Error(`테스트용 PostgreSQL 에 붙지 못했습니다(${reason}). \`npm run db:test\` 로 띄운 뒤 다시 돌리세요.`);
    // vitest 가 globalSetup 오류의 스택을 소스맵으로 풀다가 자기가 깨져(charCodeAt) 이 문구를 가린다 — 스택 대신 문구만 남긴다.
    failure.stack = failure.message;
    throw failure;
  } finally {
    await client.end().catch(() => undefined);
  }
}
