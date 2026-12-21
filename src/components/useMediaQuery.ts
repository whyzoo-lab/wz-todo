"use client";

import { useSyncExternalStore } from "react";

/** CSS 미디어 쿼리가 맞는지. 서버 렌더와 첫 화면은 false(폰 기준으로 그린다). */
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
