"use client";

import { useEffect, useState } from "react";

/**
 * 화면 키보드가 가린 높이(px). 아래에 붙은 시트를 그만큼 올리는 데 쓴다 —
 * 아이폰 사파리는 fixed 바닥이 키보드 뒤로 숨는다. active 가 아니면 0.
 */
export function useKeyboardInset(active: boolean) {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const update = () => setInset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop));
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      setInset(0);
    };
  }, [active]);
  return inset;
}
