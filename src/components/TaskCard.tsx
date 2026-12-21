"use client";

import { useCallback, useRef, useState, type CSSProperties, type SyntheticEvent } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Check, ChevronRight, FileText, ListChecks, ListPlus, MessageSquare, Paperclip, Sun } from "lucide-react";
import { AvatarStack } from "@/components/AvatarStack";
import { ImageLightbox } from "@/components/ImageLightbox";
import { InlineText } from "@/components/InlineText";
import { LabelBars } from "@/components/LabelBars";
import { TaskSubtasks } from "@/components/TaskSubtasks";
import { taskDndId, type DragKind } from "@/components/useBoardDnd";
import { isThumbnailImage } from "@/lib/attachments";
import { dueLabel, dueTone, hasBody } from "@/lib/board-view";
import { todayInSeoul } from "@/lib/dates";
import type { MemberView, TaskView } from "@/lib/types";

const MAX_AVATARS = 3;

// 체크박스·`>` 를 누르거나 길게 눌러도 줄 끌기가 시작되지 않게 한다.
const stop = (event: SyntheticEvent) => event.stopPropagation();

/** 첨부 그림의 작은 미리보기(높이 72px 고정 — 그림을 받아도 줄 높이가 바뀌지 않는다). 누르면 크게 본다. */
function TaskThumbnail({ file }: { file: { id: string; name: string } }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const src = `/api/files/${file.id}`;
  const close = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="task-thumb"
        aria-label={`첨부 이미지 크게 보기: ${file.name}`}
        // Enter·Space 는 끌기가 아니라 크게 보기다.
        onKeyDown={stop}
        onClick={(event) => { event.stopPropagation(); setOpen(true); }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- 권한 확인이 필요한 /api/files 그림이라 next/image 최적화를 거치지 않는다. */}
        <img src={src} alt="" loading="lazy" draggable={false} />
      </button>
      {open && <ImageLightbox src={src} name={file.name} onClose={close} />}
    </>
  );
}

type Props = {
  task: TaskView;
  members: MemberView[];
  /** 상세(TaskSheet)를 연다 — `>` 단추. */
  onOpen(): void;
  onToggleDone(): void;
  /** 목록에서 고친 제목을 저장한다. 성공 여부를 돌려준다. */
  onRename(title: string): Promise<boolean>;
  /** 끌기 중 손가락을 따라가는 모양(DragOverlay): 제목 줄과 칩만 — 체크항목·썸네일을 펼치면 폰에서 덩어리가 너무 커진다. */
  compact?: boolean;
  /** 방금 체크해 완료됐지만 아직 목록 제자리에 있는 줄 — 완료 모양이지만 체크항목은 펼친 채 둔다(마지막 항목을 바로 풀 수 있게). */
  settling?: boolean;
};

/**
 * 할 일 한 줄: `[체크박스] [제목(누르면 그 자리 편집)] … [마감·댓글·첨부·담당] [체크항목 추가] [>]`, 그 아래 첨부 그림 썸네일과 체크항목.
 * 칩: 마감 · 본문 있음 · 체크항목 수(완료·끌기 모양) · 댓글 수 · 첨부 · 담당.
 * 라벨이 붙어 있으면 그 줄 위(줄 전체 폭)에 얇은 색 막대가 있다 — 보기·편집 어느 쪽에서나 같아 줄 높이가 바뀌지 않는다.
 * 줄 몸통을 눌러도 아무 일도 없고, 상세는 `>` 로만 연다. 완료는 흐리게 + 취소선이고, 체크항목은 펼치지 않고 "2/5" 개수만 보인다.
 * 체크항목이 없는 미완료 할 일은 `>` 왼쪽의 작은 단추로 첫 항목을 넣는다(있으면 목록 끝의 "+ 체크항목").
 */
