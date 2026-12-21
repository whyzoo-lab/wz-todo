import { AsyncLocalStorage } from "node:async_hooks";
import { isPostgresUrl } from "@/lib/runtime";

export type SqlValue = string | number | bigint | boolean | null | Uint8Array;
export type Row = Record<string, unknown>;

/**
 * A minimal database driver over PostgreSQL (node-postgres). Production, development and tests
 * all use it — there is no other engine. DATABASE_URL is required.
 *
 * Application SQL is written with `?` placeholders; the adapter rewrites `?` to `$n`.
 */
export type Driver = {
  all(sql: string, values: SqlValue[]): Promise<Row[]>;
  run(sql: string, values: SqlValue[]): Promise<void>;
  exec(sql: string): Promise<void>;
  /** Runs `fn` with every nested query pinned to one connection, committing or rolling back. */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  /** Column names of a table, used by the lightweight migrations in schema.ts. */
  columns(table: string): Promise<string[]>;
  close(): Promise<void>;
};

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

/** `?` → `$1, $2, …`, skipping anything inside quotes so string literals survive untouched. */
export function toPositional(sql: string) {
  let out = "";
  let index = 0;
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    if (quote) {
      out += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') { quote = char; out += char; continue; }
    if (char === "?") { index += 1; out += `$${index}`; continue; }
    out += char;
  }
  return out;
}

async function createPostgresDriver(url: string): Promise<Driver> {
  const pg = await import("pg");
  const { Pool, types } = pg;

  // node-postgres hands back int8 (bigint) as a string to avoid precision loss. Everything this
  // app stores in one — COUNT(*), positions, sizes — is far inside Number.MAX_SAFE_INTEGER, and
  // the callers compare against numbers, so parse it as one.
  types.setTypeParser(20, (value: string) => Number(value));
  const pool = new Pool({
    connectionString: url,
    // Serverless invocations are short-lived and Supabase pools connections upstream, so keep
    // this small and let idle sockets go rather than pinning them per lambda.
    max: Number(process.env.PGPOOL_MAX ?? 4),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ...(url.includes("sslmode=disable") ? {} : { ssl: { rejectUnauthorized: false } }),
  });
  // 풀에서 놀고 있는 연결이 끊기면(PostgreSQL 재시작·pg_terminate_backend·네트워크) Pool 이 'error' 를 낸다.
  // 처리기가 없으면 처리되지 않은 'error' 이벤트로 던져진다. 끊긴 연결은 pg-pool 이 이미 풀에서 뺐으므로
  // 다음 쿼리는 새 연결을 맺는다 — 로그만 남긴다. 오류 객체 전체는 찍지 않는다(연결 설정과 비밀번호가 딸려 있다).
  pool.on("error", (error: Error & { code?: string }) => {
    console.error("[db] 놀고 있는 연결 오류:", error.code ?? "", error.message);
  });

  // Nested queries have to reach the transaction's own client, otherwise they would take a
  // different pooled connection and sit outside the transaction entirely.
  const context = new AsyncLocalStorage<{ query: (sql: string, values: SqlValue[]) => Promise<{ rows: Row[] }> }>();

  const query = async (sql: string, values: SqlValue[]) => {
    const active = context.getStore();
    if (active) return active.query(toPositional(sql), values);
    return pool.query(toPositional(sql), values) as Promise<{ rows: Row[] }>;
  };

  return {
    async all(sql, values) { return (await query(sql, values)).rows; },
    async run(sql, values) { await query(sql, values); },
    async exec(sql) {
      const active = context.getStore();
      if (active) await active.query(sql, []); else await pool.query(sql);
    },
    async columns(table) {
      const result = await pool.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1",
        [table],
      );
      return result.rows.map((row: { column_name: string }) => row.column_name);
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      if (context.getStore()) return fn();
      const client = await pool.connect();
      const scoped = { query: (sql: string, values: SqlValue[]) => client.query(sql, values) as Promise<{ rows: Row[] }> };
      try {
        await client.query("BEGIN");
        const result = await context.run(scoped, fn);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* connection already broken */ }
        throw error;
      } finally {
        client.release();
      }
    },
    async close() { await pool.end(); },
  };
}

export function createDriver(): Promise<Driver> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || !isPostgresUrl(url)) {
    // 다른 DB 로 조용히 떨어지는 길은 없다. 로컬은 `docker compose up -d db` 의 PostgreSQL 을 쓴다(.env.example).
    return Promise.reject(new Error("DATABASE_URL 에 PostgreSQL 주소(postgres://…)가 필요합니다. 로컬 개발은 .env.example 을 보세요."));
  }
  return createPostgresDriver(url);
}
