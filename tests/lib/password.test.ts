import { expect, test } from "vitest";
import { hashPassword, hashPasswordAsync, verifyPassword } from "@/lib/password";

test("비동기 해시·비교: 이벤트 루프를 막지 않는 Promise 로 돌려준다", async () => {
  const hashing = hashPasswordAsync("secret-pass-1");
  expect(hashing).toBeInstanceOf(Promise);
  const hash = await hashing;

  const checking = verifyPassword("secret-pass-1", hash);
  expect(checking).toBeInstanceOf(Promise);
  expect(await checking).toBe(true);
  expect(await verifyPassword("wrong-pass", hash)).toBe(false);
});

test("기동 시드용 동기 해시도 비동기 비교로 확인된다", async () => {
  expect(await verifyPassword("seed-pass-1", hashPassword("seed-pass-1"))).toBe(true);
});

test("해시가 없거나 깨졌으면 false(던지지 않는다)", async () => {
  expect(await verifyPassword("x", null)).toBe(false);
  expect(await verifyPassword("x", undefined)).toBe(false);
  expect(await verifyPassword("x", "not-a-bcrypt-hash")).toBe(false);
});
