"use client";

import { useEffect, useRef } from "react";

/** 확인 창(DialogProvider 의 alertdialog)이 떠 있는지 — 그때의 Esc 는 그 창 몫이다. */
export const confirmDialogOpen = () => document.querySelector('[role="alertdialog"]') !== null;

/**
 * Esc 로 닫는 패널·창. 확인 창이 떠 있으면 무시한다 — 패널 안에서 "멤버 제외?" 같은 확인 창을 Esc 로 취소할 때
 * 패널까지 함께 닫히지 않게(두 리스너가 같은 window keydown 을 받는다).
 */
export function useEscape(onEscape: () => void, enabled = true) {
  const latest = useRef(onEscape);
  useEffect(() => { latest.current = onEscape; });

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || confirmDialogOpen()) return;
      latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
