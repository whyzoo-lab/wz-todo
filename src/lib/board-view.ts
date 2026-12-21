import { addDays } from "@/lib/dates";
import { objectParticle } from "@/lib/korean";
import type { LabelView, StageView, TaskView, UserRef } from "@/lib/types";

// 프로젝트 보드 화면이 쓰는 순수 계산(거르기·배치·낙관적 이동). 브라우저와 테스트가 함께 쓰므로 서버 모듈을 import 하지 않는다.
// 이동 결과는 서버(tasks.ts moveTask, stages.ts changeStage)와 같은 규칙으로 계산한다 — 응답을 기다리지 않고 먼저 그려도
// 다시 불러왔을 때 순서가 튀지 않게.

/** 담당 거르기: 전체 / 나 / 없음 / 특정 회원 id. */
export type AssigneeFilter = "all" | "me" | "none" | (string & {});
export type DueFilter = "all" | "overdue" | "today" | "week";
/** labels: 고른 라벨 id — 그중 하나라도 붙은 할 일만 남긴다(비면 거르지 않는다). */
export type TaskFilter = { assignee: AssigneeFilter; due: DueFilter; query: string; labels: string[] };

export const EMPTY_FILTER: TaskFilter = { assignee: "all", due: "all", query: "", labels: [] };

/** 기본값과 다른 거르기 수(제목 검색 제외, 라벨은 몇 개를 골라도 하나) — 필터 단추의 배지에 쓴다. */
export function activeFilterCount(filter: TaskFilter): number {
  return Number(filter.assignee !== "all") + Number(filter.due !== "all") + Number(filter.labels.length > 0);
}

/** 라벨 하나를 고르거나 푼다(새 객체). */
export function toggleLabelFilter(filter: TaskFilter, labelId: string): TaskFilter {
  const labels = filter.labels.includes(labelId) ? filter.labels.filter((id) => id !== labelId) : [...filter.labels, labelId];
  return { ...filter, labels };
}

/** 그 사이 지워진 라벨은 거르기에서 뺀다(없는 라벨로 거르면 아무것도 안 보인다). 뺄 게 없으면 같은 객체. */
export function knownLabelFilter(filter: TaskFilter, labelIds: string[]): TaskFilter {
  const known = new Set(labelIds);
  return filter.labels.every((id) => known.has(id)) ? filter : { ...filter, labels: filter.labels.filter((id) => known.has(id)) };
}

/**
 * 고른 담당자 탭이 더 있을 수 없으면(멤버에서 빠졌거나 멤버가 한 명이 되어 탭이 사라졌으면) 전체로 되돌린다 — 없는 사람으로 거르면 아무것도 안 보인다.
 * "me" 는 지금 회원이 멤버일 때만 탭이 있다. 뺄 게 없으면 같은 객체.
 */
export function knownAssigneeFilter(filter: TaskFilter, memberIds: string[], userId: string): TaskFilter {
  const { assignee } = filter;
  if (assignee === "all") return filter;
  const known = memberIds.length >= 2 && (assignee === "none" || memberIds.includes(assignee === "me" ? userId : assignee));
  return known ? filter : { ...filter, assignee: "all" };
}

/** 담당자 탭 목록: 전체 보기 · 나(지금 회원이 멤버일 때) · 다른 멤버(멤버 순서) · 담당자 없음. */
export function assigneeTabs(members: { id: string; name: string }[], userId: string): { value: AssigneeFilter; label: string }[] {
  const me = members.find((member) => member.id === userId);
  return [
    { value: "all", label: "전체 보기" },
    ...(me ? [{ value: "me", label: `${me.name} (나)` }] : []),
    ...members.filter((member) => member.id !== userId).map((member) => ({ value: member.id, label: member.name })),
    { value: "none", label: "담당자 없음" },
  ];
}

/** 담당자 탭을 고른 채 추가한 할 일의 담당: 그 사람(안 그러면 저장하자마자 거르기에 걸려 안 보인다). 전체·담당자 없음이면 없음. */
export function assigneesForNewTask(filter: TaskFilter, userId: string): string[] {
  if (filter.assignee === "all" || filter.assignee === "none") return [];
  return [filter.assignee === "me" ? userId : filter.assignee];
}

/** 할 일에 붙은 라벨(프로젝트 라벨 순서, 모르는 id 는 뺀다). */
export function labelsOfTask(task: Pick<TaskView, "labelIds">, labels: LabelView[]): LabelView[] {
  const ids = new Set(task.labelIds);
  return labels.filter((label) => ids.has(label.id));
}

