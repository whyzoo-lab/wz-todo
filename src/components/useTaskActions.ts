"use client";

import { createContext, useCallback, useContext, useMemo, useRef } from "react";
import { useToast } from "@/components/ToastProvider";
import type { Mutate } from "@/components/useProjectData";
import { requestOrReport } from "@/lib/client-api";
import { redirectToLogin } from "@/lib/login-redirect";
import type { TaskView, UserRef } from "@/lib/types";

export type TaskActions = {
  /**
   * 이 할 일을 화면에서 먼저 바꾸고(update) 요청을 보낸다. 실패하면 되돌리고 오류 토스트(useProjectData.mutate).
   * 요청은 이 시트 안에서 보낸 순서대로 하나씩 나간다 — 빠르게 두 번 고쳐도 서버에 거꾸로 저장되지 않게.
   */
  change(update: (task: TaskView) => TaskView, request: () => Promise<Response>, failMessage: string): Promise<boolean>;
  /** 화면을 미리 바꾸지 않고 요청만 보낸다. 실패하면 오류 토스트, 성공하면 응답. */
  send(request: () => Promise<Response>, failMessage: string): Promise<Response | null>;
  /** 이 시트의 다른 요청 뒤에 차례로 보낸다(삭제·옮기기처럼 보드 전체를 바꾸는 요청에 쓴다). */
  queued<T>(request: () => Promise<T>): Promise<T>;
  /** 보드를 다시 불러온다(새 id 가 생기는 추가·첨부 뒤). */
  reload(): void;
  /** 오류 토스트. */
  report(message: string): void;
};

/** 할 일 시트의 각 구역(필드·체크리스트·댓글)이 함께 쓰는 요청 도우미. */
export function useTaskActions(taskId: string, mutate: Mutate, reload: () => void): TaskActions {
  const toast = useToast();
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const inOrder = useCallback(<T,>(request: () => Promise<T>): Promise<T> => {
    const next = queue.current.catch(() => undefined).then(request);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  const report = useCallback((message: string) => { toast.show(message, "error"); }, [toast]);

  const change = useCallback<TaskActions["change"]>(
    (update, request, failMessage) => mutate(
      (current) => ({ ...current, tasks: current.tasks.map((task) => (task.id === taskId ? update(task) : task)) }),
      () => inOrder(request),
      failMessage,
    ),
    [inOrder, mutate, taskId],
  );

  const send = useCallback<TaskActions["send"]>(
    (request, failMessage) => requestOrReport(() => inOrder(request), failMessage, report, { onUnauthorized: redirectToLogin }),
    [inOrder, report],
  );

  return useMemo(() => ({ change, send, queued: inOrder, reload, report }), [change, send, inOrder, reload, report]);
}

/**
 * 보드(ProjectBoard)가 목록의 할 일 줄에 내려 주는 변경 도구 — 줄마다 props 로 내려 보내지 않으려고 context 로 둔다.
 * actor 는 지금 회원(완료한 사람으로 먼저 보인다), settle 은 방금 목록에서 완료한 할 일을 그 줄에서 손이 떠날 때까지 제자리에 둔다.
 */
export type BoardMutation = { mutate: Mutate; reload(): void; actor: UserRef; settle(taskId: string): void };
export const BoardMutationContext = createContext<BoardMutation | null>(null);

export function useBoardMutation(): BoardMutation {
  const board = useContext(BoardMutationContext);
  if (!board) throw new Error("useBoardMutation must be used inside BoardMutationContext");
  return board;
}

/** 목록의 할 일 줄(체크항목 등)에서 쓰는 useTaskActions. ProjectBoard 안에서만 쓴다. */
export function useBoardTaskActions(taskId: string): TaskActions {
  const board = useBoardMutation();
  return useTaskActions(taskId, board.mutate, board.reload);
}
