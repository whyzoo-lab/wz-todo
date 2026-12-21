"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Mail, MailWarning, RotateCw, Search, UserPlus, X } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import { requestOrReport, sendJson } from "@/lib/client-api";
import {
  emailToInvite, INVITE_SEARCH_MIN_LENGTH, inviteLinkNotice, inviteResultToast, inviteToastDuration, mailFailureReason, pendingInviteLabel,
  type InviteResult,
} from "@/lib/invite-view";
import type { ProjectPayload, UserRef } from "@/lib/types";

// 프로젝트 정보의 초대 칸(관리자만): 회원을 찾거나 이메일을 써서 "초대"(어느 쪽이든 같은 이메일 초대 API — 승인된 회원이면 바로 멤버 + 안내 메일,
// 아니면(계정 없음·승인 대기·비활성) 초대 링크 메일) · 메일을 못 보냈을 때(실패·상한) 링크 복사 · 받지 않은 초대 목록.
// 초대 링크(토큰)는 화면에 글자로 보이지 않고 메모리에만 있다가 "링크 복사"로만 꺼낸다. 가입 링크는 사이트 관리자만 받는다 —
// 소유자에게는 링크 대신 "사이트 관리자에게 요청" 안내가 나온다(inviteLinkNotice).

type PendingInvite = {
  id: string; email: string; invitedBy: string; createdAt: string; expiresAt: string; expired: boolean; inviterRevoked: boolean;
};
type InviteResponse = InviteResult & { email: string; link: string | null };

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // http 로 연 개발 화면 등 clipboard API 를 못 쓰는 곳에서는 예전 방식으로.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

/** 초대 목록 불러오기·초대·다시 보내기·취소. onMembersChanged 는 멤버가 바로 추가됐을 때(보드 다시 불러오기). */
function useEmailInvites(projectId: string, onMembersChanged: () => void) {
  const toast = useToast();
  const [invites, setInvites] = useState<PendingInvite[] | null>(null);
  const [busyKey, setBusyKey] = useState("");
  const [failed, setFailed] = useState<{ email: string; link: string | null; reason: string } | null>(null);

  const reload = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(`/api/projects/${projectId}/invitations`, { cache: "no-store", signal });
      if (response.ok) setInvites(((await response.json()) as { invitations: PendingInvite[] }).invitations);
    } catch {
      // 취소됐거나 연결이 안 되면 목록은 다음에 열 때 다시 불러온다.
    }
  }, [projectId]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void reload(controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [reload]);

  /** 초대(또는 다시 보내기). 성공하면 true. */
  async function invite(email: string): Promise<boolean> {
    setBusyKey(email);
    const response = await requestOrReport(
      () => sendJson(`/api/projects/${projectId}/invitations`, "POST", { email }, { timeoutMs: 30_000 }),
      "초대하지 못했습니다.",
      (message) => toast.show(message, "error", 4500),
    );
    setBusyKey("");
    if (!response) return false;
    const result = (await response.json()) as InviteResponse;
    const { message, tone } = inviteResultToast(result);
    toast.show(message, tone, inviteToastDuration(result));
    setFailed(result.sent ? null : { email: result.email, link: result.link, reason: mailFailureReason(result.skipped) });
    if (result.kind === "member-added") onMembersChanged();
    void reload();
    return true;
  }

  async function cancel(item: PendingInvite) {
    setBusyKey(item.id);
    const response = await requestOrReport(
      () => sendJson(`/api/invitations/${item.id}`, "DELETE"),
      "초대를 취소하지 못했습니다.",
      (message) => toast.show(message, "error", 4500),
    );
    setBusyKey("");
    if (!response) return;
    toast.show(`${item.email} 초대를 취소했어요`, "success");
    if (failed?.email === item.email) setFailed(null);
    void reload();
  }

  async function copyFailedLink() {
    if (!failed?.link) return;
    if (await copyText(failed.link)) toast.show("링크를 복사했어요. 직접 전해 주세요.", "success");
    else toast.show("링크를 복사하지 못했어요. 다시 보내기를 눌러 주세요.", "error", 4500);
  }

  return { invites, busyKey, failed, invite, cancel, copyFailedLink, dismissFailed: () => setFailed(null) };
}

type EmailInvites = ReturnType<typeof useEmailInvites>;

/** 검색칸에 올바른 이메일을 쓰면 나오는 "초대" 줄. */
function EmailInviteRow({ email, invites, onInvited }: { email: string; invites: EmailInvites; onInvited(): void }) {
  return (
    <ul className="panel-members panel-candidates">
      <li className="panel-email-invite">
        <Mail size={17} aria-hidden="true" />
        <div className="panel-member-copy"><b>{email}</b><small>초대 메일을 보내요. 가입하면 바로 팀원이 돼요.</small></div>
        <button
          type="button" className="primary-button compact compact-button" disabled={invites.busyKey === email}
          onClick={async () => { if (await invites.invite(email)) onInvited(); }}
        >
          {invites.busyKey === email ? "보내는 중…" : "초대"}
        </button>
      </li>
    </ul>
  );
}

