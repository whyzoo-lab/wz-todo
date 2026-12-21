"use client";

import { useEffect, useRef } from "react";

/**
 * 컴포넌트가 사라질 때(시트를 Escape·바깥 누르기·끌어 닫기로 닫을 때) commit 을 한 번 부른다.
 * 초점이 빠질 때만 저장하는 입력창은 이렇게 닫히면 blur 가 오지 않아 쓰던 글을 잃는다 — 그것을 막는다.
 */
export function useCommitOnUnmount(commit: () => void) {
  const ref = useRef(commit);
  useEffect(() => { ref.current = commit; });
  useEffect(() => () => ref.current(), []);
}