const isDone = (task: TaskView) => task.completedAt !== null;

/** today 는 서울 기준 `YYYY-MM-DD`. "이번 주" 는 오늘부터 6일 뒤까지, "지남" 은 끝나지 않은 것만. 완료된 할 일도 거른다(완료된 항목 목록에 쓴다). */
export function filterTasks(tasks: TaskView[], filter: TaskFilter, ctx: { userId: string; today: string }): TaskView[] {
  const query = filter.query.trim().toLocaleLowerCase("ko");
  const weekEnd = addDays(ctx.today, 6);
  return tasks.filter((task) => {
    if (filter.assignee === "me" && !task.assignees.some((person) => person.id === ctx.userId)) return false;
    if (filter.assignee === "none" && task.assignees.length > 0) return false;
    if (!["all", "me", "none"].includes(filter.assignee) && !task.assignees.some((person) => person.id === filter.assignee)) return false;
    const due = task.dueDate;
    if (filter.due === "overdue" && !(due && due < ctx.today && !isDone(task))) return false;
    if (filter.due === "today" && due !== ctx.today) return false;
    if (filter.due === "week" && !(due && due >= ctx.today && due <= weekEnd)) return false;
    if (query && !task.title.toLocaleLowerCase("ko").includes(query)) return false;
    if (filter.labels.length > 0 && !task.labelIds.some((id) => filter.labels.includes(id))) return false;
    return true;
  });
}

/**
 * 카드(단계)마다 목록에 보일 미완료 할 일(position 순)과, 아래 "완료된 항목"에 들어갈 완료된 할 일(최근에 끝낸 것부터)을 나눈다.
 * stageIds 의 모든 카드가 (비어 있어도) 들어 있고, 없는 카드의 할 일은 버린다. 체크를 풀면 원래 position 자리로 돌아간다.
 * settling 은 방금 목록에서 체크한 할 일 — 그 줄에서 손이 떠날 때까지 제자리(미완료 목록)에 둔다(바로 풀 수 있게).
 */
export function splitByStage(
  tasks: TaskView[], stageIds: string[], settling: ReadonlySet<string> = new Set(),
): { open: Record<string, string[]>; done: Record<string, string[]> } {
  const open: Record<string, TaskView[]> = Object.fromEntries(stageIds.map((id) => [id, []]));
  const done: Record<string, TaskView[]> = Object.fromEntries(stageIds.map((id) => [id, []]));
  for (const task of tasks) (isDone(task) && !settling.has(task.id) ? done : open)[task.stageId]?.push(task);
  const ids = (list: TaskView[]) => list.map((task) => task.id);
  return {
    open: Object.fromEntries(Object.entries(open).map(([id, list]) => [id, ids(list.sort(byPosition))])),
    done: Object.fromEntries(Object.entries(done).map(([id, list]) => [
      id,
      ids(list.sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? "") || a.position - b.position)),
    ])),
  };
}

/** 이 체크항목을 체크하면 할 일이 완료되는지(남은 마지막 항목이고 할 일은 아직 미완료). */
export function completesTask(task: TaskView, itemId: string): boolean {
  if (isDone(task)) return false;
  const item = task.checklist.find((entry) => entry.id === itemId);
  return Boolean(item && !item.done && task.checklist.every((entry) => entry.id === itemId || entry.done));
}

/**
 * 체크항목 하나를 켜고 끈 할 일(서버 updateChecklistItem 과 같은 규칙): 마지막 남은 항목을 체크하면 할 일도 완료(actor·at),
 * 완료된 할 일의 항목을 하나라도 풀면 미완료. 이미 완료된 할 일에서 항목을 체크하면 완료 시각·완료한 사람은 그대로다.
 */
export function toggleChecklistItem(task: TaskView, itemId: string, actor: UserRef | null, at: string): TaskView {
  const completes = completesTask(task, itemId);
  let unchecked = false;
  const checklist = task.checklist.map((item) => {
    if (item.id !== itemId) return item;
    unchecked = item.done;
    return { ...item, done: !item.done };
  });
  if (completes) return { ...task, checklist, completedAt: at, completedBy: actor };
  if (unchecked && isDone(task)) return { ...task, checklist, completedAt: null, completedBy: null };
  return { ...task, checklist };
}