/** 메일을 못 보냈을 때: 링크 복사(초대는 이미 만들어졌다). 링크가 없으면(소유자) 사이트 관리자에게 받으라는 안내만. */
function InviteLinkNotice({ invites }: { invites: EmailInvites }) {
  if (!invites.failed) return null;
  const notice = inviteLinkNotice(invites.failed);
  return (
    <div className="panel-invite-notice" role="status">
      <MailWarning size={18} aria-hidden="true" />
      <p>{notice.text}</p>
      {notice.canCopy && (
        <button type="button" className="secondary-button compact-button" onClick={() => void invites.copyFailedLink()}>
          <Copy size={16} aria-hidden="true" /> 링크 복사
        </button>
      )}
      <button type="button" className="icon-button" aria-label="안내 닫기" onClick={invites.dismissFailed}><X size={16} /></button>
    </div>
  );
}

/** 받지 않은 초대: 이메일 · 만료(또는 보낸 분이 권한을 잃어 무효) · 다시 보내기 · 취소. */
function PendingInviteList({ invites }: { invites: EmailInvites }) {
  if (!invites.invites || invites.invites.length === 0) return null;
  return (
    <div className="panel-pending-invites">
      <h4>받지 않은 초대 <span className="panel-count">{invites.invites.length}</span></h4>
      <ul className="panel-members">
        {invites.invites.map((item) => {
          const label = pendingInviteLabel(item);
          return (
            <li key={item.id}>
              <div className="panel-member-copy">
                <b>{item.email}</b>
                <small className={label.stale ? "invite-expired" : undefined}>
                  {label.text}{item.invitedBy ? ` · ${item.invitedBy} 님이 보냄` : ""}
                </small>
              </div>
              <button
                type="button" className="icon-button" aria-label={`${item.email} 에게 다시 보내기`} title="다시 보내기"
                disabled={invites.busyKey === item.email || invites.busyKey === item.id} onClick={() => void invites.invite(item.email)}
              >
                <RotateCw size={17} />
              </button>
              <button
                type="button" className="icon-button" aria-label={`${item.email} 초대 취소`} title="초대 취소"
                disabled={invites.busyKey === item.id} onClick={() => void invites.cancel(item)}
              >
                <X size={17} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * 초대(소유자·관리자): 이름·이메일로 찾은 회원이든 이메일 주소든 "초대" — 회원이면 바로 멤버 + 안내 메일,
 * 아니면 가입 링크 메일(사용자 요청: 회원이든 비회원이든 초대 메일). 메일을 못 보내면 링크 복사(가입 링크는 사이트 관리자만 —
 * 소유자에게는 사이트 관리자에게 요청하라는 안내). 받지 않은 초대 목록(다시 보내기·취소).
 */
export function InviteSection({ data, onChanged }: { data: ProjectPayload; onChanged(): void }) {
  const { members } = data;
  const invites = useEmailInvites(data.project.id, onChanged);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<(UserRef & { email: string })[] | null>(null);

  // 서버는 사이트 관리자가 아니면 두 글자보다 짧은 검색에 빈 목록을 준다 — 화면은 누구든 두 글자부터 찾는다.
  const searchable = query.trim().length >= INVITE_SEARCH_MIN_LENGTH;

  useEffect(() => {
    const q = query.trim();
    if (q.length < INVITE_SEARCH_MIN_LENGTH) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/users?q=${encodeURIComponent(q)}`, { cache: "no-store", signal: controller.signal });
        setResults(response.ok ? ((await response.json()) as (UserRef & { email: string })[]) : []);
      } catch {
        // 입력이 바뀌어 취소된 요청은 무시한다.
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query]);

  const memberIds = new Set(members.map((member) => member.id));
  const candidates = searchable ? (results ?? []).filter((person) => !memberIds.has(person.id)) : [];
  const typedEmail = emailToInvite(query, members.map((member) => member.email));
  // 검색 결과에 같은 주소의 회원이 있으면 그 줄(이름이 보이는)로 초대한다.
  const inviteEmail = typedEmail && !candidates.some((person) => person.email.toLowerCase() === typedEmail) ? typedEmail : null;

  async function inviteMember(person: UserRef & { email: string }) {
    if (await invites.invite(person.email)) setQuery("");
  }

  return (
    <section className="panel-section" aria-labelledby="panel-invite">
      <h3 id="panel-invite"><UserPlus size={16} aria-hidden="true" /> 초대</h3>
      <div className="panel-invite">
        <label className="panel-search">
          <Search size={17} aria-hidden="true" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="이름이나 이메일로 찾아 초대" aria-label="초대할 회원 찾기 또는 이메일" maxLength={200} autoComplete="off" />
        </label>
        {inviteEmail && <EmailInviteRow email={inviteEmail} invites={invites} onInvited={() => setQuery("")} />}
        {searchable && results !== null && candidates.length === 0 && !inviteEmail && (
          <p className="panel-help">찾는 회원이 없어요. 이메일 주소를 다 쓰면 초대 메일을 보낼 수 있어요.</p>
        )}
        {candidates.length > 0 && (
          <ul className="panel-members panel-candidates">
            {candidates.map((person) => (
              <li key={person.id}>
                <div className="panel-member-copy"><b>{person.name}</b><small>{person.email}</small></div>
                <button type="button" className="secondary-button compact-button" disabled={invites.busyKey === person.email} onClick={() => void inviteMember(person)}>
                  <UserPlus size={16} aria-hidden="true" /> {invites.busyKey === person.email ? "보내는 중…" : "초대"}
                </button>
              </li>
            ))}
          </ul>
        )}
        <InviteLinkNotice invites={invites} />
        <PendingInviteList invites={invites} />
      </div>
    </section>
  );
}
