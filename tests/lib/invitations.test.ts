import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { all, get, run } from "@/lib/db";
import {
  acceptInvitation, cancelInvitation, deliverInvitationMail, getInvitationByToken, INVITATION_TTL_MS, INVITE_MAIL_PER_RECIPIENT,
  invitationResponse, inviteByEmail, inviteMailDailyLimit, inviteMailPerInviterDailyLimit, listInvitations, reserveInvitationMail,
  resolveAppOrigin, sendInvitationMail, settleInvitationMail, signupWithInvitation,
} from "@/lib/invitations";
import { setMailTransport, type MailTransport } from "@/lib/mailer";
import { getProjectAccess } from "@/lib/permissions";
import type { ProjectAccess, SessionUser } from "@/lib/types";
import { verifyLogin } from "@/lib/users";
import { makeProject, makeUser, resetDb } from "../helpers/db";

const ORIGIN = "https://todo.example.test";
const T0 = new Date("2026-10-27T03:00:00.000Z");
const DAY = 24 * 60 * 60_000;

beforeEach(resetDb);
afterEach(() => setMailTransport(null));

async function accessOf(projectId: string, user: SessionUser): Promise<ProjectAccess> {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

async function ownerProject() {
  const owner = await makeUser({ name: "김주인" });
  const { projectId } = await makeProject(owner);
  return { owner, projectId, access: await accessOf(projectId, owner) };
}

function tokenOf(link: string): string {
  const match = /\/invite\/([A-Za-z0-9_-]+)$/.exec(link);
  if (!match) throw new Error(`초대 링크가 아닙니다: ${link}`);
  return match[1];
}

async function invite(access: ProjectAccess, email: string, now = T0) {
  const result = await inviteByEmail(access, email, { origin: ORIGIN, now });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

async function isMember(projectId: string, userId: string) {
  return Boolean(await get("SELECT 1 AS found FROM project_members WHERE project_id = ? AND user_id = ?", projectId, userId));
}

test("inviting an unknown email stores a hashed single token, 7-day expiry and an /invite link", async () => {
  const { access, projectId, owner } = await ownerProject();
  const outcome = await invite(access, "  New.Person@Example.COM ");

  expect(outcome.kind).toBe("invited");
  expect(outcome.email).toBe("new.person@example.com");
  expect(outcome.link.startsWith(`${ORIGIN}/invite/`)).toBe(true);
  const token = tokenOf(outcome.link);
  expect(Buffer.from(token, "base64url").length).toBeGreaterThanOrEqual(32);

  const rows = await all<Record<string, unknown>>("SELECT * FROM project_invitations");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    project_id: projectId, email: "new.person@example.com", invited_by: owner.id,
    token_hash: createHash("sha256").update(token).digest("hex"),
    expires_at: new Date(T0.getTime() + INVITATION_TTL_MS).toISOString(), accepted_at: null,
  });
  // 토큰 원문은 어느 열에도 없다.
  expect(JSON.stringify(rows)).not.toContain(token);
  expect(INVITATION_TTL_MS).toBe(7 * DAY);
});

test("re-inviting the same pending email rotates the token and extends the expiry on the same row", async () => {
  const { access } = await ownerProject();
  const first = await invite(access, "late@example.com");
  const second = await invite(access, "LATE@example.com", new Date(T0.getTime() + 3 * DAY));

  expect(second.kind).toBe("invited");
  expect(second.kind === "invited" && first.kind === "invited" && second.invitationId).toBe(first.kind === "invited" && first.invitationId);
  expect(tokenOf(second.link)).not.toBe(tokenOf(first.link));
  expect(await getInvitationByToken(tokenOf(first.link), T0)).toBeNull();
  const info = await getInvitationByToken(tokenOf(second.link), T0);
  expect(info).toMatchObject({ status: "pending", expiresAt: new Date(T0.getTime() + 10 * DAY).toISOString() });
  expect(await all("SELECT id FROM project_invitations")).toHaveLength(1);
});

test("an active account is added right away with a project link; existing members are refused", async () => {
  const { access, projectId } = await ownerProject();
  const active = await makeUser({ email: "active@example.com" });

  const added = await invite(access, "Active@Example.com");
  expect(added).toMatchObject({ kind: "member-added", userId: active.id, link: `${ORIGIN}/projects/${projectId}` });
  expect(await isMember(projectId, active.id)).toBe(true);

  const again = await inviteByEmail(access, "active@example.com", { origin: ORIGIN, now: T0 });
  expect(again).toMatchObject({ ok: false, status: 409 });
  expect(await all("SELECT id FROM project_invitations")).toHaveLength(0);
});

