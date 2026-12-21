import { afterEach, expect, test, vi } from "vitest";
import { buildInviteMail, formatKoreanDateTime } from "@/lib/invite-mail";
import { readMailSettings, redactInviteTokens, sendMail, setMailTransport } from "@/lib/mailer";

afterEach(() => {
  setMailTransport(null);
  vi.restoreAllMocks();
});

const SMTP_ENV = {
  SMTP_HOST: "127.0.0.1", SMTP_PORT: "587", SMTP_USER: "noreply@example.com", SMTP_PASS: "secret-pass",
  MAIL_FROM: "WZ todo <noreply@example.com>", SMTP_TLS_SERVERNAME: "mail.example.com", NODE_ENV: "production",
};

test("readMailSettings: SMTP needs host, port and from; user and pass go together", () => {
  expect(readMailSettings(SMTP_ENV)).toEqual({
    mode: "smtp", host: "127.0.0.1", port: 587, user: "noreply@example.com", pass: "secret-pass",
    from: "WZ todo <noreply@example.com>", servername: "mail.example.com",
  });
  expect(readMailSettings({ NODE_ENV: "production" })).toEqual({ mode: "off" });
  expect(readMailSettings({ ...SMTP_ENV, MAIL_FROM: "" })).toEqual({ mode: "off" });
  expect(readMailSettings({ ...SMTP_ENV, SMTP_PORT: "abc" })).toEqual({ mode: "off" });
  expect(readMailSettings({ ...SMTP_ENV, SMTP_PASS: "" })).toEqual({ mode: "off" });
  // env 파일에서 따옴표째 들어와도 보낸 사람 주소가 깨지지 않게.
  expect(readMailSettings({ ...SMTP_ENV, MAIL_FROM: "\"WZ todo <noreply@example.com>\"" })).toMatchObject({ from: "WZ todo <noreply@example.com>" });
});

test("readMailSettings: the log transport is for development only", () => {
  expect(readMailSettings({ MAIL_TRANSPORT: "log", NODE_ENV: "development" })).toEqual({ mode: "log", from: "WZ todo <noreply@localhost>" });
  expect(readMailSettings({ ...SMTP_ENV, MAIL_TRANSPORT: "log", NODE_ENV: "production" })).toMatchObject({ mode: "smtp" });
});

test("sendMail returns false without throwing when mail is not configured", async () => {
  vi.stubEnv("SMTP_HOST", "");
  vi.stubEnv("MAIL_TRANSPORT", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await sendMail({ to: "a@example.com", subject: "s", text: "t", html: "<p>t</p>" })).toBe(false);
  vi.unstubAllEnvs();
});

test("redactInviteTokens keeps only the first 8 characters of a token", () => {
  const token = "AbCdEfGh_ijklmnopqrstuvwxyz0123456789-ABCDE";
  expect(redactInviteTokens(`열기: https://todo.example.com/invite/${token} 끝`)).toBe("열기: https://todo.example.com/invite/AbCdEfGh… 끝");
});

test("buildInviteMail (invited): escaped Korean HTML + text with the link, inviter, project and expiry; no images", () => {
  const mail = buildInviteMail({
    kind: "invited", projectTitle: "<script>보고서</script>", inviterName: "김 & 박", link: "https://todo.example.com/invite/abc",
    expiresAt: "2026-11-03T06:00:00.000Z",
  });
  expect(mail.subject).toBe("[WZ todo] 김 & 박님이 '<script>보고서</script>' 프로젝트에 초대했어요");
  expect(mail.text).toContain("https://todo.example.com/invite/abc");
  expect(mail.text).toContain("2026년 11월 3일");
  expect(mail.html).toContain('href="https://todo.example.com/invite/abc"');
  expect(mail.html).toContain("&lt;script&gt;보고서&lt;/script&gt;");
  expect(mail.html).toContain("김 &amp; 박");
  expect(mail.html).not.toContain("<script>");
  expect(mail.html).not.toMatch(/<img|url\(/i);
  expect(mail.html).toContain("가입");
});

test("buildInviteMail (member-added): project link, no approval note", () => {
  const mail = buildInviteMail({ kind: "member-added", projectTitle: "보고서", inviterName: "김", link: "https://todo.example.com/projects/p1", expiresAt: null });
  expect(mail.subject).toBe("[WZ todo] 김님이 '보고서' 프로젝트 멤버로 추가했어요");
  expect(mail.text).toContain("https://todo.example.com/projects/p1");
  expect(mail.text).not.toContain("승인");
});

test("buildInviteMail (invited, account awaiting approval): says to open the link after approval", () => {
  const input = { kind: "invited" as const, projectTitle: "보고서", inviterName: "김", link: "https://x/invite/a", expiresAt: "2026-11-03T06:00:00.000Z" };
  expect(buildInviteMail(input).text).not.toContain("승인");
  const pending = buildInviteMail({ ...input, pendingApproval: true });
  expect(pending.text).toContain("이 주소로 가입 신청한 계정이 승인을 기다리고 있다면, 관리자가 승인한 뒤 로그인해 이 링크를 열어 주세요.");
  expect(pending.html).toContain("승인을 기다리고");
});

test("subjects never carry line breaks from titles", () => {
  const mail = buildInviteMail({ kind: "invited", projectTitle: "줄\r\n바꿈", inviterName: "김\n", link: "https://x/invite/a", expiresAt: "2026-11-03T06:00:00.000Z" });
  expect(mail.subject).not.toMatch(/[\r\n]/);
});

test("formatKoreanDateTime uses Seoul time", () => {
  expect(formatKoreanDateTime("2026-11-03T06:00:00.000Z")).toBe("2026년 11월 3일 오후 3:00");
});
