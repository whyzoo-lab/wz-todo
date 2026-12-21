"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useDialog } from "@/components/DialogProvider";
import { DISCARD_CONFIRM } from "@/components/useTaskDraft";
import { linkedTaskStep } from "@/lib/task-route";

/** 지금 주소에서 `?task=` 만 바꾼 주소. */
function urlWithTask(taskId: string | null): string {
  const url = new URL(window.location.href);
  if (taskId) url.searchParams.set("task", taskId);
  else url.searchParams.delete("task");
  return `${url.pathname}${url.search}${url.hash}`;
}

const taskInUrl = () => new URL(window.location.href).searchParams.get("task");
const dialogOpen = () => document.querySelector('[role="alertdialog"]') !== null;

export type DraftStatus = { dirty: boolean; saving: boolean };

/**
 * 보드에서 열린 할 일(시트)과 주소의 `?task=` 를 맞춘다.
 *
 * - 보드에서 `>` 로 연 시트만 기록을 하나 쌓는다("sheet": 아래 항목은 보드 주소). 뒤로 가기(폰 뒤로 단추 포함)는 그 시트를 닫고, 시트 안에서 닫으면 쌓은 기록을 걷어 낸다.
 * - 주소에 `?task=` 를 달고 들어온 시트(첫 접속, "내 할 일"·알림 링크)는 그 항목이 곧 시트 항목이다 — 기록을 바꾸지 않는다.
 *   닫으면 주소만 보드로 바꾸고, 뒤로 가기는 바로 이전 페이지로 간다.
 *   다만 그런 시트에 저장하지 않은 변경이 생기면 같은 주소를 하나 쌓아 둔다("trap") — 뒤로 가기가 그것을 걷으면 먼저 묻고, 버리면 이전 페이지로 간다.
 * - 저장하지 않은 변경이 있으면 뒤로·앞으로 가기, 다른 할 일 열기, 같은 화면의 `?task=` 이동 전에 "저장하지 않은 변경을 버릴까요?" 묻는다.
 *   이미 확인 창이 떠 있거나 저장 중이면 묻지 않고 시트 주소를 다시 쌓아 그대로 머문다.
 * - 같은 화면의 `?task=` 이동(알림 링크 — router.push 라 popstate 가 없다)도 같다: 고치던 시트가 있으면 주소를 지금 시트로 되돌려 두고 묻는다
 *   (버리면 그 할 일을 열고 주소를 맞춘다). 저장 중이면 저장이 끝난 뒤 다시 보고, 확인 창이 이미 떠 있으면 그 링크는 버린다.
 *   주소와 열린 시트가 어긋난 채로 남지 않는다.
 */