export function TaskCard({ task, members, onOpen, onToggleDone, onRename, compact = false, settling = false }: Props) {
  const today = todayInSeoul(new Date());
  const done = task.completedAt !== null;
  const tone = dueTone(task.dueDate, done, today);
  const checked = task.checklist.filter((item) => item.done).length;
  const [adding, setAdding] = useState(false);
  const thumbnail = !compact && task.file && isThumbnailImage(task.file.type) ? task.file : null;
  // 체크항목을 줄 아래에 펼치는 것은 목록의 미완료(와 방금 체크해 제자리에 있는) 할 일뿐. 그 밖(완료·끌기 모양)은 "2/5" 개수 칩. 그림 첨부는 썸네일이 대신한다.
  const inlineSubtasks = (!done || settling) && !compact;
  const checklistChip = !inlineSubtasks && task.checklist.length > 0;
  const fileChip = Boolean(task.file) && !thumbnail;
  // 본문이 있으면 작은 문서 아이콘(Trello 의 "설명 있음"). 첨부는 할 일마다 한 개라 개수 없이 클립 아이콘만.
  const bodyChip = hasBody(task.content);
  const hasMeta = Boolean(task.inToday || task.dueDate || bodyChip || checklistChip || task.comments.length || fileChip || task.assignees.length);

  return (
    <div className={`task-card${done ? " is-done" : ""}`} data-task-id={task.id}>
      <LabelBars labelIds={task.labelIds} />
      <button
        type="button"
        className="task-check"
        role="checkbox"
        aria-checked={done}
        aria-label={done ? `‘${task.title}’ 완료 취소` : `‘${task.title}’ 완료`}
        onPointerDown={stop}
        onTouchStart={stop}
        onKeyDown={stop}
        onClick={(event) => { event.stopPropagation(); onToggleDone(); }}
      >
        <span className="task-check-box">{done && <Check size={15} strokeWidth={3} />}</span>
      </button>
      <div className="task-card-main">
        <InlineText className="task-card-title" value={task.title} onSave={onRename} ariaLabel="할 일 제목" maxLength={200} shortcut="title" />
        {hasMeta && (
          <div className="task-card-meta">
            {task.inToday && <span className="task-meta-item is-today" role="img" aria-label="오늘에 담음" title="오늘에 담음"><Sun size={14} aria-hidden="true" /></span>}
            {task.dueDate && (
              <span className={`due-chip${tone ? ` due-${tone}` : ""}`}>
                {tone === "overdue" ? "지남 · " : tone === "today" ? "오늘 · " : ""}{dueLabel(task.dueDate, today)}
              </span>
            )}
            {bodyChip && <span className="task-meta-item" role="img" aria-label="본문 있음" title="본문 있음"><FileText size={14} aria-hidden="true" /></span>}
            {checklistChip && (
              <span className={`task-meta-item${checked === task.checklist.length ? " all-done" : ""}`} aria-label={`체크리스트 ${task.checklist.length}개 중 ${checked}개 완료`}>
                <ListChecks size={14} aria-hidden="true" /> {checked}/{task.checklist.length}
              </span>
            )}
            {task.comments.length > 0 && (
              <span className="task-meta-item" aria-label={`댓글 ${task.comments.length}개`}><MessageSquare size={14} aria-hidden="true" /> {task.comments.length}</span>
            )}
            {fileChip && <span className="task-meta-item" aria-label="첨부 파일 있음"><Paperclip size={14} aria-hidden="true" /></span>}
            {task.assignees.length > 0 && (
              <span className="task-avatars" aria-label={`담당: ${task.assignees.map((person) => person.name).join(", ")}`}>
                <AvatarStack people={task.assignees} members={members} max={MAX_AVATARS} />
              </span>
            )}
          </div>
        )}
      </div>
      {inlineSubtasks && task.checklist.length === 0 && (
        <button
          type="button"
          className="task-add-sub"
          aria-label={`‘${task.title}’에 체크항목 추가`}
          title="체크항목 추가"
          aria-expanded={adding}
          onPointerDown={stop}
          onTouchStart={stop}
          onKeyDown={stop}
          onClick={(event) => { event.stopPropagation(); setAdding(true); }}
        >
          <ListPlus size={17} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        className="task-open"
        aria-label={`‘${task.title}’ 상세 열기`}
        title="상세 열기"
        onPointerDown={stop}
        onTouchStart={stop}
        onKeyDown={stop}
        onClick={(event) => { event.stopPropagation(); onOpen(); }}
      >
        <ChevronRight size={18} aria-hidden="true" />
      </button>
      {/* 아래 둘은 줄 전체 폭(flex-basis 100%)으로 제목 줄 밑에 놓인다. 체크항목은 비어 있어도 붙여 두어 쓰던 글이 남는다. */}
      {thumbnail && <div className="task-card-thumb"><TaskThumbnail file={thumbnail} /></div>}
      {inlineSubtasks && <TaskSubtasks task={task} adding={adding} onAddingChange={setAdding} />}
    </div>
  );
}

/**
 * 끌 수 있는 줄(카드의 미완료 목록 안). 끌기 중인 원래 자리는 흐린 자리표시로 남고, 손가락을 따라가는 것은 DragOverlay 다.
 * 데스크톱은 6px 움직여야 끌기가 시작되므로 그냥 누르면 제목 편집, 폰은 짧게 누르면 편집·길게 누르면 끌기다.
 * 끌기가 끝난 직후의 click 은 @dnd-kit 이 삼킨다(놓자마자 편집이 열리지 않는다).
 */
export function SortableTaskCard({ dragKind, ...props }: Props & { dragKind: DragKind }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: taskDndId(props.task.id),
    data: { type: "task", taskId: props.task.id },
    // 카드(단계)를 끄는 동안 할 일은 놓을 곳이 아니다(키보드 끌기가 엉뚱한 곳으로 가지 않게).
    disabled: dragKind === "stage" ? { draggable: true, droppable: true } : false,
  });
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`task-card-slot${isDragging ? " is-placeholder" : ""}`}
      {...attributes}
      {...listeners}
      aria-roledescription="끌 수 있는 할 일"
      aria-label={`할 일 ${props.task.title}`}
    >
      <TaskCard {...props} />
    </div>
  );
}
