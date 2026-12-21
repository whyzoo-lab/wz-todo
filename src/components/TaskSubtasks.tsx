"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type SyntheticEvent } from "react";
import { Check, Plus, X } from "lucide-react";
import { checklistOps, isTempItem } from "@/components/checklist-ops";
import { InlineText } from "@/components/InlineText";
import { useBoardMutation, useBoardTaskActions } from "@/components/useTaskActions";
import { completesTask, subtaskWindow } from "@/lib/board-view";
import { isImeComposing } from "@/lib/client-api";
import type { ChecklistItem, TaskView } from "@/lib/types";

// 줄 끌기(@dnd-kit)는 할 일 줄 전체에 걸려 있다. 체크·지우기·입력칸에서 누르거나 Enter·Space 를 눌러도 끌기가 시작되지 않게 막는다.
const stop = (event: SyntheticEvent) => event.stopPropagation();

function SubtaskRow({ item, onToggle, onRename, onRemove }: {
  item: ChecklistItem; onToggle(): void; onRename(text: string): Promise<boolean>; onRemove(): void;
}) {
  const pending = isTempItem(item);
  return (
    <li className={`subtask-row${item.done ? " is-done" : ""}`}>
      <button
        type="button"
        className="subtask-check"
        role="checkbox"
        aria-checked={item.done}
        aria-label={`‘${item.text}’ ${item.done ? "완료 취소" : "완료"}`}
        disabled={pending}
        onPointerDown={stop}
        onTouchStart={stop}
        onKeyDown={stop}
        onClick={(event) => { event.stopPropagation(); onToggle(); }}
      >
        <span className="subtask-check-box">{item.done && <Check size={12} strokeWidth={3.5} />}</span>
      </button>
      {pending
        ? <span className="subtask-text is-pending">{item.text}</span>
        : <InlineText className="subtask-text" value={item.text} onSave={onRename} ariaLabel="체크항목" maxLength={200} />}
      <button
        type="button"
        className="subtask-remove"
        aria-label={`‘${item.text}’ 지우기`}
        title="지우기"
        disabled={pending}
        // 이름을 고치던 입력칸에서 초점을 빼앗지 않는다 — 빼앗으면 줄의 :focus-within 이 풀려 이 단추가 숨으면서 누름이 빗나간다.
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={stop}
        onTouchStart={stop}
        onKeyDown={stop}
        onClick={(event) => { event.stopPropagation(); onRemove(); }}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </li>
  );
}

