"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, RefreshCw, Sun } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import { subscribeNotificationEvents } from "@/components/useNotifications";
import { dueLabel, dueTone } from "@/lib/board-view";
import { apiFetch, errorMessage, failureMessage, requestOrReport, sendJson } from "@/lib/client-api";
import { todayInSeoul } from "@/lib/dates";
import { myTaskGroups } from "@/lib/my-task-groups";
import { createLoadGate } from "@/lib/project-sync";
import { todayOp } from "@/lib/task-ops";
import type { MyTaskRow } from "@/lib/types";

// 알림이 몰려 와도 한 번만 다시 불러온다.
const RELOAD_DEBOUNCE_MS = 300;

const taskHref = (row: MyTaskRow) => `/projects/${encodeURIComponent(row.projectId)}?task=${encodeURIComponent(row.task.id)}`;

/**
 * 내 할 일: 내가 챙길 끝나지 않은 할 일을 묶음(오늘·지남·이번 주·나중·마감 없음, 빈 묶음은 숨김)으로.
 * 해 단추로 오늘에 담고 뺀다 — 먼저 바꾸고 실패하면 되돌린다. 오늘 마감인 일은 저절로 오늘이라 단추가 없다.
 * 체크박스를 누르면 바로 완료 — 먼저 체크된 모습으로 바꾸고, 성공하면 목록에서 빼고, 실패하면 되돌린 뒤 토스트.
 * 줄을 누르면 그 프로젝트 보드에서 할 일을 연다. 회원 채널로 알림이 오거나 화면이 다시 보이면 다시 불러온다.
 */
export function MyTasks() {
  const toast = useToast();
  const [rows, setRows] = useState<MyTaskRow[] | null>(null);
  const [error, setError] = useState("");
  const [completing, setCompleting] = useState<ReadonlySet<string>>(() => new Set());
  const loadedRef = useRef(false);
  const gate = useRef(createLoadGate());

  const load = useCallback(async (): Promise<void> => {
    // 완료 요청이 성공하기 전에 시작한 응답은 버리고 다시 불러온다(끝낸 할 일이 잠깐 되살아나 보이지 않게).
    for (;;) {
      const ticket = gate.current.begin();
      try {
        const response = await apiFetch("/api/me/tasks", { cache: "no-store" });
        if (!response.ok) {
          // 이미 목록이 있으면 그대로 둔다(일시적 실패).
          if (!loadedRef.current) setError(await errorMessage(response, "내 할 일을 불러오지 못했습니다."));
          return;
        }
        const data = (await response.json()) as { tasks: MyTaskRow[] };
        const verdict = gate.current.settle(ticket);
        if (verdict === "reload") continue;
        if (verdict === "apply") {
          loadedRef.current = true;
          setRows(data.tasks);
          setError("");
        }
        return;
      } catch (reason) {
        if (!loadedRef.current) setError(failureMessage(reason, "내 할 일을 불러오지 못했습니다."));
        return;
      }
    }
  }, []);

  useEffect(() => {
    let debounce = 0;
    const reload = () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => void load(), RELOAD_DEBOUNCE_MS);
    };
    const first = window.setTimeout(() => void load(), 0);
    const unsubscribe = subscribeNotificationEvents(reload);
    const onVisible = () => { if (document.visibilityState === "visible") reload(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(debounce);
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const complete = useCallback(async (row: MyTaskRow) => {
    const id = row.task.id;
    setCompleting((current) => new Set(current).add(id));
    const response = await requestOrReport(
      () => sendJson(`/api/tasks/${encodeURIComponent(id)}`, "PATCH", { completed: true }),
      "할 일을 완료하지 못했습니다.",
      (message) => toast.show(message, "error"),
    );
    if (response) {
      gate.current.committed();
      setRows((current) => current?.filter((item) => item.task.id !== id) ?? current);
      toast.show(`‘${row.task.title}’ 완료했어요.`, "success");
    }
    setCompleting((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }, [toast]);

  const toggleToday = useCallback(async (row: MyTaskRow) => {
    const id = row.task.id;
    const on = !row.task.inToday;
    const op = todayOp(id, on);
    const setInToday = (value: boolean) => setRows((current) => current?.map((item) => (
      item.task.id === id ? { ...item, task: { ...item.task, inToday: value } } : item
    )) ?? current);
    setInToday(on);
    const response = await requestOrReport(op.request, op.failMessage, (message) => toast.show(message, "error"));
    if (response) gate.current.committed(); else setInToday(!on);
  }, [toast]);

  const heading = (
    <div className="page-heading">
      <div>
        <h1>내 할 일</h1>
        <p>내가 챙길, 아직 끝나지 않은 할 일이에요.</p>
      </div>
    </div>
  );

  if (rows === null) {
    return (
      <section className="page-section">
        {heading}
        {error ? (
          <div className="dashboard-empty">
            <h2>{error}</h2>
            <div className="board-error-actions">
              <button type="button" className="secondary-button" onClick={() => void load()}><RefreshCw size={16} aria-hidden="true" /> 다시 시도</button>
            </div>
          </div>
        ) : (
          <div className="page-loading"><div className="spinner" /><p>내 할 일을 불러오는 중…</p></div>
        )}
      </section>
    );
  }

  const today = todayInSeoul(new Date());
  return (
    <section className="page-section my-tasks">
      {heading}
      {rows.length === 0 ? (
        <div className="members-empty my-tasks-empty">챙길 할 일이 없어요</div>
      ) : (
        myTaskGroups(rows).map(({ key, label, rows: group }) => (
            <section key={key} className={`my-task-group bucket-${key}`} aria-labelledby={`bucket-${key}`}>
              <h2 className="section-title" id={`bucket-${key}`}>{label} <span>{group.length}</span></h2>
              <ul className="my-task-list">
                {group.map((row) => {
                  const done = completing.has(row.task.id);
                  const tone = dueTone(row.task.dueDate, false, today);
                  return (
                    <li key={row.task.id} className={`my-task-row${done ? " is-done" : ""}`}>
                      <button
                        type="button"
                        className="task-check"
                        role="checkbox"
                        aria-checked={done}
                        aria-label={`‘${row.task.title}’ 완료`}
                        disabled={done}
                        onClick={() => void complete(row)}
                      >
                        <span className="task-check-box">{done && <Check size={15} strokeWidth={3} />}</span>
                      </button>
                      <Link href={taskHref(row)} className="my-task-link">
                        <span className="my-task-title">{row.task.title}</span>
                        <span className="my-task-meta">
                          <span className="my-task-project">{row.projectTitle}</span>
                          <span className="my-task-stage">{row.stageName}</span>
                          {row.unassigned && <span className="my-task-stage">담당자 없음</span>}
                          {row.task.dueDate && (
                            <span className={`due-chip${tone ? ` due-${tone}` : ""}`}>{dueLabel(row.task.dueDate, today)}</span>
                          )}
                        </span>
                      </Link>
                      {row.bucket !== "today" && (
                        <button
                          type="button"
                          className="my-task-today"
                          aria-pressed={row.task.inToday}
                          aria-label={row.task.inToday ? `‘${row.task.title}’ 오늘에서 빼기` : `‘${row.task.title}’ 오늘에 담기`}
                          onClick={() => void toggleToday(row)}
                        >
                          <Sun size={18} aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
        ))
      )}
    </section>
  );
}
