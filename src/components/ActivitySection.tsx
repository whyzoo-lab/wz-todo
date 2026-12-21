"use client";

import { useCallback, useState } from "react";
import { Activity, RefreshCw } from "lucide-react";
import { useLatestRequest } from "@/components/useLatestRequest";
import { apiFetch, errorMessage, failureMessage } from "@/lib/client-api";
import { formatSeoulTime, seoulDayLabel } from "@/lib/dates";
import type { ActivityView } from "@/lib/types";

/** 서버의 ACTIVITY_PAGE_SIZE 와 같다 — 한 쪽이 꽉 차면 더 있을 수 있다(서버 모듈을 화면에 끌어오지 않으려고 따로 둔다). */
const PAGE_SIZE = 50;

/** 날짜별로 묶는다(최근 것부터 온 순서 그대로). */
function byDay(entries: ActivityView[]): { label: string; entries: ActivityView[] }[] {
  const groups: { label: string; entries: ActivityView[] }[] = [];
  for (const entry of entries) {
    const label = seoulDayLabel(entry.createdAt);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.entries.push(entry); else groups.push({ label, entries: [entry] });
  }
  return groups;
}

/** 활동 기록: 접혀 있다가 펼칠 때마다 첫 쪽을 새로 불러온다. 실시간으로 늘어나지 않는다. 내용은 담지 않는다(수정 이력 권한을 건드리지 않게). */
export function ActivitySection({ projectId, onOpenTask }: { projectId: string; onOpenTask(taskId: string): void }) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ActivityView[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const latestRequest = useLatestRequest();

  // 접었다 펼쳐 첫 쪽을 다시 부르면 진행 중인 "더 보기"는 끊는다(옛 쪽 뒤에 이어 받던 것이 새 첫 쪽에 붙지 않게).
  const load = useCallback(async (before?: string) => {
    const signal = latestRequest();
    setLoading(true);
    setError("");
    try {
      const query = before ? `?before=${encodeURIComponent(before)}` : "";
      const response = await apiFetch(`/api/projects/${projectId}/activity${query}`, { cache: "no-store", signal });
      if (!response.ok) {
        const message = await errorMessage(response, "활동 기록을 불러오지 못했습니다.");
        if (!signal.aborted) setError(message);
        return;
      }
      const page = ((await response.json()) as { entries: ActivityView[] }).entries;
      if (signal.aborted) return;
      setEntries((current) => (before ? [...current, ...page] : page));
      setHasMore(page.length === PAGE_SIZE);
    } catch (reason) {
      if (!signal.aborted) setError(failureMessage(reason, "활동 기록을 불러오지 못했습니다."));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [latestRequest, projectId]);

  function toggle() {
    if (!open) void load();
    setOpen(!open);
  }

  return (
    <section className="panel-section" aria-labelledby="panel-activity">
      <h3 id="panel-activity"><Activity size={16} aria-hidden="true" /> 활동 기록</h3>
      <button type="button" className="secondary-button panel-wide-button" aria-expanded={open} onClick={toggle}>
        {open ? "활동 기록 접기" : "활동 기록 보기"}
      </button>
      {open && (
        <div className="panel-activity">
          {byDay(entries).map((group) => (
            <div key={group.label}>
              <h4>{group.label}</h4>
              <ul>
                {group.entries.map((entry) => (
                  <li key={entry.id}>
                    <span>
                      <b>{entry.actorName}</b> {entry.action}
                      {entry.task && (
                        <>
                          {" "}
                          <button type="button" className="panel-activity-task" onClick={() => onOpenTask(entry.task!.id)}>‘{entry.task.title}’</button>
                        </>
                      )}
                    </span>
                    <time dateTime={entry.createdAt}>{formatSeoulTime(entry.createdAt)}</time>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {error && (
            <div className="panel-activity-state">
              <p className="panel-help">{error}</p>
              <button type="button" className="secondary-button panel-wide-button" onClick={() => void load(entries[entries.length - 1]?.id)}>
                <RefreshCw size={16} aria-hidden="true" /> 다시 시도
              </button>
            </div>
          )}
          {!error && !loading && entries.length === 0 && <p className="panel-help">아직 활동 기록이 없어요.</p>}
          {loading && <p className="panel-help">불러오는 중…</p>}
          {!error && !loading && hasMore && (
            <button type="button" className="secondary-button panel-wide-button" onClick={() => void load(entries[entries.length - 1].id)}>더 보기</button>
          )}
        </div>
      )}
    </section>
  );
}
