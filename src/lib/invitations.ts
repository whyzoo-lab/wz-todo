import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { all, get, run, transaction } from "@/lib/db";
import { buildInviteMail } from "@/lib/invite-mail";
import { PENDING_ACCOUNT_MESSAGE, UNAVAILABLE_ACCOUNT_MESSAGE } from "@/lib/invite-view";
import { sendMail } from "@/lib/mailer";
import { canManageProject } from "@/lib/permissions";
import { recordAction } from "@/lib/project-data";
import { lockProject } from "@/lib/stages";
import type { ProjectAccess, SessionUser, TaskResult, UserStatus } from "@/lib/types";
import { createUser, emailSchema, getUserByEmail, nameSchema, newPasswordSchema } from "@/lib/users";

// 이메일 초대. next/headers 를 쓰지 않는다.
// - 승인된(active) 계정이 있는 이메일은 곧바로 멤버로 넣는다. 그 밖(계정이 없거나, 승인 대기·비활성 계정)은 초대장(7일)을 만들고
//   /invite/<토큰> 링크를 준다. 승인 대기 계정은 이메일 확인 없이 만들어지므로(남이 그 주소로 먼저 신청했을 수도 있다) 멤버십을
//   직접 묶지 않는다 — 링크 화면이 "승인을 기다리세요"/"가입할 수 없어요"를 보여 주고, 승인된 뒤 로그인해 링크로 참여한다.
// - 토큰은 32바이트 난수(base64url)이고 DB 에는 sha256 만 둔다 — DB 가 새어도 링크를 만들 수 없다. 한 번 쓰면 끝이다.
// - 초대 링크로 가입하면(초대받은 그 이메일로만) 관리자 승인 없이 바로 활성 + 멤버. 이미 있는 계정은 건드리지 않는다
//   (비활성 계정을 되살리지 않는다).
// 메일은 트랜잭션이 끝난 뒤 라우트가 sendInvitationMail 로 보낸다. 실패해도 초대는 그대로다.

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60_000;
/** 한 주소로 24시간에 보내는 초대 메일 수 상한(초대한 사람이 달라도 합쳐 센다). */
export const INVITE_MAIL_PER_RECIPIENT = 3;
const DAY_MS = 24 * 60 * 60_000;
const DEFAULT_DAILY_MAIL_LIMIT = 200;
const DEFAULT_PER_INVITER_DAILY_MAIL_LIMIT = 50;
const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type InviteOutcome =
  | {
    kind: "member-added"; userId: string; email: string;
    projectId: string; projectTitle: string; link: string;
  }
  | {
    kind: "invited"; invitationId: string; email: string; expiresAt: string;
    projectId: string; projectTitle: string; link: string;
    /** 이 이메일로 가입 승인을 기다리는 계정이 있다(초대한 사람·메일에 "승인 뒤 링크로" 안내). 비활성 계정은 드러내지 않는다(false). */
    accountPending: boolean;
    /** 다시 보내기로 토큰을 바꿨으면 바꾸기 전 토큰의 해시 — 새 링크가 아무에게도 가지 않으면 되돌린다(settleInvitationMail). 응답에 싣지 않는다. */
    previousTokenHash: string | null;
  };

/**
 * 초대받은 이메일로 이미 있는 계정에 대해 링크 화면이 알아야 하는 것만: 없음(가입 폼) · 있음(로그인) · 승인 대기(기다리라는 안내) ·
 * 쓸 수 없음(비활성 — 까닭은 밝히지 않는다. 링크는 공개 경로라 계정 상태를 흘리지 않는다).
 */
export type InviteeAccount = "none" | "exists" | "pending" | "unavailable";

const ACCOUNT_VIEW: Record<UserStatus, InviteeAccount> = { active: "exists", pending: "pending", disabled: "unavailable" };

export type InvitationInfo =
  | {
    status: "pending"; id: string; projectId: string; projectTitle: string; email: string; inviterName: string; expiresAt: string;
    account: InviteeAccount;
  }
  | { status: "expired" | "accepted"; projectTitle: string };

/** inviterRevoked: 초대한 사람이 이 프로젝트를 더는 관리하지 못해 링크가 무효(다시 보내면 살아난다). */
export type PendingInvitation = {
  id: string; email: string; invitedBy: string; createdAt: string; expiresAt: string; expired: boolean; inviterRevoked: boolean;
};

