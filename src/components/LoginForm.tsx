"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, LockKeyhole, UserPlus } from "lucide-react";
import { Brand } from "@/components/Brand";
import { ThemeToggle } from "@/components/ThemeToggle";
import { errorMessage, failureMessage, invitePathOf, sendJson } from "@/lib/client-api";

const SAVED_EMAIL_KEY = "wztodo_saved_email";

function readSavedEmail(): string {
  try {
    return localStorage.getItem(SAVED_EMAIL_KEY) ?? "";
  } catch {
    return "";
  }
}

const noSubscribe = () => () => {};

function writeSavedEmail(email: string | null) {
  try {
    if (email) localStorage.setItem(SAVED_EMAIL_KEY, email);
    else localStorage.removeItem(SAVED_EMAIL_KEY);
  } catch {
    // 사생활 보호 모드 등에서는 저장하지 못해도 로그인은 그대로 된다.
  }
}

/**
 * 로그인·가입. 가입은 승인 대기로 만들어지고, 관리자가 승인해야 로그인할 수 있다. 로그인하면 next(앱 안 경로)로 간다.
 * 초대 링크에서 온 로그인(next=/invite/…)은 일반 가입 신청을 보이지 않고 그 초대 화면의 가입으로 돌려보낸다 —
 * 여기서 가입하면 승인 대기 계정이 생겨 그 초대를 받을 수 없게 된다.
 */
export function LoginForm({ next = "/" }: { next?: string }) {
  // 저장한 이메일은 브라우저에만 있다. 서버 렌더(null)와 어긋나지 않게 읽은 뒤 폼을 그 값으로 다시 만든다.
  const savedEmail = useSyncExternalStore(noSubscribe, readSavedEmail, () => null);
  return <LoginFormInner key={savedEmail === null ? "server" : "browser"} savedEmail={savedEmail ?? ""} next={next} />;
}

function LoginFormInner({ savedEmail, next }: { savedEmail: string; next: string }) {
  const router = useRouter();
  const invitePath = invitePathOf(next);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState(savedEmail);
  const [rememberEmail, setRememberEmail] = useState(savedEmail !== "");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  function switchMode(next: "login" | "signup") {
    setMode(next);
    setError("");
    setNotice("");
    setPassword("");
  }

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await sendJson("/api/auth/login", "POST", { email, password });
      if (!response.ok) {
        setError(await errorMessage(response, "로그인하지 못했습니다."));
        return;
      }
      writeSavedEmail(rememberEmail ? email.trim() : null);
      router.replace(next);
      router.refresh();
    } catch (reason) {
      setError(failureMessage(reason, "로그인하지 못했습니다."));
    } finally {
      setBusy(false);
    }
  }

  async function signup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await sendJson("/api/auth/signup", "POST", { email, name, password });
      if (!response.ok) {
        setError(await errorMessage(response, "가입하지 못했습니다."));
        return;
      }
      switchMode("login");
      setName("");
      setNotice("가입 신청을 받았어요. 관리자 승인 후 이용할 수 있어요.");
    } catch (reason) {
      setError(failureMessage(reason, "가입하지 못했습니다."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page auth-page">
      <ThemeToggle className="theme-fab" />
      <section className="login-form-side">
        <div className="auth-brand"><Brand /></div>
        {mode === "login" ? (
          <form className="login-card" onSubmit={login}>
            <div className="login-lock"><LockKeyhole size={24} /></div>
            <h2>로그인</h2>
            <p>팀 할 일을 함께 보고 나눠 맡아요.</p>
            {notice && <p className="form-notice" role="status">{notice}</p>}
            <label><span>이메일</span><input type="email" inputMode="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label>
            <label><span>비밀번호</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required /></label>
            <label className="remember-row"><input type="checkbox" checked={rememberEmail} onChange={(event) => setRememberEmail(event.target.checked)} /><span>이메일 기억하기</span></label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button className="primary-button" disabled={busy}>{busy ? "확인 중…" : "로그인"}<ChevronRight size={18} /></button>
            {invitePath ? (
              <p className="auth-switch">아직 계정이 없나요? <Link href={invitePath}>초대 화면에서 가입하기</Link></p>
            ) : (
              <p className="auth-switch">아직 계정이 없나요? <button type="button" onClick={() => switchMode("signup")}>가입 신청</button></p>
            )}
          </form>
        ) : (
          <form className="login-card" onSubmit={signup}>
            <div className="login-lock"><UserPlus size={24} /></div>
            <h2>가입 신청</h2>
            <p>신청하면 관리자 승인 후 이용할 수 있어요.</p>
            <label><span>이름</span><input type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={60} autoComplete="name" required /></label>
            <label><span>이메일</span><input type="email" inputMode="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label>
            <label><span>비밀번호 (8자 이상)</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" minLength={8} required /></label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button className="primary-button" disabled={busy}>{busy ? "신청 중…" : "가입 신청"}<ChevronRight size={18} /></button>
            <p className="auth-switch">이미 계정이 있나요? <button type="button" onClick={() => switchMode("login")}>로그인</button></p>
          </form>
        )}
      </section>
    </main>
  );
}