test("a pending or disabled account is never made a member directly — it gets a normal invitation link instead", async () => {
  const { access, projectId } = await ownerProject();
  // 승인 대기 계정은 이메일 확인 없이 만들어진다(남이 먼저 신청했을 수도 있다) — 멤버십을 묶지 않는다.
  const pending = await makeUser({ email: "pending@example.com", status: "pending" });
  const disabled = await makeUser({ email: "off@example.com", status: "disabled" });

  const pendingInvite = await invite(access, "Pending@Example.com");
  expect(pendingInvite).toMatchObject({ kind: "invited", email: "pending@example.com", accountPending: true });
  expect(pendingInvite.link.startsWith(`${ORIGIN}/invite/`)).toBe(true);
  expect(await isMember(projectId, pending.id)).toBe(false);
  expect(await getInvitationByToken(tokenOf(pendingInvite.link), T0)).toMatchObject({ status: "pending", account: "pending" });

  // 비활성 계정: 초대한 사람에게도 상태를 드러내지 않는다(일반 초대와 같은 모양).
  const disabledInvite = await invite(access, "off@example.com");
  expect(disabledInvite).toMatchObject({ kind: "invited", accountPending: false });
  expect(await isMember(projectId, disabled.id)).toBe(false);
  expect(await getInvitationByToken(tokenOf(disabledInvite.link), T0)).toMatchObject({ status: "pending", account: "unavailable" });

  // 기존 계정의 상태는 바꾸지 않는다.
  expect(await get("SELECT status FROM users WHERE id = ?", pending.id)).toEqual({ status: "pending" });
  expect(await get("SELECT status FROM users WHERE id = ?", disabled.id)).toEqual({ status: "disabled" });
  expect(await all("SELECT id FROM project_invitations")).toHaveLength(2);

  // 승인된 뒤에는 로그인해 그 링크로 참여한다.
  await run("UPDATE users SET status = 'active' WHERE id = ?", pending.id);
  expect(await acceptInvitation(tokenOf(pendingInvite.link), pending, T0)).toEqual({ ok: true, value: { projectId } });
  expect(await isMember(projectId, pending.id)).toBe(true);
});

test("an unknown email's invitation is not marked accountPending", async () => {
  const { access } = await ownerProject();
  expect(await invite(access, "nobody@example.com")).toMatchObject({ kind: "invited", accountPending: false });
});

test("adding an existing account clears that email's pending invitation in the project", async () => {
  const { access } = await ownerProject();
  const first = await invite(access, "later@example.com");
  await makeUser({ email: "later@example.com" }); // 링크를 쓰지 않고 따로 가입했다
  const added = await invite(access, "later@example.com");
  expect(added.kind).toBe("member-added");
  expect(await getInvitationByToken(tokenOf(first.link), T0)).toBeNull();
});

test("invalid emails and non-managers are refused", async () => {
  const { access, projectId, owner } = await ownerProject();
  expect(await inviteByEmail(access, "not-an-email", { origin: ORIGIN, now: T0 })).toMatchObject({ ok: false, status: 400 });

  const member = await makeUser();
  const { projectId: other } = await makeProject(owner, [member]);
  const memberAccess = await accessOf(other, member);
  expect(await inviteByEmail(memberAccess, "x@example.com", { origin: ORIGIN, now: T0 })).toMatchObject({ ok: false, status: 403 });
  expect(await listInvitations(memberAccess, T0)).toMatchObject({ ok: false, status: 403 });

  const outcome = await invite(access, "y@example.com");
  if (outcome.kind !== "invited") throw new Error("초대장이 아닙니다.");
  // 다른 프로젝트의 초대는 그 프로젝트 관리자만 취소한다.
  expect(await cancelInvitation(memberAccess, outcome.invitationId)).toMatchObject({ ok: false, status: 403 });
  expect(await cancelInvitation(await accessOf(other, owner), outcome.invitationId)).toMatchObject({ ok: false, status: 404 });
  expect(projectId).not.toBe(other);
});