const fail = <T>(status: 400 | 403 | 404 | 409 | 410, error: string): TaskResult<T> => ({ ok: false, status, error });
const ok = <T>(value: T): TaskResult<T> => ({ ok: true, value });

// 이름·이메일·비밀번호 규칙과 한국어 문구는 users.ts 한 곳에서 온다.
const signupSchema = z.object({ name: nameSchema, password: newPasswordSchema }, { error: "가입 정보를 확인해 주세요." });

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * 초대 링크에 쓸 주소의 앞부분. APP_ORIGIN 이 있으면 그것(운영은 반드시), 없으면 개발에서만 요청 주소를 쓴다 —
 * 운영에서 Host 헤더로 링크를 만들면 남의 주소가 들어간 초대 메일을 보내게 만들 수 있다.
 */
export function resolveAppOrigin(env: Record<string, string | undefined>, requestUrl: string): string | null {
  const configured = (env.APP_ORIGIN ?? "").trim();
  if (configured) return httpOrigin(configured);
  return env.NODE_ENV === "production" ? null : httpOrigin(requestUrl);
}

function httpOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

async function projectTitleOf(projectId: string): Promise<string | null> {
  return (await get<{ title: string }>("SELECT title FROM projects WHERE id = ?", projectId))?.title ?? null;
}

/**
 * 관리자(소유자·사이트 관리자)가 이메일로 초대한다. 같은 프로젝트·이메일의 미수락 초대가 있으면 그 행의 토큰을 새로 만들고
 * 만료를 다시 7일로 늘린다(예전 링크는 더는 안 된다). 링크는 이 결과에만 있다(DB 에는 해시만).
 */