/** 놓은 뒤의 (보이는) 순서에서 서버에 보낼 기준: 다음 할 일 앞, 없으면 이전 할 일 뒤, 혼자면 기준 없음(맨 아래). */
export function placementFor(order: string[], taskId: string): { targetTaskId?: string; placement?: "before" | "after" } {
  const index = order.indexOf(taskId);
  if (index < 0) return {};
  if (index + 1 < order.length) return { targetTaskId: order[index + 1], placement: "before" };
  if (index > 0) return { targetTaskId: order[index - 1], placement: "after" };
  return {};
}

const byPosition = <T extends { position: number }>(a: T, b: T) => a.position - b.position;

/** 서버 moveTask 와 같은 결과를 새 배열로 돌려준다(원본은 건드리지 않는다). 완료 상태는 그대로 — 체크해야 완료다. */
export function applyTaskMove(
  tasks: TaskView[],
  stages: StageView[],
  taskId: string,
  to: { stageId: string; targetTaskId?: string; placement?: "before" | "after" },
): TaskView[] {
  const moving = tasks.find((task) => task.id === taskId);
  if (!moving) return tasks;
  const dest = stages.find((item) => item.id === to.stageId);
  if (!dest) return tasks;

  const order = tasks.filter((task) => task.stageId === dest.id && task.id !== taskId).sort(byPosition).map((task) => task.id);
  let insertAt = order.length;
  if (to.targetTaskId) {
    const targetIndex = order.indexOf(to.targetTaskId);
    if (targetIndex >= 0) insertAt = targetIndex + (to.placement === "after" ? 1 : 0);
  }
  order.splice(insertAt, 0, taskId);
  const destPosition = new Map(order.map((id, index) => [id, index]));

  const stageChanged = moving.stageId !== dest.id;
  const sourcePosition = new Map(
    stageChanged
      ? tasks.filter((task) => task.stageId === moving.stageId && task.id !== taskId).sort(byPosition).map((task, index) => [task.id, index])
      : [],
  );

  return tasks.map((task) => {
    if (task.id === taskId) {
      return { ...task, stageId: dest.id, position: destPosition.get(taskId) ?? 0 };
    }
    const position = destPosition.get(task.id) ?? sourcePosition.get(task.id);
    return position === undefined || position === task.position ? task : { ...task, position };
  });
}

/** 서버 changeStage 의 move 와 같은 결과: gridCol 열의 index 번째(범위를 넘으면 끝)로, 떠난 열은 빈틈을 메운다. */
export function applyStageMove(stages: StageView[], stageId: string, to: { gridCol: number; index: number }): StageView[] {
  const moving = stages.find((item) => item.id === stageId);
  if (!moving) return stages;
  const order = stages.filter((item) => item.gridCol === to.gridCol && item.id !== stageId).sort(byPosition).map((item) => item.id);
  order.splice(Math.min(Math.max(Math.trunc(to.index), 0), order.length), 0, stageId);
  const destPosition = new Map(order.map((id, index) => [id, index]));
  const sourcePosition = new Map(
    moving.gridCol === to.gridCol
      ? []
      : stages.filter((item) => item.gridCol === moving.gridCol && item.id !== stageId).sort(byPosition).map((item, index) => [item.id, index]),
  );
  return stages.map((item) => {
    const dest = destPosition.get(item.id);
    if (dest !== undefined) return item.gridCol === to.gridCol && item.position === dest ? item : { ...item, gridCol: to.gridCol, position: dest };
    const source = sourcePosition.get(item.id);
    return source === undefined || source === item.position ? item : { ...item, position: source };
  });
}

/** 데스크톱 배치: grid_col 마다 세로로 쌓은 단계 묶음. trailing 만큼 빈 열을 뒤에 더 둔다(새 열을 시작할 자리). */
export function gridColumns(stages: StageView[], trailing: number): StageView[][] {
  const max = stages.reduce((value, item) => Math.max(value, item.gridCol), -1);
  const columns: StageView[][] = Array.from({ length: Math.max(1, max + 1 + trailing) }, () => []);
  for (const item of [...stages].sort(byPosition)) columns[Math.max(0, item.gridCol)].push(item);
  return columns;
}

/** 폰 단계 넘기기 순서: 왼쪽 열부터, 열 안에서는 위에서 아래로. */
export function stagesInOrder(stages: StageView[]): StageView[] {
  return [...stages].sort((a, b) => a.gridCol - b.gridCol || a.position - b.position);
}

const HANGUL = /^[가-힣]+$/;

