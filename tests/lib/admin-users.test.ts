import { randomUUID } from "node:crypto";
import { beforeEach, expect, test } from "vitest";
import { all, get, run } from "@/lib/db";
import {
  adminSetPassword, adminUpdateUser, describeAdminChange, getUserById, getUserDetail, verifyLogin,
} from "@/lib/users";
import { makeProject, makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

async function addPushSubscription(userId: string) {
  await run(
    "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    randomUUID(), userId, `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, "p", "a", new Date().toISOString(),
  );
}
const pushCount = async (userId: string) => (await all("SELECT id FROM push_subscriptions WHERE user_id = ?", userId)).length;

test("getUserDetail shows profile and project memberships, never the password hash", async () => {
  const owner = await makeUser({ name: "소유자", email: "owner@example.com" });
  const user = await makeUser({ name: "회원", email: "member@example.com" });
  const { projectId: a } = await makeProject(user);
  const { projectId: b } = await makeProject(owner, [user]);
  await makeProject(owner); // 참여하지 않은 프로젝트는 빠진다

  const detail = await getUserDetail(user.id);
  expect(detail).toMatchObject({ id: user.id, name: "회원", email: "member@example.com", role: "member", status: "active" });
  expect(typeof detail?.createdAt).toBe("string");
  expect(detail?.projects.map((p) => [p.id, p.role]).sort()).toEqual([[a, "owner"], [b, "member"]].sort());
  expect(detail?.projects.every((p) => typeof p.title === "string" && p.title.length > 0)).toBe(true);
  expect(JSON.stringify(detail)).not.toMatch(/password|hash|session_version/i);

  expect(await getUserDetail("no-such-user")).toBeNull();
});

test("only a site admin may change members or set passwords", async () => {
  const member = await makeUser();
  const target = await makeUser({ name: "대상" });
  expect(await adminUpdateUser(member, target.id, { name: "바꿈" })).toMatchObject({ ok: false, status: 403 });
  expect(await adminSetPassword(member, target.id, "brand-new-pass-1")).toMatchObject({ ok: false, status: 403 });
  expect((await getUserById(target.id))?.name).toBe("대상");
  expect((await verifyLogin(target.email, "test-password-1")).ok).toBe(true);
});

test("adminUpdateUser changes name, email (lowercased), role and status together", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser({ name: "원래", email: "orig@example.com" });
  const result = await adminUpdateUser(admin, user.id, { name: "  새 이름 ", email: "  New.Mail@Example.COM ", role: "admin", status: "disabled" });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) return;
  expect(result.value.changed.sort()).toEqual(["email", "name", "role", "status"]);
  expect(result.value.previousEmail).toBe("orig@example.com");
  expect(await getUserById(user.id)).toMatchObject({ name: "새 이름", email: "new.mail@example.com", role: "admin", status: "disabled" });
});

test("unchanged fields are not changes (the detail form sends every field)", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser({ name: "같음", email: "same@example.com" });
  const result = await adminUpdateUser(admin, user.id, { name: "같음", email: "SAME@example.com", role: "member", status: "active" });
  expect(result).toEqual({ ok: true, value: { changed: [], previousEmail: "same@example.com", revokeStreams: false, sessionVersion: null } });
});

test("email must be valid and unique regardless of case", async () => {
  const admin = await makeUser({ role: "admin" });
  await makeUser({ email: "taken@example.com" });
  const user = await makeUser({ email: "me@example.com" });

  for (const email of ["", "not-an-email", "a@b", "with space@example.com", `${"x".repeat(195)}@example.com`]) {
    expect(await adminUpdateUser(admin, user.id, { email })).toMatchObject({ ok: false, status: 400 });
  }
  expect(await adminUpdateUser(admin, user.id, { email: "TAKEN@Example.com" })).toEqual({
    ok: false, status: 409, error: "이미 다른 회원이 쓰는 이메일입니다.",
  });
  expect((await getUserById(user.id))?.email).toBe("me@example.com");
});

