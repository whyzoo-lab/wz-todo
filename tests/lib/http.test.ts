import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import { all } from "@/lib/db";
import { clearRateLimit, isUsableId, releaseRateLimitHit, reserveRateLimitHit } from "@/lib/http";
import { resetDb } from "../helpers/db";

beforeEach(resetDb);
afterEach(() => { delete process.env.SERVERLESS; });

const WINDOW = 10 * 60_000;

for (const mode of ["memory", "shared"] as const) {
  test(`실패만 세는 제한(${mode}): 한도 안에서만 자리를 잡고, 돌려주면 한 칸이 비며, 비우면 처음부터`, async () => {
    if (mode === "shared") process.env.SERVERLESS = "1";
    const key = `test-fail:${randomUUID()}`;
    const first = await reserveRateLimitHit(key, 3, WINDOW);
    const second = await reserveRateLimitHit(key, 3, WINDOW);
    const third = await reserveRateLimitHit(key, 3, WINDOW);
    expect([first, second, third].every(Boolean)).toBe(true);
    expect(await reserveRateLimitHit(key, 3, WINDOW)).toBeNull();
    // 다른 키는 따로 센다.
    expect(await reserveRateLimitHit(`${key}:other`, 3, WINDOW)).not.toBeNull();

    // 한 칸을 돌려주면 한 번 더 잡을 수 있고, 그다음은 다시 막힌다.
    await releaseRateLimitHit(second!);
    expect(await reserveRateLimitHit(key, 3, WINDOW)).not.toBeNull();
    expect(await reserveRateLimitHit(key, 3, WINDOW)).toBeNull();

    await clearRateLimit(key);
    expect(await reserveRateLimitHit(key, 3, WINDOW)).not.toBeNull();
    if (mode === "shared") {
      expect(await all("SELECT * FROM rate_limits WHERE bucket = ?", key)).toHaveLength(1);
    }
  });

  test(`실패만 세는 제한(${mode}): 동시에 잡아도 한도를 넘겨 받지 못한다`, async () => {
    if (mode === "shared") process.env.SERVERLESS = "1";
    const key = `test-race:${randomUUID()}`;
    const results = await Promise.all(Array.from({ length: 12 }, () => reserveRateLimitHit(key, 3, WINDOW)));
    expect(results.filter(Boolean).length).toBeLessThanOrEqual(3);
    if (mode === "memory") expect(results.filter(Boolean)).toHaveLength(3);
    if (mode === "shared") {
      // 거절된 자리는 남지 않는다.
      expect((await all("SELECT * FROM rate_limits WHERE bucket = ?", key)).length).toBe(results.filter(Boolean).length);
    }
  });

  test(`실패만 세는 제한(${mode}): 창이 지난 기록은 세지 않는다`, async () => {
    if (mode === "shared") process.env.SERVERLESS = "1";
    const key = `test-window:${randomUUID()}`;
    expect(await reserveRateLimitHit(key, 2, 50)).not.toBeNull();
    expect(await reserveRateLimitHit(key, 2, 50)).not.toBeNull();
    expect(await reserveRateLimitHit(key, 2, 50)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(await reserveRateLimitHit(key, 2, 50)).not.toBeNull();
  });
}

test("isUsableId: 비었거나, 제어 문자(NUL 등)가 있거나, 200자를 넘는 id 는 쓰지 않는다", () => {
  expect(isUsableId(randomUUID())).toBe(true);
  expect(isUsableId("abc_-123")).toBe(true);
  expect(isUsableId("x".repeat(200))).toBe(true);

  expect(isUsableId("")).toBe(false);
  expect(isUsableId("x".repeat(201))).toBe(false);
  expect(isUsableId("a\u0000b")).toBe(false);
  expect(isUsableId("a\nb")).toBe(false);
  expect(isUsableId("a\u007fb")).toBe(false);
});
