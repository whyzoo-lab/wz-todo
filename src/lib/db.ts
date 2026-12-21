import { createDriver, type Driver, type SqlValue } from "@/lib/driver";
import { applySchema } from "@/lib/schema";

/**
 * The one way the app talks to its database.
 *
 * PostgreSQL only (DATABASE_URL), in production, development and tests alike. Write SQL with `?`
 * placeholders — the driver rewrites them to $n.
 */
let ready: Promise<Driver> | null = null;

function connect(): Promise<Driver> {
  // Cached as a promise, not an instance, so concurrent first calls share one bootstrap instead
  // of racing to create the schema.
  ready ??= (async () => {
    const driver = await createDriver();
    await applySchema(driver);
    return driver;
  })().catch((error) => {
    ready = null; // let the next request retry rather than wedging the process
    throw error;
  });
  return ready;
}

/** Exposed for tooling (migrations, tests) that needs the driver itself. */
export function getDriver() {
  return connect();
}

export async function all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> {
  return (await (await connect()).all(sql, values)) as T[];
}

export async function get<T>(sql: string, ...values: SqlValue[]): Promise<T | undefined> {
  const rows = await (await connect()).all(sql, values);
  return rows[0] as T | undefined;
}

export async function run(sql: string, ...values: SqlValue[]): Promise<void> {
  await (await connect()).run(sql, values);
}

/**
 * Runs `callback` inside a transaction. Queries made within it — including from functions it
 * calls — are pinned to the transaction's own connection, so they commit or roll back together.
 */
export async function transaction<T>(callback: () => Promise<T>): Promise<T> {
  return (await connect()).transaction(callback);
}

/**
 * 프로젝트 행을 잠근다(트랜잭션 안에서 부른다 — 커밋·롤백 때 풀린다). 같은 프로젝트를 동시에 건드리는 쓰기
 * (순서 번호 매기기, 마지막 소유자 검사, 스냅숏 복원 등)를 줄 세운다. 모든 모듈이 이 하나를 쓴다(stages.ts 도 다시 내보낸다).
 */
export async function lockProject(projectId: string): Promise<void> {
  await run("UPDATE projects SET updated_at = updated_at WHERE id = ?", projectId);
}
