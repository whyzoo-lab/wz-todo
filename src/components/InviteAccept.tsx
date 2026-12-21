"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, MailOpen, MailX } from "lucide-react";
import { signOut } from "@/components/useLogout";
import { Brand } from "@/components/Brand";
import { ThemeToggle } from "@/components/ThemeToggle";
import { errorMessage, failureMessage, sendJson } from "@/lib/client-api";
import { formatKoreanDateTime } from "@/lib/invite-mail";
import { PENDING_ACCOUNT_MESSAGE, UNAVAILABLE_ACCOUNT_MESSAGE } from "@/lib/invite-view";

/** 서버가 토큰으로 찾은 초대(토큰이 맞을 때만 내용이 있다). */
export type InviteView =
  | {
    status: "pending"; projectTitle: string; email: string; inviterName: string; expiresAt: string;
    /** 초대받은 이메일로 이미 있는 계정(none = 없음, unavailable = 쓸 수 없음 — 까닭은 모른다). */
    account: "none" | "exists" | "pending" | "unavailable";
  }
  | { status: "expired" | "accepted"; projectTitle: string }
  | { status: "missing" | "limited" };

type Props = { token: string; view: InviteView; viewer: { name: string; email: string } | null };

/**
 * 초대 링크 화면. 로그인 안 했으면 초대받은 이메일로 고정된 가입 폼(이름·비밀번호) — 가입하면 승인 없이 바로 그 프로젝트로.
 * 이미 계정이 있으면 로그인했다가 이 화면으로 돌아와 "참여하기". 그 계정이 가입 승인 대기거나 쓸 수 없으면 안내만(아무것도 바꾸지 않는다).
 * 다른 이메일로 로그인돼 있으면 안내만 한다.
 */
export function InviteAccept({ token, view, viewer }: Props) {
  return (
    <main className="login-page auth-page">
      <ThemeToggle className="theme-fab" />
      <section className="login-form-side">
        <div className="auth-brand"><Brand /></div>
        {view.status === "pending" ? <PendingInvite token={token} view={view} viewer={viewer} /> : <ClosedInvite view={view} signedIn={viewer !== null} />}
      </section>
    </main>
  );
}

function ClosedInvite({ view, signedIn }: { view: Exclude<InviteView, { status: "pending" }>; signedIn: boolean }) {
  const copy = {
    expired: { title: "초대 기한이 지났어요", body: "초대한 분께 초대를 다시 보내 달라고 해 주세요." },
    accepted: { title: "이미 사용한 초대예요", body: "이 링크로 이미 참여했어요. 로그인하면 프로젝트 목록에서 볼 수 있어요." },
    missing: { title: "초대를 찾을 수 없어요", body: "링크가 잘렸거나 취소된 초대예요. 메일의 링크를 다시 확인해 주세요." },
    limited: { title: "잠시 후 다시 열어 주세요", body: "요청이 너무 많아 잠시 막아 두었어요." },
  }[view.status];
  return (
    <div className="login-card">
      <div className="login-lock"><MailX size={24} /></div>
      <h2>{copy.title}</h2>
      {"projectTitle" in view && <p className="invite-project">‘{view.projectTitle}’ 프로젝트</p>}
      <p>{copy.body}</p>
      <Link className="primary-button" href={signedIn ? "/projects" : "/login"}>{signedIn ? "프로젝트 목록으로" : "로그인"}<ChevronRight size={18} /></Link>
    </div>
  );
}

function PendingInvite({ token, view, viewer }: { token: string; view: Extract<InviteView, { status: "pending" }>; viewer: Props["viewer"] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const loginHref = `/login?next=${encodeURIComponent(`/invite/${token}`)}`;
  const sameAccount = viewer !== null && viewer.email.toLowerCase() === view.email.toLowerCase();

  async function join(body?: { name: string; password: string }) {
    setBusy(true);
    setError("");
    try {
      const response = await sendJson(`/api/invite/${encodeURIComponent(token)}`, "POST", body ?? {});
      if (!response.ok) {
        setError(await errorMessage(response, "참여하지 못했습니다."));
        setBusy(false);
        return;
      }
      const { projectId } = (await response.json()) as { projectId: string };
      router.replace(`/projects/${encodeURIComponent(projectId)}`);
      router.refresh();
    } catch (reason) {
      setError(failureMessage(reason, "참여하지 못했습니다."));
      setBusy(false);
    }
  }

  async function switchAccount() {
    setBusy(true);
    if (await signOut()) router.refresh();
    else setError("로그아웃하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    setBusy(false);
  }

  function signup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void join({ name, password });
  }

  const intro = (
    <>
      <div className="login-lock"><MailOpen size={24} /></div>
      <h2>프로젝트 초대</h2>
      <p>
        {view.inviterName ? `${view.inviterName}님이 ` : ""}<b>‘{view.projectTitle}’</b> 프로젝트에 초대했어요.
        <small className="invite-expiry">{formatKoreanDateTime(view.expiresAt)}까지 쓸 수 있는 링크예요.</small>
      </p>
    </>
  );

  if (viewer && sameAccount) {
    return (
      <div className="login-card">
        {intro}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="button" className="primary-button" disabled={busy} onClick={() => void join()}>{busy ? "참여하는 중…" : "참여하기"}<ChevronRight size={18} /></button>
      </div>
    );
  }

  if (viewer) {
    return (
      <div className="login-card">
        {intro}
        <p className="invite-mismatch" role="status">이 초대는 <b>{view.email}</b> 주소로 보낸 거예요. 지금은 {viewer.email} 로 로그인돼 있어요.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="button" className="primary-button" disabled={busy} onClick={() => void switchAccount()}>{busy ? "로그아웃 중…" : "로그아웃하고 이 초대로 계속"}<ChevronRight size={18} /></button>
        <p className="auth-switch"><Link href="/projects">지금 계정으로 돌아가기</Link></p>
      </div>
    );
  }

  if (view.account === "pending" || view.account === "unavailable") {
    return (
      <div className="login-card">
        {intro}
        <p className="invite-mismatch" role="status">{view.account === "pending" ? PENDING_ACCOUNT_MESSAGE : UNAVAILABLE_ACCOUNT_MESSAGE}</p>
        {view.account === "pending" && <Link className="secondary-button invite-secondary-link" href={loginHref}>승인됐다면 로그인</Link>}
      </div>
    );
  }

  if (view.account === "exists") {
    return (
      <div className="login-card">
        {intro}
        <p className="invite-mismatch" role="status"><b>{view.email}</b> 로 가입한 계정이 이미 있어요. 로그인하면 이 화면으로 돌아와 바로 참여할 수 있어요.</p>
        <Link className="primary-button" href={loginHref}>로그인하고 참여하기<ChevronRight size={18} /></Link>
      </div>
    );
  }

  return (
    <form className="login-card" onSubmit={signup}>
      {intro}
      <label><span>이메일</span><input type="email" value={view.email} readOnly aria-readonly="true" autoComplete="username" /></label>
      <label><span>이름</span><input type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={60} autoComplete="name" required /></label>
      <label><span>비밀번호 (8자 이상)</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" minLength={8} maxLength={200} required /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="primary-button" disabled={busy}>{busy ? "가입하는 중…" : "가입하고 참여하기"}<ChevronRight size={18} /></button>
      <p className="auth-switch">이미 계정이 있어요 → <Link href={loginHref}>로그인</Link></p>
    </form>
  );
}
