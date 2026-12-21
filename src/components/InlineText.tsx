"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type SyntheticEvent } from "react";
import { isImeComposing } from "@/lib/client-api";
import { inlineCommitValue, inlineKeyAction } from "@/lib/inline-edit";

// 끌기(@dnd-kit)는 할 일 줄 전체에 걸려 있다. 입력칸 안에서 누르거나 글자를 고르는 손짓이 끌기로 바뀌지 않게 막는다.
const stop = (event: SyntheticEvent) => event.stopPropagation();

type EditorProps = {
  value: string;
  /** 끝났을 때: 저장할 새 값, 또는 null(취소·빈 값·바뀐 것 없음). byKey = Enter·Esc 로 끝냈다(바깥을 누른 것이 아니다). */
  onDone(next: string | null, byKey: boolean): void;
  ariaLabel: string;
  className?: string;
  maxLength?: number;
  style?: CSSProperties;
};

/**
 * 그 자리 편집 입력칸. 열리면 글자를 모두 고른 채 초점을 받는다.
 * Enter·바깥 클릭(blur)은 저장, Esc 는 취소, 한글 조합 중의 Enter 는 무시. 앞뒤 공백을 걷고 비면 원래 값으로 둔다.
 */
export function InlineTextEditor({ value, onDone, ariaLabel, className, maxLength, style }: EditorProps) {
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);
  const finished = useRef(false);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);

  function finish(save: boolean, byKey: boolean) {
    // Enter 로 끝낸 뒤 입력칸이 사라지며 blur 가 한 번 더 온다 — 한 번만 처리한다.
    if (finished.current) return;
    finished.current = true;
    onDone(save ? inlineCommitValue(value, draft) : null, byKey);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    event.stopPropagation();
    const action = inlineKeyAction(event.key, isImeComposing(event));
    if (!action) return;
    event.preventDefault();
    finish(action === "save", true);
  }

  return (
    <input
      ref={inputRef}
      className={`inline-text-input${className ? ` ${className}` : ""}`}
      style={style}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(true, false)}
      onPointerDown={stop}
      onTouchStart={stop}
      onClick={stop}
      aria-label={ariaLabel}
      maxLength={maxLength}
      enterKeyHint="done"
      autoComplete="off"
    />
  );
}

type Props = {
  value: string;
  /** 새 값을 저장한다. 성공 여부를 돌려준다(실패 문구는 onSave 쪽이 토스트로 알린다). */
  onSave(next: string): Promise<boolean>;
  /** 입력칸 이름(예: "할 일 제목"). 보기 상태 단추는 "○○ 고치기: 값" 으로 읽힌다. */
  ariaLabel: string;
  className?: string;
  maxLength?: number;
  /** 보기 단추의 `data-shortcut`(보드 단축키가 찾는 자리, 예: 할 일 제목 = "title"). */
  shortcut?: string;
};

/**
 * 누르면(또는 Enter·Space) 같은 자리에서 입력칸이 되는 글자. 저장하는 동안 새 값을 먼저 보여 주고,
 * onSave 가 실패하면 원래 값(value)으로 돌아간다.
 * 입력칸은 보기 단추와 같은 높이·같은 줄 배치로 연다 — 보기·편집 사이에 줄 높이가 바뀌면, 다른 줄을 눌러 저장하는 순간
 * 아래 줄들이 움직여 그 click 이 빗나간다. 보기에서 옆 요소(칩)가 다음 줄로 내려가 있었으면 입력칸도 한 줄을 다 쓰고,
 * 같은 줄이었으면 남은 폭만 쓴다(CSS 의 flex: 1 1 0).
 */
export function InlineText({ value, onSave, ariaLabel, className, maxLength, shortcut }: Props) {
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [layout, setLayout] = useState<CSSProperties | undefined>(undefined);
  const viewRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const shown = pending ?? value;

  // 키보드로 고친 뒤에는 초점을 보기 단추로 돌려준다(바깥을 눌러 끝냈으면 그 자리에 둔다).
  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      viewRef.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  async function done(next: string | null, byKey: boolean) {
    refocus.current = byKey;
    setEditing(false);
    if (next === null) return;
    setPending(next);
    await onSave(next);
    setPending(null);
  }

  function start() {
    const view = viewRef.current;
    if (view) {
      const next = view.nextElementSibling as HTMLElement | null;
      const wrapped = next !== null && next.offsetTop >= view.offsetTop + view.offsetHeight - 1;
      setLayout(wrapped ? { height: view.offsetHeight, flexBasis: "100%" } : { height: view.offsetHeight });
    }
    setEditing(true);
  }

  if (editing) {
    return (
      <InlineTextEditor
        value={shown}
        onDone={(next, byKey) => void done(next, byKey)}
        ariaLabel={ariaLabel}
        className={className}
        maxLength={maxLength}
        style={layout}
      />
    );
  }
  return (
    <button
      ref={viewRef}
      type="button"
      className={`inline-text${className ? ` ${className}` : ""}`}
      aria-label={`${ariaLabel} 고치기: ${shown}`}
      data-shortcut={shortcut}
      // 줄 끌기의 키보드 시작(스페이스·엔터)과 겹치지 않게 한다 — 이 단추에서는 편집을 연다.
      onKeyDown={stop}
      onClick={start}
    >
      {shown}
    </button>
  );
}
