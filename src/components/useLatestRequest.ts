"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * 같은 목록을 다시 불러올 때 쓰는 signal. 새로 부를 때마다 앞 요청을 끊어, 늦게 온 옛 응답이 새 목록을 덮지 않게 한다
 * (예: 관리자가 '내 프로젝트'→'전체'→'내 프로젝트'를 빠르게 누름). 화면이 내려가면 진행 중인 요청도 끊는다.
 * 받는 쪽은 응답을 반영하기 전과 catch 에서 `signal.aborted` 면 아무것도 하지 않는다.
 */
export function useLatestRequest(): () => AbortSignal {
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  return useCallback(() => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    return controller.signal;
  }, []);
}
