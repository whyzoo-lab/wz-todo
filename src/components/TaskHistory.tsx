"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, History, RotateCcw } from "lucide-react";
import { useDialog } from "@/components/DialogProvider";
import { useToast } from "@/components/ToastProvider";
import { apiFetch, errorMessage, failureMessage, requestOrReport, sendJson } from "@/lib/client-api";
import { formatSeoulDateTime } from "@/lib/dates";
import { labelDisplayName } from "@/lib/label-colors";
import type { RevisionView } from "@/lib/types";

/** 이력과 견줄 지금 내용. 모르는 칸(예: 삭제된 할 일의 담당·체크리스트)은 비워 두면 그때 값만 보인다. */
export type RevisionContent = Partial<Pick<RevisionView, "title" | "content" | "linkUrl" | "dueDate" | "assignees" | "checklist">> & {
  labels?: NonNullable<RevisionView["labels"]>;
};

type Props = {
  taskId: string;
  current?: RevisionContent;
  /** 되돌리기 단추를 보일지(삭제된 할 일은 되돌릴 수 없다). */
  canRestore?: boolean;
  onRestored?(): void;
};

type Row = { key: string; label: string; then: string; now: string | undefined };

const EMPTY = "—";
const listText = (items: string[]) => (items.length > 0 ? items.join("\n") : EMPTY);
const checklistText = (items: RevisionView["checklist"]) => listText(items.map((item) => `${item.done ? "☑" : "☐"} ${item.text}`));
// 이력은 id 순, 지금 내용은 이름 순으로 온다 — 순서만 다른 것을 "바뀜"으로 보지 않게 이름 순으로 맞춘다.
const peopleText = (people: RevisionView["assignees"]) =>
  (people.length > 0 ? people.map((person) => person.name).sort((a, b) => a.localeCompare(b, "ko")).join(", ") : EMPTY);

const labelsText = (labels: NonNullable<RevisionView["labels"]>) => listText(labels.map(labelDisplayName));

function rows(revision: RevisionView, current: RevisionContent | undefined): Row[] {
  const pick = <T,>(value: T | undefined, format: (value: T) => string) => (value === undefined ? undefined : format(value));
  // 라벨을 기록하기 전의 이력(labels: null)은 라벨 줄을 보이지 않는다 — 되돌려도 라벨은 그대로다.
  const labelRow: Row[] = revision.labels === null
    ? []
    : [{ key: "labels", label: "라벨", then: labelsText(revision.labels), now: pick(current?.labels, labelsText) }];
  return [
    { key: "title", label: "제목", then: revision.title, now: pick(current?.title, (v) => v) },
    { key: "content", label: "내용", then: revision.content || EMPTY, now: pick(current?.content, (v) => v || EMPTY) },
    { key: "link", label: "링크", then: revision.linkUrl ?? EMPTY, now: pick(current?.linkUrl, (v) => v ?? EMPTY) },
    { key: "due", label: "마감", then: revision.dueDate ?? EMPTY, now: pick(current?.dueDate, (v) => v ?? EMPTY) },
    { key: "assignees", label: "담당", then: peopleText(revision.assignees), now: pick(current?.assignees, peopleText) },
    { key: "checklist", label: "체크리스트", then: checklistText(revision.checklist), now: pick(current?.checklist, checklistText) },
    ...labelRow,
  ];
}

/** 이력 한 건의 이름: 그 내용을 쓴 사람과 마지막으로 고친 시각. */
const revisionLabel = (revision: RevisionView) => `${revision.editor.name} · ${formatSeoulDateTime(revision.createdAt)} 에 쓴 내용`;

/**
 * 수정 이력(작성자·관리자만): 목록(쓴 사람·시각), 하나를 고르면 그때 내용과 지금 내용을 나란히 보이고 바뀐 칸을 강조한다.
 * "이 내용으로 되돌리기"는 확인을 받은 뒤 되돌린다(되돌리기 전 상태도 이력에 남는다).
 */
export function TaskHistory({ taskId, current, canRestore = true, onRestored }: Props) {
  const dialog = useDialog();
  const toast = useToast();
  const [revisions, setRevisions] = useState<RevisionView[] | null>(null);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fetchRevisions = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await apiFetch(`/api/tasks/${taskId}/revisions`, { cache: "no-store", signal });
      if (!response.ok) {
        setError(await errorMessage(response, "수정 이력을 불러오지 못했습니다."));
        return;
      }
      setRevisions(((await response.json()) as { revisions: RevisionView[] }).revisions);
      setError("");
    } catch (reason) {
      if (!signal?.aborted) setError(failureMessage(reason, "수정 이력을 불러오지 못했습니다."));
    }
  }, [taskId]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void fetchRevisions(controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [fetchRevisions]);

  const selected = revisions?.find((revision) => revision.id === selectedId) ?? null;

  async function restore(revision: RevisionView) {
    const ok = await dialog.confirm({
      title: "이 내용으로 되돌릴까요?",
      message: `${revisionLabel(revision)}으로 제목·내용·링크·마감·담당·${revision.labels === null ? "체크리스트가" : "체크리스트·라벨이"} 바뀌어요. 지금 내용도 이력에 남아요.`,
      confirmLabel: "되돌리기",
    });
    if (!ok) return;
    setBusy(true);
    const response = await requestOrReport(
      () => sendJson(`/api/tasks/${taskId}/revisions`, "POST", { revisionId: revision.id }),
      "되돌리지 못했습니다.",
      (message) => toast.show(message, "error"),
    );
    setBusy(false);
    if (!response) return;
    toast.show("그때 내용으로 되돌렸어요.", "success");
    setSelectedId(null);
    onRestored?.();
    void fetchRevisions();
  }

  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!revisions) return <p className="panel-help">수정 이력을 불러오는 중…</p>;
  if (revisions.length === 0) return <p className="panel-help">아직 수정 이력이 없어요. 내용을 고치면 고치기 전 내용이 여기 남아요.</p>;

  if (selected) {
    return (
      <div className="history-compare">
        <button type="button" className="sheet-back" onClick={() => setSelectedId(null)}><ChevronLeft size={18} aria-hidden="true" /> 이력 목록</button>
        <h4>{revisionLabel(selected)}</h4>
        <table className="history-table">
          <thead>
            <tr><th scope="col"><span className="sr-only">칸</span></th><th scope="col">그때</th>{current && <th scope="col">지금</th>}</tr>
          </thead>
          <tbody>
            {rows(selected, current).map((row) => {
              const changed = row.now !== undefined && row.now !== row.then;
              return (
                <tr key={row.key} className={changed ? "is-changed" : undefined}>
                  <th scope="row">{row.label}{changed && <span className="history-changed">바뀜</span>}</th>
                  <td>{row.then}</td>
                  {current && <td>{row.now ?? EMPTY}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        {canRestore && (
          <button type="button" className="primary-button compact panel-wide-button" disabled={busy} onClick={() => void restore(selected)}>
            <RotateCcw size={16} aria-hidden="true" /> {busy ? "되돌리는 중…" : "이 내용으로 되돌리기"}
          </button>
        )}
      </div>
    );
  }

  return (
    <ul className="history-list">
      {revisions.map((revision) => (
        <li key={revision.id}>
          <button type="button" onClick={() => setSelectedId(revision.id)}>
            <History size={16} aria-hidden="true" />
            <span><b>{revisionLabel(revision)}</b><small>{revision.title}</small></span>
          </button>
        </li>
      ))}
    </ul>
  );
}
