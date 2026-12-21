"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { DndContext, DragOverlay } from "@dnd-kit/core";
import { ChevronLeft, MessagesSquare, RefreshCw, Users } from "lucide-react";
import { BoardFilters, BoardFilterToggle } from "@/components/BoardFilters";
import { MemberTabs } from "@/components/MemberTabs";
import { FavoriteButton } from "@/components/FavoriteButton";
import { HeaderSlot } from "@/components/HeaderSlot";
import { BoardLabelsContext } from "@/components/LabelBars";
import { MembersPanel } from "@/components/MembersPanel";
import { PresenceAvatars } from "@/components/PresenceAvatars";
import { ProjectChat } from "@/components/ProjectChat";
import { QuickAdd } from "@/components/QuickAdd";
import { ShortcutHelp } from "@/components/ShortcutHelp";
import { BoardGridColumn, StageColumn, StageHeading, type TaskListProps } from "@/components/StageColumn";
import { StagePager } from "@/components/StagePager";
import { TaskCard } from "@/components/TaskCard";
import { TaskSheet } from "@/components/TaskSheet";
import { useToast } from "@/components/ToastProvider";
import { belowFingerModifier, useBoardDnd } from "@/components/useBoardDnd";
import { useBoardShortcuts, type BoardShortcutHandlers } from "@/components/useBoardShortcuts";
import { useDragToPan } from "@/components/useDragToPan";
import { useMediaQuery } from "@/components/useMediaQuery";
import { useProjectData } from "@/components/useProjectData";
import { useSettlingTasks } from "@/components/useSettlingTasks";
import { BoardMutationContext } from "@/components/useTaskActions";
import { useTaskRoute } from "@/components/useTaskRoute";
import { activeFilterCount, assigneesForNewTask, EMPTY_FILTER, toggleAssigneeOnTask, filterTasks, gridColumns, knownAssigneeFilter, knownLabelFilter, splitByStage, stagesInOrder, type TaskFilter } from "@/lib/board-view";
import { sendJson } from "@/lib/client-api";
import { todayInSeoul } from "@/lib/dates";
import { boardActor, completionOp, todayOp, updateTaskIn } from "@/lib/task-ops";
import type { LabelView, StageView, TaskView } from "@/lib/types";

const DESKTOP_QUERY = "(min-width: 768px)";
// 단축키는 마우스가 있는 넓은 화면에서만(폰·태블릿 손가락에는 없다).
const SHORTCUT_QUERY = "(min-width: 768px) and (pointer: fine)";

/**
 * 프로젝트 보드. 폰(768px 미만)은 StagePager 로 단계를 하나씩, 데스크톱은 grid_col 열마다 단계를 세로로 쌓아 가로로 늘어놓는다.
 * `?task=<id>` 면 그 할 일을 연다(주소·뒤로 가기·저장 안 한 변경 확인은 useTaskRoute). 데이터·실시간은 useProjectData, 끌기는 useBoardDnd 에 있다.
 * 메시지 단추는 프로젝트 대화(ProjectChat)를 연다 — 폰은 전체 화면, 데스크톱은 열 영역 옆 패널. 메시지는 같은 payload 로 온다.
 */
