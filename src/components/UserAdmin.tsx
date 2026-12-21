"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronRight, RefreshCw, Shield, ShieldCheck, UserCheck, UserX } from "lucide-react";
import { useDialog } from "@/components/DialogProvider";
import { useToast } from "@/components/ToastProvider";
import { useLatestRequest } from "@/components/useLatestRequest";
import { STATUS_LABEL, UserDetail } from "@/components/UserDetail";
import type { UserRole, UserStatus } from "@/lib/types";
import { apiFetch, failedResponse, failureMessage, sendJson } from "@/lib/client-api";
import { formatSeoulDate } from "@/lib/dates";

type UserItem = { id: string; email: string; name: string; role: UserRole; status: UserStatus; createdAt: string };
type Change = { status?: UserStatus; role?: UserRole };

/** 회원 관리(관리자): 승인 대기를 맨 위에 두고 승인·비활성·관리자 지정을 한다. 줄을 누르면 회원 상세(UserDetail)가 열린다. */
export function UserAdmin({ currentUserId }: { currentUserId: string }) {
  const toast = useToast();
  const dialog = useDialog();
  const [users, setUsers] = useState<UserItem[] | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const latestRequest = useLatestRequest();

  // 바꾼 뒤·새로고침으로 거듭 불러도 마지막 요청의 응답만 그린다.
  const load = useCallback(async () => {
    const signal = latestRequest();
    try {
      const response = await apiFetch("/api/users", { cache: "no-store", signal });
      if (!response.ok) throw await failedResponse(response, "회원 목록을 불러오지 못했습니다.");
      const list = (await response.json()) as UserItem[];
      if (signal.aborted) return;
      setUsers(list);
      setError("");
    } catch (reason) {
      if (!signal.aborted) setError(failureMessage(reason, "회원 목록을 불러오지 못했습니다."));
    }
  }, [latestRequest]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function change(user: UserItem, patch: Change, done: string) {
    setBusyId(user.id);
    try {
      const response = await sendJson(`/api/users/${encodeURIComponent(user.id)}`, "PATCH", patch);
      if (!response.ok) throw await failedResponse(response, "회원 정보를 바꾸지 못했습니다.");
      toast.show(done, "success");
      await load();
    } catch (reason) {
      toast.show(failureMessage(reason, "회원 정보를 바꾸지 못했습니다."), "error", 4500);
    } finally {
      setBusyId(null);
    }
  }

  async function disable(user: UserItem) {
    const ok = await dialog.confirm({
      title: user.status === "pending" ? "가입 신청을 거절할까요?" : "회원을 비활성화할까요?",
      message: `‘${user.name}’(${user.email})은 더 이상 로그인할 수 없어요. 나중에 다시 활성화할 수 있어요.`,
      confirmLabel: user.status === "pending" ? "거절" : "비활성화",
    });
    if (ok) await change(user, { status: "disabled" }, user.status === "pending" ? "가입 신청을 거절했어요." : "회원을 비활성화했어요.");
  }

  async function makeAdmin(user: UserItem) {
    const ok = await dialog.confirm({
      title: "관리자로 지정할까요?",
      message: `‘${user.name}’은 모든 프로젝트와 회원을 관리할 수 있게 돼요.`,
      confirmLabel: "관리자 지정",
    });
    if (ok) await change(user, { role: "admin" }, "관리자로 지정했어요.");
  }

  const pending = users?.filter((user) => user.status === "pending") ?? [];
  const others = users?.filter((user) => user.status !== "pending") ?? [];

  function row(user: UserItem) {
    const self = user.id === currentUserId;
    const busy = busyId === user.id;
    return (
      <li className="member-row user-row" key={user.id}>
        <button type="button" className="user-row-open" onClick={() => setOpenId(user.id)} aria-label={`${user.name} 회원 정보 보기`}>
          <span className="user-row-copy">
            <b>
              <span className="user-name">{user.name}</span>
              {self && <span className="member-status status-self">나</span>}
              {user.role === "admin" && <span className="member-role-tag">관리자</span>}
              <span className={`member-status status-${user.status}`}>{STATUS_LABEL[user.status]}</span>
            </b>
            <small>{user.email} · {formatSeoulDate(user.createdAt)} 가입</small>
          </span>
          <ChevronRight size={18} aria-hidden="true" className="user-row-chevron" />
        </button>
        {!self && (
          <div className="member-actions">
            {user.status !== "active" && (
              <button type="button" disabled={busy} onClick={() => void change(user, { status: "active" }, user.status === "pending" ? "가입을 승인했어요." : "회원을 다시 활성화했어요.")}>
                <UserCheck size={15} /> {user.status === "pending" ? "승인" : "활성화"}
              </button>
            )}
            {user.status !== "disabled" && (
              <button type="button" className="danger" disabled={busy} onClick={() => void disable(user)}>
                <UserX size={15} /> {user.status === "pending" ? "거절" : "비활성"}
              </button>
            )}
            {user.status === "active" && (user.role === "admin"
              ? <button type="button" disabled={busy} onClick={() => void change(user, { role: "member" }, "일반 회원으로 바꿨어요.")}><Shield size={15} /> 관리자 해제</button>
              : <button type="button" disabled={busy} onClick={() => void makeAdmin(user)}><ShieldCheck size={15} /> 관리자 지정</button>)}
          </div>
        )}
      </li>
    );
  }

  return (
    <section className="page-section">
      <div className="page-heading">
        <div>
          <h1>회원 관리</h1>
          <p>가입 신청을 승인하고 회원의 상태와 권한을 정해요. 줄을 누르면 정보를 보고 바꿀 수 있어요.</p>
        </div>
        <button type="button" className="secondary-button" onClick={() => void load()}><RefreshCw size={16} /> 새로고침</button>
      </div>

      {error && <div className="error-banner" role="alert"><span>{error}</span></div>}

      {users === null && !error ? (
        <div className="page-loading"><div className="spinner" /><p>회원 목록을 불러오는 중…</p></div>
      ) : (
        <>
          <h2 className="section-title">승인 대기 <span>{pending.length}</span></h2>
          {pending.length === 0 ? <div className="members-empty">기다리는 가입 신청이 없어요.</div> : <ul className="members-list">{pending.map(row)}</ul>}
          <h2 className="section-title">회원 <span>{others.length}</span></h2>
          {others.length === 0 ? <div className="members-empty">아직 회원이 없어요.</div> : <ul className="members-list">{others.map(row)}</ul>}
        </>
      )}

      {openId && (
        <UserDetail userId={openId} currentUserId={currentUserId} onClose={() => setOpenId(null)} onChanged={() => void load()} />
      )}
    </section>
  );
}
