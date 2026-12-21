"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/ToastProvider";
import { apiFetch, errorMessage, failureMessage, requestOrReport } from "@/lib/client-api";
import { redirectToLogin } from "@/lib/login-redirect";
import { createLoadGate, nextReconnectDelay } from "@/lib/project-sync";
import type { ProjectPayload, UserRef } from "@/lib/types";

const POLL_MS = 30_000;

export type Mutate = (
  update: (current: ProjectPayload) => ProjectPayload,
  request: () => Promise<Response>,
  failMessage: string,
) => Promise<boolean>;

/**
 * 프로젝트 보드 데이터. GET 으로 불러오고, `/events` SSE 에서 "update" 가 오면 다시 불러온다.
 * SSE 가 열려 있지 않으면(실시간 꺼짐 501·끊김) 30초마다 불러온다. 끊긴 SSE 는 3초부터 30초까지 늘려 가며 다시 붙고,
 * 화면이 다시 보이면 바로 붙는다. 서버가 실시간을 끈 경우(payload.realtime=false, 곧 501)만 다시 붙지 않는다.
 * 같은 스트림의 "presence" 로 지금 이 보드를 열어 둔 사람(`viewers`, 나 포함)을 받는다 — 끊겨 있는 동안은 모르므로 비운다.
 *
 * 낙관적 반영(`mutate`)이나 끌기(`hold`) 중에 도착한 새 데이터는 화면을 덮지 않고 미뤘다가, 다 끝나면 한 번 더 불러온다 —
 * 응답 전에 옛 데이터가 끼어들어 카드가 튀지 않게. 늦게 도착한 옛 응답과, 변경이 성공하기 전에 시작한 응답도 반영하지 않는다
 * (project-sync 의 createLoadGate).
 */
export function useProjectData(projectId: string) {
  const toast = useToast();
  const [data, setData] = useState<ProjectPayload | null>(null);
  const [error, setError] = useState("");
  const [viewers, setViewers] = useState<UserRef[]>([]);
  const busy = useRef(0); // 진행 중인 낙관적 반영·끌기 수
  const stale = useRef(false); // 바쁜 동안 불러오기를 미뤘다
  const dataRef = useRef<ProjectPayload | null>(null);
  const gate = useRef(createLoadGate());

  const apply = useCallback((next: ProjectPayload | null) => {
    dataRef.current = next;
    setData(next);
  }, []);

  const load = useCallback(async (): Promise<void> => {
    // 받은 응답이 그 사이 성공한 변경보다 옛것이면(reload) 버리고 한 번 더 불러온다.
    for (;;) {
      if (busy.current > 0) {
        stale.current = true;
        return;
      }
      const ticket = gate.current.begin();
      try {
        const response = await apiFetch(`/api/projects/${projectId}`, { cache: "no-store" });
        if (response.status === 401) {
          // 세션이 끝났다(다른 기기에서 비밀번호 변경·비활성화·만료) — 옛 보드에 머물지 않고 로그인 화면으로, 돌아올 곳은 이 보드.
          redirectToLogin();
          return;
        }
        if (!response.ok) {
          // 이미 화면이 있으면 그대로 두고(일시적 실패), 처음부터 못 불러왔으면 오류 화면.
          const message = await errorMessage(response, "프로젝트를 불러오지 못했습니다.");
          if (!dataRef.current || response.status === 404) {
            apply(null);
            setError(message);
          }
          return;
        }
        const payload = (await response.json()) as ProjectPayload;
        if (busy.current > 0) {
          stale.current = true;
          return;
        }
        const verdict = gate.current.settle(ticket);
        if (verdict === "reload") continue;
        if (verdict === "apply") {
          apply(payload);
          setError("");
        }
        return;
      } catch (reason) {
        if (!dataRef.current) setError(failureMessage(reason, "프로젝트를 불러오지 못했습니다."));
        return;
      }
    }
  }, [apply, projectId]);

  const release = useCallback(() => {
    busy.current = Math.max(0, busy.current - 1);
    if (busy.current === 0 && stale.current) {
      stale.current = false;
      void load();
    }
  }, [load]);

  /** 끌기 동안 들어온 새 데이터를 미룬다. 돌려받은 함수로 풀어 준다. */
  const hold = useCallback(() => {
    busy.current += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      release();
    };
  }, [release]);

  /**
   * 화면을 먼저 바꾸고(update) 요청을 보낸다. 실패하면 이전 화면으로 되돌리고 한국어 토스트를 띄운 뒤 다시 불러온다.
   * 성공 여부를 돌려준다.
   */
  const mutate = useCallback<Mutate>(
    async (update, request, failMessage) => {
      const before = dataRef.current;
      if (!before) return false;
      busy.current += 1;
      apply(update(before));
      const response = await requestOrReport(request, failMessage, (message) => toast.show(message, "error"), { onUnauthorized: redirectToLogin });
      if (response) {
        gate.current.committed();
      } else {
        apply(before);
        stale.current = true;
      }
      release();
      return response !== null;
    },
    [apply, release, toast],
  );

  useEffect(() => {
    let source: EventSource | null = null;
    let connected = false;
    let opened = false;
    let stopped = false;
    let debounce = 0;
    let retryTimer = 0;
    let retryDelay: number | null = null;
    const refresh = () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => void load(), 120);
    };
    // 첫 렌더 뒤에 불러온다(effect 안에서 바로 setState 하지 않도록 한 박자 미룬다).
    const first = window.setTimeout(() => void load(), 0);
    // 서버가 실시간을 끈 경우(501)는 payload.realtime 이 false 다 — 그때만 다시 붙지 않는다.
    const realtimeOff = () => dataRef.current?.realtime === false;

    const connect = () => {
      window.clearTimeout(retryTimer);
      if (stopped || source || typeof EventSource === "undefined" || realtimeOff()) return;
      const current = new EventSource(`/api/projects/${projectId}/events`);
      source = current;
      current.onopen = () => {
        retryDelay = null;
        // 끊겼다 다시 붙었으면 그동안 놓친 변경을 가져온다(처음 붙을 때는 위의 첫 불러오기로 충분하다).
        if (opened) refresh();
        opened = true;
        connected = true;
      };
      current.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as { type?: string; users?: UserRef[] };
          if (message.type === "update") refresh();
          else if (message.type === "presence" && Array.isArray(message.users)) setViewers(message.users);
        } catch {
          // 알 수 없는 메시지는 무시한다.
        }
      };
      current.onerror = () => {
        connected = false;
        setViewers([]);
        // 브라우저가 스스로 다시 붙는 중(CONNECTING)이면 맡긴다. 닫혔으면(200 이 아닌 응답: 배포 중 502 등) 직접 다시 붙는다.
        if (current.readyState !== EventSource.CLOSED) return;
        current.close();
        if (source === current) source = null;
        if (stopped || realtimeOff()) return;
        retryDelay = nextReconnectDelay(retryDelay);
        retryTimer = window.setTimeout(connect, retryDelay);
      };
    };
    connect();

    const poll = window.setInterval(() => {
      if (!connected && document.visibilityState === "visible") void load();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      refresh();
      // 숨어 있는 동안 닫혔으면 기다리지 않고 바로 다시 붙는다.
      if (!source) {
        retryDelay = null;
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearTimeout(debounce);
      window.clearTimeout(retryTimer);
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      source?.close();
    };
  }, [load, projectId]);

  return { data, error, load, mutate, hold, viewers };
}