export async function inviteByEmail(
  a: ProjectAccess, rawEmail: string, opts: { origin: string; now?: Date },
): Promise<TaskResult<InviteOutcome>> {
  if (!canManageProject(a)) return fail(403, "멤버를 초대할 권한이 없습니다.");
  const parsed = emailSchema.safeParse(rawEmail);
  if (!parsed.success) return fail(400, "이메일 주소를 확인해 주세요.");
  const email = parsed.data;
  const now = opts.now ?? new Date();

  const result = await transaction(async (): Promise<TaskResult<InviteOutcome>> => {
    // 같은 이메일을 동시에 두 번 눌러도 초대장이 둘 생기지 않게 프로젝트 단위로 줄 세운다.
    await lockProject(a.projectId);
    const projectTitle = await projectTitleOf(a.projectId);
    if (projectTitle === null) return fail(404, "프로젝트를 찾을 수 없습니다.");

    const user = await getUserByEmail(email);
    if (user && await get("SELECT 1 AS found FROM project_members WHERE project_id = ? AND user_id = ?", a.projectId, user.id)) {
      return fail(409, "이미 이 프로젝트의 멤버예요.");
    }
    if (user?.status === "active") {
      await run(
        "INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?) ON CONFLICT DO NOTHING",
        a.projectId, user.id, now.toISOString(),
      );
      // 따로 가입해 버린 사람의 남은 초대장은 더 쓸 일이 없다.
      await run("DELETE FROM project_invitations WHERE project_id = ? AND email = ? AND accepted_at IS NULL", a.projectId, email);
      return ok({
        kind: "member-added", userId: user.id, email,
        projectId: a.projectId, projectTitle, link: `${opts.origin}/projects/${a.projectId}`,
      });
    }

    // 계정이 없거나, 승인 대기·비활성 계정: 일반 초대장. 링크 화면이 계정 상태에 맞는 안내를 보여 준다.
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS).toISOString();
    const existing = await get<{ id: string; token_hash: string }>(
      "SELECT id, token_hash FROM project_invitations WHERE project_id = ? AND email = ? AND accepted_at IS NULL ORDER BY created_at DESC, id LIMIT 1",
      a.projectId, email,
    );
    const invitationId = existing?.id ?? randomUUID();
    if (existing) {
      await run(
        "UPDATE project_invitations SET token_hash = ?, invited_by = ?, created_at = ?, expires_at = ? WHERE id = ?",
        hashToken(token), a.user.id, now.toISOString(), expiresAt, invitationId,
      );
    } else {
      await run(
        `INSERT INTO project_invitations (id, project_id, email, token_hash, invited_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        invitationId, a.projectId, email, hashToken(token), a.user.id, now.toISOString(), expiresAt,
      );
    }
    return ok({
      kind: "invited", invitationId, email, expiresAt, projectId: a.projectId, projectTitle, link: `${opts.origin}/invite/${token}`,
      accountPending: user?.status === "pending", previousTokenHash: existing?.token_hash ?? null,
    });
  });

  if (result.ok) {
    if (result.value.kind === "member-added") {
      await recordAction(a.projectId, a.user, "멤버를 추가했습니다", "member", result.value.userId);
    } else {
      await recordAction(a.projectId, a.user, "이메일로 초대했습니다", "invitation", result.value.invitationId);
    }
  }
  return result;
}

export type MailQuota = "ok" | "daily-limit" | "inviter-limit" | "recipient-limit";
export type MailLimits = { daily: number; perInviter: number };

function limitFrom(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isInteger(value) && value >= 0 ? value : fallback;
}

/** 사이트 전체 하루 초대 메일 상한(INVITE_MAIL_DAILY_LIMIT, 기본 200). */
export function inviteMailDailyLimit(env: Record<string, string | undefined> = process.env): number {
  return limitFrom(env.INVITE_MAIL_DAILY_LIMIT, DEFAULT_DAILY_MAIL_LIMIT);
}

/** 초대한 사람 한 명의 하루 초대 메일 상한(INVITE_MAIL_PER_INVITER_DAILY_LIMIT, 기본 50) — 한 사람이 사이트 상한을 다 쓰지 못하게. */
export function inviteMailPerInviterDailyLimit(env: Record<string, string | undefined> = process.env): number {
  return limitFrom(env.INVITE_MAIL_PER_INVITER_DAILY_LIMIT, DEFAULT_PER_INVITER_DAILY_MAIL_LIMIT);
}

const mailLimits = (): MailLimits => ({ daily: inviteMailDailyLimit(), perInviter: inviteMailPerInviterDailyLimit() });

/**
 * 초대 메일 한 통을 보내도 되는지 보고, 되면 한 칸을 잡아 기록한다(보내기 전에 잡아 동시 요청이 상한을 넘지 않게). 초대 요청의 시간당
 * rate limit 과 별개로 24시간 상한 세 가지를 둔다: 사이트 전체, 초대한 사람별(한 사람이 사이트 상한을 다 쓰지 못하게), 받는 주소별 3통(메일 폭탄 방지).
 * 막힌 시도는 세지 않고, 보내지 못한 메일은 deliverInvitationMail 이 releaseInvitationMail 로 그 칸을 돌려준다 — 실제로 보낸 것만 센다.
 * (동시에 들어온 요청이 같은 순간에 세면 한두 통 넘을 수 있다. 상한의 목적에는 충분하다.)
 */
export async function reserveInvitationMail(
  rawEmail: string, inviterId: string, now: Date = new Date(), limits: MailLimits = mailLimits(),
): Promise<MailQuota> {
  const email = rawEmail.trim().toLowerCase();
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const count = async (where: string, ...values: string[]) =>
    (await get<{ n: number | string }>(`SELECT COUNT(*) AS n FROM invitation_mail_log WHERE ${where} AND sent_at >= ?`, ...values, since))?.n;
  return transaction(async (): Promise<MailQuota> => {
    await run("DELETE FROM invitation_mail_log WHERE sent_at < ?", new Date(now.getTime() - 2 * DAY_MS).toISOString());
    if (Number(await count("1 = 1")) >= limits.daily) return "daily-limit";
    if (Number(await count("inviter_id = ?", inviterId)) >= limits.perInviter) return "inviter-limit";
    if (Number(await count("email = ?", email)) >= INVITE_MAIL_PER_RECIPIENT) return "recipient-limit";
    await run("INSERT INTO invitation_mail_log (email, sent_at, inviter_id) VALUES (?, ?, ?)", email, now.toISOString(), inviterId);
    return "ok";
  });
}

/** reserveInvitationMail 이 잡은 칸 하나를 돌려준다(보내지 못한 메일은 상한에 세지 않는다). */
export async function releaseInvitationMail(rawEmail: string, inviterId: string, at: Date): Promise<void> {
  await run(
    `DELETE FROM invitation_mail_log WHERE ctid IN (
       SELECT ctid FROM invitation_mail_log WHERE email = ? AND sent_at = ? AND inviter_id = ? LIMIT 1)`,
    rawEmail.trim().toLowerCase(), at.toISOString(), inviterId,
  );
}

/**
 * 상한을 확인하고 초대 메일을 보낸다. 상한에 걸리면 보내지 않고 그 이유를 돌려준다(초대는 그대로). 보내지 못하면 잡은 칸을 돌려준다.
 * 던지지 않는다 — 커밋된 초대 뒤에 부르므로 상한 기록(DB) 오류도 `sent: false` 로 돌려준다.
 */
export async function deliverInvitationMail(
  outcome: InviteOutcome, inviter: SessionUser, options: { timeoutMs?: number; now?: Date } = {},
): Promise<{ sent: boolean; skipped: Exclude<MailQuota, "ok"> | null }> {
  const at = options.now ?? new Date();
  let quota: MailQuota;
  try {
    quota = await reserveInvitationMail(outcome.email, inviter.id, at);
  } catch (error) {
    // 초대는 이미 커밋됐다 — 상한 기록이 실패해도 요청을 실패시키지 않고 "보내지 못함"으로 알린다(보내지도 않는다).
    console.error("초대 메일 상한을 기록하지 못해 메일을 보내지 않았습니다.", error instanceof Error ? error.message : "알 수 없는 오류");
    return { sent: false, skipped: null };
  }
  if (quota !== "ok") return { sent: false, skipped: quota };
  const sent = await sendInvitationMail(outcome, inviter, options);
  if (!sent) {
    try {
      await releaseInvitationMail(outcome.email, inviter.id, at);
    } catch (error) {
      console.error("보내지 못한 초대 메일의 상한 기록을 지우지 못했습니다.", error instanceof Error ? error.message : "알 수 없는 오류");
    }
  }
  return { sent, skipped: null };
}

/**
 * 메일을 보낸 뒤의 정리. 다시 보내기에서 새 링크가 메일로도, 응답으로도(사이트 관리자가 아니면 받지 못한다 — invitationResponse)
 * 나가지 않았으면 토큰을 바꾸기 전 것으로 되돌린다 — 안 그러면 받는 사람이 이미 메일로 받은 링크만 죽고 새 링크는 아무도 모른다.
 * 만료 연장·초대한 사람은 그대로 둔다. 그사이 다른 요청이 토큰을 또 바꿨으면 건드리지 않는다.
 */
export async function settleInvitationMail(
  outcome: InviteOutcome, mail: { sent: boolean }, viewer: Pick<ProjectAccess, "isSiteAdmin">,
): Promise<void> {
  if (outcome.kind !== "invited" || !outcome.previousTokenHash || mail.sent || viewer.isSiteAdmin) return;
  const token = outcome.link.slice(outcome.link.lastIndexOf("/") + 1);
  await run(
    "UPDATE project_invitations SET token_hash = ? WHERE id = ? AND token_hash = ? AND accepted_at IS NULL",
    outcome.previousTokenHash, outcome.invitationId, hashToken(token),
  );
}

export type InvitationResponse = {
  kind: InviteOutcome["kind"]; email: string; sent: boolean; skipped: Exclude<MailQuota, "ok"> | null;
  pendingApproval: boolean; link: string | null; expiresAt: string | null;
};

/**
 * 초대 API 응답. 가입 링크(토큰)는 **사이트 관리자에게, 메일을 보내지 못했을 때만** 싣는다("링크 복사"용).
 * 소유자는 아무 회원이나 프로젝트를 만들어 될 수 있다 — 소유자가 링크를 받으면 메일함 주인이 아니어도 그 주소로
 * 승인 없이 활성 계정을 만들 수 있다(상한에 일부러 걸어 "못 보냄"을 만들 수도 있다). 바로 추가된 멤버의 프로젝트 링크는 비밀이 아니다.
 */
export function invitationResponse(
  outcome: InviteOutcome, mail: { sent: boolean; skipped: Exclude<MailQuota, "ok"> | null }, viewer: Pick<ProjectAccess, "isSiteAdmin">,
): InvitationResponse {
  const invited = outcome.kind === "invited";
  return {
    kind: outcome.kind,
    email: outcome.email,
    sent: mail.sent,
    skipped: mail.skipped,
    pendingApproval: invited && outcome.accountPending,
    link: !invited || (viewer.isSiteAdmin && !mail.sent) ? outcome.link : null,
    expiresAt: invited ? outcome.expiresAt : null,
  };
}

/** 초대 메일(초대장이면 가입 링크, 바로 추가했으면 프로젝트 링크). 보냈으면 true — 실패해도 초대는 그대로다. 상한은 보지 않는다(deliverInvitationMail). */
export async function sendInvitationMail(
  outcome: InviteOutcome, inviter: SessionUser, options: { timeoutMs?: number } = {},
): Promise<boolean> {
  const mail = buildInviteMail({
    kind: outcome.kind,
    projectTitle: outcome.projectTitle,
    inviterName: inviter.name,
    link: outcome.link,
    expiresAt: outcome.kind === "invited" ? outcome.expiresAt : null,
    pendingApproval: outcome.kind === "invited" && outcome.accountPending,
  });
  return sendMail({ to: outcome.email, ...mail }, options);
}

type InvitationRow = {
  id: string; project_id: string; email: string; token_hash: string; expires_at: string; accepted_at: string | null;
  title: string; inviter_name: string | null; invited_by: string | null;
  /** 초대한 사람이 아직 활성이고 이 프로젝트를 관리할 수 있는가(소유자 또는 사이트 관리자) — 1/0. */
  inviter_ok: number | string;
};

// 초대장은 초대한 사람의 권한을 빌린 것이다. 그 사람이 비활성이 되거나 지워졌거나 소유자에서 내려오거나 빠지면
// 남은 초대장도 함께 쓸 수 없다(i = project_invitations, u = 초대한 사람). 모르는 토큰과 같은 응답을 준다.
const INVITER_OK_SQL = `CASE WHEN u.status = 'active' AND (u.role = 'admin' OR EXISTS (
    SELECT 1 FROM project_members m WHERE m.project_id = i.project_id AND m.user_id = i.invited_by AND m.role = 'owner'
  )) THEN 1 ELSE 0 END`;

const inviterOk = (row: Pick<InvitationRow, "inviter_ok">) => Number(row.inviter_ok) === 1;

async function findByToken(token: string): Promise<InvitationRow | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const row = await get<InvitationRow>(
    `SELECT i.id, i.project_id, i.email, i.token_hash, i.expires_at, i.accepted_at, i.invited_by, p.title, u.name AS inviter_name,
            ${INVITER_OK_SQL} AS inviter_ok
       FROM project_invitations i JOIN projects p ON p.id = i.project_id LEFT JOIN users u ON u.id = i.invited_by
      WHERE i.token_hash = ?`,
    hashToken(token),
  );
  return row ?? null;
}

const isExpired = (row: { expires_at: string }, now: Date) => new Date(row.expires_at).getTime() <= now.getTime();

/** 링크를 연 사람에게 보여 줄 정보. 토큰이 맞을 때만 돌려준다(아니면 null). 쓴 초대·지난 초대는 상태와 프로젝트 이름만. */
export async function getInvitationByToken(token: string, now: Date = new Date()): Promise<InvitationInfo | null> {
  const row = await findByToken(token);
  if (!row) return null;
  if (row.accepted_at) return { status: "accepted", projectTitle: row.title };
  if (!inviterOk(row)) return null;
  if (isExpired(row, now)) return { status: "expired", projectTitle: row.title };
  const account = await getUserByEmail(row.email);
  return {
    status: "pending", id: row.id, projectId: row.project_id, projectTitle: row.title, email: row.email,
    inviterName: row.inviter_name ?? "", expiresAt: row.expires_at, account: account ? ACCOUNT_VIEW[account.status] : "none",
  };
}

/** 쓸 수 없는 초대면 그 실패를, 쓸 수 있으면 null. 초대한 사람이 권한을 잃었으면 모르는 토큰과 같다. */
function unusable(row: InvitationRow | null | undefined, now: Date): TaskResult<never> | null {
  if (!row) return fail(404, "초대를 찾을 수 없어요. 링크를 다시 확인해 주세요.");
  if (row.accepted_at) return fail(410, "이미 사용한 초대예요.");
  if (!inviterOk(row)) return fail(404, "초대를 찾을 수 없어요. 링크를 다시 확인해 주세요.");
  if (isExpired(row, now)) return fail(410, "초대 기한이 지났어요. 초대한 분께 다시 보내 달라고 해 주세요.");
  return null;
}

/** 트랜잭션 안에서(프로젝트를 잠근 뒤) 같은 토큰의 행을 다시 읽는다 — 동시에 두 번 써도 한 번만 통과한다. */
async function lockedRow(row: InvitationRow): Promise<InvitationRow | undefined> {
  await lockProject(row.project_id);
  // 초대한 사람의 회원 행도 잡는다 — 관리자가 그 사람을 끄거나 내리는 쓰기(프로젝트 잠금을 잡지 않는다)와 엇갈려도
  // 그 쓰기가 끝난 뒤의 상태를 보거나, 이 수락이 끝날 때까지 그 쓰기가 기다린다. 멤버 제외·소유자 변경은 프로젝트 잠금으로 줄 선다.
  if (row.invited_by) await get("SELECT 1 AS found FROM users WHERE id = ? FOR SHARE", row.invited_by);
  const fresh = await get<Pick<InvitationRow, "expires_at" | "accepted_at" | "inviter_ok">>(
    `SELECT i.expires_at, i.accepted_at, ${INVITER_OK_SQL} AS inviter_ok
       FROM project_invitations i LEFT JOIN users u ON u.id = i.invited_by
      WHERE i.id = ? AND i.token_hash = ?`,
    row.id, row.token_hash,
  );
  return fresh ? { ...row, ...fresh } : undefined;
}

async function markAccepted(row: InvitationRow, userId: string, now: Date) {
  await run("UPDATE project_invitations SET accepted_at = ?, accepted_user_id = ? WHERE id = ?", now.toISOString(), userId, row.id);
  await run(
    "INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?) ON CONFLICT DO NOTHING",
    row.project_id, userId, now.toISOString(),
  );
}

/** 로그인한 회원이 초대를 받는다. 초대받은 이메일(대소문자 무시)과 같은 계정이어야 한다. */
export async function acceptInvitation(token: string, user: SessionUser, now: Date = new Date()): Promise<TaskResult<{ projectId: string }>> {
  const row = await findByToken(token);
  const early = unusable(row, now);
  if (early || !row) return early ?? fail(404, "초대를 찾을 수 없어요.");
  if (row.email !== user.email.trim().toLowerCase()) {
    return fail(403, `이 초대는 ${row.email} 주소로 보낸 거예요. 그 이메일로 로그인해 주세요.`);
  }
  const result = await transaction(async (): Promise<TaskResult<{ projectId: string }>> => {
    const fresh = await lockedRow(row);
    const blocked = unusable(fresh, now);
    if (blocked) return blocked;
    await markAccepted(row, user.id, now);
    return ok({ projectId: row.project_id });
  });
  if (result.ok) await recordAction(row.project_id, user, "초대를 받아 참여했습니다", "member", user.id);
  return result;
}

class InviteSignupTaken extends Error {}

/** 초대 가입 결과. name·email·inviterId 는 라우트가 사이트 관리자에게 알릴 때 쓴다. */
export type InviteSignup = { projectId: string; userId: string; name: string; email: string; inviterId: string | null };

/**
 * 초대 링크로 가입: 초대받은 이메일로 계정을 만들고(관리자 승인 없이 active) 멤버로 넣는다.
 * 그 이메일의 계정이 이미 있으면(상태와 상관없이) 만들지도 바꾸지도 않고 409 — 로그인한 뒤 참여하게 한다.
 */
export async function signupWithInvitation(
  token: string, input: { name: string; password: string }, now: Date = new Date(),
): Promise<TaskResult<InviteSignup>> {
  const parsed = signupSchema.safeParse(input);
  if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "가입 정보를 확인해 주세요.");
  const row = await findByToken(token);
  const early = unusable(row, now);
  if (early || !row) return early ?? fail(404, "초대를 찾을 수 없어요.");
  const taken = fail<InviteSignup>(409, "이미 가입된 이메일이에요. 로그인한 뒤 이 링크를 다시 열어 주세요.");
  const waiting = fail<InviteSignup>(409, PENDING_ACCOUNT_MESSAGE);
  const unavailable = fail<InviteSignup>(409, UNAVAILABLE_ACCOUNT_MESSAGE);

  let result: TaskResult<InviteSignup>;
  try {
    result = await transaction(async () => {
      const fresh = await lockedRow(row);
      const blocked = unusable(fresh, now);
      if (blocked) return blocked;
      const existing = await getUserByEmail(row.email);
      if (existing) return existing.status === "pending" ? waiting : existing.status === "disabled" ? unavailable : taken;
      const created = await createUser({ email: row.email, name: parsed.data.name, password: parsed.data.password, status: "active" });
      // 이름·비밀번호 규칙(예: 72바이트 넘는 비밀번호)은 그 문구 그대로 400 — 아직 아무것도 쓰지 않았다.
      if (!created.ok && created.status === 400) return fail<InviteSignup>(400, created.error);
      // 다른 경로로 같은 이메일이 막 가입했다 — 던져서 이 트랜잭션을 통째로 되돌린다.
      if (!created.ok) throw new InviteSignupTaken();
      await markAccepted(row, created.id, now);
      return ok({ projectId: row.project_id, userId: created.id, name: parsed.data.name, email: row.email, inviterId: row.invited_by });
    });
  } catch (error) {
    if (error instanceof InviteSignupTaken) return taken;
    throw error;
  }
  if (result.ok) {
    const actor: SessionUser = { id: result.value.userId, name: parsed.data.name, email: row.email, role: "member" };
    await recordAction(row.project_id, actor, "초대를 받아 가입하고 참여했습니다", "member", actor.id);
  }
  return result;
}

/** 아직 받지 않은 초대(지난 것 포함, 최근 보낸 순). 관리자만. */
export async function listInvitations(a: ProjectAccess, now: Date = new Date()): Promise<TaskResult<PendingInvitation[]>> {
  if (!canManageProject(a)) return fail(403, "초대 목록을 볼 권한이 없습니다.");
  const rows = await all<{ id: string; email: string; created_at: string; expires_at: string; inviter: string | null; inviter_ok: number | string }>(
    `SELECT i.id, i.email, i.created_at, i.expires_at, u.name AS inviter, ${INVITER_OK_SQL} AS inviter_ok
       FROM project_invitations i LEFT JOIN users u ON u.id = i.invited_by
      WHERE i.project_id = ? AND i.accepted_at IS NULL
      ORDER BY i.created_at DESC, i.id`,
    a.projectId,
  );
  return ok(rows.map((row) => ({
    id: row.id, email: row.email, invitedBy: row.inviter ?? "", createdAt: row.created_at, expiresAt: row.expires_at,
    expired: isExpired(row, now), inviterRevoked: !inviterOk(row),
  })));
}

/** 초대가 속한 프로젝트(라우트가 권한을 확인하려고). 없으면 null. */
export async function getInvitationProjectId(id: string): Promise<string | null> {
  return (await get<{ project_id: string }>("SELECT project_id FROM project_invitations WHERE id = ?", id))?.project_id ?? null;
}

/** 받지 않은 초대를 지운다(링크가 바로 무효가 된다). 관리자만. */
export async function cancelInvitation(a: ProjectAccess, id: string): Promise<TaskResult> {
  if (!canManageProject(a)) return fail(403, "초대를 취소할 권한이 없습니다.");
  // 수락과 같은 잠금 아래에서 다시 본다 — 수락과 취소가 엇갈려 "멤버는 들어왔는데 초대 기록은 지워진" 상태가 되지 않게.
  const result = await transaction(async (): Promise<TaskResult> => {
    await lockProject(a.projectId);
    const row = await get("SELECT 1 AS found FROM project_invitations WHERE id = ? AND project_id = ? AND accepted_at IS NULL", id, a.projectId);
    if (!row) return fail(404, "초대를 찾을 수 없어요.");
    await run("DELETE FROM project_invitations WHERE id = ? AND project_id = ? AND accepted_at IS NULL", id, a.projectId);
    return ok(undefined);
  });
  if (result.ok) await recordAction(a.projectId, a.user, "초대를 취소했습니다", "invitation", id);
  return result;
}
