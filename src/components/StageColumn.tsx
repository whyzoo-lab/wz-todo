"use client";

import type { CSSProperties, ReactNode } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Plus } from "lucide-react";
import { CompletedTasks } from "@/components/CompletedTasks";
import { useDialog } from "@/components/DialogProvider";
import { InlineText } from "@/components/InlineText";
import { SortableTaskCard } from "@/components/TaskCard";
import { useToast } from "@/components/ToastProvider";
import { gridDndId, listDndId, stageDndId, taskDndId, type DragKind } from "@/components/useBoardDnd";
import { requestOrReport, sendJson } from "@/lib/client-api";
import type { MemberView, StageView, TaskView } from "@/lib/types";

export type TaskListProps = {
  stage: StageView;
  /** 목록에 보이는 미완료 할 일(끌기 중이면 미리보기 순서). */
  taskIds: string[];
  /** 아래 "완료된 항목"에 들어갈 완료된 할 일. */
  doneIds: string[];
  /** 방금 체크해 완료됐지만 손이 떠날 때까지 목록 제자리에 두는 할 일(useSettlingTasks). */
  settling: ReadonlySet<string>;
  tasksById: Map<string, TaskView>;
  members: MemberView[];
  dragKind: DragKind;
  /** 거르기 때문에 숨은 할 일이 있으면 빈 목록 문구를 바꾼다. */
  filtered: boolean;
  onOpen(taskId: string): void;
  onToggleDone(task: TaskView): void;
  onRename(task: TaskView, title: string): Promise<boolean>;
  onRenameStage(stage: StageView, name: string): Promise<boolean>;
};

/**
 * 한 카드(단계)의 미완료 할 일 목록. 비어 있어도 놓을 곳이 되도록 목록 자체도 droppable 이다. 폰·데스크톱이 같이 쓴다.
 * 비어 있으면 안내 상자 없이 바로 아래 "할 일 추가"만 보인다(할 일을 끄는 동안에는 놓을 자리가 점선으로 보인다). 거르기로 비었을 때만 한 줄 알린다.
 */
export function StageTaskList({ stage, taskIds, settling, tasksById, members, dragKind, filtered, onOpen, onToggleDone, onRename }: TaskListProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: listDndId(stage.id),
    data: { type: "list", stageId: stage.id },
    disabled: dragKind === "stage",
  });
  const tasks = taskIds.map((id) => tasksById.get(id)).filter((task): task is TaskView => Boolean(task));
  return (
    <SortableContext id={listDndId(stage.id)} items={tasks.map((task) => taskDndId(task.id))} strategy={verticalListSortingStrategy}>
      <div ref={setNodeRef} className={`stage-task-list${isOver ? " is-over" : ""}${dragKind === "task" ? " is-drop-target" : ""}`}>
        {tasks.map((task) => (
          <SortableTaskCard
            key={task.id}
            task={task}
            members={members}
            dragKind={dragKind}
            settling={settling.has(task.id)}
            onOpen={() => onOpen(task.id)}
            onToggleDone={() => onToggleDone(task)}
            onRename={(title) => onRename(task, title)}
          />
        ))}
        {tasks.length === 0 && filtered && <p className="stage-empty">조건에 맞는 할 일이 없어요.</p>}
      </div>
    </SortableContext>
  );
}

/** 카드(단계) 머리: 색 점·이름·개수. onRename 이 있으면 이름을 눌러 그 자리에서 고친다(1~40자). */
export function StageHeading({ stage, count, onRename }: { stage: StageView; count: number; onRename?(name: string): Promise<boolean> }) {
  return (
    <span className="stage-heading">
      <span className="stage-dot" style={{ background: stage.color }} aria-hidden="true" />
      {onRename
        ? <InlineText className="stage-name" value={stage.name} onSave={onRename} ariaLabel="카드 이름" maxLength={40} />
        : <span className="stage-name">{stage.name}</span>}
      <span className="stage-count">{count}</span>
    </span>
  );
}

/**
 * 데스크톱 카드(단계) 한 칸. 손잡이를 끌어 같은 열 안 순서나 다른 grid 열로 옮긴다. 이름은 눌러서 고친다.
 * 할 일 끌기 중에는 카드는 놓을 곳이 아니다. 순서: 미완료 목록 → footer(할 일 추가) → 완료된 항목.
 */