export function useTaskRoute(initialTaskId: string | undefined, onInitialChange: () => void) {
  const dialog = useDialog();
  const router = useRouter();
  const onInitialChangeRef = useRef(onInitialChange);
  useEffect(() => { onInitialChangeRef.current = onInitialChange; });
  const [openTaskId, setOpenTaskId] = useState<string | null>(initialTaskId ?? null);
  const [shownInitial, setShownInitial] = useState(initialTaskId);
  const [status, setStatus] = useState<DraftStatus>({ dirty: false, saving: false });
  const statusRef = useRef(status);
  const openRef = useRef(openTaskId); // 이벤트 처리기가 보는 열린 할 일(상태보다 먼저 바뀐다)
  // 지금 기록 항목을 이 훅이 쌓았다. "link": 고치던 중 들어온 링크(router.push)의 항목을 지금 시트 주소로 되돌린 것 —
  // 그 아래 항목(그때의 종류는 beforeLink)과 같은 주소의 군더더기다.
  const pushed = useRef<"sheet" | "trap" | "link" | null>(null);
  const beforeLink = useRef<"sheet" | "trap" | null>(null);
  const ignorePop = useRef(false); // 시트 안에서 닫으며 부른 history.back() 의 popstate
  const seenInitial = useRef(initialTaskId);
  const boardPath = useRef<string | null>(null); // 이 보드의 경로 — 뒤로 가기가 다른 화면으로 가면 손대지 않는다
  const asking = useRef(false); // 이 훅이 띄운 확인 창이 열려 있다
  // 고치던 시트가 있는 동안 같은 화면에서 ?task= 로 들어온 할 일(아래 effect 가 묻거나 기다린다). seq 는 같은 링크를 다시 눌러도 새로 보게.
  const [linked, setLinked] = useState<{ target: string | null; seq: number } | null>(null);

  /** "버릴까요?" 확인. 보드가 사라지면(다른 화면으로 이동) 열어 둔 확인 창을 닫는다(아래 effect). */
  const confirmDiscard = useCallback(async () => {
    asking.current = true;
    try {
      return await dialog.confirm(DISCARD_CONFIRM);
    } finally {
      asking.current = false;
    }
  }, [dialog]);
  useEffect(() => {
    boardPath.current = window.location.pathname;
    return () => { if (asking.current) dialog.dismiss(); };
  }, [dialog]);
  const onBoard = () => window.location.pathname === boardPath.current;

  // 알림 등으로 같은 화면에서 ?task= 만 바뀌어 들어오면 그 할 일을 연다. 고치던 시트가 있으면 아래 effect 가 묻는다(저장 중이면 기다린다).
  if (initialTaskId !== shownInitial) {
    setShownInitial(initialTaskId);
    if (!status.dirty && !status.saving) {
      setOpenTaskId(initialTaskId ?? null);
      onInitialChange();
    } else if ((initialTaskId ?? null) !== openTaskId) {
      // (지금 시트로 되돌린 주소가 다시 들어온 것이면 새 링크가 아니다.)
      setLinked((previous) => ({ target: initialTaskId ?? null, seq: (previous?.seq ?? 0) + 1 }));
    }
  }

  const open = useCallback((taskId: string | null) => {
    openRef.current = taskId;
    setOpenTaskId(taskId);
  }, []);

  useEffect(() => {
    openRef.current = openTaskId;
    // 라우터가 ?task= 가 달린 새 항목으로 옮겨 왔다 — 그 항목은 이 훅이 쌓은 것이 아니다.
    if (seenInitial.current !== initialTaskId) {
      seenInitial.current = initialTaskId;
      // 링크 처리(아래)가 router.replace 로 주소를 지금 시트로 맞춘 것이 돌아왔다 — 그 항목은 여전히 링크 군더더기다.
      if (pushed.current === "link" && (initialTaskId ?? null) === openRef.current) return;
      if (pushed.current !== "link") beforeLink.current = pushed.current;
      pushed.current = null;
    }
  }, [initialTaskId, openTaskId]);

  // 고치던 중에 들어온 링크: 주소를 지금 시트로 되돌려 두고(어긋나지 않게) 묻는다. 저장 중이면 status.saving 이 바뀔 때 다시 본다.
  // (위 effect 가 이 링크의 기록 항목을 "쌓지 않은 것"으로 돌려놓은 뒤에 돈다.)
  const handledLink = useRef(0);
  useEffect(() => {
    if (!linked || handledLink.current === linked.seq) return;
    const current = openRef.current;
    const step = linkedTaskStep({
      target: linked.target, current, dirty: statusRef.current.dirty, saving: status.saving, asking: asking.current || dialogOpen(),
    });
    // 주소는 라우터로 바꾼다(history.replaceState 가 아니라) — 그래야 페이지가 받는 ?task= 도 따라와,
    // 같은 링크를 다시 눌러도 "새로 들어온 링크"로 보인다.
    const restore = () => {
      if (taskInUrl() === current) return;
      // 링크가 쌓은 기록 항목을 지금 시트 주소로 바꾼다 — 닫거나 뒤로 가면 그 군더더기 항목을 먼저 지난다.
      pushed.current = "link";
      router.replace(urlWithTask(current), { scroll: false });
    };
    if (step === "wait") { restore(); return; }
    handledLink.current = linked.seq;
    if (step === "none") return;
    if (step === "ignore") { restore(); return; }
    const follow = () => {
      if (pushed.current !== "link") pushed.current = null;
      open(linked.target);
      if (taskInUrl() !== linked.target) router.replace(urlWithTask(linked.target), { scroll: false });
      onInitialChangeRef.current();
    };
    if (step === "open") { follow(); return; }
    restore();
    void confirmDiscard().then((ok) => {
      // 묻는 동안 다른 링크가 왔거나 보드를 떠났으면 이 답은 버린다.
      if (ok && onBoard() && handledLink.current === linked.seq && openRef.current === current) follow();
    });
  }, [linked, status.saving, confirmDiscard, open, router]);

  // 주소로 들어온 시트에 저장하지 않은 변경이 생기면 덫을 하나 쌓는다(뒤로 가기가 페이지를 떠나기 전에 물을 수 있게).
  useEffect(() => {
    if (!status.dirty || !openTaskId || pushed.current) return;
    window.history.pushState(null, "", urlWithTask(openTaskId));
    pushed.current = "trap";
  }, [status.dirty, openTaskId]);

  useEffect(() => {
    /** 시트 주소를 다시 쌓고 머문다(확인 창이 떠 있는 동안 뒤로 가기를 또 눌러 이미 다시 쌓았으면 한 번만). */
    const stay = (taskId: string, kind: "sheet" | "trap") => {
      if (!pushed.current) window.history.pushState(null, "", urlWithTask(taskId));
      pushed.current = kind;
    };
    /** 확인 창에서 버리기: target 을 연다(없으면 닫힘). 그 사이 다시 쌓은 시트 항목이 있으면 그 주소를 target 으로 고친다. */
    const discard = (target: string | null) => {
      const extra = pushed.current !== null;
      pushed.current = null;
      open(target);
      if (extra) window.history.replaceState(null, "", urlWithTask(target));
    };
    /**
     * 주소로 들어온 시트에서 이 페이지를 떠난다(덫 아래의 시트 항목을 지나 이전 페이지로).
     * 먼저 시트를 닫아(초안 버림 → beforeunload 해제) 다른 사이트로 갈 때 브라우저가 한 번 더 묻지 않게 하고, 이전 항목이 없어도 보드에 깨끗이 남게 주소를 고친다.
     */
    const leave = () => {
      const steps = pushed.current ? 2 : 1; // 확인 창 동안 다시 쌓은 항목이 있으면 그것까지 지난다
      pushed.current = null;
      open(null);
      window.history.replaceState(null, "", urlWithTask(null));
      window.setTimeout(() => window.history.go(-steps), 50);
    };
    const onPopState = () => {
      // 다른 화면으로 가는 뒤로·앞으로 가기다 — 이 보드는 곧 사라진다.
      if (!onBoard()) return;
      if (ignorePop.current) {
        ignorePop.current = false;
        // 시트 안에서 닫아 쌓은 기록을 걷었다 — 도착한 항목의 주소에서 ?task= 를 뺀다.
        window.history.replaceState(null, "", urlWithTask(null));
        return;
      }
      let was = pushed.current;
      pushed.current = null;
      const current = openRef.current;
      const { dirty, saving } = statusRef.current;

      if (was === "link") {
        // 링크 군더더기 항목에서 아래 항목으로 왔다. 같은 시트면 그 항목의 원래 종류로 되돌리고 머문다(한 번 더 뒤로 가면 평소처럼 묻는다).
        was = beforeLink.current;
        beforeLink.current = null;
        if (taskInUrl() === current) {
          pushed.current = was;
          return;
        }
        was = null;
      }

      if (was === "trap") {
        if (!current) return;
        if (saving || dialogOpen()) return stay(current, "trap");
        if (!dirty) return leave();
        void confirmDiscard().then((ok) => {
          if (onBoard()) {
            if (ok) leave(); else stay(current, "trap");
          }
        });
        return;
      }

      const target = taskInUrl();
      if (target === current) return;
      if (current && (saving || dialogOpen())) return stay(current, "sheet");
      if (current && dirty) {
        void confirmDiscard().then((ok) => {
          if (onBoard()) {
            if (ok) discard(target); else stay(current, "sheet");
          }
        });
        return;
      }
      open(target);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [confirmDiscard, open]);

  /** 목록의 `>`: 그 할 일을 연다(다른 할 일을 고치던 중이면 먼저 묻고, 저장 중이면 기다리게 한다). */
  const openTask = useCallback(async (taskId: string) => {
    const current = openRef.current;
    if (current === taskId) return;
    if (current) {
      if (statusRef.current.saving) return;
      if (statusRef.current.dirty && !(await confirmDiscard())) return;
      open(taskId);
      window.history.replaceState(null, "", urlWithTask(taskId));
      return;
    }
    open(taskId);
    window.history.pushState(null, "", urlWithTask(taskId));
    pushed.current = "sheet";
  }, [confirmDiscard, open]);

  /** 시트 안에서 닫기(시트가 이미 물어봤다). 닫은 할 일 id 를 돌려준다. */
  const closeTask = useCallback(() => {
    const closedId = openRef.current;
    open(null);
    if (pushed.current) {
      // 링크 군더더기 항목이 있으면 그 아래 이 훅이 쌓은 항목까지 걷는다.
      const steps = pushed.current === "link" && beforeLink.current ? 2 : 1;
      pushed.current = null;
      beforeLink.current = null;
      ignorePop.current = true;
      window.history.go(-steps); // 쌓은 기록을 걷어 낸다
    } else {
      window.history.replaceState(null, "", urlWithTask(null));
    }
    return closedId;
  }, [open]);

  const setDraftStatus = useCallback((next: DraftStatus) => {
    statusRef.current = next;
    setStatus((current) => (current.dirty === next.dirty && current.saving === next.saving ? current : next));
  }, []);

  return { openTaskId, shownInitial, openTask, closeTask, setDraftStatus };
}
