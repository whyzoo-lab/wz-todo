"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { useDroppable } from "@dnd-kit/core";
import { CompletedTasks } from "@/components/CompletedTasks";
import { InlineTextEditor } from "@/components/InlineText";
import { StageTaskList, useAddStage, type TaskListProps } from "@/components/StageColumn";
import { tabDndId, type DragKind } from "@/components/useBoardDnd";
import type { StageView } from "@/lib/types";

type Props = {
  projectId: string;
  stages: StageView[];
  counts: Record<string, number>;
  index: number;
  onIndexChange(index: number): void;
  dragKind: DragKind;
  listFor(stage: StageView): TaskListProps;
  /** 그 카드 목록 바로 아래의 "할 일 추가"(QuickAdd). */
  addTask(stage: StageView): ReactNode;
  /** 탭 줄 끝의 "+ 카드" 로 카드를 만든 뒤(맨 끝에 생긴다). */
  onStageAdded(): void;
};

/**
 * 위쪽 카드(단계) 탭 하나. 할 일을 끌어 여기에 놓으면 그 카드로 옮긴다.
 * 다른 탭을 누르면 그 카드로 넘어가고, 지금 보고 있는 탭을 한 번 더 누르면 그 자리에서 이름을 고친다(Enter·바깥 = 저장, Esc = 취소).
 */
function StageTab({ stage, count, selected, dragKind, onSelect, onRename, tabRef }: {
  stage: StageView; count: number; selected: boolean; dragKind: DragKind; onSelect(): void; onRename(name: string): Promise<boolean>;
  tabRef(node: HTMLButtonElement | null): void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: tabDndId(stage.id), data: { type: "tab", stageId: stage.id }, disabled: dragKind !== "task" });
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const refocus = useRef(false);
  const name = pending ?? stage.name;

  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      buttonRef.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  async function done(next: string | null, byKey: boolean) {
    refocus.current = byKey;
    setEditing(false);
    if (next === null) return;
    setPending(next);
    await onRename(next);
    setPending(null);
  }

  if (editing) {
    return (
      <div ref={setNodeRef} className="stage-tab is-editing" style={{ "--stage-color": stage.color } as CSSProperties}>
        <span className="stage-dot" aria-hidden="true" />
        <InlineTextEditor value={name} onDone={(next, byKey) => void done(next, byKey)} ariaLabel="카드 이름" maxLength={40} />
      </div>
    );
  }
  return (
    <button
      ref={(node) => { setNodeRef(node); tabRef(node); buttonRef.current = node; }}
      type="button"
      role="tab"
      id={`stage-tab-${stage.id}`}
      aria-selected={selected}
      aria-controls={`stage-page-${stage.id}`}
      className={`stage-tab${isOver ? " is-over" : ""}${dragKind === "task" ? " is-target" : ""}`}
      style={{ "--stage-color": stage.color } as CSSProperties}
      onClick={() => (selected ? setEditing(true) : onSelect())}
    >
      <span className="stage-dot" aria-hidden="true" />
      <span className="stage-tab-name">{name}</span>
      <span className="stage-count">{count}</span>
      {selected && <span className="sr-only"> · 한 번 더 누르면 이름 고치기</span>}
    </button>
  );
}

/**
 * 폰: 위쪽 카드(단계) 탭(가로 스크롤, 현재 카드 강조) + 위치 점(●○○) + 본문은 `scroll-snap-type: x mandatory` 로 카드 하나씩 넘긴다.
 * 옆으로 밀거나 탭을 눌러 카드를 바꾼다. 가로 스크롤은 이 안에서만 일어난다(페이지는 가로로 밀리지 않는다).
 * 각 카드 목록 바로 아래에 데스크톱과 같은 "할 일 추가". 카드(단계) 추가는 할 일 추가와 헷갈리지 않게 목록이 아니라 탭 줄 맨 끝의
 * "+ 카드" 탭으로 한다(맨 끝에 새 카드를 만들고 그리로 넘어간다 — 사용자 요청 2026-10-29: 처음 쓰는 사람이 목록 아래 단추를 할 일 추가로 알았다).
 * 할 일 줄 위에서 시작한 가로 밀기도 넘어간다: 줄은 `touch-action: manipulation` 이고, 길게 누르기(300ms) 전에 8px 넘게 움직이면
 * @dnd-kit TouchSensor 가 끌기를 포기하고 기본 스크롤에 맡긴다(끌기 전에는 preventDefault 하지 않는다).
 */