test("name must be 1 to 60 characters (same limit as signup)", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser({ name: "이름" });
  expect(await adminUpdateUser(admin, user.id, { name: "   " })).toMatchObject({ ok: false, status: 400 });
  expect(await adminUpdateUser(admin, user.id, { name: "가".repeat(61) })).toMatchObject({ ok: false, status: 400 });
  expect((await adminUpdateUser(admin, user.id, { name: "가".repeat(60) })).ok).toBe(true);
});

test("an admin cannot change their own role or status, but can change their own name and email", async () => {
  const admin = await makeUser({ role: "admin", email: "boss@example.com" });
  const refused = { ok: false, status: 409, error: "자기 계정의 역할·상태는 바꿀 수 없습니다." };
  expect(await adminUpdateUser(admin, admin.id, { role: "member" })).toEqual(refused);
  expect(await adminUpdateUser(admin, admin.id, { status: "disabled" })).toEqual(refused);
  expect(await adminUpdateUser(admin, admin.id, { name: "이름만", status: "pending" })).toEqual(refused);
  expect(await getUserById(admin.id)).toMatchObject({ role: "admin", status: "active" });
  // 지금 값 그대로 보내는 것은 바꾸는 것이 아니다.
  expect((await adminUpdateUser(admin, admin.id, { name: "새 관리자", email: "Boss2@example.com", role: "admin", status: "active" })).ok).toBe(true);
  expect(await getUserById(admin.id)).toMatchObject({ name: "새 관리자", email: "boss2@example.com" });
});

test("unknown member is 404", async () => {
  const admin = await makeUser({ role: "admin" });
  expect(await adminUpdateUser(admin, "no-such-user", { name: "x" })).toMatchObject({ ok: false, status: 404 });
  expect(await adminSetPassword(admin, "no-such-user", "brand-new-pass-1")).toMatchObject({ ok: false, status: 404 });
});

test("disabling deletes push subscriptions; renaming does not", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser();
  await addPushSubscription(user.id);
  await adminUpdateUser(admin, user.id, { name: "다른 이름", role: "admin" });
  expect(await pushCount(user.id)).toBe(1);
  await adminUpdateUser(admin, user.id, { status: "disabled" });
  expect(await pushCount(user.id)).toBe(0);
});

test("admin password reset: new password logs in, old one fails, other devices' push is dropped", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser({ email: "reset@example.com" });
  await addPushSubscription(user.id);

  expect(await adminSetPassword(admin, user.id, "brand-new-pass-1")).toEqual({ ok: true, value: undefined });
  expect(await verifyLogin("reset@example.com", "test-password-1")).toEqual({ ok: false, reason: "invalid" });
  expect((await verifyLogin("reset@example.com", "brand-new-pass-1")).ok).toBe(true);
  expect(await pushCount(user.id)).toBe(0);
});

test("admin password reset rules: 8 characters to 72 bytes, not for yourself", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser();
  expect(await adminSetPassword(admin, user.id, "short7!")).toMatchObject({ ok: false, status: 400 });
  expect(await adminSetPassword(admin, user.id, "x".repeat(201))).toMatchObject({ ok: false, status: 400 });
  expect(await adminSetPassword(admin, admin.id, "brand-new-pass-1")).toEqual({
    ok: false, status: 409, error: "내 비밀번호는 내 정보에서 바꿔 주세요.",
  });
  expect((await verifyLogin(user.email, "test-password-1")).ok).toBe(true);
});

test("email change drops push subscriptions (every device is signed out)", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser();
  await addPushSubscription(user.id);
  await adminUpdateUser(admin, user.id, { email: "moved@example.com" });
  expect(await pushCount(user.id)).toBe(0);
  expect((await verifyLogin("moved@example.com", "test-password-1")).ok).toBe(true);
});

test("audit line names who changed what, shows only email values and never the password", async () => {
  const line = describeAdminChange(
    { id: "admin-1", email: "boss@example.com" },
    { id: "user-1", email: "new@example.com" },
    { changed: ["name", "email", "role", "status"], previousEmail: "old@example.com", password: true },
  );
  expect(line).toContain("boss@example.com");
  expect(line).toContain("user-1");
  expect(line).toContain("old@example.com → new@example.com");
  expect(line).toContain("이름");
  expect(line).toContain("역할");
  expect(line).toContain("상태");
  expect(line).toContain("비밀번호(바뀜)");
  expect(describeAdminChange({ id: "a", email: "a@x.com" }, { id: "u", email: "u@x.com" }, { changed: [], previousEmail: "u@x.com" })).toBeNull();
});