test("getInvitationByToken shows the project, inviter and email only for a matching token", async () => {
  const { access, projectId, owner } = await ownerProject();
  const outcome = await invite(access, "guest@example.com");
  const token = tokenOf(outcome.link);

  const info = await getInvitationByToken(token, T0);
  expect(info).toMatchObject({ status: "pending", projectId, email: "guest@example.com", inviterName: owner.name });
  expect(await getInvitationByToken("not-a-token", T0)).toBeNull();
  expect(await getInvitationByToken(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`, T0)).toBeNull();
  expect(await getInvitationByToken(token, new Date(T0.getTime() + 8 * DAY))).toEqual({ status: "expired", projectTitle: expect.any(String) });
});

test("a logged-in invitee with the invited email (any case) accepts once and becomes a member", async () => {
  const { access, projectId } = await ownerProject();
  const outcome = await invite(access, "Mixed.Case@example.com");
  // 초대 뒤에 따로 가입한 사람이 링크를 연다.
  const user = await makeUser({ email: "mixed.case@example.com" });
  const token = tokenOf(outcome.link);

  expect(await acceptInvitation(token, { ...user, email: "Mixed.Case@Example.com" }, T0)).toEqual({ ok: true, value: { projectId } });
  expect(await isMember(projectId, user.id)).toBe(true);
  expect(await get("SELECT accepted_user_id FROM project_invitations")).toEqual({ accepted_user_id: user.id });

  expect(await acceptInvitation(token, user, T0)).toMatchObject({ ok: false, status: 410 });
  expect(await getInvitationByToken(token, T0)).toMatchObject({ status: "accepted" });
});

test("accepting is refused for another email, after expiry, or for an unknown token", async () => {
  const { access, projectId } = await ownerProject();
  const outcome = await invite(access, "right@example.com");
  const token = tokenOf(outcome.link);
  const stranger = await makeUser({ email: "wrong@example.com" });

  expect(await acceptInvitation(token, stranger, T0)).toMatchObject({ ok: false, status: 403 });
  expect(await isMember(projectId, stranger.id)).toBe(false);

  const right = await makeUser({ email: "right@example.com" });
  expect(await acceptInvitation(token, right, new Date(T0.getTime() + 7 * DAY + 1))).toMatchObject({ ok: false, status: 410 });
  expect(await isMember(projectId, right.id)).toBe(false);
  expect(await acceptInvitation("nope", right, T0)).toMatchObject({ ok: false, status: 404 });
});

test("signing up through an invitation creates an active account with the invited email and joins the project", async () => {
  const { access, projectId } = await ownerProject();
  const outcome = await invite(access, "Fresh@Example.com");
  const token = tokenOf(outcome.link);

  const result = await signupWithInvitation(token, { name: " 새 팀원 ", password: "new-password-1" }, T0);
  if (!result.ok) throw new Error(result.error);
  expect(result.value.projectId).toBe(projectId);
  // 라우트가 사이트 관리자에게 알릴 때 쓰는 것.
  expect(result.value).toMatchObject({ name: "새 팀원", email: "fresh@example.com", inviterId: access.user.id });

  const user = await get<{ id: string; email: string; name: string; status: string }>(
    "SELECT id, email, name, status FROM users WHERE id = ?", result.value.userId,
  );
  expect(user).toEqual({ id: result.value.userId, email: "fresh@example.com", name: "새 팀원", status: "active" });
  expect(await isMember(projectId, result.value.userId)).toBe(true);
  expect((await verifyLogin("fresh@example.com", "new-password-1")).ok).toBe(true);

  // 한 번만 쓴다.
  expect(await signupWithInvitation(token, { name: "또", password: "new-password-2" }, T0)).toMatchObject({ ok: false, status: 410 });
});

test("invitation signup is refused when expired, too short a password, or the email already has an account", async () => {
  const { access, projectId } = await ownerProject();
  const outcome = await invite(access, "exists@example.com");
  const token = tokenOf(outcome.link);

  expect(await signupWithInvitation(token, { name: "이름", password: "short" }, T0)).toMatchObject({ ok: false, status: 400 });
  // 72바이트를 넘는 비밀번호는 '이미 가입된 이메일'(409)이 아니라 그 규칙 문구로 400 이고, 초대장은 그대로 쓸 수 있다.
  expect(await signupWithInvitation(token, { name: "이름", password: "가".repeat(25) }, T0))
    .toMatchObject({ ok: false, status: 400, error: expect.stringContaining("비밀번호") });
  // 61자 이름도 zod 기본 영어 문구가 아니라 한국어 문구로 400.
  expect(await signupWithInvitation(token, { name: "가".repeat(61), password: "long-enough-1" }, T0))
    .toMatchObject({ ok: false, status: 400, error: expect.stringContaining("이름") });
  expect(await getInvitationByToken(token, T0)).toMatchObject({ status: "pending" });
  expect(await signupWithInvitation(token, { name: "이름", password: "long-enough-1" }, new Date(T0.getTime() + 8 * DAY)))
    .toMatchObject({ ok: false, status: 410 });

  // 초대 뒤에 같은 이메일 계정이 생겼고 비활성화됐다 — 되살리지 않는다.
  const disabled = await makeUser({ email: "exists@example.com", status: "disabled" });
  expect(await signupWithInvitation(token, { name: "이름", password: "long-enough-1" }, T0)).toMatchObject({ ok: false, status: 409 });
  expect(await get("SELECT status FROM users WHERE id = ?", disabled.id)).toEqual({ status: "disabled" });
  expect(await isMember(projectId, disabled.id)).toBe(false);
  expect(await getInvitationByToken(token, T0)).toMatchObject({ status: "pending" });
});

test("listInvitations shows pending (and expired) invitations; cancel removes one", async () => {
  const { access, owner } = await ownerProject();
  const a = await invite(access, "a@example.com");
  await invite(access, "b@example.com", new Date(T0.getTime() - 8 * DAY));
  const c = await invite(access, "c@example.com");
  await makeUser({ email: "c@example.com" });
  const cUser = await get<{ id: string }>("SELECT id FROM users WHERE email = 'c@example.com'");
  await acceptInvitation(tokenOf(c.link), { id: cUser!.id, name: "c", email: "c@example.com", role: "member" }, T0);

  const listed = await listInvitations(access, T0);
  if (!listed.ok) throw new Error(listed.error);
  expect(listed.value.map((item) => [item.email, item.expired, item.inviterRevoked, item.invitedBy])).toEqual([
    ["a@example.com", false, false, owner.name],
    ["b@example.com", true, false, owner.name],
  ]);

  if (a.kind !== "invited") throw new Error("초대장이 아닙니다.");
  expect(await cancelInvitation(access, a.invitationId)).toEqual({ ok: true, value: undefined });
  expect(await getInvitationByToken(tokenOf(a.link), T0)).toBeNull();
  expect(await cancelInvitation(access, a.invitationId)).toMatchObject({ ok: false, status: 404 });
});

test("a failing or hanging mail transport does not undo the invitation", async () => {
  const { access, owner } = await ownerProject();
  const outcome = await invite(access, "mailfail@example.com");

  const failing: MailTransport = { sendMail: async () => { throw new Error("SMTP 연결 실패"); } };
  setMailTransport(failing);
  expect(await sendInvitationMail(outcome, owner, { timeoutMs: 1_000 })).toBe(false);

  const hanging: MailTransport = { sendMail: () => new Promise(() => {}) };
  setMailTransport(hanging);
  expect(await sendInvitationMail(outcome, owner, { timeoutMs: 50 })).toBe(false);

  expect(await getInvitationByToken(tokenOf(outcome.link), T0)).toMatchObject({ status: "pending" });
});

test("sendInvitationMail sends a Korean message with the link to the invited address", async () => {
  const { access, owner } = await ownerProject();
  const outcome = await invite(access, "to@example.com");
  const sent: Parameters<MailTransport["sendMail"]>[0][] = [];
  setMailTransport({ sendMail: async (mail) => { sent.push(mail); } });

  expect(await sendInvitationMail(outcome, owner)).toBe(true);
  expect(sent).toHaveLength(1);
  expect(sent[0].to).toBe("to@example.com");
  expect(sent[0].subject).toContain(owner.name);
  expect(sent[0].text).toContain(outcome.link);
  expect(sent[0].html).toContain(outcome.link);
});

test("resolveAppOrigin uses APP_ORIGIN, and the request origin only outside production", () => {
  expect(resolveAppOrigin({ APP_ORIGIN: "https://todo.example.com/", NODE_ENV: "production" }, "http://127.0.0.1:7410/api/x"))
    .toBe("https://todo.example.com");
  expect(resolveAppOrigin({ NODE_ENV: "production" }, "http://127.0.0.1:7410/api/x")).toBeNull();
  expect(resolveAppOrigin({ NODE_ENV: "development" }, "http://localhost:3000/api/x")).toBe("http://localhost:3000");
  expect(resolveAppOrigin({ APP_ORIGIN: "javascript:alert(1)", NODE_ENV: "production" }, "http://x/")).toBeNull();
});

test("reserveInvitationMail: at most 3 mails per address per 24h and a global daily cap", async () => {
  expect(INVITE_MAIL_PER_RECIPIENT).toBe(3);
  const limits = { daily: 10, perInviter: 100 };
  for (let i = 0; i < 3; i += 1) expect(await reserveInvitationMail("Same@Example.com", "inviter-a", T0, limits)).toBe("ok");
  expect(await reserveInvitationMail("same@example.com", "inviter-b", T0, limits)).toBe("recipient-limit");
  // 24시간이 지나면 다시 보낼 수 있다.
  expect(await reserveInvitationMail("same@example.com", "inviter-a", new Date(T0.getTime() + DAY + 1), limits)).toBe("ok");

  expect(await reserveInvitationMail("a@example.com", "inviter-a", T0, { daily: 5, perInviter: 100 })).toBe("ok");
  // T0 기준 24시간 창 안의 기록이 이제 5통(same 3 + 다음날 1 + a 1) — 한도 4 면 막힌다.
  expect(await reserveInvitationMail("b@example.com", "inviter-c", T0, { daily: 4, perInviter: 100 })).toBe("daily-limit");
});

test("reserveInvitationMail: one inviter cannot use up the site cap — per-inviter 24h cap, others still send", async () => {
  const limits = { daily: 10, perInviter: 3 };
  for (let i = 0; i < 3; i += 1) expect(await reserveInvitationMail(`p${i}@example.com`, "busy", T0, limits)).toBe("ok");
  expect(await reserveInvitationMail("p9@example.com", "busy", T0, limits)).toBe("inviter-limit");
  // 막힌 시도는 세지 않는다 — 다른 사람은 그대로 보낸다.
  expect(await reserveInvitationMail("q@example.com", "calm", T0, limits)).toBe("ok");
  expect(await all("SELECT email FROM invitation_mail_log WHERE inviter_id = 'busy'")).toHaveLength(3);
  // 24시간이 지나면 그 사람도 다시 보낼 수 있다.
  expect(await reserveInvitationMail("p9@example.com", "busy", new Date(T0.getTime() + DAY + 1), limits)).toBe("ok");
});

test("inviteMailDailyLimit reads INVITE_MAIL_DAILY_LIMIT, default 200", () => {
  expect(inviteMailDailyLimit({})).toBe(200);
  expect(inviteMailDailyLimit({ INVITE_MAIL_DAILY_LIMIT: "50" })).toBe(50);
  expect(inviteMailDailyLimit({ INVITE_MAIL_DAILY_LIMIT: "abc" })).toBe(200);
  expect(inviteMailDailyLimit({ INVITE_MAIL_DAILY_LIMIT: "-1" })).toBe(200);
});

test("inviteMailPerInviterDailyLimit reads INVITE_MAIL_PER_INVITER_DAILY_LIMIT, default 50", () => {
  expect(inviteMailPerInviterDailyLimit({})).toBe(50);
  expect(inviteMailPerInviterDailyLimit({ INVITE_MAIL_PER_INVITER_DAILY_LIMIT: "20" })).toBe(20);
  expect(inviteMailPerInviterDailyLimit({ INVITE_MAIL_PER_INVITER_DAILY_LIMIT: "x" })).toBe(50);
  expect(inviteMailPerInviterDailyLimit({ INVITE_MAIL_PER_INVITER_DAILY_LIMIT: "-3" })).toBe(50);
});

test("deliverInvitationMail: once the address cap is reached no mail is sent, but the invitation stays", async () => {
  const { access, owner } = await ownerProject();
  const sent: string[] = [];
  setMailTransport({ sendMail: async (mail) => { sent.push(mail.to); } });
  let outcome = await invite(access, "capped@example.com");
  for (let i = 0; i < INVITE_MAIL_PER_RECIPIENT; i += 1) {
    outcome = await invite(access, "capped@example.com");
    expect(await deliverInvitationMail(outcome, owner)).toEqual({ sent: true, skipped: null });
  }
  outcome = await invite(access, "capped@example.com");
  expect(await deliverInvitationMail(outcome, owner)).toEqual({ sent: false, skipped: "recipient-limit" });
  expect(sent).toHaveLength(INVITE_MAIL_PER_RECIPIENT);
  expect(await getInvitationByToken(tokenOf(outcome.link), T0)).toMatchObject({ status: "pending" });
});

test("deliverInvitationMail: a mail that failed to send does not count toward any cap", async () => {
  const { access, owner } = await ownerProject();
  setMailTransport({ sendMail: async () => { throw new Error("535 authentication failed"); } });
  for (let i = 0; i < INVITE_MAIL_PER_RECIPIENT + 2; i += 1) {
    expect(await deliverInvitationMail(await invite(access, "retry@example.com"), owner, { now: T0 })).toEqual({ sent: false, skipped: null });
  }
  expect(await all("SELECT email FROM invitation_mail_log")).toHaveLength(0);
  // 메일 서버가 고쳐지면 바로 보낼 수 있고, 보낸 것은 센다.
  const sent: string[] = [];
  setMailTransport({ sendMail: async (mail) => { sent.push(mail.to); } });
  expect(await deliverInvitationMail(await invite(access, "retry@example.com"), owner, { now: T0 })).toEqual({ sent: true, skipped: null });
  expect(sent).toEqual(["retry@example.com"]);
  expect(await all("SELECT email FROM invitation_mail_log")).toHaveLength(1);
});

test("deliverInvitationMail: an inviter over the per-inviter cap gets no mail sent, but the invitation and link stay", async () => {
  const { access, owner } = await ownerProject();
  const sent: string[] = [];
  setMailTransport({ sendMail: async (mail) => { sent.push(mail.to); } });
  const previous = process.env.INVITE_MAIL_PER_INVITER_DAILY_LIMIT;
  process.env.INVITE_MAIL_PER_INVITER_DAILY_LIMIT = "2";
  try {
    for (const email of ["one@example.com", "two@example.com"]) {
      expect(await deliverInvitationMail(await invite(access, email), owner, { now: T0 })).toEqual({ sent: true, skipped: null });
    }
    const third = await invite(access, "three@example.com");
    expect(await deliverInvitationMail(third, owner, { now: T0 })).toEqual({ sent: false, skipped: "inviter-limit" });
    expect(sent).toEqual(["one@example.com", "two@example.com"]);
    expect(await getInvitationByToken(tokenOf(third.link), T0)).toMatchObject({ status: "pending" });
  } finally {
    if (previous === undefined) delete process.env.INVITE_MAIL_PER_INVITER_DAILY_LIMIT;
    else process.env.INVITE_MAIL_PER_INVITER_DAILY_LIMIT = previous;
  }
});

test("getInvitationByToken tells only what the page needs about the invited email's account (never 'disabled')", async () => {
  const { access } = await ownerProject();
  const none = await invite(access, "none@example.com");
  const later = await invite(access, "later-pending@example.com");
  await makeUser({ email: "later-pending@example.com", status: "pending" });
  const activeLater = await invite(access, "later-active@example.com");
  await makeUser({ email: "later-active@example.com" });
  const disabledLater = await invite(access, "later-off@example.com");
  await makeUser({ email: "later-off@example.com", status: "disabled" });
  expect(await getInvitationByToken(tokenOf(none.link), T0)).toMatchObject({ account: "none" });
  expect(await getInvitationByToken(tokenOf(later.link), T0)).toMatchObject({ account: "pending" });
  expect(await getInvitationByToken(tokenOf(activeLater.link), T0)).toMatchObject({ account: "exists" });
  const disabled = await getInvitationByToken(tokenOf(disabledLater.link), T0);
  expect(disabled).toMatchObject({ account: "unavailable" });
  expect(JSON.stringify(disabled)).not.toContain("disabled");
});

test("signup through an invitation: a pending account is told to wait (no membership), a disabled one gets a generic refusal", async () => {
  const { access, projectId } = await ownerProject();
  const pendingInvite = await invite(access, "pend@example.com");
  const pending = await makeUser({ email: "pend@example.com", status: "pending" });
  const result = await signupWithInvitation(tokenOf(pendingInvite.link), { name: "이름", password: "long-enough-1" }, T0);
  expect(result).toMatchObject({ ok: false, status: 409 });
  expect(!result.ok && result.error).toBe("이 이메일로 가입 신청한 계정이 승인을 기다리고 있어요. 승인된 뒤 로그인해 이 링크를 다시 열거나, 초대한 분께 다시 초대를 부탁해 주세요.");
  expect(await isMember(projectId, pending.id)).toBe(false);
  expect(await getInvitationByToken(tokenOf(pendingInvite.link), T0)).toMatchObject({ status: "pending" });

  const disabledInvite = await invite(access, "off@example.com");
  await makeUser({ email: "off@example.com", status: "disabled" });
  const refused = await signupWithInvitation(tokenOf(disabledInvite.link), { name: "이름", password: "long-enough-1" }, T0);
  expect(refused).toMatchObject({ ok: false, status: 409 });
  expect(!refused.ok && refused.error).toBe("이 이메일로는 가입할 수 없어요. 초대한 분께 문의해 주세요.");
});

test("cancelling an invitation that was just accepted is refused (no member without its invitation record)", async () => {
  const { access, projectId } = await ownerProject();
  const outcome = await invite(access, "race@example.com");
  if (outcome.kind !== "invited") throw new Error("초대장이 아닙니다.");
  const user = await makeUser({ email: "race@example.com" });
  const accept = () => acceptInvitation(tokenOf(outcome.link), user, T0);
  const cancel = () => cancelInvitation(access, outcome.invitationId);
  // 진짜 동시에 보낸다(행 잠금으로 줄 선다).
  const [accepted, cancelled] = await Promise.all([accept(), cancel()]);
  // 어느 쪽이 먼저든 둘 다 성공하지는 않는다.
  expect(accepted.ok && cancelled.ok).toBe(false);
  const row = await get<{ accepted_user_id: string | null }>("SELECT accepted_user_id FROM project_invitations WHERE id = ?", outcome.invitationId);
  expect(await isMember(projectId, user.id)).toBe(Boolean(row?.accepted_user_id));
});

test("an invitation stops working once its inviter can no longer manage the project (demoted, removed, disabled, deleted)", async () => {
  const UNKNOWN = { ok: false, status: 404, error: "초대를 찾을 수 없어요. 링크를 다시 확인해 주세요." };
  const cases: [string, (ownerId: string, projectId: string) => Promise<unknown>][] = [
    ["demoted", (ownerId, projectId) => run("UPDATE project_members SET role = 'member' WHERE project_id = ? AND user_id = ?", projectId, ownerId)],
    ["removed", (ownerId, projectId) => run("DELETE FROM project_members WHERE project_id = ? AND user_id = ?", projectId, ownerId)],
    ["disabled", (ownerId) => run("UPDATE users SET status = 'disabled' WHERE id = ?", ownerId)],
    ["deleted", (ownerId) => run("UPDATE project_invitations SET invited_by = NULL WHERE invited_by = ?", ownerId)],
  ];
  for (const [label, revoke] of cases) {
    const { access, projectId, owner } = await ownerProject();
    const signupInvite = await invite(access, `${label}-new@example.com`);
    const acceptInvite = await invite(access, `${label}-member@example.com`);
    const invitee = await makeUser({ email: `${label}-member@example.com` });
    await revoke(owner.id, projectId);

    // 모르는 토큰과 같은 응답이다(무엇이 바뀌었는지 드러내지 않는다).
    expect(await getInvitationByToken(tokenOf(signupInvite.link), T0), label).toBeNull();
    expect(await signupWithInvitation(tokenOf(signupInvite.link), { name: "이름", password: "long-enough-1" }, T0), label).toEqual(UNKNOWN);
    expect(await acceptInvitation(tokenOf(acceptInvite.link), invitee, T0), label).toEqual(UNKNOWN);
    expect(await get("SELECT id FROM users WHERE email = ?", `${label}-new@example.com`), label).toBeUndefined();
    expect(await isMember(projectId, invitee.id), label).toBe(false);
  }
});

test("listInvitations marks invitations whose inviter can no longer manage the project; resending revives them", async () => {
  const { access, projectId } = await ownerProject();
  const coOwner = await makeUser({ name: "공동주인" });
  await run("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)", projectId, coOwner.id, T0.toISOString());
  const stale = await invite(await accessOf(projectId, coOwner), "stale@example.com");
  await invite(access, "fresh@example.com");
  await run("UPDATE project_members SET role = 'member' WHERE project_id = ? AND user_id = ?", projectId, coOwner.id);

  const listed = await listInvitations(access, T0);
  if (!listed.ok) throw new Error(listed.error);
  // 같은 시각에 보낸 두 초대라 순서는 정하지 않는다.
  expect(listed.value.map((item) => [item.email, item.inviterRevoked, item.expired]).sort()).toEqual([
    ["fresh@example.com", false, false],
    ["stale@example.com", true, false],
  ]);
  expect(await getInvitationByToken(tokenOf(stale.link), T0)).toBeNull();

  // 소유자가 다시 보내면 초대한 사람이 바뀌어 다시 쓸 수 있다.
  await invite(access, "stale@example.com", new Date(T0.getTime() + 1000));
  const relisted = await listInvitations(access, T0);
  if (!relisted.ok) throw new Error(relisted.error);
  expect(relisted.value.find((item) => item.email === "stale@example.com")?.inviterRevoked).toBe(false);
});

test("an invitation from a site admin (not a member) or a co-owner keeps working", async () => {
  const { projectId } = await ownerProject();
  const admin = await makeUser({ role: "admin" });
  const adminInvite = await invite(await accessOf(projectId, admin), "from-admin@example.com");
  expect(await getInvitationByToken(tokenOf(adminInvite.link), T0)).toMatchObject({ status: "pending", inviterName: admin.name });
  expect(await signupWithInvitation(tokenOf(adminInvite.link), { name: "새 팀원", password: "long-enough-1" }, T0)).toMatchObject({ ok: true });

  const coOwner = await makeUser();
  await run("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)", projectId, coOwner.id, T0.toISOString());
  const coInvite = await invite(await accessOf(projectId, coOwner), "from-co@example.com");
  const member = await makeUser({ email: "from-co@example.com" });
  expect(await acceptInvitation(tokenOf(coInvite.link), member, T0)).toEqual({ ok: true, value: { projectId } });
});

test("deliverInvitationMail: a database error while recording the mail cap reports sent:false instead of throwing", async () => {
  const { access, owner } = await ownerProject();
  const outcome = await invite(access, "logfail@example.com");
  const sent: string[] = [];
  setMailTransport({ sendMail: async (mail) => { sent.push(mail.to); } });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  // 상한 기록 표가 잠깐 없는 것처럼 만들어 진짜 DB 오류를 낸다.
  await run("ALTER TABLE invitation_mail_log RENAME TO invitation_mail_log_off");
  try {
    expect(await deliverInvitationMail(outcome, owner, { now: T0 })).toEqual({ sent: false, skipped: null });
    expect(log).toHaveBeenCalled();
  } finally {
    await run("ALTER TABLE invitation_mail_log_off RENAME TO invitation_mail_log");
    log.mockRestore();
  }
  expect(sent).toEqual([]);
  // 초대는 그대로다.
  expect(await getInvitationByToken(tokenOf(outcome.link), T0)).toMatchObject({ status: "pending" });
});

test("invitationResponse: the signup link goes only to a site admin and only when the mail was not sent", async () => {
  const { access, projectId } = await ownerProject();
  const admin = await makeUser({ role: "admin" });
  const adminAccess = await accessOf(projectId, admin);
  const invited = await invite(access, "link@example.com");
  const notSent = { sent: false, skipped: null };
  const capped = { sent: false, skipped: "recipient-limit" as const };
  const sent = { sent: true, skipped: null };

  // 사이트 관리자가 아닌 소유자: 메일을 보냈든 못 보냈든(상한에 일부러 걸어도) 가입 링크를 받지 않는다.
  for (const mail of [notSent, capped, sent]) {
    const body = invitationResponse(invited, mail, access);
    expect(body.link).toBeNull();
    expect(JSON.stringify(body)).not.toContain(tokenOf(invited.link));
  }
  expect(invitationResponse(invited, capped, access)).toMatchObject({ kind: "invited", email: "link@example.com", sent: false, skipped: "recipient-limit" });

  // 사이트 관리자: 못 보냈을 때만 링크 복사용으로 받는다.
  expect(invitationResponse(invited, notSent, adminAccess).link).toBe(invited.link);
  expect(invitationResponse(invited, capped, adminAccess).link).toBe(invited.link);
  expect(invitationResponse(invited, sent, adminAccess).link).toBeNull();

  // 바로 추가된 멤버의 프로젝트 링크는 비밀이 아니다 — 누구에게나 그대로.
  await makeUser({ email: "member@example.com" });
  const added = await invite(access, "member@example.com");
  expect(invitationResponse(added, notSent, access)).toMatchObject({
    kind: "member-added", link: `${ORIGIN}/projects/${projectId}`, expiresAt: null, pendingApproval: false,
  });
});

test("다시 보내기: 사이트 관리자가 아닌 소유자의 메일이 나가지 않으면 받는 사람이 가진 옛 링크를 살려 둔다", async () => {
  const { access, owner } = await ownerProject();
  const sent: string[] = [];
  setMailTransport({ sendMail: async (mail) => { sent.push(mail.to); } });
  // 주소별 상한까지 보낸다 — 마지막으로 나간 메일의 링크를 받는 사람이 갖고 있다.
  let delivered = await invite(access, "kept@example.com");
  for (let i = 0; i < INVITE_MAIL_PER_RECIPIENT; i += 1) {
    delivered = await invite(access, "kept@example.com");
    await settleInvitationMail(delivered, await deliverInvitationMail(delivered, owner), access);
  }
  const resent = await invite(access, "kept@example.com");
  const mail = await deliverInvitationMail(resent, owner);
  expect(mail).toEqual({ sent: false, skipped: "recipient-limit" });
  await settleInvitationMail(resent, mail, access);
  // 소유자는 새 링크를 받지 못하므로, 메일로 이미 받은 링크가 그대로 살아 있어야 한다.
  expect(invitationResponse(resent, mail, access).link).toBeNull();
  expect(await getInvitationByToken(tokenOf(delivered.link), T0)).toMatchObject({ status: "pending" });
  expect(await getInvitationByToken(tokenOf(resent.link), T0)).toBeNull();
});

test("다시 보내기: 사이트 관리자는 메일이 나가지 않아도 새 링크를 받으므로 새 링크가 산다", async () => {
  const admin = await makeUser({ role: "admin" });
  const { projectId } = await makeProject(admin);
  const access = await accessOf(projectId, admin);
  setMailTransport({ sendMail: async () => { throw new Error("535"); } });
  const first = await invite(access, "admin-resend@example.com");
  const resent = await invite(access, "admin-resend@example.com");
  const mail = await deliverInvitationMail(resent, admin);
  await settleInvitationMail(resent, mail, access);
  expect(invitationResponse(resent, mail, access).link).toBe(resent.link);
  expect(await getInvitationByToken(tokenOf(resent.link), T0)).toMatchObject({ status: "pending" });
  expect(await getInvitationByToken(tokenOf(first.link), T0)).toBeNull();
});