/** 동그라미 머리글자: 한글 세 글자 이상이면 이름(뒤 두 글자), 두 글자면 그대로, 그 밖에는 단어 첫 글자 최대 두 개. */
export function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  if (HANGUL.test(trimmed)) return trimmed.length >= 3 ? trimmed.slice(-2) : trimmed;
  return trimmed.split(/\s+/).slice(0, 2).map((word) => word[0]?.toUpperCase() ?? "").join("");
}

/** 동그라미 색 수 — globals.css 의 .avatar-tone-0 ~ 5 와 같다. */
export const AVATAR_TONES = 6;

/** 사람 동그라미 색(avatar-tone-N): 멤버 순서로 고른다. 할 일 줄의 담당자와 머리의 접속 표시가 같은 사람에게 같은 색을 쓴다. */
export function avatarTone(members: { id: string }[], userId: string): number {
  const index = members.findIndex((member) => member.id === userId);
  return (index < 0 ? userId.length : index) % AVATAR_TONES;
}

/** 마감일 `2026-10-26` → `10월 26일`(today 와 다른 해면 연도도). */
export function dueLabel(due: string, today: string): string {
  const [year, month, day] = due.split("-").map(Number);
  return year === Number(today.slice(0, 4)) ? `${month}월 ${day}일` : `${year}년 ${month}월 ${day}일`;
}

/** 마감 칩 색: 지남(빨강)·오늘(주황). 끝난 할 일이나 그 밖의 날짜는 색이 없다. */
export function dueTone(dueDate: string | null, completed: boolean, today: string): "overdue" | "today" | null {
  if (!dueDate || completed) return null;
  if (dueDate < today) return "overdue";
  return dueDate === today ? "today" : null;
}

/** 할 일 줄 아래에 펼쳐 두는 체크항목 수. 넘으면 나머지는 "n개 더" 로 접는다. */
export const SUBTASK_LIMIT = 5;

/**
 * 목록에서 보일 체크항목: 펼치지 않았으면 앞의 SUBTASK_LIMIT 개와 숨은 수(hidden), 펼쳤으면 전부.
 * collapsible = 펼쳐서 다 보이는 중이라 "접기" 를 보일 수 있다(애초에 다 보이는 개수면 false).
 */
export function subtaskWindow<T>(items: T[], expanded: boolean, limit = SUBTASK_LIMIT): { shown: T[]; hidden: number; collapsible: boolean } {
  if (items.length <= limit) return { shown: items, hidden: 0, collapsible: false };
  if (expanded) return { shown: items, hidden: 0, collapsible: true };
  return { shown: items.slice(0, limit), hidden: items.length - limit, collapsible: false };
}

/** 빠른 추가 성공 토스트. */
export function quickAddMessage(title: string): string {
  return `‘${title}’${objectParticle(title)} 추가했어요.`;
}

/** 할 일 줄의 "본문 있음" 표시: 본문에 공백(줄바꿈·nbsp·전각 공백 포함)이 아닌 글자가 있을 때만. */
export function hasBody(content: string): boolean {
  return /\S/u.test(content.replace(/[ 　]/g, " "));
}

/** 나를 담당자로 넣기·빼기(단축키 Space): 넘겨받은 지금 목록에 내가 있으면 빼고, 없으면 끝에 넣는다. */
export function toggleAssignee<T extends { id: string }>(assignees: T[], me: T): T[] {
  return assignees.some((person) => person.id === me.id) ? assignees.filter((person) => person.id !== me.id) : [...assignees, me];
}

/**
 * 할 일 목록에서 그 할 일의 담당에 나를 넣거나 뺀 결과와 보낼 assigneeIds. 그 할 일이 지금 목록에 없으면 null —
 * 부르는 쪽은 화면도 요청도 건드리지 않는다(빈 assigneeIds 를 보내 담당을 모두 지우는 일이 없게).
 */
export function toggleAssigneeOnTask<T extends { id: string; assignees: { id: string }[] }>(
  tasks: T[],
  taskId: string,
  me: T["assignees"][number],
): { tasks: T[]; assigneeIds: string[] } | null {
  if (!tasks.some((item) => item.id === taskId)) return null;
  let assigneeIds: string[] = [];
  const next = tasks.map((item) => {
    if (item.id !== taskId) return item;
    const assignees = toggleAssignee(item.assignees, me);
    assigneeIds = assignees.map((person) => person.id);
    return { ...item, assignees };
  });
  return { tasks: next, assigneeIds };
}
