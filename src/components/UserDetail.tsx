"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { Check, FolderKanban, KeyRound, X } from "lucide-react";
import { useDialog } from "@/components/DialogProvider";
import { useToast } from "@/components/ToastProvider";
import { useEscape } from "@/components/useEscape";
import type { MemberRole, UserRole, UserStatus } from "@/lib/types";
import { apiFetch, failedResponse, failureMessage, sendJson } from "@/lib/client-api";
import { formatSeoulDate } from "@/lib/dates";

type Detail = {
  id: string; email: string; name: string; role: UserRole; status: UserStatus; createdAt: string; updatedAt: string;
  projects: { id: string; title: string; role: MemberRole }[];
};
type Form = { name: string; email: string; role: UserRole; status: UserStatus };

export const STATUS_LABEL: Record<UserStatus, string> = { pending: "승인 대기", active: "활성", disabled: "비활성" };
const ROLE_LABEL: Record<UserRole, string> = { admin: "관리자", member: "일반 회원" };
const PROJECT_ROLE_LABEL: Record<MemberRole, string> = { owner: "소유자", member: "멤버" };
// users.ts 의 NAME_MAX 와 같다(그 모듈은 서버 전용이라 가져오지 못한다).
const NAME_MAX = 60;
const PASSWORD_MIN = 8;

const formOf = (detail: Detail): Form => ({ name: detail.name, email: detail.email, role: detail.role, status: detail.status });

/** 지금 값과 다른 칸만. 이메일은 대소문자·앞뒤 공백을 무시하고 비교한다(서버도 소문자로 저장). */
function changesOf(detail: Detail, form: Form): Partial<Form> {
  const patch: Partial<Form> = {};
  if (form.name.trim() !== detail.name) patch.name = form.name.trim();
  if (form.email.trim().toLowerCase() !== detail.email) patch.email = form.email.trim();
  if (form.role !== detail.role) patch.role = form.role;
  if (form.status !== detail.status) patch.status = form.status;
  return patch;
}

/**
 * 회원 상세(관리자): 정보 보기·바꾸기(이름·이메일·역할·상태 → "저장"), 참여 중인 프로젝트, 비밀번호 정하기.
 * 폰은 아래 시트, 데스크톱은 오른쪽 패널(할 일 시트와 같은 틀). 자기 역할·상태와 자기 비밀번호는 여기서 바꾸지 않는다.
 */
