"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Check, KeyRound, LogOut } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import { useLogout } from "@/components/useLogout";
import type { SessionUser } from "@/lib/types";
import { failedResponse, failureMessage, sendJson } from "@/lib/client-api";

async function patchMe(body: { name?: string; currentPassword?: string; newPassword?: string }) {
  const response = await sendJson("/api/auth/me", "PATCH", body);
  if (!response.ok) throw await failedResponse(response, "내 정보를 바꾸지 못했습니다.");
  return (await response.json()) as SessionUser;
}

/** 내 정보: 이름 바꾸기 · 비밀번호 바꾸기(현재 비밀번호 확인). */
export function AccountSettings({ user }: { user: SessionUser }) {
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(user.name);
  const [savedName, setSavedName] = useState(user.name);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [nameBusy, setNameBusy] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState("");

  async function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNameBusy(true);
    try {
      const updated = await patchMe({ name });
      setName(updated.name);
      setSavedName(updated.name);
      toast.show("이름을 바꿨어요.", "success");
      router.refresh();
    } catch (reason) {
      toast.show(failureMessage(reason, "이름을 바꾸지 못했습니다."), "error", 4500);
    } finally {
      setNameBusy(false);
    }
  }

  async function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordError("");
    if (newPassword !== confirmPassword) {
      setPasswordError("새 비밀번호가 서로 다릅니다.");
      return;
    }
    setPasswordBusy(true);
    try {
      await patchMe({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.show("비밀번호를 바꿨어요. 다른 기기에서는 다시 로그인해야 해요.", "success", 4500);
    } catch (reason) {
      setPasswordError(failureMessage(reason, "비밀번호를 바꾸지 못했습니다."));
    } finally {
      setPasswordBusy(false);
    }
  }

  return (
    <>
      <form className="settings-card settings-form" onSubmit={saveName}>
        <h2>내 정보</h2>
        <p className="settings-email">{user.email}{user.role === "admin" && <span className="member-role-tag">관리자</span>}</p>
        <label><span>이름</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} autoComplete="name" required /></label>
        <button className="primary-button compact" disabled={nameBusy || !name.trim() || name.trim() === savedName}>
          <Check size={16} /> {nameBusy ? "저장 중…" : "이름 저장"}
        </button>
      </form>

      <form className="settings-card settings-form" onSubmit={savePassword}>
        <h2><KeyRound size={18} aria-hidden="true" /> 비밀번호 바꾸기</h2>
        <label><span>현재 비밀번호</span><input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" required /></label>
        <label><span>새 비밀번호 (8자 이상)</span><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" minLength={8} required /></label>
        <label><span>새 비밀번호 확인</span><input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" minLength={8} required /></label>
        {passwordError && <p className="form-error" role="alert">{passwordError}</p>}
        <button className="primary-button compact" disabled={passwordBusy}>{passwordBusy ? "바꾸는 중…" : "비밀번호 바꾸기"}</button>
      </form>
    </>
  );
}

/** 로그아웃 후 로그인 화면으로(머리의 로그아웃 단추와 같은 절차 — useLogout). */
export function LogoutButton() {
  const { busy, logout } = useLogout();
  return (
    <button type="button" className="secondary-button logout-button" disabled={busy} onClick={() => void logout()}>
      <LogOut size={16} /> {busy ? "로그아웃 중…" : "로그아웃"}
    </button>
  );
}
