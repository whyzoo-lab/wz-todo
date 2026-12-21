"use client";

import { useCallback, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  closestCorners, KeyboardSensor, pointerWithin, PointerSensor, TouchSensor, useSensor, useSensors,
  type Announcements, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent, type Modifier,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { getEventCoordinates, isTouchEvent } from "@dnd-kit/utilities";
import { useToast } from "@/components/ToastProvider";
import { applyStageMove, applyTaskMove, placementFor } from "@/lib/board-view";
import { sendJson } from "@/lib/client-api";
import type { ProjectPayload, StageView, TaskView } from "@/lib/types";

// 끌기 대상 id 규칙. 할 일·단계·목록·탭·열이 한 DndContext 안에 있으므로 앞글자로 구분한다.
export const taskDndId = (id: string) => `t:${id}`;
export const listDndId = (stageId: string) => `l:${stageId}`;
export const tabDndId = (stageId: string) => `tab:${stageId}`;
export const stageDndId = (id: string) => `s:${id}`;
export const gridDndId = (gridCol: number) => `g:${gridCol}`;

export type DragKind = "task" | "stage" | null;
type DndData =
  | { type: "task"; taskId: string }
  | { type: "list"; stageId: string }
  | { type: "tab"; stageId: string }
  | { type: "stage"; stageId: string }
  | { type: "grid"; gridCol: number };

const dataOf = (item: { data: { current?: unknown } } | null | undefined) => item?.data.current as DndData | undefined;

/**
 * 마우스·펜은 PointerSensor(6px 움직이면 시작). 손가락은 아래 TouchSensor(300ms 길게 누르기)에 맡긴다 —
 * PointerSensor 가 터치까지 받으면 단계를 옆으로 밀거나 목록을 내리는 손짓이 끌기로 바뀐다.
 */
class MousePointerSensor extends PointerSensor {
  static activators = [{
    eventName: "onPointerDown" as const,
    handler: ({ nativeEvent }: ReactPointerEvent) => nativeEvent.isPrimary && nativeEvent.button === 0 && nativeEvent.pointerType !== "touch",
  }];
}

/** 할 일 끌기는 탭 > 할 일 > 목록 순, 단계 끌기는 단계 > 열 순으로 손가락 아래 대상을 고른다. 손가락 아래에 없으면 가장 가까운 모서리. */
const TASK_RANK: Partial<Record<DndData["type"], number>> = { tab: 0, task: 1, list: 2 };
const STAGE_RANK: Partial<Record<DndData["type"], number>> = { stage: 0, grid: 1 };

const collisionDetection: CollisionDetection = (args) => {
  const rank = dataOf(args.active)?.type === "stage" ? STAGE_RANK : TASK_RANK;
  const droppableContainers = args.droppableContainers.filter((item) => {
    const type = dataOf(item)?.type;
    return type !== undefined && rank[type] !== undefined;
  });
  const scoped = { ...args, droppableContainers };
  const under = pointerWithin(scoped);
  if (under.length > 0) {
    const typeOf = (id: UniqueIdentifier) => dataOf(droppableContainers.find((item) => item.id === id))?.type;
    return [...under].sort((a, b) => (rank[typeOf(a.id)!] ?? 9) - (rank[typeOf(b.id)!] ?? 9));
  }
  return closestCorners(scoped);
};

/**
 * 손가락으로 끌 때는 끌리는 카드를 손가락 조금 아래에 둔다 — 카드가 손가락 위의 단계 탭을 가리지 않게.
 * DragOverlay 에만 쓴다(놓을 곳 계산은 손가락 위치로 하므로 영향이 없다).
 */
export const belowFingerModifier: Modifier = ({ activatorEvent, activeNodeRect, transform }) => {
  if (!isTouchEvent(activatorEvent) || !activeNodeRect) return transform;
  const start = getEventCoordinates(activatorEvent);
  if (!start) return transform;
  return { ...transform, y: transform.y + (start.y - activeNodeRect.top) + 28 };
};

type Options = {
  data: ProjectPayload | null;
  /** 단계별로 지금 보이는(걸러진) 할 일 id 순서. */
  visibleIds: Record<string, string[]>;
  /** 데스크톱 열 배치(gridColumns 결과의 id). */
  columnIds: string[][];
  mutate: (update: (current: ProjectPayload) => ProjectPayload, request: () => Promise<Response>, failMessage: string) => Promise<boolean>;
  hold: () => () => void;
};

/** 보드 끌기 상태와 처리. 끌기 동안에는 미리보기 순서(preview)로 그리고, 놓으면 낙관적으로 반영한 뒤 API 를 부른다. */
export function useBoardDnd({ data, visibleIds, columnIds, mutate, hold }: Options) {
  const toast = useToast();
  const sensors = useSensors(
    useSensor(MousePointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [kind, setKind] = useState<DragKind>(null);
  const [taskPreview, setTaskPreview] = useState<Record<string, string[]> | null>(null);
  const [stagePreview, setStagePreview] = useState<string[][] | null>(null);
  const taskPreviewRef = useRef(taskPreview);
  const stagePreviewRef = useRef(stagePreview);
  const releaseRef = useRef<(() => void) | null>(null);

  const setTasks = useCallback((next: Record<string, string[]> | null) => { taskPreviewRef.current = next; setTaskPreview(next); }, []);
  const setStages = useCallback((next: string[][] | null) => { stagePreviewRef.current = next; setStagePreview(next); }, []);

  const finish = useCallback(() => {
    setActiveId(null);
    setKind(null);
    setTasks(null);
    setStages(null);
    releaseRef.current?.();
    releaseRef.current = null;
  }, [setStages, setTasks]);

  const onDragStart = useCallback(({ active }: DragStartEvent) => {
    const info = dataOf(active);
    if (!info || (info.type !== "task" && info.type !== "stage")) return;
    releaseRef.current = hold();
    setKind(info.type);
    if (info.type === "task") {
      setActiveId(info.taskId);
      setTasks(Object.fromEntries(Object.entries(visibleIds).map(([stageId, ids]) => [stageId, [...ids]])));
    } else {
      setActiveId(info.stageId);
      setStages(columnIds.map((ids) => [...ids]));
    }
  }, [columnIds, hold, setStages, setTasks, visibleIds]);

  const onDragOver = useCallback(({ active, over }: DragOverEvent) => {
    const from = dataOf(active);
    const to = dataOf(over);
    if (!from || !to || !over) return;
    const activeRect = active.rect.current.translated;
    const below = Boolean(activeRect && activeRect.top > over.rect.top + over.rect.height / 2);

    if (from.type === "task" && taskPreviewRef.current && (to.type === "task" || to.type === "list")) {
      const order = taskPreviewRef.current;
      const containerOf = (taskId: string) => Object.keys(order).find((stageId) => order[stageId].includes(taskId));
      const source = containerOf(from.taskId);
      const target = to.type === "task" ? containerOf(to.taskId) : to.stageId;
      if (!source || !target || source === target) return;
      const targetList = [...order[target]];
      const overIndex = to.type === "task" ? targetList.indexOf(to.taskId) : -1;
      targetList.splice(overIndex < 0 ? targetList.length : overIndex + (below ? 1 : 0), 0, from.taskId);
      setTasks({ ...order, [source]: order[source].filter((id) => id !== from.taskId), [target]: targetList });
    }

    if (from.type === "stage" && stagePreviewRef.current && (to.type === "stage" || to.type === "grid")) {
      const cols = stagePreviewRef.current;
      const colOf = (stageId: string) => cols.findIndex((ids) => ids.includes(stageId));
      const source = colOf(from.stageId);
      const target = to.type === "stage" ? colOf(to.stageId) : to.gridCol;
      if (source < 0 || target < 0 || target >= cols.length || source === target) return;
      const targetList = [...cols[target]];
      const overIndex = to.type === "stage" ? targetList.indexOf(to.stageId) : -1;
      targetList.splice(overIndex < 0 ? targetList.length : overIndex + (below ? 1 : 0), 0, from.stageId);
      setStages(cols.map((ids, index) => index === source ? ids.filter((id) => id !== from.stageId) : index === target ? targetList : ids));
    }
  }, [setStages, setTasks]);

  const moveTask = useCallback((task: TaskView, order: string[], stageId: string) => {
    const before = visibleIds[task.stageId] ?? [];
    if (stageId === task.stageId && order.join() === before.join()) return Promise.resolve(false);
    const placement = placementFor(order, task.id);
    return mutate(
      (current) => ({
        ...current,
        tasks: applyTaskMove(current.tasks, current.stages, task.id, { stageId, ...placement }),
      }),
      () => sendJson(`/api/tasks/${task.id}/move`, "POST", { stageId, ...placement }),
      "할 일을 옮기지 못했습니다.",
    );
  }, [mutate, visibleIds]);

  const moveStage = useCallback((stage: StageView, gridCol: number, index: number) => {
    if (stage.gridCol === gridCol && (columnIds[gridCol] ?? []).indexOf(stage.id) === index) return;
    void mutate(
      (current) => ({ ...current, stages: applyStageMove(current.stages, stage.id, { gridCol, index }) }),
      () => sendJson(`/api/stages/${stage.id}`, "PATCH", { move: { gridCol, index } }),
      "카드를 옮기지 못했습니다.",
    );
  }, [columnIds, mutate]);

  const onDragEnd = useCallback(({ active, over }: DragEndEvent) => {
    const from = dataOf(active);
    const to = dataOf(over);
    const tasks = taskPreviewRef.current;
    const cols = stagePreviewRef.current;
    if (from && to && data) {
      if (from.type === "task" && tasks) {
        const task = data.tasks.find((item) => item.id === from.taskId);
        if (task && to.type === "tab") {
          // 탭에 놓으면 그 단계의 맨 아래로. 이미 그 단계면 그대로 둔다.
          const stage = data.stages.find((item) => item.id === to.stageId);
          if (stage && stage.id !== task.stageId) {
            // 탭에 놓으면 카드가 화면에서 사라지므로, 옮겨졌다는 것을 알려 준다(실패하면 mutate 가 오류 토스트를 띄운다).
            void moveTask(task, [...(visibleIds[stage.id] ?? []), task.id], stage.id)
              .then((moved) => { if (moved) toast.show(`‘${stage.name}’ 카드로 옮겼어요.`, "success"); });
          }
        } else if (task) {
          const stageId = Object.keys(tasks).find((id) => tasks[id].includes(task.id));
          if (stageId) {
            let order = tasks[stageId];
            if (to.type === "task" && to.taskId !== task.id && order.includes(to.taskId)) {
              order = arrayMove(order, order.indexOf(task.id), order.indexOf(to.taskId));
            }
            void moveTask(task, order, stageId);
          }
        }
      }
      if (from.type === "stage" && cols) {
        const stage = data.stages.find((item) => item.id === from.stageId);
        const gridCol = cols.findIndex((ids) => ids.includes(from.stageId));
        if (stage && gridCol >= 0) {
          let order = cols[gridCol];
          if (to.type === "stage" && to.stageId !== stage.id && order.includes(to.stageId)) {
            order = arrayMove(order, order.indexOf(stage.id), order.indexOf(to.stageId));
          }
          moveStage(stage, gridCol, order.indexOf(stage.id));
        }
      }
    }
    finish();
  }, [data, finish, moveStage, moveTask, toast, visibleIds]);

  const nameOf = useCallback((id: UniqueIdentifier | undefined) => {
    if (!data || id === undefined) return "";
    const text = String(id);
    const cut = text.indexOf(":");
    const prefix = text.slice(0, cut);
    const rest = text.slice(cut + 1);
    if (prefix === "t") return `할 일 ‘${data.tasks.find((item) => item.id === rest)?.title ?? ""}’`;
    if (prefix === "s" || prefix === "l" || prefix === "tab") return `카드 ‘${data.stages.find((item) => item.id === rest)?.name ?? ""}’`;
    if (prefix === "g") return `${Number(rest) + 1}번째 열`;
    return "";
  }, [data]);

  const announcements = useMemo<Announcements>(() => ({
    onDragStart: ({ active }) => `${nameOf(active.id)}을(를) 집었습니다.`,
    onDragOver: ({ active, over }) => over ? `${nameOf(active.id)}이(가) ${nameOf(over.id)} 위에 있습니다.` : `${nameOf(active.id)}이(가) 놓을 곳 밖에 있습니다.`,
    onDragEnd: ({ active, over }) => over ? `${nameOf(active.id)}을(를) ${nameOf(over.id)}에 놓았습니다.` : `${nameOf(active.id)}을(를) 제자리에 두었습니다.`,
    onDragCancel: ({ active }) => `${nameOf(active.id)} 옮기기를 취소했습니다.`,
  }), [nameOf]);

  return {
    sensors, collisionDetection, announcements,
    screenReaderInstructions: {
      draggable: "옮기려면 스페이스나 엔터를 누르고, 화살표로 위치를 고른 뒤 다시 스페이스나 엔터를 누르세요. Esc 를 누르면 취소합니다.",
    },
    onDragStart, onDragOver, onDragEnd, onDragCancel: finish,
    activeId, kind,
    /** 끌기 중이면 미리보기 순서, 아니면 보이는 순서. */
    taskIdsFor: (stageId: string) => taskPreview?.[stageId] ?? visibleIds[stageId] ?? [],
    columnIdsFor: (gridCol: number) => stagePreview?.[gridCol] ?? columnIds[gridCol] ?? [],
  };
}
