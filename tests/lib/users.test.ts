import { beforeEach, expect, test } from "vitest";
import type { z } from "zod";
import {
  adminSetPassword, adminUpdateUser, changePassword, createUser, emailSchema, getDueReminders, getUserByEmail, getUserById, getUserDetail,
  listUsers, NAME_MAX, nameSchema, newPasswordSchema, PASSWORD_MAX_BYTES, passwordProblem, searchActiveUsers, setDueReminders,
  toSessionUser, updateUser, updateUserName, verifyLogin,
} from "@/lib/users";
import { makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

test("signup is pending until approved", async () => {
  const created = await createUser({ email: "kim@example.com", name: "김가입", password: "secret-pass-1" });
  expect(created.ok).toBe(true);
  if (!created.ok) return;

  const row = await getUserById(created.id);
  expect(row).toMatchObject({ role: "member", status: "pending", name: "김가입" });

  expect(await verifyLogin("kim@example.com", "secret-pass-1")).toEqual({ ok: false, reason: "pending" });
  expect(await verifyLogin("kim@example.com", "wrong-pass")).toEqual({ ok: false, reason: "invalid" });
  expect(await verifyLogin("nobody@example.com", "secret-pass-1")).toEqual({ ok: false, reason: "invalid" });

  await updateUser(created.id, { status: "active" });
  const login = await verifyLogin("kim@example.com", "secret-pass-1");
  expect(login.ok).toBe(true);
  if (login.ok) expect(toSessionUser(login.user)).toEqual({ id: created.id, name: "김가입", email: "kim@example.com", role: "member" });

  await updateUser(created.id, { status: "disabled" });
  expect(await verifyLogin("kim@example.com", "secret-pass-1")).toEqual({ ok: false, reason: "disabled" });
});

test("email is case-insensitive and unique", async () => {
  const first = await createUser({ email: "Mixed@Example.com", name: "하나", password: "secret-pass-1", status: "active" });
  expect(first.ok).toBe(true);
  const dup = await createUser({ email: " mixed@example.COM ", name: "둘", password: "secret-pass-2" });
  expect(dup).toEqual({ ok: false, status: 409, error: "이미 가입된 이메일입니다." });

  expect((await getUserByEmail("MIXED@example.com"))?.email).toBe("mixed@example.com");
  expect((await verifyLogin("MIXED@EXAMPLE.COM", "secret-pass-1")).ok).toBe(true);
  expect(await listUsers()).toHaveLength(1);
});

test("updateUser changes only the given fields", async () => {
  const user = await makeUser({ name: "원래이름" });
  await updateUser(user.id, { role: "admin" });
  expect(await getUserById(user.id)).toMatchObject({ role: "admin", status: "active", name: "원래이름" });
  await updateUser(user.id, { name: "  새이름 " });
  expect((await getUserById(user.id))?.name).toBe("새이름");
});

test("listUsers puts pending first", async () => {
  await makeUser({ name: "활성" });
  await makeUser({ name: "대기", status: "pending" });
  const list = await listUsers();
  expect(list.map((u) => u.name)).toEqual(["대기", "활성"]);
  expect(list[0]).toMatchObject({ status: "pending", role: "member" });
  expect(Object.keys(list[0]).sort()).toEqual(["createdAt", "email", "id", "name", "role", "status"]);
});

test("searchActiveUsers skips pending and disabled", async () => {
  const active = await makeUser({ name: "김활성", email: "active@example.com" });
  await makeUser({ name: "김대기", email: "wait@example.com", status: "pending" });
  await makeUser({ name: "김중지", email: "off@example.com", status: "disabled" });
  await makeUser({ name: "박다른", email: "other@example.com" });

  expect(await searchActiveUsers("김")).toEqual([{ id: active.id, name: "김활성", email: "active@example.com" }]);
  // 이메일 부분 일치, 대소문자 무시
  expect((await searchActiveUsers("OTHER@")).map((u) => u.name)).toEqual(["박다른"]);
  expect(await searchActiveUsers("대기")).toEqual([]);
});

test("searchActiveUsers honors limit and escapes wildcards", async () => {
  for (let i = 0; i < 5; i += 1) await makeUser({ name: `팀원${i}` });
  await makeUser({ name: "100%도전", email: "pct@example.com" });
  await makeUser({ name: "밑줄_이름", email: "under@example.com" });

  expect(await searchActiveUsers("팀원", 3)).toHaveLength(3);
  expect((await searchActiveUsers("%")).map((u) => u.name)).toEqual(["100%도전"]);
  expect((await searchActiveUsers("_")).map((u) => u.name)).toEqual(["밑줄_이름"]);
});

test("changePassword needs the current password", async () => {
  const user = await makeUser({ email: "pw@example.com" }); // makeUser 비밀번호: test-password-1

  expect(await changePassword(user.id, "wrong-password", "new-password-9")).toEqual({ ok: false, error: "현재 비밀번호가 맞지 않습니다." });
  expect((await verifyLogin("pw@example.com", "test-password-1")).ok).toBe(true);

  expect(await changePassword(user.id, "test-password-1", "new-password-9")).toEqual({ ok: true, sessionVersion: 1 });
  expect(await verifyLogin("pw@example.com", "test-password-1")).toEqual({ ok: false, reason: "invalid" });
  expect((await verifyLogin("pw@example.com", "new-password-9")).ok).toBe(true);

  expect(await changePassword("no-such-user", "test-password-1", "new-password-9")).toEqual({ ok: false, error: "현재 비밀번호가 맞지 않습니다." });
});

test("마감 알림은 기본으로 켜져 있고 끄고 켤 수 있다", async () => {
  const user = await makeUser();
  expect(await getDueReminders(user.id)).toBe(true);
  await setDueReminders(user.id, false);
  expect(await getDueReminders(user.id)).toBe(false);
  await setDueReminders(user.id, true);
  expect(await getDueReminders(user.id)).toBe(true);
});

// ── 회원 정보 규칙(이름·이메일·비밀번호): 가입·초대 가입·내 정보·관리자 변경이 같은 규칙을 쓴다 ──

const hasKorean = (text: string) => /[가-힣]/.test(text);

test("비밀번호는 8자 이상, UTF-8 72바이트까지(bcrypt 가 그 뒤를 버린다)", () => {
  expect(PASSWORD_MAX_BYTES).toBe(72);
  expect(passwordProblem("1234567")).toMatch(/8자 이상/);
  expect(passwordProblem("12345678")).toBeNull();
  expect(passwordProblem("a".repeat(72))).toBeNull();
  expect(passwordProblem("a".repeat(73))).toMatch(/너무 깁니다/);
  // 한글은 한 글자 3바이트: 24자까지.
  expect(passwordProblem("가".repeat(24))).toBeNull();
  expect(passwordProblem("가".repeat(25))).toMatch(/너무 깁니다/);
});

test("createUser 는 너무 긴 비밀번호·잘못된 이름을 400 으로 거절한다(초대 가입도 같은 길)", async () => {
  const long = await createUser({ email: "long@example.com", name: "긴비번", password: "가".repeat(25) });
  expect(long).toMatchObject({ ok: false, status: 400 });
  if (!long.ok) expect(long.error).toMatch(/너무 깁니다/);
  expect(await createUser({ email: "short@example.com", name: "짧은비번", password: "1234567" })).toMatchObject({ ok: false, status: 400 });
  expect(await createUser({ email: "noname@example.com", name: "   ", password: "secret-pass-1" })).toMatchObject({ ok: false, status: 400 });
  expect(await createUser({ email: "longname@example.com", name: "가".repeat(NAME_MAX + 1), password: "secret-pass-1" })).toMatchObject({ ok: false, status: 400 });
  expect(await createUser({ email: "nul@example.com", name: "a\u0000b", password: "secret-pass-1" })).toMatchObject({ ok: false, status: 400 });
  expect(await listUsers()).toEqual([]);

  expect((await createUser({ email: "ok@example.com", name: "가".repeat(NAME_MAX), password: "a".repeat(72) })).ok).toBe(true);
  expect(await createUser({ email: "OK@example.com", name: "둘", password: "secret-pass-1" })).toEqual({ ok: false, status: 409, error: "이미 가입된 이메일입니다." });
});

test("같은 이메일로 동시에 가입하면 하나만 되고 나머지는 409(UNIQUE 위반을 오류 코드로 가린다)", async () => {
  const results = await Promise.all(
    Array.from({ length: 4 }, (_, i) => createUser({ email: "race@example.com", name: `동시${i}`, password: "secret-pass-1" })),
  );
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  for (const r of results.filter((x) => !x.ok)) expect(r).toEqual({ ok: false, status: 409, error: "이미 가입된 이메일입니다." });
});

test("changePassword·adminSetPassword 도 72바이트를 넘는 새 비밀번호를 받지 않는다", async () => {
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser({ email: "change@example.com" });
  const changed = await changePassword(user.id, "test-password-1", "a".repeat(73));
  expect(changed.ok).toBe(false);
  if (!changed.ok) expect(changed.error).toMatch(/너무 깁니다/);
  const reset = await adminSetPassword(admin, user.id, "가".repeat(25));
  expect(reset).toMatchObject({ ok: false, status: 400 });
  expect((await verifyLogin("change@example.com", "test-password-1")).ok).toBe(true);
});

test("이름 상한은 어디서나 NAME_MAX(60자) — 관리자 변경도 같다", async () => {
  expect(NAME_MAX).toBe(60);
  const admin = await makeUser({ role: "admin" });
  const user = await makeUser({ name: "이름" });
  expect((await adminUpdateUser(admin, user.id, { name: "가".repeat(NAME_MAX) })).ok).toBe(true);
  expect(await adminUpdateUser(admin, user.id, { name: "가".repeat(NAME_MAX + 1) })).toMatchObject({ ok: false, status: 400 });
  expect(await adminUpdateUser(admin, user.id, { name: "a\u0000b" })).toMatchObject({ ok: false, status: 400 });
});

test("zod 스키마는 어떤 잘못된 값에도 한국어 문구를 낸다(zod 기본 영어 문구가 나가지 않는다)", () => {
  const cases: [z.ZodType, unknown][] = [
    [nameSchema, undefined], [nameSchema, 3], [nameSchema, "  "], [nameSchema, "가".repeat(61)], [nameSchema, "a\u0000"],
    [emailSchema, undefined], [emailSchema, 3], [emailSchema, "a@company"], [emailSchema, "not-an-email"], [emailSchema, `${"x".repeat(200)}@example.com`],
    [newPasswordSchema, undefined], [newPasswordSchema, 12345678], [newPasswordSchema, "short"], [newPasswordSchema, "a".repeat(73)],
  ];
  for (const [schema, value] of cases) {
    const result = schema.safeParse(value);
    expect(result.success, JSON.stringify(value)).toBe(false);
    if (!result.success) for (const issue of result.error.issues) expect(hasKorean(issue.message), issue.message).toBe(true);
  }
  // 이메일은 앞뒤 공백을 지우고 소문자로 바꾼 뒤 검사한다.
  expect(emailSchema.parse("  Kim@Example.COM ")).toBe("kim@example.com");
  expect(nameSchema.parse("  김가입 ")).toBe("김가입");
});

test("주소로 받은 id 에 NUL·제어 문자가 있거나 너무 길면 DB 에 묻지 않고 없는 회원이다", async () => {
  const admin = await makeUser({ role: "admin" });
  for (const id of ["a\u0000b", "x".repeat(201)]) {
    expect(await getUserById(id)).toBeUndefined();
    expect(await getUserDetail(id)).toBeNull();
    expect(await adminUpdateUser(admin, id, { name: "새이름" })).toMatchObject({ ok: false, status: 404 });
    expect(await adminSetPassword(admin, id, "brand-new-pass-1")).toMatchObject({ ok: false, status: 404 });
  }
});

test("updateUserName 은 이름만 바꾼다(내 정보)", async () => {
  const user = await makeUser({ name: "원래" });
  await updateUserName(user.id, "  바뀐이름 ");
  expect(await getUserById(user.id)).toMatchObject({ name: "바뀐이름", status: "active", role: "member", session_version: 0 });
});