export function StageColumn({ list, count, footer }: { list: TaskListProps; count: number; footer: ReactNode }) {
  const { stage, dragKind } = list;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: stageDndId(stage.id),
    data: { type: "stage", stageId: stage.id },
    disabled: dragKind === "task" ? { draggable: true, droppable: true } : false,
  });
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition, "--stage-color": stage.color } as CSSProperties;
  return (
    <section ref={setNodeRef} style={style} className={`stage-column${isDragging ? " is-placeholder" : ""}`} aria-label={`${stage.name} 카드`} data-stage-id={stage.id}>
      <header className="stage-column-header">
        <button
          type="button"
          ref={setActivatorNodeRef}
          className="stage-grip"
          {...attributes}
          {...listeners}
          aria-roledescription="끌 수 있는 카드"
          aria-label={`${stage.name} 카드 옮기기`}
        >
          <GripVertical size={17} aria-hidden="true" />
        </button>
        <StageHeading stage={stage} count={count} onRename={(name) => list.onRenameStage(stage, name)} />
      </header>
      <StageTaskList {...list} />
      {footer}
      <CompletedTasks {...list} />
    </section>
  );
}

/**
 * 카드(단계) 추가: 이름을 묻고 카드를 만든다. gridCol 을 주면 그 열의 맨 아래(데스크톱),
 * 안 주면 맨 오른쪽 새 열 = 폰의 마지막 카드. 만들었으면 true.
 */
export function useAddStage(projectId: string) {
  const dialog = useDialog();
  const toast = useToast();
  return async function addStage(title: string, gridCol?: number): Promise<boolean> {
    const name = await dialog.prompt({ title, label: "카드 이름", placeholder: "예: 검토 중", maxLength: 40, confirmLabel: "추가" });
    if (!name) return false;
    const response = await requestOrReport(
      () => sendJson(`/api/projects/${projectId}/stages`, "POST", gridCol === undefined ? { name } : { name, gridCol }),
      "카드를 추가하지 못했습니다.",
      (message) => toast.show(message, "error"),
    );
    return Boolean(response);
  };
}

/**
 * 데스크톱 "카드 추가" 단추. 처음엔 영어 "Add a todo Card" 였는데 할 일 추가로 읽혀 바꿨다(사용자 요청 2026-10-29).
 * subtle: 카드가 있는 열의 맨 아래 — 그 열에 마우스를 올리거나 초점이 갈 때만 보인다(할 일 추가와 겹쳐 보이지 않게).
 */
export function AddStageButton({ subtle, onClick }: { subtle: boolean; onClick(): void }) {
  return (
    <button type="button" className={`add-stage-button${subtle ? " is-subtle" : ""}`} onClick={onClick}>
      <Plus size={17} aria-hidden="true" /> 카드 추가
    </button>
  );
}

/**
 * 데스크톱 grid 열 하나(grid_col 로 묶인 카드(단계)들의 세로 묶음). 카드를 끌어 놓을 수 있고, 빈 열(맨 오른쪽)에서는 새 열을 시작한다.
 * 아래 "카드 추가"는 이 열의 맨 아래에 카드를 만든다(맨 오른쪽 빈 열에서는 늘 보이고, 카드가 있는 열에서는 마우스를 올릴 때만).
 */
export function BoardGridColumn({ projectId, gridCol, stageIds, dragKind, onAdded, children }: {
  projectId: string; gridCol: number; stageIds: string[]; dragKind: DragKind; onAdded(): void; children: ReactNode;
}) {
  const addStage = useAddStage(projectId);
  const { setNodeRef, isOver } = useDroppable({ id: gridDndId(gridCol), data: { type: "grid", gridCol }, disabled: dragKind !== "stage" });
  const empty = stageIds.length === 0;

  return (
    <SortableContext id={gridDndId(gridCol)} items={stageIds.map(stageDndId)} strategy={verticalListSortingStrategy}>
      <div ref={setNodeRef} className={`board-grid-col${empty ? " is-empty" : ""}${isOver && dragKind === "stage" ? " is-over" : ""}`}>
        {children}
        <AddStageButton subtle={!empty} onClick={async () => { if (await addStage(empty ? "새 열에 카드 추가" : "이 열에 카드 추가", gridCol)) onAdded(); }} />
      </div>
    </SortableContext>
  );
}
