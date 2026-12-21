"use client";

import { useCallback, useEffect, useState } from "react";
import { ArchiveRestore, Eye, History } from "lucide-react";
import { useDialog } from "@/components/DialogProvider";
import { TaskHistory } from "@/components/TaskHistory";
import { useToast } from "@/components/ToastProvider";
import { apiFetch, errorMessage, failureMessage, requestOrReport, sendJson } from "@/lib/client-api";
import { formatSeoulDateTime } from "@/lib/dates";
import type { DeletedTaskView } from "@/lib/types";

const PURGE_AFTER_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 실제로 지워지기까지 남은 날(0 이면 오늘 안에). */
const daysLeft = (deletedAt: string) => Math.max(0, PURGE_AFTER_DAYS - Math.floor((Date.now() - Date.parse(deletedAt)) / DAY_MS));

/**
 * 관리자 전용: 삭제된 할 일(누가·언제 지웠는지). 내용 보기·이력 보기·복구. 30일 뒤 자동으로 지워진다.
 * onRestored 는 복구 뒤 보드를 다시 불러오는 데 쓴다.
 */
export function DeletedTasks({ projectId, onRestored }: { projectId: string; onRestored?(): void }) {
  const dialog = useDialog();
  const toast = useToast();
  const [tasks, setTasks] = useState<DeletedTaskView[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<{ id: string; view: "content" | "history" } | null>(null);
  const [busyId, setBusyId] = useState("");

  const fetchTasks = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await apiFetch(`/api/projects/${projectId}/deleted`, { cache: "no-store", signal });
      if (!response.ok) {
        setError(await errorMessage(response, "삭제된 할 일을 불러오지 못했습니다."));
        return;
      }
      setTasks(((await response.json()) as { tasks: DeletedTaskView[] }).tasks);
      setError("");
    } catch (reason) {
      if (!signal?.aborted) setError(failureMessage(reason, "삭제된 할 일을 불러오지 못했습니다."));
    }
  }, [projectId]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void fetchTasks(controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [fetchTasks]);

  async function restore(task: DeletedTaskView) {
    const ok = await dialog.confirm({ title: `‘${task.title}’ 할 일을 되살릴까요?`, message: "원래 카드의 맨 아래로 돌아와요.", confirmLabel: "복구" });
    if (!ok) return;
    setBusyId(task.id);
    const response = await requestOrReport(
      () => sendJson(`/api/tasks/${task.id}/restore`, "POST"),
      "할 일을 복구하지 못했습니다.",
      (message) => toast.show(message, "error"),
    );
    setBusyId("");
    if (!response) return;
    toast.show(`‘${task.title}’ 할 일을 되살렸어요.`, "success");
    setTasks((current) => current?.filter((item) => item.id !== task.id) ?? null);
    onRestored?.();
  }

  const toggle = (id: string, view: "content" | "history") => setOpen((current) => (current?.id === id && current.view === view ? null : { id, view }));

  return (
    <div className="deleted-tasks">
      <p className="panel-help">지운 할 일은 30일 뒤 자동으로 지워져요. 그 전에는 여기서 되살릴 수 있어요.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!tasks && !error && <p className="panel-help">불러오는 중…</p>}
      {tasks && tasks.length === 0 && <p className="panel-help">삭제된 할 일이 없어요.</p>}
      {tasks && tasks.length > 0 && (
        <ul className="deleted-list">
          {tasks.map((task) => (
            <li key={task.id}>
              <div className="panel-member-copy">
                <b>{task.title}</b>
                <small>
                  작성 {task.author.name} · {task.deletedBy ? `${task.deletedBy.name} 님이 ` : ""}{formatSeoulDateTime(task.deletedAt)} 에 지움
                  · {daysLeft(task.deletedAt)}일 뒤 영구 삭제
                </small>
              </div>
              <div className="deleted-actions">
                <button type="button" className="secondary-button compact-button" aria-expanded={open?.id === task.id && open.view === "content"} onClick={() => toggle(task.id, "content")}>
                  <Eye size={15} aria-hidden="true" /> 내용
                </button>
                <button type="button" className="secondary-button compact-button" aria-expanded={open?.id === task.id && open.view === "history"} onClick={() => toggle(task.id, "history")}>
                  <History size={15} aria-hidden="true" /> 이력
                </button>
                <button type="button" className="primary-button compact" disabled={busyId === task.id} onClick={() => void restore(task)}>
                  <ArchiveRestore size={15} aria-hidden="true" /> 복구
                </button>
              </div>
              {open?.id === task.id && open.view === "content" && (
                <dl className="deleted-content">
                  <dt>내용</dt><dd>{task.content || "—"}</dd>
                  <dt>링크</dt><dd>{task.linkUrl ?? "—"}</dd>
                  <dt>마감</dt><dd>{task.dueDate ?? "—"}</dd>
                </dl>
              )}
              {open?.id === task.id && open.view === "history" && (
                <div className="deleted-history">
                  <TaskHistory
                    taskId={task.id}
                    current={{ title: task.title, content: task.content, linkUrl: task.linkUrl, dueDate: task.dueDate }}
                    canRestore={false}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