export function UserDetail({ userId, currentUserId, onClose, onChanged }: {
  userId: string; currentUserId: string; onClose(): void; onChanged(): void;
}) {
  const toast = useToast();
  const dialog = useDialog();
  const self = userId === currentUserId;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await apiFetch(`/api/users/${encodeURIComponent(userId)}`, { cache: "no-store" });
      if (!response.ok) throw await failedResponse(response, "회원 정보를 불러오지 못했습니다.");
      const data = (await response.json()) as Detail;
      setDetail(data);
      setForm(formOf(data));
      setLoadError("");
    } catch (reason) {
      setLoadError(failureMessage(reason, "회원 정보를 불러오지 못했습니다."));
    }
  }, [userId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const dirty = detail !== null && form !== null && Object.keys(changesOf(detail, form)).length > 0;

  const requestClose = useCallback(async () => {
    if (saving) return;
    if (dirty && !(await dialog.confirm({ title: "저장하지 않은 변경을 버릴까요?", message: "바꾼 회원 정보가 저장되지 않았어요.", confirmLabel: "버리기", tone: "danger" }))) return;
    onClose();
  }, [dialog, dirty, onClose, saving]);

  // 확인 창이 떠 있으면 Esc 는 그 창 몫이다.
  useEscape(() => void requestClose());

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || !form || saving) return;
    setSaveError("");
    const patch = changesOf(detail, form);
    if (Object.keys(patch).length === 0) return;
    const name = form.name.trim();
    if (patch.name !== undefined && (name.length < 1 || name.length > NAME_MAX)) { setSaveError(`이름은 1~${NAME_MAX}자로 써 주세요.`); return; }

    // 그 회원이 모든 기기에서 로그아웃되거나 권한이 커지는 변경은 한 번 묻는다.
    const notes: string[] = [];
    if (patch.email !== undefined) notes.push("이메일을 바꾸면 이 회원은 모든 기기에서 로그아웃되고, 새 이메일로 로그인해야 해요.");
    if (patch.status === "disabled") notes.push("비활성으로 바꾸면 더 이상 로그인할 수 없고, 모든 기기에서 로그아웃돼요.");
    if (patch.status === "pending") notes.push("승인 대기로 바꾸면 다시 승인할 때까지 로그인할 수 없어요.");
    if (patch.role === "admin") notes.push("관리자는 모든 프로젝트와 회원을 관리할 수 있어요.");
    if (notes.length > 0 && !(await dialog.confirm({
      title: "회원 정보를 바꿀까요?", message: notes.join(" "), confirmLabel: "저장",
      tone: patch.status === "disabled" ? "danger" : "default",
    }))) return;

    setSaving(true);
    try {
      const response = await sendJson(`/api/users/${encodeURIComponent(detail.id)}`, "PATCH", patch);
      if (!response.ok) throw await failedResponse(response, "회원 정보를 바꾸지 못했습니다.");
      const data = (await response.json()) as { user: Detail | null };
      if (data.user) { setDetail(data.user); setForm(formOf(data.user)); }
      toast.show("회원 정보를 저장했어요.", "success");
      onChanged();
    } catch (reason) {
      setSaveError(failureMessage(reason, "회원 정보를 바꾸지 못했습니다."));
    } finally {
      setSaving(false);
    }
  }

  const set = <K extends keyof Form>(key: K) => (value: Form[K]) => setForm((current) => (current ? { ...current, [key]: value } : current));

  return (
    <div className="task-sheet-backdrop user-sheet-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) void requestClose(); }}>
      <section className="task-sheet user-sheet" role="dialog" aria-modal="true" aria-labelledby="user-sheet-title">
        <div className="task-sheet-top user-sheet-top">
          <span className="task-sheet-handle" aria-hidden="true" />
          <div className="task-sheet-bar">
            <h2 id="user-sheet-title" className="user-sheet-title">회원 정보</h2>
            <button type="button" className="sheet-close" aria-label="닫기" onClick={() => void requestClose()}><X size={18} /></button>
          </div>
        </div>

        <div className="task-sheet-body">
          {loadError && <div className="error-banner" role="alert"><span>{loadError}</span></div>}
          {!detail || !form ? (
            !loadError && <div className="page-loading"><div className="spinner" /><p>회원 정보를 불러오는 중…</p></div>
          ) : (
            <>
              <div className="user-sheet-summary">
                <b className="user-name">{detail.name}</b>
                {self && <span className="member-status status-self">나</span>}
                {detail.role === "admin" && <span className="member-role-tag">관리자</span>}
                <span className={`member-status status-${detail.status}`}>{STATUS_LABEL[detail.status]}</span>
                <small>{formatSeoulDate(detail.createdAt)} 가입</small>
              </div>

              <form className="settings-form user-sheet-form" onSubmit={save} noValidate>
                <label><span>이름</span>
                  <input value={form.name} onChange={(event) => set("name")(event.target.value)} maxLength={NAME_MAX} autoComplete="off" required />
                </label>
                <label><span>이메일</span>
                  <input type="email" value={form.email} onChange={(event) => set("email")(event.target.value)} maxLength={200} autoComplete="off" inputMode="email" spellCheck={false} required />
                </label>
                <div className="user-sheet-selects">
                  <label><span>역할</span>
                    <select value={form.role} onChange={(event) => set("role")(event.target.value as UserRole)} disabled={self}>
                      {(Object.keys(ROLE_LABEL) as UserRole[]).map((role) => <option key={role} value={role}>{ROLE_LABEL[role]}</option>)}
                    </select>
                  </label>
                  <label><span>상태</span>
                    <select value={form.status} onChange={(event) => set("status")(event.target.value as UserStatus)} disabled={self}>
                      {(Object.keys(STATUS_LABEL) as UserStatus[]).map((status) => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
                    </select>
                  </label>
                </div>
                {self && <p className="user-sheet-note">내 계정의 역할·상태는 바꿀 수 없어요.</p>}
                {saveError && <p className="form-error" role="alert">{saveError}</p>}
                <button className="primary-button compact" disabled={saving || !dirty}>
                  <Check size={16} /> {saving ? "저장 중…" : "저장"}
                </button>
              </form>

              <section className="sheet-section">
                <h3><FolderKanban size={16} aria-hidden="true" /> 참여 중인 프로젝트 <span className="user-sheet-count">{detail.projects.length}</span></h3>
                {detail.projects.length === 0 ? (
                  <p className="user-sheet-note">참여 중인 프로젝트가 없어요.</p>
                ) : (
                  <ul className="user-project-list">
                    {detail.projects.map((project) => (
                      <li key={project.id}>
                        <Link href={`/projects/${encodeURIComponent(project.id)}`}>{project.title}</Link>
                        <span className={project.role === "owner" ? "member-role-tag" : "member-status status-self"}>{PROJECT_ROLE_LABEL[project.role]}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="sheet-section">
                <h3><KeyRound size={16} aria-hidden="true" /> 비밀번호 바꾸기</h3>
                {self ? (
                  <p className="user-sheet-note">내 비밀번호는 <Link href="/settings">내 정보</Link>에서 현재 비밀번호를 확인한 뒤 바꿔요.</p>
                ) : (
                  <PasswordReset userId={detail.id} name={detail.name} />
                )}
              </section>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

/** 관리자가 새 비밀번호를 두 번 입력해 정한다. 성공하면 입력값을 바로 비운다(화면에 남기지 않는다). */
function PasswordReset({ userId, name }: { userId: string; name: string }) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password.length < PASSWORD_MIN) { setError(`새 비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다.`); return; }
    if (password !== confirm) { setError("새 비밀번호가 서로 다릅니다."); return; }
    setBusy(true);
    try {
      const response = await sendJson(`/api/users/${encodeURIComponent(userId)}/password`, "PUT", { password });
      if (!response.ok) throw await failedResponse(response, "비밀번호를 바꾸지 못했습니다.");
      setPassword("");
      setConfirm("");
      toast.show(`‘${name}’의 비밀번호를 바꿨어요. 모든 기기에서 다시 로그인해야 해요.`, "success", 4500);
    } catch (reason) {
      setError(failureMessage(reason, "비밀번호를 바꾸지 못했습니다."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="settings-form user-sheet-form" onSubmit={submit} noValidate>
      <p className="user-sheet-note">현재 비밀번호 없이 새 비밀번호를 정해요. 바꾸면 이 회원은 모든 기기에서 로그아웃돼요.</p>
      <label><span>새 비밀번호 ({PASSWORD_MIN}자 이상)</span>
        <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" minLength={PASSWORD_MIN} maxLength={200} required />
      </label>
      <label><span>새 비밀번호 확인</span>
        <input type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="new-password" minLength={PASSWORD_MIN} maxLength={200} required />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="primary-button compact" disabled={busy || !password || !confirm}>{busy ? "바꾸는 중…" : "비밀번호 바꾸기"}</button>
    </form>
  );
}
