// 프로젝트 정보의 이메일 초대 화면이 쓰는 순수 로직. 서버 모듈을 import 하지 않는다.

export type InviteKind = "invited" | "member-added";

/**
 * 초대받은 이메일의 계정이 가입 승인 대기일 때(서버 응답·링크 화면 같은 문구). 대기 계정은 이메일 확인 없이 만들어지므로
 * (남이 그 주소로 먼저 신청했을 수도 있다) 초대 링크로 그 계정에 멤버십을 묶지 않는다.
 */
export const PENDING_ACCOUNT_MESSAGE =
  "이 이메일로 가입 신청한 계정이 승인을 기다리고 있어요. 승인된 뒤 로그인해 이 링크를 다시 열거나, 초대한 분께 다시 초대를 부탁해 주세요.";
/** 초대받은 이메일의 계정을 쓸 수 없을 때(비활성 — 까닭은 밝히지 않는다). */
export const UNAVAILABLE_ACCOUNT_MESSAGE = "이 이메일로는 가입할 수 없어요. 초대한 분께 문의해 주세요.";

// 서버(zod email)와 같은 범위만 받도록 보수적으로: 공백·@ 하나·점으로 나뉜 도메인, 200자까지.
const EMAIL_PATTERN = /^[^\s@]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export function isInviteEmail(value: string): boolean {
  const email = value.trim();
  return email.length <= 200 && EMAIL_PATTERN.test(email);
}

/** 검색칸의 글이 초대할 수 있는 이메일이면 소문자로 돌려준다. 이미 멤버인 주소면 null. */
export function emailToInvite(query: string, memberEmails: string[]): string | null {
  if (!isInviteEmail(query)) return null;
  const email = query.trim().toLowerCase();
  return memberEmails.some((member) => member.toLowerCase() === email) ? null : email;
}

/** 회원 검색(초대 칸)에 필요한 글자 수 — 빈 칸·한 글자로 회원 이메일 목록을 훑지 못하게. 사이트 관리자는 서버에서 예외. */
export const INVITE_SEARCH_MIN_LENGTH = 2;
/** 회원 검색 한 번에 돌려주는 사람 수. */
export const USER_SEARCH_LIMIT = 10;

/** 회원 검색어(앞뒤 공백을 빼고 100자까지). 사이트 관리자가 아니면 INVITE_SEARCH_MIN_LENGTH 보다 짧을 때 null(검색하지 않는다). */
export function userSearchQuery(raw: string, isSiteAdmin: boolean): string | null {
  const query = raw.trim().slice(0, 100);
  return isSiteAdmin || query.length >= INVITE_SEARCH_MIN_LENGTH ? query : null;
}

export type MailSkip = "daily-limit" | "inviter-limit" | "recipient-limit";
/**
 * 초대 API 응답. pendingApproval: 이 이메일로 가입 승인을 기다리는 계정이 있어 멤버로 바로 넣지 않고 초대 링크를 만들었다
 * (kind 는 늘 "invited" — 승인된 뒤 로그인해 링크로 참여한다).
 * link: 바로 추가된 멤버면 프로젝트 주소. 초대장의 가입 링크는 사이트 관리자가 메일을 못 보냈을 때만 온다 — 없으면(null) "링크 복사" 대신
 * 사이트 관리자에게 링크를 받으라고 안내한다.
 */
export type InviteResult = { kind: InviteKind; sent: boolean; skipped?: MailSkip | null; pendingApproval?: boolean; link?: string | null };

/** 메일을 못 보냈고 가입 링크도 받지 못했을 때(사이트 관리자가 아닌 소유자). */
export const ASK_ADMIN_FOR_LINK = "초대는 만들었어요 — 사이트 관리자에게 초대 링크를 요청해 주세요";

const PENDING_NOTE = "이 주소의 계정이 가입 승인을 기다리고 있어 관리자가 승인한 뒤 링크로 참여할 수 있어요";

/** 메일을 못 보낸 까닭(상한이면 그 상한, 아니면 일반 실패). */
export function mailFailureReason(skipped: MailSkip | null | undefined): string {
  if (skipped === "recipient-limit") return "이 주소로는 하루에 초대 메일을 3번까지 보내요";
  if (skipped === "inviter-limit") return "오늘 내가 보낼 수 있는 초대 메일 수를 넘었어요";
  if (skipped === "daily-limit") return "오늘 보낼 수 있는 초대 메일 수를 넘었어요";
  return "메일을 보내지 못했어요";
}

const hasPendingNote = (result: InviteResult) => result.kind === "invited" && result.pendingApproval === true;

export function inviteResultToast(result: InviteResult): { message: string; tone: "success" | "error" } {
  const pending = hasPendingNote(result) ? `. ${PENDING_NOTE}` : "";
  if (result.sent) {
    return { message: result.kind === "invited" ? `초대 메일을 보냈어요${pending}` : "멤버로 추가하고 안내 메일을 보냈어요", tone: "success" };
  }
  const reason = mailFailureReason(result.skipped);
  if (result.kind === "member-added") return { message: `멤버로 추가했어요. ${reason} — 링크 복사`, tone: "error" };
  if (!result.link) return { message: `${reason}. ${ASK_ADMIN_FOR_LINK}${pending}`, tone: "error" };
  return { message: `${result.skipped ? `${reason}. 초대는 만들었어요 — 링크 복사` : `${reason} — 링크 복사`}${pending}`, tone: "error" };
}

/** 메일을 못 보냈을 때 초대 칸에 남기는 안내: 링크가 있으면 복사해 전하라고, 없으면 사이트 관리자에게 받으라고. */
export function inviteLinkNotice(failed: { email: string; reason: string; link: string | null }): { text: string; canCopy: boolean } {
  if (failed.link) return { text: `${failed.email} — ${failed.reason}. 링크를 복사해 직접 전해 주세요.`, canCopy: true };
  return { text: `${failed.email} — ${failed.reason}. ${ASK_ADMIN_FOR_LINK}.`, canCopy: false };
}

/** 토스트를 띄워 둘 시간: 읽을 것(승인 대기 안내)이나 할 일(링크 복사)이 있으면 길게. */
export function inviteToastDuration(result: InviteResult): number {
  return result.sent && !hasPendingNote(result) ? 3000 : 6000;
}

const seoulMonthDay = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });

/** 받지 않은 초대 한 줄의 상태 글: 초대한 사람이 권한을 잃었으면 "링크 무효", 아니면 기한. stale 이면 흐리게(다시 보내야 한다). */
export function pendingInviteLabel(
  item: { expiresAt: string; expired: boolean; inviterRevoked: boolean }, now: Date = new Date(),
): { text: string; stale: boolean } {
  if (item.inviterRevoked) return { text: "링크 무효 — 다시 보내 주세요", stale: true };
  return { text: inviteExpiryLabel(item.expiresAt, now), stale: item.expired };
}

/** "11월 3일까지" 또는 "만료됨". */
export function inviteExpiryLabel(expiresAt: string, now: Date = new Date()): string {
  if (new Date(expiresAt).getTime() <= now.getTime()) return "만료됨";
  const parts = Object.fromEntries(seoulMonthDay.formatToParts(new Date(expiresAt)).map((part) => [part.type, part.value]));
  return `${parts.month}월 ${parts.day}일까지`;
}
