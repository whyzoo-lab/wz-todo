import { randomUUID } from "node:crypto";
import { z } from "zod";
import { all, get, run, transaction } from "@/lib/db";
import { isUsableId } from "@/lib/http";
import { hashPassword, hashPasswordAsync, verifyPassword } from "@/lib/password";
import type { MemberRole, SessionUser, TaskResult, UserRef, UserRole, UserStatus } from "@/lib/types";

// ── 회원 정보 규칙: 가입·초대 가입·내 정보·관리자 변경이 모두 이것을 쓴다(라우트 zod 도 아래 스키마를 쓴다) ──

export const NAME_MAX = 60;
export const EMAIL_MAX = 200;
export const PASSWORD_MIN = 8;
/** bcrypt 는 앞 72바이트만 쓴다 — 그 뒤는 확인되지 않으므로 새 비밀번호로 받지 않는다(한글은 한 글자 3바이트라 24자). */
export const PASSWORD_MAX_BYTES = 72;
/** 로그인·현재 비밀번호 칸이 받는 길이(글자). 72바이트 제한 전에 정한 더 긴 비밀번호로도 로그인은 된다. */
export const PASSWORD_INPUT_MAX = 200;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** 이름(앞뒤 공백을 지운 값)이 규칙에 맞지 않으면 한국어 문구, 맞으면 null. */
export function nameProblem(name: string): string | null {
  if (name.length < 1) return "이름을 입력해 주세요.";
  if (name.length > NAME_MAX) return `이름은 ${NAME_MAX}자까지 쓸 수 있습니다.`;
  if (CONTROL_CHARS.test(name)) return "이름에 쓸 수 없는 글자가 있습니다.";
  return null;
}

/** 새 비밀번호가 규칙에 맞지 않으면 한국어 문구, 맞으면 null. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다.`;
  if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) {
    return `비밀번호가 너무 깁니다. 영문 ${PASSWORD_MAX_BYTES}자(한글 ${PASSWORD_MAX_BYTES / 3}자)까지 쓸 수 있습니다.`;
  }
  return null;
}

/** 앞뒤 공백을 지운 이름. */
export const nameSchema = z.string({ error: "이름을 입력해 주세요." }).trim().superRefine((value, ctx) => {
  const problem = nameProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});
/** 앞뒤 공백을 지우고 소문자로 바꾼 이메일. */
export const emailSchema = z.string({ error: "이메일을 입력해 주세요." }).trim().toLowerCase().pipe(
  z.email("이메일 형식을 확인해 주세요.").max(EMAIL_MAX, `이메일은 ${EMAIL_MAX}자까지 쓸 수 있습니다.`),
);
/** 새로 정하는 비밀번호(가입·변경·관리자 지정). */
export const newPasswordSchema = z.string({ error: "비밀번호를 입력해 주세요." }).superRefine((value, ctx) => {
  const problem = passwordProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

export type UserRow = {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: UserRole;
  status: UserStatus;
  /** 세션 토큰의 `sv` 와 같아야 로그인이 이어진다(session-token.ts). 올리기만 한다. */
  session_version: number;
  created_at: string;
  updated_at: string;
};

export type UserListItem = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  status: UserStatus;
  createdAt: string;
};

const now = () => new Date().toISOString();

/** 주소에서 받은 id 일 수 있다 — NUL·제어 문자가 있거나 너무 길면 DB 에 묻지 않고 없는 회원(isUsableId). */
export async function getUserById(id: string) {
  if (!isUsableId(id)) return undefined;
  return get<UserRow>("SELECT * FROM users WHERE id = ?", id);
}

export async function getUserByEmail(email: string) {
  return get<UserRow>("SELECT * FROM users WHERE email = ?", email.trim().toLowerCase());
}

export function toSessionUser(row: UserRow): SessionUser {
  return { id: row.id, name: row.name, email: row.email, role: row.role };
}

/** PostgreSQL 의 UNIQUE 위반(23505). */
function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "23505";
}

/**
 * 회원을 만든다. 이름·비밀번호 규칙(nameProblem·passwordProblem)에 맞지 않으면 400, 같은 이메일이 있으면 409 —
 * 가입 라우트의 zod 를 거치지 않는 길(초대 가입)도 여기서 같은 규칙을 지킨다.
 */
