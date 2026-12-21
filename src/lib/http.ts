import { NextResponse } from "next/server";
import type { TaskResult } from "@/lib/types";
import { all, run } from "@/lib/db";
import { isServerless } from "@/lib/runtime";

export function apiError(message: string, status = 400, code?: string) {
  return NextResponse.json({ error: message, code }, { status });
}

export function safeHttpUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

// The reverse proxy appends the real peer to X-Forwarded-For, so the LAST hop is the one we
// control — reading the first entry would let a client spoof its way around every rate limit.
export function clientIp(request: { headers: Pick<Headers, "get"> }) {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded.split(",").map((hop) => hop.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

const buckets = new Map<string, number[]>();

function pruneBuckets(now: number, windowMs: number) {
  if (buckets.size <= 5_000) return;
  for (const [bucketKey, values] of buckets) {
    if (!values.some((time) => now - time < windowMs)) buckets.delete(bucketKey);
  }
}

export function rateLimited(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const recent = (buckets.get(key) ?? []).filter((time) => now - time < windowMs);
  if (recent.length >= limit) {
    buckets.set(key, recent);
    return true;
  }
  recent.push(now);
  buckets.set(key, recent);
  pruneBuckets(now, windowMs);
  return false;
}

/**
 * Rate limit that survives having more than one instance.
 *
 * The in-memory limiter above keeps its counters per process, so on serverless every limit is
 * effectively multiplied by the number of live instances — fine for spam control, not fine for
 * password guessing. Auth paths use this instead, which counts in the database.
 *
 * Single-process deployments skip the round trip and fall through to the in-memory version.
 */
export async function rateLimitedShared(key: string, limit: number, windowMs: number) {
  if (!isServerless()) return rateLimited(key, limit, windowMs);
  const cutoff = new Date(Date.now() - windowMs).toISOString();
  await run("DELETE FROM rate_limits WHERE hit_at < ?", cutoff);
  const recent = await all<{ n: number }>(
    "SELECT COUNT(*) AS n FROM rate_limits WHERE bucket = ? AND hit_at >= ?", key, cutoff,
  );
  if ((recent[0]?.n ?? 0) >= limit) return true;
  await run("INSERT INTO rate_limits (bucket, hit_at) VALUES (?, ?)", key, new Date().toISOString());
  return false;
}

// ── 실패만 세는 제한 ────────────────────────────────────────────────────────────────
// rateLimitedShared 는 부를 때마다 센다. 로그인 실패처럼 "틀린 것만" 세려면 먼저 자리를 잡고(reserveRateLimitHit),
// 결과를 안 뒤 실패가 아니면 그 자리를 돌려준다(releaseRateLimitHit) — 성공하면 통째로 비울 수도 있다(clearRateLimit).
// 확인과 기록을 따로 하면(본 뒤 bcrypt 비교가 끝나고 기록) 동시에 보낸 요청이 모두 "아직 한도 아래"를 보고 통과한다.
// 서버리스면 rateLimitedShared 와 같이 DB(rate_limits)로, 아니면 프로세스 메모리로 센다.

/** 잡아 둔 한 칸. releaseRateLimitHit 로 돌려준다. */
export type RateLimitHit = { key: string; at: string };

/**
 * 창 안의 기록이 한도 아래면 한 칸을 기록하고 그 칸을 돌려준다. 한도에 닿았으면 null(기록하지 않는다).
 * 메모리에서는 확인과 기록 사이에 await 가 없어 동시 요청이 한도를 넘지 못한다. DB 에서는 먼저 넣고 센 뒤
 * 한도를 넘었으면 자기 칸을 지운다 — 넣은 행은 서로 보이므로 받아들여진 칸이 한도를 넘지 않는다(넘칠 때는 덜 받는 쪽).
 */
export async function reserveRateLimitHit(key: string, limit: number, windowMs: number): Promise<RateLimitHit | null> {
  if (!isServerless()) {
    const now = Date.now();
    const recent = (buckets.get(key) ?? []).filter((time) => now - time < windowMs);
    if (recent.length >= limit) {
      buckets.set(key, recent);
      return null;
    }
    recent.push(now);
    buckets.set(key, recent);
    pruneBuckets(now, windowMs);
    return { key, at: String(now) };
  }
  const cutoff = new Date(Date.now() - windowMs).toISOString();
  await run("DELETE FROM rate_limits WHERE hit_at < ?", cutoff);
  const hit = { key, at: new Date().toISOString() };
  await run("INSERT INTO rate_limits (bucket, hit_at) VALUES (?, ?)", key, hit.at);
  const recent = await all<{ n: number | string }>(
    "SELECT COUNT(*) AS n FROM rate_limits WHERE bucket = ? AND hit_at >= ?", key, cutoff,
  );
  if (Number(recent[0]?.n ?? 0) > limit) {
    await releaseRateLimitHit(hit);
    return null;
  }
  return hit;
}

/** 잡아 둔 칸 하나를 돌려준다(실패가 아니었을 때). 같은 키의 다른 칸은 그대로다. */
export async function releaseRateLimitHit(hit: RateLimitHit): Promise<void> {
  if (!isServerless()) {
    const values = buckets.get(hit.key);
    const index = values?.indexOf(Number(hit.at)) ?? -1;
    if (values && index >= 0) values.splice(index, 1);
    return;
  }
  // 같은 시각의 행이 둘이어도 어느 것을 지우든 같다 — 한 행만 지운다. 동시에 돌려주는 요청이 같은 행을 고르면
  // 뒤엣것이 아무것도 못 지우므로, 다른 요청이 잡고 있는 행은 건너뛴다(SKIP LOCKED).
  await run(
    "DELETE FROM rate_limits WHERE ctid = (SELECT ctid FROM rate_limits WHERE bucket = ? AND hit_at = ? LIMIT 1 FOR UPDATE SKIP LOCKED)",
    hit.key, hit.at,
  );
}

/** 그 키의 기록을 모두 지운다(로그인에 성공했을 때 등). */
export async function clearRateLimit(key: string): Promise<void> {
  if (!isServerless()) {
    buckets.delete(key);
    return;
  }
  await run("DELETE FROM rate_limits WHERE bucket = ?", key);
}

/**
 * 주소(URL)에서 받은 id 를 DB 에 넘겨도 되는가. 비었거나, 200자를 넘거나, 제어 문자(NUL 등)가 있으면 아니다 —
 * PostgreSQL 은 TEXT 의 NUL 을 오류로 던져 500 이 된다. 이런 id 는 "없는 것"(404)으로 다룬다.
 */
export function isUsableId(id: string): boolean {
  return typeof id === "string" && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id);
}

/** TaskResult 를 응답으로 옮긴다: 성공이면 `body(value)`(기본 `{ ok: true }`), 실패면 그 상태·문구의 apiError. */
export function resultResponse<T>(result: TaskResult<T>, body: (value: T) => unknown = () => ({ ok: true }), status = 200) {
  return result.ok ? NextResponse.json(body(result.value), { status }) : apiError(result.error, result.status);
}
