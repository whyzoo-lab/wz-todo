"use client";

import { useCallback, useEffect, useState } from "react";

const NONE: ReadonlySet<string> = new Set();

/**
 * 방금 목록에서 체크해 완료한 할 일(사용자 요청 2026-10-29): 바로 "완료된 항목"으로 빠지지 않고, 그 줄(`[data-task-id]`)
 * 밖을 누르거나 초점이 그 줄 밖으로 나갈 때 빠진다 — 잘못 체크했으면 그 자리에서 바로 풀 수 있게.
 * 체크를 풀면 어차피 미완료 목록이라 따로 빼지 않는다(손이 떠날 때 같이 정리된다). 화면에만 있고 서버 값은 바로 바뀐다.
 */
export function useSettlingTasks(): { settling: ReadonlySet<string>; settle(taskId: string): void } {
  const [settling, setSettling] = useState<ReadonlySet<string>>(NONE);
  const settle = useCallback((taskId: string) => {
    setSettling((current) => (current.has(taskId) ? current : new Set(current).add(taskId)));
  }, []);
  const active = settling.size > 0;

  useEffect(() => {
    if (!active) return;
    // capture 로 듣는다: 줄 안의 단추들이 pointerdown 전파를 막아도(끌기 방지) 여기에는 온다.
    const release = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      setSettling((current) => {
        const kept = [...current].filter((id) => target?.closest(`[data-task-id="${CSS.escape(id)}"]`));
        return kept.length === current.size ? current : kept.length === 0 ? NONE : new Set(kept);
      });
    };
    document.addEventListener("pointerdown", release, true);
    document.addEventListener("focusin", release, true);
    return () => {
      document.removeEventListener("pointerdown", release, true);
      document.removeEventListener("focusin", release, true);
    };
  }, [active]);

  return { settling, settle };
}
