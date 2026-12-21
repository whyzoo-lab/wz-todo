import { expect, test } from "vitest";
import {
  emailToInvite, inviteExpiryLabel, inviteLinkNotice, pendingInviteLabel, inviteResultToast, inviteToastDuration, isInviteEmail,
} from "@/lib/invite-view";

test("isInviteEmail accepts ordinary addresses only", () => {
  expect(isInviteEmail("a@b.co")).toBe(true);
  expect(isInviteEmail(" Kim.T+todo@example.com ")).toBe(true);
  for (const value of ["", "kim", "kim@", "@b.co", "a@b", "a b@c.co", "a@b..co", "a@@b.co", `${"a".repeat(196)}@b.co`]) {
    expect(isInviteEmail(value)).toBe(false);
  }
});

test("emailToInvite: a valid address that is not already a member, lower-cased", () => {
  expect(emailToInvite(" New@Example.com ", ["owner@example.com"])).toBe("new@example.com");
  expect(emailToInvite("owner@EXAMPLE.com", ["owner@example.com"])).toBeNull();
  expect(emailToInvite("김태", [])).toBeNull();
});

test("inviteResultToast picks the message by outcome and mail result", () => {
  expect(inviteResultToast({ kind: "invited", sent: true })).toEqual({ message: "초대 메일을 보냈어요", tone: "success" });
  expect(inviteResultToast({ kind: "member-added", sent: true })).toEqual({ message: "멤버로 추가하고 안내 메일을 보냈어요", tone: "success" });
  expect(inviteResultToast({ kind: "invited", sent: false, link: "https://todo.example.test/invite/t" })).toEqual({ message: "메일을 보내지 못했어요 — 링크 복사", tone: "error" });
  expect(inviteResultToast({ kind: "member-added", sent: false, link: "https://todo.example.test/projects/p" })).toEqual({ message: "멤버로 추가했어요. 메일을 보내지 못했어요 — 링크 복사", tone: "error" });
});

test("inviteExpiryLabel shows the Seoul date or that it expired", () => {
  const now = new Date("2026-10-27T03:00:00.000Z");
  expect(inviteExpiryLabel("2026-11-03T03:00:00.000Z", now)).toBe("11월 3일까지");
  expect(inviteExpiryLabel("2026-10-27T02:59:59.000Z", now)).toBe("만료됨");
});

test("pendingInviteLabel: an invitation whose inviter lost the right to manage needs resending", () => {
  const now = new Date("2026-10-27T03:00:00.000Z");
  expect(pendingInviteLabel({ expiresAt: "2026-11-03T03:00:00.000Z", expired: false, inviterRevoked: false }, now)).toEqual({ text: "11월 3일까지", stale: false });
  expect(pendingInviteLabel({ expiresAt: "2026-10-27T02:59:59.000Z", expired: true, inviterRevoked: false }, now)).toEqual({ text: "만료됨", stale: true });
  expect(pendingInviteLabel({ expiresAt: "2026-11-03T03:00:00.000Z", expired: false, inviterRevoked: true }, now)).toEqual({ text: "링크 무효 — 다시 보내 주세요", stale: true });
});

test("inviteResultToast: capped mail and pending-approval accounts get their own message", () => {
  expect(inviteResultToast({ kind: "invited", sent: false, skipped: "recipient-limit", link: "https://todo.example.test/invite/t" })).toEqual({
    message: "이 주소로는 하루에 초대 메일을 3번까지 보내요. 초대는 만들었어요 — 링크 복사", tone: "error",
  });
  expect(inviteResultToast({ kind: "invited", sent: false, skipped: "daily-limit", link: "https://todo.example.test/invite/t" })).toEqual({
    message: "오늘 보낼 수 있는 초대 메일 수를 넘었어요. 초대는 만들었어요 — 링크 복사", tone: "error",
  });
  expect(inviteResultToast({ kind: "invited", sent: false, skipped: "inviter-limit", link: "https://todo.example.test/invite/t" })).toEqual({
    message: "오늘 내가 보낼 수 있는 초대 메일 수를 넘었어요. 초대는 만들었어요 — 링크 복사", tone: "error",
  });
});

test("inviteResultToast: an account awaiting approval gets an invitation link (not membership) and the inviter is told why", () => {
  expect(inviteResultToast({ kind: "invited", sent: true, pendingApproval: true })).toEqual({
    message: "초대 메일을 보냈어요. 이 주소의 계정이 가입 승인을 기다리고 있어 관리자가 승인한 뒤 링크로 참여할 수 있어요", tone: "success",
  });
  expect(inviteResultToast({ kind: "invited", sent: false, pendingApproval: true, link: "https://todo.example.test/invite/t" })).toEqual({
    message: "메일을 보내지 못했어요 — 링크 복사. 이 주소의 계정이 가입 승인을 기다리고 있어 관리자가 승인한 뒤 링크로 참여할 수 있어요", tone: "error",
  });
  // 바로 추가된 멤버(늘 승인된 계정)에는 붙지 않는다.
  expect(inviteResultToast({ kind: "member-added", sent: true, pendingApproval: true })).toEqual({
    message: "멤버로 추가하고 안내 메일을 보냈어요", tone: "success",
  });
});

test("inviteToastDuration: longer when there is something to read or do", () => {
  expect(inviteToastDuration({ kind: "invited", sent: true })).toBe(3000);
  expect(inviteToastDuration({ kind: "invited", sent: true, pendingApproval: true })).toBe(6000);
  expect(inviteToastDuration({ kind: "invited", sent: false })).toBe(6000);
});

test("inviteResultToast: without a link (a project owner who is not a site admin) it asks to get the link from a site admin", () => {
  expect(inviteResultToast({ kind: "invited", sent: false, link: null })).toEqual({
    message: "메일을 보내지 못했어요. 초대는 만들었어요 — 사이트 관리자에게 초대 링크를 요청해 주세요", tone: "error",
  });
  expect(inviteResultToast({ kind: "invited", sent: false, skipped: "recipient-limit", link: null })).toEqual({
    message: "이 주소로는 하루에 초대 메일을 3번까지 보내요. 초대는 만들었어요 — 사이트 관리자에게 초대 링크를 요청해 주세요", tone: "error",
  });
  expect(inviteResultToast({ kind: "invited", sent: true, link: null })).toEqual({ message: "초대 메일을 보냈어요", tone: "success" });
});

test("inviteLinkNotice: copy the link when there is one, otherwise point to a site admin", () => {
  expect(inviteLinkNotice({ email: "a@example.com", reason: "메일을 보내지 못했어요", link: "https://x/invite/t" })).toEqual({
    text: "a@example.com — 메일을 보내지 못했어요. 링크를 복사해 직접 전해 주세요.", canCopy: true,
  });
  expect(inviteLinkNotice({ email: "a@example.com", reason: "메일을 보내지 못했어요", link: null })).toEqual({
    text: "a@example.com — 메일을 보내지 못했어요. 초대는 만들었어요 — 사이트 관리자에게 초대 링크를 요청해 주세요.", canCopy: false,
  });
});
