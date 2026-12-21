import { SignJWT } from "jose";
import { beforeEach, expect, test } from "vitest";
import { getDriver } from "@/lib/db";
import { applySchema } from "@/lib/schema";
import { readSessionToken, signSessionToken } from "@/lib/session-token";
import { adminSetPassword, adminUpdateUser, bumpSessionVersion, changePassword, getUserById } from "@/lib/users";
import { makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

async function tokenFor(id: string) {
  const row = await getUserById(id);
  if (!row) throw new Error("회원 없음");
  return signSessionToken({ id, sessionVersion: row.session_version });
}

test("a token carries the session version and resolves to the active user", async () => {
  const user = await makeUser({ name: "토큰" });
  const token = await tokenFor(user.id);
  expect(await readSessionToken(token)).toEqual(user);
  expect(await readSessionToken(undefined)).toBeNull();
  expect(await readSessionToken("not-a-token")).toBeNull();
});

test("bumping the session version ends every older token", async () => {
  const user = await makeUser();
  const before = await tokenFor(user.id);
  await bumpSessionVersion(user.id);
  expect(await readSessionToken(before)).toBeNull();
  // 새로 발급한 토큰은 새 버전을 담아 통한다.
  expect(await readSessionToken(await tokenFor(user.id))).toEqual(user);
});

test("a token issued before session versions existed still works while the version is 0", async () => {
  const user = await makeUser();
  // 배포 전 토큰 모양: sv 없음. 운영 회원이 배포만으로 모두 로그아웃되지 않게 0 으로 본다.
  const secret = new TextEncoder().encode(process.env.SESSION_SECRET);
  const legacy = await new SignJWT({ typ: "user", id: user.id }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(secret);
  expect(await readSessionToken(legacy)).toEqual(user);
  await bumpSessionVersion(user.id);
  expect(await readSessionToken(legacy)).toBeNull();
});

test("admin password reset logs the member out everywhere", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser();
  const otherDevice = await tokenFor(user.id);
  expect((await adminSetPassword(admin, user.id, "brand-new-pass-1")).ok).toBe(true);
  expect(await readSessionToken(otherDevice)).toBeNull();
});

test("own password change ends other devices, and a re-issued token keeps this device signed in", async () => {
  const user = await makeUser();
  const otherDevice = await tokenFor(user.id);
  const changed = await changePassword(user.id, "test-password-1", "my-new-pass-12");
  expect(changed).toEqual({ ok: true, sessionVersion: 1 });
  expect(await readSessionToken(otherDevice)).toBeNull();
  if (!changed.ok) return;
  // 라우트는 changePassword 가 돌려준 버전 그대로 다시 발급한다(setUserSession({ id, sessionVersion })).
  const thisDevice = await signSessionToken({ id: user.id, sessionVersion: changed.sessionVersion });
  expect(await readSessionToken(thisDevice)).toEqual(user);
});

test("bumpSessionVersion returns the new version (null for an unknown member)", async () => {
  const user = await makeUser();
  expect(await bumpSessionVersion(user.id)).toBe(1);
  expect(await bumpSessionVersion(user.id)).toBe(2);
  expect(await bumpSessionVersion("no-such-user")).toBeNull();
});

test("reissue race: a bump that lands after my own change is not absorbed into my reissued token", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser();
  const changed = await changePassword(user.id, "test-password-1", "my-new-pass-12");
  if (!changed.ok) throw new Error("changePassword 실패");
  // 재발급 전에 관리자가 비밀번호를 재설정했다(버전이 또 오름).
  await adminSetPassword(admin, user.id, "admin-set-pass-1");
  const reissued = await signSessionToken({ id: user.id, sessionVersion: changed.sessionVersion });
  expect(await readSessionToken(reissued)).toBeNull();
});

test("an admin changing their own email gets back the exact version to reissue with", async () => {
  const admin = await makeUser({ role: "admin", email: "boss@example.com" });
  const result = await adminUpdateUser(admin, admin.id, { email: "boss2@example.com" });
  expect(result).toMatchObject({ ok: true, value: { sessionVersion: 1 } });
  if (!result.ok || result.value.sessionVersion === null) throw new Error("버전 없음");
  await bumpSessionVersion(admin.id); // 동시에 다른 곳에서 올림
  expect(await readSessionToken(await signSessionToken({ id: admin.id, sessionVersion: result.value.sessionVersion }))).toBeNull();
});

test("a member already disabled at deploy cannot revive a pre-deploy cookie by being re-activated", async () => {
  const admin = await makeUser({ role: "admin" });
  const off = await makeUser({ status: "disabled" });
  const on = await makeUser();
  // 배포 전 상태를 흉내: 열이 없던 DB 에 열을 더한다(마이그레이션 분기).
  const d = await getDriver();
  await d.exec("ALTER TABLE users DROP COLUMN session_version");
  await applySchema(d);
  const secret = new TextEncoder().encode(process.env.SESSION_SECRET);
  const legacy = (id: string) => new SignJWT({ typ: "user", id }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(secret);
  const offLegacy = await legacy(off.id);
  const onLegacy = await legacy(on.id);

  expect((await adminUpdateUser(admin, off.id, { status: "active" })).ok).toBe(true);
  expect(await readSessionToken(offLegacy)).toBeNull();
  // 배포 때 활성이던 회원의 옛 쿠키는 그대로 통한다.
  expect(await readSessionToken(onLegacy)).toEqual(on);
});

test("email change and disabling end sessions; role change and renaming do not", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser({ email: "old@example.com" });

  const t1 = await tokenFor(user.id);
  expect((await adminUpdateUser(admin, user.id, { role: "admin" })).ok).toBe(true);
  expect((await adminUpdateUser(admin, user.id, { name: "새 이름" })).ok).toBe(true);
  expect(await readSessionToken(t1)).toMatchObject({ id: user.id, role: "admin", name: "새 이름" });

  expect((await adminUpdateUser(admin, user.id, { email: "new@example.com" })).ok).toBe(true);
  expect(await readSessionToken(t1)).toBeNull();

  const t2 = await tokenFor(user.id);
  expect((await adminUpdateUser(admin, user.id, { status: "disabled" })).ok).toBe(true);
  expect(await readSessionToken(t2)).toBeNull();
  // 다시 활성화해도 비활성 전의 세션은 살아나지 않는다.
  expect((await adminUpdateUser(admin, user.id, { status: "active" })).ok).toBe(true);
  expect(await readSessionToken(t2)).toBeNull();
});

test("a pending or disabled member's fresh token is refused", async () => {
  const pending = await makeUser({ status: "pending" });
  expect(await readSessionToken(await tokenFor(pending.id))).toBeNull();
});