export function StagePager({ projectId, stages, counts, index, onIndexChange, dragKind, listFor, addTask, onStageAdded }: Props) {
  const addStage = useAddStage(projectId);
  const bodyRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const indexRef = useRef(index);

  useEffect(() => { indexRef.current = index; }, [index]);

  // 현재 탭이 탭 줄 안에 보이도록 탭 줄만 옆으로 민다(페이지는 움직이지 않는다).
  useEffect(() => {
    const strip = tabsRef.current;
    const tab = stages[index] ? tabRefs.current.get(stages[index].id) : undefined;
    if (!strip || !tab) return;
    const left = tab.offsetLeft - strip.offsetLeft;
    if (left < strip.scrollLeft + 8) strip.scrollTo({ left: Math.max(0, left - 16), behavior: "smooth" });
    else if (left + tab.offsetWidth > strip.scrollLeft + strip.clientWidth - 8) {
      strip.scrollTo({ left: left + tab.offsetWidth - strip.clientWidth + 16, behavior: "smooth" });
    }
  }, [index, stages]);

  // 바깥에서 index 가 바뀌면(열린 할 일의 단계로 가기 등) 본문도 그 단계로.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || body.clientWidth === 0) return;
    if (Math.round(body.scrollLeft / body.clientWidth) !== index) body.scrollTo({ left: index * body.clientWidth });
  }, [index]);

  function select(next: number) {
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTo({ left: next * body.clientWidth, behavior: "smooth" });
  }

  function onScroll() {
    const body = bodyRef.current;
    if (!body || body.clientWidth === 0) return;
    const next = Math.min(stages.length - 1, Math.max(0, Math.round(body.scrollLeft / body.clientWidth)));
    if (next !== indexRef.current) {
      indexRef.current = next;
      onIndexChange(next);
    }
  }

  return (
    <div className="stage-pager">
      {/* 탭 줄(가로 스크롤) = 탭 목록 + 끝의 "+ 카드" 단추. 단추는 탭이 아니라 tablist 밖에 둔다(tablist 는 display: contents). */}
      <div ref={tabsRef} className="stage-tabs">
        <div className="stage-tablist" role="tablist" aria-label="카드">
          {stages.map((stage, position) => (
            <StageTab
              key={stage.id}
              stage={stage}
              count={counts[stage.id] ?? 0}
              selected={position === index}
              dragKind={dragKind}
              onSelect={() => select(position)}
              onRename={(name) => listFor(stage).onRenameStage(stage, name)}
              tabRef={(node) => { if (node) tabRefs.current.set(stage.id, node); else tabRefs.current.delete(stage.id); }}
            />
          ))}
        </div>
        <button type="button" className="stage-tab stage-tab-add" aria-label="카드 추가" onClick={async () => { if (await addStage("새 카드 추가")) onStageAdded(); }}>
          <Plus size={16} aria-hidden="true" /> 카드
        </button>
      </div>
      {stages.length > 1 && (
        <div className="stage-dots" aria-hidden="true">
          {stages.map((stage, position) => <span key={stage.id} className={position === index ? "is-current" : undefined} />)}
        </div>
      )}
      <div ref={bodyRef} className="stage-pages" onScroll={onScroll}>
        {stages.map((stage) => {
          const list = listFor(stage);
          return (
            <div key={stage.id} className="stage-page" role="tabpanel" id={`stage-page-${stage.id}`} aria-labelledby={`stage-tab-${stage.id}`}>
              <StageTaskList {...list} />
              {addTask(stage)}
              <CompletedTasks {...list} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
