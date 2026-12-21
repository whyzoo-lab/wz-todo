import { assertAllowedTestDb, testDatabaseUrl } from "./test-db";

// 테스트도 운영과 같은 PostgreSQL 로만 돈다. 주소를 주지 않으면 테스트용 DB(127.0.0.1:55450)를 쓴다.
const databaseUrl = testDatabaseUrl();
assertAllowedTestDb(databaseUrl);
process.env.DATABASE_URL = databaseUrl;
process.env.SESSION_SECRET ??= "test-session-secret-0123456789-abcdef";
