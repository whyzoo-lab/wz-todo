"use client";

import { useRef, useState, type CSSProperties, type FormEvent } from "react";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Check, GripVertical, ListChecks, Plus, Trash2 } from "lucide-react";
import { checklistOps, isTempItem } from "@/components/checklist-ops";
import { useCommitOnUnmount } from "@/components/useCommitOnUnmount";
import type { TaskActions } from "@/components/useTaskActions";
import { isImeComposing } from "@/lib/client-api";
import type { ChecklistItem, TaskView, UserRef } from "@/lib/types";

function ChecklistRow({ item, onToggle, onRename, onRemove }: {
  item: ChecklistItem; onToggle(): void; onRename(text: string): Promise<boolean>; onRemove(): void;
}) {
  const pending = isTempItem(item);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, disabled: pending });
  const [draft, setDraft] = useState(item.text);
  const [seen, setSeen] = useState(item.text);
  const [editing, setEditing] = useState(false); // 렌더에서 쓰는 값
  const editingRef = useRef(false); // 닫힐 때(언마운트) 쓰는 값
  const latest = useRef(item.text);
  if (item.text !== seen) {
    setSeen(item.text);
    if (!editing) setDraft(item.text);
  }
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition };

  async function commit(value: string) {
    editingRef.current = false;
    setEditing(false);
    const text = value.trim();
    if (!text || text === item.text) {
      setDraft(item.text);
      return;
    }
    if (!(await onRename(text))) setDraft(item.text);
  }

  // 이름을 고치던 중에 시트가 닫히면(blur 가 오지 않는다) 그대로 저장한다.
  useCommitOnUnmount(() => { if (editingRef.current) void commit(latest.current); });

  return (
    <li ref={setNodeRef} style={style} className={`checklist-row${item.done ? " is-done" : ""}${isDragging ? " is-dragging" : ""}`}>
      <button type="button" ref={setActivatorNodeRef} className="checklist-grip" aria-label={`‘${item.text}’ 순서 바꾸기`} disabled={pending} {...attributes} {...listeners}>
        <GripVertical size={17} aria-hidden="true" />
      </button>
      <button type="button" className="checklist-check" role="checkbox" aria-checked={item.done} aria-label={`‘${item.text}’ ${item.done ? "완료 취소" : "완료"}`} disabled={pending} onClick={onToggle}>
        <span className="task-check-box">{item.done && <Check size={14} strokeWidth={3} />}</span>
      </button>
      <input
        value={draft}
        aria-label="체크리스트 항목"
        maxLength={200}
        disabled={pending}
        enterKeyHint="done"
        onFocus={() => { editingRef.current = true; setEditing(true); }}
        onChange={(event) => { setDraft(event.target.value); latest.current = event.target.value; }}
        onBlur={(event) => void commit(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isImeComposing(event)) return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
      />
      <button type="button" className="icon-button" aria-label={`‘${item.text}’ 지우기`} disabled={pending} onClick={onRemove}><Trash2 size={17} /></button>
    </li>
  );
}

/** 체크리스트: 추가·체크·이름 고치기·지우기·손잡이로 끌어 순서 바꾸기. 모두 바로 저장한다. */
export function TaskChecklist({ task, actions, actor }: { task: TaskView; actions: TaskActions; actor: UserRef }) {
  const [text, setText] = useState("");
  const sensors = useSensors(
    // 손잡이에서만 끌기가 시작된다(손잡이는 touch-action: none) — 터치도 4px 움직이면 바로 끈다.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const items = task.checklist;
  const doneCount = items.filter((item) => item.done).length;

  const ops = checklistOps(task, actions, actor);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    setText("");
    // 실패하면 쓰던 글을 돌려준다.
    if (!(await ops.add(value))) setText((current) => current || value);
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = items.findIndex((item) => item.id === active.id);
    const to = items.findIndex((item) => item.id === over.id);
    if (from < 0 || to < 0) return;
    void ops.move(String(active.id), from, to);
  }

  return (
    <section className="sheet-section" aria-labelledby={`checklist-${task.id}`}>
      <h3 id={`checklist-${task.id}`}>
        <ListChecks size={16} aria-hidden="true" /> 체크리스트
        {items.length > 0 && <span className="panel-count">{doneCount}/{items.length}</span>}
      </h3>
      {items.length > 0 && (
        <DndContext id={`checklist-dnd-${task.id}`} sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={items.map((item) => item.id)} strategy={verticalListSortingStrategy}>
            <ul className="checklist">
              {items.map((item) => (
                <ChecklistRow
                  key={item.id}
                  item={item}
                  onToggle={() => void ops.toggle(item)}
                  onRename={(next) => ops.rename(item, next)}
                  onRemove={() => void ops.remove(item)}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}
      <form className="panel-inline-form" onSubmit={(event) => void add(event)}>
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && isImeComposing(event)) event.preventDefault(); }}
          placeholder="항목 추가"
          aria-label="새 체크리스트 항목"
          maxLength={200}
          enterKeyHint="done"
        />
        <button className="primary-button compact" disabled={!text.trim()}><Plus size={16} aria-hidden="true" /> 추가</button>
      </form>
    </section>
  );
}