export function ProjectBoard({ projectId, initialTaskId }: { projectId: string; initialTaskId?: string }) {
  const { data, error, load, mutate, hold, viewers } = useProjectData(projectId);
  const toast = useToast();
  // 화면 폭 768px 이상이면 데스크톱 배치. 서버 렌더와 첫 화면은 폰 기준.
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const [rawFilter, setFilter] = useState<TaskFilter>(EMPTY_FILTER);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const chatButtonRef = useRef<HTMLButtonElement>(null);
  // 데스크톱 열 영역: 빈 배경을 끌면 움직인다(useDragToPan). 데이터를 받은 뒤 그려지므로 상태로 받는다.
  const [columnsEl, setColumnsEl] = useState<HTMLDivElement | null>(null);
  useDragToPan(columnsEl, isDesktop);
  const shortcutsOn = useMediaQuery(SHORTCUT_QUERY);
  const [boardEl, setBoardEl] = useState<HTMLDivElement | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  // 단축키 `d` 로 연 할 일 — 그 시트는 마감 칸에 초점을 두고 열린다.
  const [dueFocusTask, setDueFocusTask] = useState<string | null>(null);
  const [pagerIndex, setPagerIndex] = useState<number | null>(null);
  // 같은 화면에서 ?task= 로 다른 할 일이 열리면 넘기던 카드 위치를 그 할 일의 카드로 되돌린다.
  const route = useTaskRoute(initialTaskId, () => setPagerIndex(null));
  const { openTaskId, shownInitial } = route;
  // 대화에서 마지막으로 본 메시지 id(undefined = 아직 데이터를 못 받음, null = 메시지 없음).
  const [seenMessageId, setSeenMessageId] = useState<string | null | undefined>(undefined);

  const userId = data?.viewer.userId ?? "";
  const today = todayInSeoul(new Date());
  const stages = useMemo(() => stagesInOrder(data?.stages ?? []), [data?.stages]);
  const labels = useMemo<LabelView[]>(() => data?.labels ?? [], [data?.labels]);
  const members = data?.members;
  // 그 사이 지워진 라벨·빠진 멤버로는 거르지 않는다(남이 지웠어도 목록이 텅 비지 않게).
  const filter = useMemo(() => {
    const known = knownLabelFilter(rawFilter, labels.map((label) => label.id));
    return members ? knownAssigneeFilter(known, members.map((member) => member.id), userId) : known;
  }, [rawFilter, labels, members, userId]);
  const newTaskAssignees = useMemo(() => assigneesForNewTask(filter, userId), [filter, userId]);
  // 라벨마다 붙은 할 일 수(시트에서 라벨을 지울 때 "할 일 n개에서도 떨어져요").
  const labelUsage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of data?.tasks ?? []) for (const id of task.labelIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    return counts;
  }, [data?.tasks]);
  const tasksById = useMemo(() => new Map((data?.tasks ?? []).map((task) => [task.id, task])), [data?.tasks]);
  // 방금 목록에서 체크한 할 일은 그 줄에서 손이 떠날 때까지 제자리에 둔다(바로 풀 수 있게).
  const { settling, settle } = useSettlingTasks();
  // 카드마다 목록에 보일 미완료 할 일(끌기 대상)과 아래 "완료된 항목"에 모일 완료된 할 일.
  const lists = useMemo(
    () => splitByStage(filterTasks(data?.tasks ?? [], filter, { userId, today }), stages.map((stage) => stage.id), settling),
    [data?.tasks, filter, settling, stages, today, userId],
  );
  const visibleIds = lists.open;
  const columnIds = useMemo(() => gridColumns(data?.stages ?? [], 1).map((column) => column.map((stage) => stage.id)), [data?.stages]);
  const actor = useMemo(() => boardActor(data?.members ?? [], userId), [data?.members, userId]);

  const dnd = useBoardDnd({ data, visibleIds, columnIds, mutate, hold });

  const { openTask: routeOpen, closeTask: routeClose } = route;
  const openTask = useCallback((taskId: string) => {
    setDueFocusTask(null);
    void routeOpen(taskId);
  }, [routeOpen]);
  const closeTask = useCallback(() => {
    setDueFocusTask(null);
    const closedId = routeClose();
    // 닫으면 그 할 일의 `>` 로 초점을 돌린다(다른 카드에 있거나 접힌 완료된 항목이라 화면에 없으면 그대로 둔다).
    if (closedId) {
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(closedId)}"] .task-open`)?.focus({ preventScroll: true });
      });
    }
  }, [routeClose]);
  const closePanel = useCallback(() => setPanelOpen(false), []);
  const closeChat = useCallback(() => {
    setChatOpen(false);
    chatButtonRef.current?.focus({ preventScroll: true });
  }, []);
  const reloadBoard = useCallback(() => void load(), [load]);
  // 목록의 할 일 줄(체크항목)이 시트와 같은 방식으로 바꾸도록 내려 준다.
  const boardMutation = useMemo(() => ({ mutate, reload: reloadBoard, actor, settle }), [actor, mutate, reloadBoard, settle]);

  const toggleDone = useCallback((task: TaskView) => {
    const completed = task.completedAt === null;
    if (completed) settle(task.id);
    const op = completionOp(task.id, completed, actor);
    void mutate((current) => updateTaskIn(current, task.id, op.update), op.request, op.failMessage);
  }, [actor, mutate, settle]);

  // 목록에서 고친 제목·카드 이름: 화면을 먼저 바꾸고, 실패하면 mutate 가 되돌리고 토스트를 띄운다.
  const renameTask = useCallback((task: TaskView, title: string) => mutate(
    (current) => ({ ...current, tasks: current.tasks.map((item) => item.id === task.id ? { ...item, title } : item) }),
    () => sendJson(`/api/tasks/${task.id}`, "PATCH", { title }),
    "제목을 바꾸지 못했습니다.",
  ), [mutate]);
  // 나를 담당자로 넣기·빼기(단축키 Space). 시트의 담당 칸과 같은 PATCH(assigneeIds 전체). 멤버가 아니면(사이트 관리자) 담당이 될 수 없다.
  // 넣기·빼기는 그 순간의 화면 값(mutate 의 current)에서 계산하고, 같은 할 일의 요청이 끝나기 전에 다시 누르면 무시한다
  // (옛 값으로 두 번 "넣기"를 보내거나, 두 PATCH 가 뒤바뀌어 도착하지 않게).
  const assigning = useRef(new Set<string>());
  const toggleMe = useCallback(async (taskId: string) => {
    if (!data?.members.some((member) => member.id === actor.id)) {
      toast.show("프로젝트 멤버만 담당자가 될 수 있어요.", "info");
      return;
    }
    if (assigning.current.has(taskId)) return;
    assigning.current.add(taskId);
    // 그 순간의 화면에 그 할 일이 없으면(다른 곳에서 지워지거나 옮겨짐) 화면도 요청도 건드리지 않는다.
    // 빈 assigneeIds 를 보내면 옮겨 간 프로젝트의 담당이 모두 지워질 수 있다.
    let assigneeIds: string[] | null = null;
    try {
      await mutate(
        (current) => {
          const toggled = toggleAssigneeOnTask(current.tasks, taskId, actor);
          assigneeIds = toggled?.assigneeIds ?? null;
          return toggled ? { ...current, tasks: toggled.tasks } : current;
        },
        () => assigneeIds
          ? sendJson(`/api/tasks/${taskId}`, "PATCH", { assigneeIds })
          : Promise.resolve(new Response(null, { status: 204 })),
        "담당자를 바꾸지 못했습니다.",
      );
    } finally {
      assigning.current.delete(taskId);
    }
  }, [actor, data?.members, mutate, toast]);

  // 즐겨찾기 별: 화면을 먼저 바꾸고 실패하면 mutate 가 되돌린다.
  const toggleToday = useCallback((task: TaskView) => {
    if (!data?.viewer.membership) {
      toast.show("프로젝트 멤버만 오늘에 담을 수 있어요.", "info");
      return;
    }
    const op = todayOp(task.id, !task.inToday);
    void mutate((current) => updateTaskIn(current, task.id, op.update), op.request, op.failMessage);
  }, [data?.viewer.membership, mutate, toast]);

  const toggleFavorite = useCallback((on: boolean) => void mutate(
    (current) => ({ ...current, viewer: { ...current.viewer, isFavorite: on } }),
    () => sendJson(`/api/projects/${projectId}/favorite`, on ? "PUT" : "DELETE"),
    on ? "즐겨찾기에 넣지 못했습니다." : "즐겨찾기에서 빼지 못했습니다.",
  ), [mutate, projectId]);

  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const shortcutHandlers: BoardShortcutHandlers = {
    quickAdd(stageId) {
      const target = stageId ?? stages[0]?.id;
      const column = target ? boardEl?.querySelector<HTMLElement>(`[data-stage-id="${CSS.escape(target)}"]`) : null;
      if (!column) return;
      column.scrollIntoView({ block: "nearest", inline: "nearest" });
      // 이미 열려 있으면 그 입력칸으로, 아니면 "할 일 추가"를 누른다(QuickAdd 가 입력칸을 열고 초점을 준다).
      // 찾는 자리는 스타일 클래스가 아니라 data-shortcut 이다(CSS 이름을 바꿔도 단축키가 조용히 깨지지 않게).
      const input = column.querySelector<HTMLInputElement>('[data-shortcut="add-task-input"]');
      if (input) input.focus();
      else column.querySelector<HTMLButtonElement>('[data-shortcut="add-task"]')?.click();
    },
    search() {
      const input = boardEl?.querySelector<HTMLInputElement>('[data-shortcut="search"]');
      input?.focus();
      input?.select();
    },
    help: () => setHelpOpen(true),
    close() {
      if (chatOpen && isDesktop) closeChat();
      else if (document.activeElement instanceof HTMLElement && boardEl?.contains(document.activeElement)) document.activeElement.blur();
    },
    editTitle(taskId) {
      boardEl?.querySelector<HTMLButtonElement>(`[data-task-id="${CSS.escape(taskId)}"] [data-shortcut="title"]`)?.click();
    },
    toggleDone(taskId) {
      const task = tasksById.get(taskId);
      if (task) toggleDone(task);
    },
    toggleMe(taskId) {
      if (tasksById.has(taskId)) void toggleMe(taskId);
    },
    toggleToday(taskId) {
      const task = tasksById.get(taskId);
      if (task) toggleToday(task);
    },
    openDue(taskId) {
      if (!tasksById.has(taskId)) return;
      setDueFocusTask(taskId);
      void routeOpen(taskId);
    },
    open(taskId) {
      if (tasksById.has(taskId)) openTask(taskId);
    },
  };
  useBoardShortcuts(boardEl, { enabled: shortcutsOn, dragging: dnd.kind !== null, handlers: shortcutHandlers });

  const renameStage = useCallback((stage: StageView, name: string) => mutate(
    (current) => ({ ...current, stages: current.stages.map((item) => item.id === stage.id ? { ...item, name } : item) }),
    () => sendJson(`/api/stages/${stage.id}`, "PATCH", { name }),
    "카드 이름을 바꾸지 못했습니다.",
  ), [mutate]);

  if (!data) {
    return error ? (
      <section className="page-section">
        <div className="dashboard-empty">
          <h2>{error}</h2>
          <p>주소가 맞는지, 멤버로 초대됐는지 확인해 주세요.</p>
          <div className="board-error-actions">
            <button type="button" className="secondary-button" onClick={() => void load()}><RefreshCw size={16} aria-hidden="true" /> 다시 시도</button>
            <Link href="/projects" className="primary-button compact">프로젝트 목록</Link>
          </div>
        </div>
      </section>
    ) : (
      <div className="page-loading"><div className="spinner" /><p>프로젝트를 불러오는 중…</p></div>
    );
  }

  const filtered = filter.query.trim() !== "" || activeFilterCount(filter) > 0;
  // 대화를 닫아 둔 동안 남이 새 메시지를 쓰면 메시지 단추에 점을 찍는다(처음 불러온 때까지는 본 것으로 친다).
  const lastMessage = data.messages.at(-1);
  const seenMessage = chatOpen || seenMessageId === undefined ? lastMessage?.id ?? null : seenMessageId;
  if (seenMessage !== seenMessageId) setSeenMessageId(seenMessage);
  const newMessages = !chatOpen && lastMessage !== undefined && lastMessage.id !== seenMessage && lastMessage.author.id !== userId;
  const counts = Object.fromEntries(stages.map((stage) => [stage.id, visibleIds[stage.id]?.length ?? 0]));
  // 넘기기 전에는 주소로 연 할 일(?task=)의 단계, 없으면 첫 단계를 보여 준다(할 일을 닫아도 그 단계에 머문다).
  const initialStage = shownInitial ? stages.findIndex((stage) => stage.id === tasksById.get(shownInitial)?.stageId) : -1;
  const index = Math.min(Math.max(pagerIndex ?? Math.max(initialStage, 0), 0), Math.max(stages.length - 1, 0));
  const openedTask = openTaskId ? tasksById.get(openTaskId) : undefined;
  const activeTask = dnd.kind === "task" && dnd.activeId ? tasksById.get(dnd.activeId) : undefined;
  const activeStage = dnd.kind === "stage" && dnd.activeId ? stages.find((stage) => stage.id === dnd.activeId) : undefined;

  const listFor = (stage: StageView): TaskListProps => ({
    stage, taskIds: dnd.taskIdsFor(stage.id), doneIds: lists.done[stage.id] ?? [], settling, tasksById, members: data.members, dragKind: dnd.kind, filtered,
    onOpen: openTask, onToggleDone: toggleDone, onRename: renameTask, onRenameStage: renameStage,
  });

  return (
    <BoardMutationContext.Provider value={boardMutation}>
      <BoardLabelsContext.Provider value={labels}>
      <div ref={setBoardEl} className="project-board" data-board-bg={data.project.background}>
        {/* 머리 줄 하나: 뒤로 · 제목 · (데스크톱) 검색·필터 · 단추들. 폰은 검색·필터를 단추로 펼친다. */}
        <div className="board-bar">
          <Link href="/projects" className="board-back" aria-label="프로젝트 목록으로"><ChevronLeft size={22} /></Link>
          <div className="board-title" title={data.project.description ? `${data.project.title} — ${data.project.description}` : data.project.title}>
            <h1>{data.project.title}</h1>
            {data.project.description && <p>{data.project.description}</p>}
          </div>
          <BoardFilters filter={filter} onChange={setFilter} labels={labels} open={filtersOpen} />
          {shortcutsOn && (
            <button type="button" className="board-shortcut-hint" onClick={() => setHelpOpen(true)} aria-label="단축키 도움말" title="단축키 도움말 (?)">
              <kbd>?</kbd>
            </button>
          )}
          <BoardFilterToggle filter={filter} open={filtersOpen} onToggle={() => setFiltersOpen((open) => !open)} />
          <FavoriteButton className="board-members-button" on={data.viewer.isFavorite} title={data.project.title} onToggle={toggleFavorite} />
          <button
            ref={chatButtonRef}
            type="button"
            className="board-members-button board-chat-button"
            aria-pressed={isDesktop ? chatOpen : undefined}
            aria-label={newMessages ? "프로젝트 대화 · 새 메시지 있음" : "프로젝트 대화"}
            onClick={() => setChatOpen((open) => !open)}
          >
            <MessagesSquare size={18} aria-hidden="true" /><span className="board-chat-label">메시지</span>
            {newMessages && <span className="unread-dot" aria-hidden="true" />}
          </button>
          <button type="button" className="board-members-button" onClick={() => setPanelOpen(true)} aria-label={`멤버 ${data.members.length}명 · 프로젝트 정보`}>
            <Users size={18} aria-hidden="true" /><span>{data.members.length}</span>
          </button>
        </div>

        <MemberTabs filter={filter} onChange={setFilter} members={data.members} userId={userId} />

        <HeaderSlot>
          <PresenceAvatars users={viewers.filter((viewer) => viewer.id !== userId)} members={data.members} />
        </HeaderSlot>

        <div className="board-body">
          <DndContext
            id={`board-${projectId}`}
            sensors={dnd.sensors}
            collisionDetection={dnd.collisionDetection}
            // 폰에서는 끄는 동안 카드 본문이 옆으로 저절로 넘어가지 않게 한다(다른 카드로는 위쪽 탭에 놓아 옮긴다).
            autoScroll={isDesktop ? true : { threshold: { x: 0, y: 0.2 } }}
            accessibility={{ announcements: dnd.announcements, screenReaderInstructions: dnd.screenReaderInstructions }}
            onDragStart={dnd.onDragStart}
            onDragOver={dnd.onDragOver}
            onDragEnd={dnd.onDragEnd}
            onDragCancel={dnd.onDragCancel}
          >
            {isDesktop ? (
              <div ref={setColumnsEl} className="board-columns">
                {columnIds.map((_, gridCol) => (
                  <BoardGridColumn
                    key={gridCol}
                    projectId={projectId}
                    gridCol={gridCol}
                    stageIds={dnd.columnIdsFor(gridCol)}
                    dragKind={dnd.kind}
                    onAdded={() => void load()}
                  >
                    {dnd.columnIdsFor(gridCol).map((stageId) => {
                      const stage = stages.find((item) => item.id === stageId);
                      if (!stage) return null;
                      return (
                        <StageColumn
                          key={stage.id}
                          list={listFor(stage)}
                          count={counts[stage.id] ?? 0}
                          footer={<QuickAdd projectId={projectId} stageId={stage.id} stageName={stage.name} assigneeIds={newTaskAssignees} onCreated={() => void load()} />}
                        />
                      );
                    })}
                  </BoardGridColumn>
                ))}
              </div>
            ) : (
              <StagePager
                projectId={projectId} stages={stages} counts={counts} index={index} onIndexChange={setPagerIndex} dragKind={dnd.kind} listFor={listFor}
                addTask={(stage) => <QuickAdd projectId={projectId} stageId={stage.id} stageName={stage.name} assigneeIds={newTaskAssignees} onCreated={() => void load()} />}
                // 새 카드는 맨 끝에 생긴다 — 다시 불러온 뒤 그 카드(지금 개수 = 새 카드의 자리)로 넘어간다.
                onStageAdded={async () => { const added = stages.length; await load(); setPagerIndex(added); }}
              />
            )}
            <DragOverlay dropAnimation={null} modifiers={[belowFingerModifier]}>
              {activeTask && (
                <div className="task-card-overlay">
                  <TaskCard task={activeTask} members={data.members} onOpen={() => undefined} onToggleDone={() => undefined} onRename={async () => false} compact />
                </div>
              )}
              {activeStage && (
                <div className="stage-column-overlay">
                  <StageHeading stage={activeStage} count={counts[activeStage.id] ?? 0} />
                </div>
              )}
            </DragOverlay>
          </DndContext>
          {chatOpen && isDesktop && (
            <ProjectChat projectId={projectId} messages={data.messages} viewer={actor} mutate={mutate} reload={reloadBoard} variant="side" onClose={closeChat} />
          )}
        </div>

        {chatOpen && !isDesktop && (
          <ProjectChat projectId={projectId} messages={data.messages} viewer={actor} mutate={mutate} reload={reloadBoard} variant="panel" onClose={closeChat} />
        )}
        {panelOpen && <MembersPanel data={data} onClose={closePanel} onChanged={() => void load()} hold={hold} onOpenTask={(taskId) => { closePanel(); openTask(taskId); }} />}
        {openedTask && (
          <TaskSheet
            key={openedTask.id}
            task={openedTask}
            stages={stages}
            members={data.members}
            labels={labels}
            labelUsage={labelUsage}
            viewer={data.viewer}
            projectId={projectId}
            mutate={mutate}
            reload={reloadBoard}
            onClose={closeTask}
            onDraftStatus={route.setDraftStatus}
            focusField={dueFocusTask === openedTask.id ? "due" : undefined}
          />
        )}
        {helpOpen && <ShortcutHelp onClose={closeHelp} />}
      </div>
      </BoardLabelsContext.Provider>
    </BoardMutationContext.Provider>
  );
}