test("the last active admin cannot be demoted or disabled (a stale in-flight request is refused)", async () => {
  const a = await makeUser({ role: "admin", email: "a@example.com" });
  const b = await makeUser({ role: "admin", email: "b@example.com" });
  // B 가 먼저 A 를 내린다(활성 관리자 B 가 남으므로 된다).
  expect((await adminUpdateUser(b, a.id, { role: "member" })).ok).toBe(true);
  // 그 전에 출발했던 A 의 요청(관리자로 확인된 뒤)이 B 를 내리거나 비활성으로 바꾸려 하면 — 활성 관리자가 하나도 남지 않는다.
  const refused = { ok: false, status: 409, error: "마지막 관리자는 바꿀 수 없습니다." };
  expect(await adminUpdateUser(a, b.id, { role: "member" })).toEqual(refused);
  expect(await adminUpdateUser(a, b.id, { status: "disabled" })).toEqual(refused);
  expect(await adminUpdateUser(a, b.id, { status: "pending", name: "같이 바꿈" })).toEqual(refused);
  expect(await getUserById(b.id)).toMatchObject({ role: "admin", status: "active", name: b.name });
  // 이름·이메일은 바꿀 수 있다.
  expect((await adminUpdateUser(a, b.id, { name: "B 관리자" })).ok).toBe(true);
});

test("a disabled admin does not count as a remaining admin", async () => {
  const a = await makeUser({ role: "admin" });
  const b = await makeUser({ role: "admin" });
  const c = await makeUser({ role: "admin" });
  expect((await adminUpdateUser(a, c.id, { status: "disabled" })).ok).toBe(true);
  expect((await adminUpdateUser(b, a.id, { status: "disabled" })).ok).toBe(true);
  // 남은 활성 관리자는 B 뿐 — 비활성 관리자 A·C 의 남은 요청으로 B 를 내릴 수 없다.
  expect(await adminUpdateUser(a, b.id, { role: "member" })).toMatchObject({ ok: false, status: 409 });
  expect(await adminUpdateUser(c, b.id, { status: "disabled" })).toMatchObject({ ok: false, status: 409 });
});

test("revokeStreams is set when the member loses access: email change, non-active status, or admin demotion", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser();
  const revoke = async (patch: Parameters<typeof adminUpdateUser>[2]) => {
    const result = await adminUpdateUser(admin, user.id, patch);
    if (!result.ok) throw new Error(result.error);
    return result.value.revokeStreams;
  };
  expect(await revoke({ name: "이름만" })).toBe(false);
  expect(await revoke({ role: "admin" })).toBe(false);
  expect(await revoke({ role: "member" })).toBe(true); // 관리자 권한으로 연 프로젝트 스트림을 닫는다
  expect(await revoke({ email: "x2@example.com" })).toBe(true);
  expect(await revoke({ status: "disabled" })).toBe(true);
  expect(await revoke({ status: "active" })).toBe(false);
});

test("demoting an admin does not end their sessions (role is re-read every request)", async () => {
  const admin = await makeUser({ role: "admin" });
  const other = await makeUser({ role: "admin" });
  const result = await adminUpdateUser(admin, other.id, { role: "member" });
  expect(result).toMatchObject({ ok: true, value: { sessionVersion: null, revokeStreams: true } });
});

test("the stored session version only goes up", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser();
  const version = async () => (await get<{ session_version: number }>("SELECT session_version FROM users WHERE id = ?", user.id))?.session_version;
  expect(Number(await version())).toBe(0);
  await adminSetPassword(admin, user.id, "brand-new-pass-1");
  await adminUpdateUser(admin, user.id, { email: "v2@example.com" });
  expect(Number(await version())).toBe(2);
});
