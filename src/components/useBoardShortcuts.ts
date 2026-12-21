"use client";

import { useEffect, useRef } from "react";
import { isTypingTarget, shortcutDecision, shortcutKey } from "@/lib/board-shortcuts";

export type BoardShortcutHandlers = {
  /** 그 카드(단계)의 빠른 추가를 연다. null = 마우스가 카드 위에 없다(첫 카드). */
  quickAdd(stageId: string | null): void;
  search(): void;
  help(): void;
  /** Esc — 시트·대화 상자는 스스로 닫히므로 여기서는 보드 쪽 패널(대화·필터)을 닫는다. */
  close(): void;
  editTitle(taskId: string): void;
  toggleDone(taskId: string): void;
  toggleMe(taskId: string): void;
  toggleToday(taskId: string): void;
  openDue(taskId: string): void;
  open(taskId: string): void;
};

const typingNow = () => {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  return isTypingTarget({ tag: active.tagName, type: active.getAttribute("type"), editable: active.isContentEditable });
};

/**
 * 데스크톱 보드 단축키(판정은 `board-shortcuts`). "마우스가 올라간 할 일·카드"는 마지막 마우스 위치 아래의 요소로 그때그때 찾는다 —
 * 할 일이 완료로 빠지거나 스크롤해 다른 줄이 밑으로 와도 지금 보이는 줄에 먹는다. 보드(root) 밖으로 나가면 잊는다.
 * Tab 으로 초점을 옮기면(키보드로 다니는 중) 마우스 위치를 잊어, Space·Enter 가 초점 있는 단추·끌기 손잡이에 그대로 간다.
 * 처리한 키는 capture 단계에서 막는다(줄의 키보드 끌기(Space)·단추 누르기와 겹치지 않게). Esc 만은 다른 처리기에도 보낸다.
 * 단축키는 처음 누를 때만 실행하고, 누르고 있어 반복되는 keydown 과 그 키의 keyup 은 삼킨다(shortcutDecision).
 */
export function useBoardShortcuts(root: HTMLElement | null, options: { enabled: boolean; dragging: boolean; handlers: BoardShortcutHandlers }) {
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });
  const { enabled } = options;

  useEffect(() => {
    if (!enabled || !root) return;
    let pointer: { x: number; y: number } | null = null;

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "mouse") pointer = { x: event.clientX, y: event.clientY };
    };
    const onPointerLeave = () => { pointer = null; };

    /** 지금 마우스 아래의 할 일 줄과 카드(단계). */
    const underPointer = () => {
      if (!pointer) return { task: null, stage: null };
      const element = document.elementFromPoint(pointer.x, pointer.y);
      if (!element || !root.contains(element)) return { task: null, stage: null };
      return {
        task: element.closest<HTMLElement>("[data-task-id]"),
        stage: element.closest<HTMLElement>("[data-stage-id]"),
      };
    };

    // 단축키로 누른 뒤 아직 떼지 않은 키(code, 없으면 key). 반복 keydown 과 짝 keyup 을 삼키는 데 쓴다.
    let held: string | null = null;
    const keyId = (event: KeyboardEvent) => event.code || event.key;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") { pointer = null; return; }
      const { dragging, handlers } = latest.current;
      // 단축키가 될 수 없는 키(입력 중·조합키·IME·단축키 아닌 키)는 마우스 아래 요소를 찾기(레이아웃 읽기) 전에 돌려보낸다.
      // 단, 단축키로 누른 키의 자동 반복은 아래 shortcutDecision 이 삼켜야 하므로 통과시킨다.
      const heldRepeat = event.repeat && held === keyId(event);
      const typing = typingNow();
      if (!heldRepeat && (typing || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.keyCode === 229 || !shortcutKey(event))) return;
      const { task, stage } = underPointer();
      const decision = shortcutDecision(
        {
          key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey,
          composing: event.isComposing || event.keyCode === 229, repeat: event.repeat,
        },
        {
          enabled: true,
          typing,
          overlayOpen: document.querySelector('[aria-modal="true"]') !== null,
          dragging,
          hoveredTask: task !== null,
          held: held === keyId(event),
        },
      );
      if (!decision) return;
      // 새로 열린 입력칸에 그 글자("n", "/", "e")가 들어가지 않게, Space 가 화면을 내리지 않게. 자동 반복도 같다.
      event.preventDefault();
      if (decision.kind === "swallow") {
        event.stopPropagation();
        return;
      }
      const { action } = decision;
      held = keyId(event);
      if (action !== "close") event.stopPropagation();
      const taskId = task?.dataset.taskId ?? "";
      switch (action) {
        case "quick-add": handlers.quickAdd(stage?.dataset.stageId ?? null); break;
        case "search": handlers.search(); break;
        case "help": handlers.help(); break;
        case "close": handlers.close(); break;
        case "edit-title": handlers.editTitle(taskId); break;
        case "toggle-done": handlers.toggleDone(taskId); break;
        case "toggle-me": handlers.toggleMe(taskId); break;
        case "toggle-today": handlers.toggleToday(taskId); break;
        case "open-due": handlers.openDue(taskId); break;
        case "open": handlers.open(taskId); break;
      }
    };

    // 단축키를 실행한 키의 keyup 도 막는다 — Firefox 는 초점 있는 단추·체크 상자를 Space 의 keyup 에서 누른다.
    const onKeyUp = (event: KeyboardEvent) => {
      if (held === null || keyId(event) !== held) return;
      held = null;
      event.preventDefault();
      event.stopPropagation();
    };
    // 키를 누른 채 창을 떠나면 keyup 이 오지 않는다.
    const onBlur = () => { held = null; };

    root.addEventListener("pointermove", onPointerMove);
    root.addEventListener("pointerleave", onPointerLeave);
    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("keyup", onKeyUp, { capture: true });
    window.addEventListener("blur", onBlur);
    return () => {
      root.removeEventListener("pointermove", onPointerMove);
      root.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("keyup", onKeyUp, { capture: true });
      window.removeEventListener("blur", onBlur);
    };
  }, [enabled, root]);
}