/** 체크항목 한 줄 입력칸. Enter 로 추가하고 비운 채 남아 이어서 쓴다. Esc·바깥을 누르면 닫힌다(쓰던 글은 남는다). */
function SubtaskAdder({ text, onText, onSubmit, onClose }: {
  text: string; onText(text: string): void; onSubmit(text: string): void; onClose(): void;
}) {
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    // 누를 때(pointerdown)가 아니라 click 으로 닫는다 — 닫히며 줄 높이가 줄어도 이미 정해진 click 대상은 그대로다
    // (누르자마자 줄어들면 손을 뗄 때 다른 줄 위라 그 click 이 빗나간다). 밀어서 스크롤하는 것은 click 이 아니라 닫지 않는다.
    // capture 로 듣는다: 이 입력칸을 연 click 이 document 까지 올라와 바로 닫는 일이 없게.
    const onClick = (event: MouseEvent) => {
      if (formRef.current && !formRef.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [onClose]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = text.trim();
    if (value) onSubmit(value);
  }

  return (
    <form ref={formRef} className="subtask-add" onSubmit={submit}>
      <input
        value={text}
        onChange={(event) => onText(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          // 한글 조합 중의 Enter 는 글자를 끝낼 뿐이다 — 그때 제출하면 마지막 글자가 빠지거나 두 번 추가된다.
          if (event.key === "Enter" && isImeComposing(event)) event.preventDefault();
          if (event.key === "Escape" && !isImeComposing(event)) {
            event.preventDefault();
            // 키보드로 닫으면 초점을 이 할 일의 "+ 체크항목"(없으면 줄의 추가 단추)으로 돌려준다.
            const card = event.currentTarget.closest(".task-card");
            onClose();
            window.requestAnimationFrame(() => card?.querySelector<HTMLElement>(".subtask-action, .task-add-sub")?.focus({ preventScroll: true }));
          }
        }}
        onPointerDown={stop}
        onTouchStart={stop}
        onClick={stop}
        placeholder="체크항목 입력 후 Enter"
        aria-label="새 체크항목"
        maxLength={200}
        enterKeyHint="enter"
        autoComplete="off"
        autoFocus
      />
    </form>
  );
}

type Props = {
  task: TaskView;
  /** 추가 입력칸이 열려 있는지. 체크항목이 없는 할 일은 줄 오른쪽 단추(TaskCard)로 여니 상태를 TaskCard 가 쥔다. */
  adding: boolean;
  onAddingChange(open: boolean): void;
};

/**
 * 미완료 할 일 줄 아래의 체크항목(사용자가 말하는 "차별점"): 작은 체크 + 그 자리 편집 글자 + 지우기(마우스를 올리거나 초점이 있을 때).
 * 5개까지 보이고 나머지는 "n개 더". 맨 끝 "+ 체크항목" 으로 이어서 추가한다. 요청·이력·알림은 시트의 체크리스트와 같다(checklistOps).
 */
export function TaskSubtasks({ task, adding, onAddingChange }: Props) {
  const board = useBoardMutation();
  const ops = checklistOps(task, useBoardTaskActions(task.id), board.actor);
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState("");
  const items = task.checklist;
  // 추가하는 동안은 방금 넣은 항목이 "n개 더" 뒤로 숨지 않게 다 보인다.
  const { shown, hidden, collapsible } = subtaskWindow(items, expanded || adding);
  // 바깥 click 듣기를 다시 걸지 않게 같은 함수를 쓴다(onAddingChange 는 TaskCard 의 setState 라 바뀌지 않는다).
  const onClose = useCallback(() => onAddingChange(false), [onAddingChange]);

  if (items.length === 0 && !adding) return null;

  async function add(value: string) {
    setText("");
    if (!(await ops.add(value))) setText((current) => current || value);
  }

  return (
    <div className="task-subtasks">
      {shown.length > 0 && (
        <ul className="subtask-list" aria-label={`‘${task.title}’ 체크항목`}>
          {shown.map((item) => (
            <SubtaskRow
              key={item.id}
              item={item}
              onToggle={() => {
                // 마지막 항목을 체크해 할 일이 완료돼도 줄은 손이 떠날 때까지 제자리에 둔다(바로 풀 수 있게).
                if (completesTask(task, item.id)) board.settle(task.id);
                void ops.toggle(item);
              }}
              onRename={(next) => ops.rename(item, next)}
              onRemove={() => void ops.remove(item)}
            />
          ))}
        </ul>
      )}
      {adding ? (
        <SubtaskAdder text={text} onText={setText} onSubmit={(value) => void add(value)} onClose={onClose} />
      ) : (
        <div className="subtask-actions">
          <button type="button" className="subtask-action" aria-label={`‘${task.title}’에 체크항목 추가${text ? " (쓰던 글 있음)" : ""}`} onKeyDown={stop} onClick={() => onAddingChange(true)}>
            <Plus size={14} aria-hidden="true" /> 체크항목{text && <span className="quick-add-draft-mark"> · 쓰던 글</span>}
          </button>
          {(hidden > 0 || collapsible) && (
            <button type="button" className="subtask-action" aria-expanded={hidden === 0} onKeyDown={stop} onClick={() => setExpanded(hidden > 0)}>
              {hidden > 0 ? `${hidden}개 더` : "접기"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