export async function createUser(input: {
  email: string;
  name: string;
  password: string;
  role?: UserRole;
  status?: UserStatus;
}): Promise<{ ok: true; id: string } | { ok: false; status: 400 | 409; error: string }> {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const problem = nameProblem(name) ?? passwordProblem(input.password);
  if (problem) return { ok: false, status: 400, error: problem };
  const taken = { ok: false, status: 409, error: "이미 가입된 이메일입니다." } as const;
  if (await getUserByEmail(email)) return taken;
  const id = randomUUID();
  const timestamp = now();
  const hash = await hashPasswordAsync(input.password);
  try {
    await run(
      `INSERT INTO users (id, email, name, password_hash, role, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id, email, name, hash,
      input.role ?? "member", input.status ?? "pending", timestamp, timestamp,
    );
  } catch (error) {
    // 같은 이메일이 동시에 가입하면 위의 확인을 둘 다 통과하고 UNIQUE 에서 갈린다.
    if (isUniqueViolation(error)) return taken;
    throw error;
  }
  return { ok: true, id };
}

export type LoginResult =
  | { ok: true; user: UserRow }
  | { ok: false; reason: "invalid" | "pending" | "disabled" };

// 아무도 낼 수 없는 값의 bcrypt 해시. 계정이 없을 때도 이것과 비교해 응답 시간을 같게 만들어,
// 가입된 이메일을 응답 속도로 알아내지 못하게 한다.
const ABSENT_ACCOUNT_HASH = hashPassword(randomUUID());

export async function verifyLogin(email: string, password: string): Promise<LoginResult> {
  const user = await getUserByEmail(email);
  if (!user) {
    await verifyPassword(password, ABSENT_ACCOUNT_HASH);
    return { ok: false, reason: "invalid" };
  }
  if (!(await verifyPassword(password, user.password_hash))) return { ok: false, reason: "invalid" };
  if (user.status === "pending") return { ok: false, reason: "pending" };
  if (user.status === "disabled") return { ok: false, reason: "disabled" };
  return { ok: true, user };
}

/** 승인 대기 → 활성 → 중지 순으로, 같은 상태끼리는 최근 가입 순. */
export async function listUsers(): Promise<UserListItem[]> {
  const rows = await all<UserRow>(
    `SELECT * FROM users
      ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, created_at DESC`,
  );
  return rows.map((row) => ({
    id: row.id, email: row.email, name: row.name, role: row.role, status: row.status, createdAt: row.created_at,
  }));
}

/** 마감 알림(due-reminders.ts)을 받는가. 기본 켜짐, 없는 회원은 false. */
export async function getDueReminders(userId: string): Promise<boolean> {
  const row = await get<{ due_reminders: number }>("SELECT due_reminders FROM users WHERE id = ?", userId);
  return Number(row?.due_reminders) === 1;
}

export async function setDueReminders(userId: string, on: boolean): Promise<void> {
  await run("UPDATE users SET due_reminders = ?, updated_at = ? WHERE id = ?", on ? 1 : 0, now(), userId);
}

/** 내 정보에서 이름 바꾸기(앞뒤 공백을 지운다). 규칙 검사는 라우트의 nameSchema 가 한다. */
export async function updateUserName(id: string, name: string): Promise<void> {
  await run("UPDATE users SET name = ?, updated_at = ? WHERE id = ?", name.trim(), now(), id);
}

/**
 * 회원의 역할·상태·이름을 바로 바꾼다 — **테스트 준비용**이다(운영 코드는 부르지 않는다).
 * 마지막 관리자 보호·잠금이 없으므로 관리자 화면은 adminUpdateUser, 내 정보의 이름은 updateUserName 을 쓴다.
 * 상태를 승인(active) 이외로 바꾸면 운영과 같게 그 회원의 세션을 끝내고 폰 푸시 구독을 지운다(endUserSessions).
 */
export async function updateUser(id: string, patch: { role?: UserRole; status?: UserStatus; name?: string }): Promise<void> {
  await transaction(async () => {
    await run(
      "UPDATE users SET role = COALESCE(?, role), status = COALESCE(?, status), name = COALESCE(?, name), updated_at = ? WHERE id = ?",
      patch.role ?? null, patch.status ?? null, patch.name?.trim() || null, now(), id,
    );
    if (patch.status !== undefined && patch.status !== "active") await endUserSessions(id);
  });
}

/** 내 정보에서 비밀번호 바꾸기: 현재 비밀번호가 맞아야 바뀐다. 없는 회원도 같은 문구로 거절한다. 새 비밀번호는 passwordProblem 규칙. */
export async function changePassword(
  id: string, currentPassword: string, newPassword: string,
): Promise<{ ok: true; sessionVersion: number } | { ok: false; error: string }> {
  const problem = passwordProblem(newPassword);
  if (problem) return { ok: false, error: problem };
  const row = await getUserById(id);
  if (!row || !(await verifyPassword(currentPassword, row.password_hash))) return { ok: false, error: "현재 비밀번호가 맞지 않습니다." };
  // 비밀번호가 바뀌면 다른 기기의 세션은 끝난다. 지금 기기는 라우트가 **여기서 돌려준 버전 그대로** 다시 발급한다 —
  // 다시 읽으면 그사이 다른 곳(관리자 재설정 등)이 올린 버전까지 새 토큰에 흡수된다.
  const updated = await get<{ session_version: number }>(
    "UPDATE users SET password_hash = ?, session_version = session_version + 1, updated_at = ? WHERE id = ? RETURNING session_version",
    await hashPasswordAsync(newPassword), now(), id,
  );
  if (!updated) return { ok: false, error: "현재 비밀번호가 맞지 않습니다." };
  return { ok: true, sessionVersion: Number(updated.session_version) };
}

/** 멤버 초대용 검색: 승인된 회원만, 이름·이메일 부분 일치(대소문자 무시). */
export async function searchActiveUsers(query: string, limit = 10): Promise<(UserRef & { email: string })[]> {
  // LIKE 의 %, _ 는 글자 그대로 찾도록 `!` 로 이스케이프한다.
  const pattern = `%${query.trim().toLowerCase().replace(/[!%_]/g, (ch) => `!${ch}`)}%`;
  const cap = Math.max(1, Math.min(Math.trunc(limit) || 10, 50));
  return all<UserRef & { email: string }>(
    `SELECT id, name, email FROM users
      WHERE status = 'active' AND (LOWER(name) LIKE ? ESCAPE '!' OR LOWER(email) LIKE ? ESCAPE '!')
      ORDER BY name, email LIMIT ?`,
    pattern, pattern, cap,
  );
}

/**
 * 그 회원의 세션 버전을 올린다 — 이미 발급된 세션 토큰이 모두 무효가 된다(getSessionUser 가 null).
 * 올린 뒤의 버전을 돌려준다(없는 회원이면 null). 지금 기기를 다시 발급할 때는 이 값으로 서명한다.
 */
export async function bumpSessionVersion(id: string): Promise<number | null> {
  const row = await get<{ session_version: number }>(
    "UPDATE users SET session_version = session_version + 1, updated_at = ? WHERE id = ? RETURNING session_version", now(), id,
  );
  return row ? Number(row.session_version) : null;
}

/**
 * 그 회원의 모든 기기를 로그아웃시키고(세션 버전 +1) 폰 푸시 구독을 지운다 — 비활성이 된 사람·비밀번호나 이메일이 바뀐 사람의
 * 폰에 더는 알림이 가지 않게(다시 로그인하면 그 기기가 다시 저장한다). 트랜잭션 안에서 불러 바꾼 내용과 함께 커밋한다.
 * 올린 뒤의 버전을 돌려준다(없는 회원이면 null). 열린 실시간 스트림을 닫는 것은 라우트가 커밋 뒤에 한다(revokeUserStreams).
 */
async function endUserSessions(id: string): Promise<number | null> {
  const version = await bumpSessionVersion(id);
  await run("DELETE FROM push_subscriptions WHERE user_id = ?", id);
  return version;
}

/**
 * 활성 관리자 행을 모두 잠근다(트랜잭션 안에서). 두 관리자가 동시에 서로를 내리거나 비활성으로 바꾸면 둘 다
 * "다른 관리자가 남는다"고 보고 통과할 수 있다 — 같은 행을 잠가 줄 세우면 뒤에 온 쪽은 앞의 결과를 보고 판단한다.
 * (lockProject 와 같은 방식: 아무것도 바꾸지 않는 UPDATE 가 행 잠금을 잡는다.)
 */
async function lockActiveAdmins(): Promise<void> {
  await run("UPDATE users SET updated_at = updated_at WHERE role = 'admin' AND status = 'active'");
}

// ── 관리자의 회원 관리(/admin/users 상세) ──────────────────────────────────────────

export type UserProjectItem = { id: string; title: string; role: MemberRole };
export type UserDetail = UserListItem & { updatedAt: string; projects: UserProjectItem[] };

/** 회원 상세: 프로필과 참여 중인 프로젝트(이름·역할). 비밀번호 해시·세션 버전은 싣지 않는다. 없으면 null. */
export async function getUserDetail(id: string): Promise<UserDetail | null> {
  const row = await getUserById(id);
  if (!row) return null;
  const projects = await all<UserProjectItem>(
    `SELECT p.id AS id, p.title AS title, m.role AS role
       FROM project_members m JOIN projects p ON p.id = m.project_id
      WHERE m.user_id = ?
      ORDER BY p.title, p.id`,
    id,
  );
  return {
    id: row.id, email: row.email, name: row.name, role: row.role, status: row.status,
    createdAt: row.created_at, updatedAt: row.updated_at,
    projects: projects.map((p) => ({ id: p.id, title: p.title, role: p.role })),
  };
}

export type AdminUserPatch = { name?: string; email?: string; role?: UserRole; status?: UserStatus };
export type AdminUserField = keyof AdminUserPatch;
/**
 * - revokeStreams: 열린 실시간 스트림을 커밋 뒤 닫아야 하는지(이메일 변경·승인 이외·관리자에서 내려감).
 * - sessionVersion: 세션을 끝낸 변경이면 올린 뒤의 버전(본인 기기를 다시 발급할 때 이 값으로 서명), 아니면 null.
 */
export type AdminUpdateOutcome = {
  changed: AdminUserField[]; previousEmail: string; revokeStreams: boolean; sessionVersion: number | null;
};

type Actor = { id: string; role: UserRole };

const notAdmin = { ok: false, status: 403, error: "관리자만 할 수 있습니다." } as const;
const noUser = { ok: false, status: 404, error: "회원을 찾을 수 없습니다." } as const;
const emailTaken = { ok: false, status: 409, error: "이미 다른 회원이 쓰는 이메일입니다." } as const;

/**
 * 관리자가 회원의 이름·이메일·역할·상태를 바꾼다. 지금 값과 같은 칸은 바꾸지 않는다(상세 화면은 모든 칸을 보낸다).
 * - 이름은 nameProblem 규칙(1~NAME_MAX 자), 이메일은 형식·200자·중복(대소문자 무시) 검사 후 소문자로 저장.
 * - 자기 자신의 역할·상태는 바꾸지 못한다(관리자가 한 명도 없어지지 않게). 이름·이메일은 된다.
 * - 관리자를 내리거나 승인 이외로 바꿀 때 다른 활성 관리자가 남지 않으면 409(활성 관리자 행을 잠근 뒤 판단).
 * - 이메일이 바뀌거나 상태가 승인(active) 이외로 바뀌면 그 회원의 세션 버전을 올리고(모든 기기 로그아웃) 폰 푸시 구독을 지운다.
 *   열린 실시간 스트림을 닫는 것은 라우트가 커밋 뒤에 한다(revokeUserStreams).
 */
export async function adminUpdateUser(actor: Actor, id: string, patch: AdminUserPatch): Promise<TaskResult<AdminUpdateOutcome>> {
  if (actor.role !== "admin") return notAdmin;
  const row = await getUserById(id);
  if (!row) return noUser;

  const next: AdminUserPatch = {};
  if (patch.name !== undefined && patch.name.trim() !== row.name) {
    const name = patch.name.trim();
    const problem = nameProblem(name);
    if (problem) return { ok: false, status: 400, error: problem };
    next.name = name;
  }
  if (patch.email !== undefined && patch.email.trim().toLowerCase() !== row.email.toLowerCase()) {
    const parsed = emailSchema.safeParse(patch.email);
    if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "이메일 형식을 확인해 주세요." };
    const email = parsed.data;
    const owner = await get<{ id: string }>("SELECT id FROM users WHERE LOWER(email) = ? AND id <> ?", email, id);
    if (owner) return emailTaken;
    next.email = email;
  }
  if (patch.role !== undefined && patch.role !== row.role) next.role = patch.role;
  if (patch.status !== undefined && patch.status !== row.status) next.status = patch.status;

  if (id === actor.id && (next.role !== undefined || next.status !== undefined)) {
    return { ok: false, status: 409, error: "자기 계정의 역할·상태는 바꿀 수 없습니다." };
  }
  const changed = Object.keys(next) as AdminUserField[];
  if (changed.length === 0) return { ok: true, value: { changed, previousEmail: row.email, revokeStreams: false, sessionVersion: null } };

  const endsSessions = next.email !== undefined || (next.status !== undefined && next.status !== "active");
  // 관리자에서 내려가면 세션은 그대로지만(역할은 요청마다 다시 읽는다) 관리자 권한으로 열어 둔 프로젝트 스트림은 닫아야 한다.
  const revokeStreams = endsSessions || next.role === "member";
  let outcome: "ok" | "last-admin";
  let sessionVersion: number | null = null;
  try {
    outcome = await transaction(async () => {
      if (next.role !== undefined || next.status !== undefined) {
        // 마지막 활성 관리자를 지키는 판단은 잠근 뒤의 값으로 한다(동시에 서로를 내리는 두 요청).
        await lockActiveAdmins();
        const fresh = await get<{ role: UserRole; status: UserStatus }>("SELECT role, status FROM users WHERE id = ?", id);
        const isActiveAdmin = fresh?.role === "admin" && fresh.status === "active";
        const staysActiveAdmin = (next.role ?? fresh?.role) === "admin" && (next.status ?? fresh?.status) === "active";
        if (isActiveAdmin && !staysActiveAdmin) {
          const others = await get<{ n: number | string }>(
            "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active' AND id <> ?", id,
          );
          if (Number(others?.n ?? 0) === 0) return "last-admin" as const;
        }
      }
      await run(
        `UPDATE users SET name = COALESCE(?, name), email = COALESCE(?, email), role = COALESCE(?, role), status = COALESCE(?, status),
                          updated_at = ?
          WHERE id = ?`,
        next.name ?? null, next.email ?? null, next.role ?? null, next.status ?? null, now(), id,
      );
      if (endsSessions) sessionVersion = await endUserSessions(id);
      return "ok" as const;
    });
  } catch (error) {
    // 같은 이메일로 동시에 바꾸면 위의 확인을 둘 다 통과하고 UNIQUE 에서 갈린다.
    if (isUniqueViolation(error)) return emailTaken;
    throw error;
  }
  if (outcome === "last-admin") return { ok: false, status: 409, error: "마지막 관리자는 바꿀 수 없습니다." };
  return { ok: true, value: { changed, previousEmail: row.email, revokeStreams, sessionVersion } };
}

/**
 * 관리자가 회원의 비밀번호를 정한다(현재 비밀번호는 묻지 않는다). passwordProblem 규칙(8자 이상, 72바이트까지).
 * 자기 비밀번호는 "내 정보"에서(현재 비밀번호 확인). 그 회원의 모든 기기를 로그아웃시키고 폰 푸시 구독도 지운다(endUserSessions).
 */
export async function adminSetPassword(actor: Actor, id: string, newPassword: string): Promise<TaskResult> {
  if (actor.role !== "admin") return notAdmin;
  if (id === actor.id) return { ok: false, status: 409, error: "내 비밀번호는 내 정보에서 바꿔 주세요." };
  const problem = passwordProblem(newPassword);
  if (problem) return { ok: false, status: 400, error: problem };
  if (!(await getUserById(id))) return noUser;
  const hash = await hashPasswordAsync(newPassword);
  await transaction(async () => {
    await run("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?", hash, now(), id);
    await endUserSessions(id);
  });
  return { ok: true, value: undefined };
}

const FIELD_LABEL: Record<AdminUserField, string> = { name: "이름", email: "이메일", role: "역할", status: "상태" };

/**
 * 서버 로그용 감사 한 줄: 누가(관리자 이메일) 누구의(회원 id·이메일) 무엇을 바꿨는지. 값은 이메일만 남기고,
 * 비밀번호는 "바뀜"만 쓴다. 바뀐 것이 없으면 null.
 */
export function describeAdminChange(
  actor: { id: string; email: string },
  target: { id: string; email: string },
  change: { changed: AdminUserField[]; previousEmail: string; password?: boolean },
): string | null {
  const parts = change.changed.map((field) =>
    field === "email" ? `이메일(${change.previousEmail} → ${target.email})` : FIELD_LABEL[field]);
  if (change.password) parts.push("비밀번호(바뀜)");
  if (parts.length === 0) return null;
  return `[회원 관리] 관리자 ${actor.email}(${actor.id}) → 회원 ${target.email}(${target.id}): ${parts.join(", ")}`;
}
