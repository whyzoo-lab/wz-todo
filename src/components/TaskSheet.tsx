"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowRightLeft, Check, ChevronLeft, History, MoreHorizontal, Sun, Trash2, X } from "lucide-react";
import { useDialog } from "@/components/DialogProvider";
import { MarkdownEditor } from "@/components/MarkdownEditor";
import { TaskChecklist } from "@/components/TaskChecklist";
import { TaskComments } from "@/components/TaskComments";
import { TaskHistory } from "@/components/TaskHistory";
import { TaskLabels } from "@/components/TaskLabels";
import { TaskSaveBar } from "@/components/TaskSaveBar";
import { AssigneeField, DueField, FileField, LinkField } from "@/components/TaskSheetFields";
import { TaskTransfer } from "@/components/TaskTransfer";
import { useToast } from "@/components/ToastProvider";
import { useKeyboardInset } from "@/components/useKeyboardInset";
import { useMediaQuery } from "@/components/useMediaQuery";
import type { Mutate } from "@/components/useProjectData";
import { useTaskActions } from "@/components/useTaskActions";
import { DISCARD_CONFIRM, useTaskDraft } from "@/components/useTaskDraft";
import { isImeComposing, sendJson } from "@/lib/client-api";
import { formatSeoulDateTime } from "@/lib/dates";
import { CONTENT_MAX, TITLE_MAX, type DraftField } from "@/lib/task-draft";
import { boardActor, completionOp, todayOp } from "@/lib/task-ops";
import type { LabelView, MemberView, ProjectPayload, StageView, TaskView } from "@/lib/types";

const CLOSE_DRAG_PX = 110; // 손잡이를 이만큼 아래로 끌면 닫는다
const PHONE_QUERY = "(max-width: 767px)";

type Props = {
  task: TaskView;
  stages: StageView[];
  members: MemberView[];
  /** 프로젝트 라벨과, 라벨마다 붙은 할 일 수(지우기 확인 문구용). */
  labels: LabelView[];
  labelUsage: Map<string, number>;
  viewer: ProjectPayload["viewer"];
  projectId: string;
  mutate: Mutate;
  reload(): void;
  /** 시트를 닫는다(저장하지 않은 변경은 시트가 먼저 묻는다). */
  onClose(): void;
  /** 저장하지 않은 변경·저장 중인지 보드에 알린다(뒤로 가기·다른 할 일 열기 때 보드가 묻거나 기다린다). */
  onDraftStatus(status: { dirty: boolean; saving: boolean }): void;
  /** 열자마자 초점을 둘 칸(단축키 `d` = 마감). 없으면 시트 자체. */
  focusField?: "due";
};

type View = "main" | "history" | "transfer";

const isTyping = (element: Element) => element.matches("input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select, [contenteditable=true]");

/** 손잡이를 아래로 끌어 닫기(폰). 놓을 때 충분히 내려갔으면 onClose. */
function useDragToClose(onClose: () => void) {
  const [offset, setOffset] = useState(0);
  const start = useRef<number | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button, select, input, a")) return;
    start.current = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (start.current !== null) setOffset(Math.max(0, event.clientY - start.current));
  };
  const onPointerUp = () => {
    if (start.current === null) return;
    start.current = null;
    if (offset > CLOSE_DRAG_PX) onClose();
    setOffset(0);
  };
  return { offset, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } };
}

/**
 * 할 일 시트. 폰: 아래에서 올라오는 시트(손잡이를 끌어 닫기, 최대 92dvh, 안에서 스크롤, 키보드 위로 올라감).
 * 데스크톱: 오른쪽 패널. 아래에 저장 막대(TaskSaveBar)가 붙어 있다.
 * 제목·본문·담당·마감·링크·카드는 초안(useTaskDraft)으로 고치고 "저장"(또는 Ctrl+S)을 눌러야 반영된다.
 * 완료 체크·라벨·체크리스트·댓글·첨부는 누르는 즉시 저장한다(화면을 먼저 바꾸고 실패하면 되돌린다 — useProjectData.mutate).
 * 저장하지 않은 변경이 있으면 닫기(X·Escape·바깥·끌어 닫기)·다른 프로젝트로 옮기기 전에 "저장하지 않은 변경을 버릴까요?" 묻는다.
 * Escape 로 닫는다(하위 화면이면 뒤로). 닫으면 ProjectBoard 가 카드로 초점을 돌린다.
 */
export function TaskSheet({ task, stages, members, labels, labelUsage, viewer, projectId, mutate, reload, onClose, onDraftStatus, focusField }: Props) {
  const dialog = useDialog();
  const toast = useToast();
  const actions = useTaskActions(task.id, mutate, reload);
  const sheetRef = useRef<HTMLElement>(null);
  const [view, setView] = useState<View>("main");
  const [menuOpen, setMenuOpen] = useState(false);
  const [editorFocused, setEditorFocused] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const keyboardInset = useKeyboardInset(isPhone);
  const actor = boardActor(members, viewer.userId);
  const done = task.completedAt !== null;
  // 담당자로 고를 수 있는 사람: 멤버 + 지금은 멤버가 아닌 담당자(드묾 — 빼지 않고 보여 준다).
  const people = useMemo(() => [
    ...members.map(({ id, name }) => ({ id, name })),
    ...task.assignees.filter((person) => !members.some((member) => member.id === person.id)),
  ], [members, task.assignees]);
  const draft = useTaskDraft(task, { actions, mutate, people, holdContent: editorFocused });
  const { dirty, saving, draft: fields } = draft;
  const changed = (field: DraftField) => draft.changed.includes(field);

  useEffect(() => { onDraftStatus({ dirty, saving }); }, [dirty, saving, onDraftStatus]);
  useEffect(() => () => onDraftStatus({ dirty: false, saving: false }), [onDraftStatus]);

  /**
   * 닫기 요청(X·Escape·바깥·끌어 닫기). 저장하지 않은 변경이 있으면 먼저 묻는다.
   * 저장 중에는 무시한다 — 곧 저장될 것을 "버릴까요?"라고 묻지 않게(저장이 끝나면 다시 닫으면 된다).
   */
  const asking = useRef(false);
  const requestClose = useCallback(async () => {
    if (asking.current || saving) return;
    if (dirty) {
      asking.current = true;
      try {
        if (!(await dialog.confirm(DISCARD_CONFIRM))) return;
      } finally {
        asking.current = false;
      }
    }
    onClose();
  }, [dialog, dirty, onClose, saving]);
  // 묻는 중에 시트가 사라지면(뒤로 가기로 다른 화면 등) 확인 창도 닫는다.
  useEffect(() => () => { if (asking.current) dialog.dismiss(); }, [dialog]);
  const drag = useDragToClose(() => void requestClose());

  // 키보드 처리기는 한 번 붙여 두고 최신 save 를 부른다.
  const saveRef = useRef(draft.save);
  useEffect(() => { saveRef.current = draft.save; });

  // 열리면 시트로 초점을 옮긴다(입력창이 아니라 — 폰에서 키보드가 바로 올라오지 않게). 단축키 `d` 로 열었으면 마감 칸으로.
  const focusFieldOnOpen = useRef(focusField);
  useEffect(() => {
    const due = focusFieldOnOpen.current === "due" ? sheetRef.current?.querySelector<HTMLInputElement>(`#${CSS.escape(`due-${task.id}`)}`) : null;
    if (due) {
      due.focus({ preventScroll: true });
      due.scrollIntoView({ block: "center" });
    } else {
      sheetRef.current?.focus({ preventScroll: true });
    }
  }, [task.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 확인 대화가 떠 있으면 그것만 닫힌다.
      if (document.querySelector('[role="alertdialog"]')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault(); // 브라우저의 "페이지 저장" 대신 이 할 일을 저장한다
        void saveRef.current();
        return;
      }
      if (event.key !== "Escape") return;
      if (menuOpen) setMenuOpen(false);
      else if (view !== "main") setView("main");
      else void requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen, requestClose, view]);

  /** 폰에서 입력창에 초점이 가면 키보드가 올라온 뒤 가운데로 끌어온다. */
  const revealFocused = (event: FocusEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (!isPhone || !isTyping(target)) return;
    window.setTimeout(() => target.scrollIntoView({ block: "center", behavior: "smooth" }), 300);
  };

  /** 하위 화면(이력·옮기기)으로. 초안은 그대로 남는다(돌아오면 편집기가 초안으로 다시 그려진다). */
  function openView(next: View) {
    setEditorFocused(false);
    setMenuOpen(false);
    setView(next);
  }

  function toggleDone() {
    const op = completionOp(task.id, !done, actor);
    void actions.change(op.update, op.request, op.failMessage);
  }

  const removeTask = (current: ProjectPayload) => ({ ...current, tasks: current.tasks.filter((item) => item.id !== task.id) });

  async function deleteTask() {
    setMenuOpen(false);
    const ok = await dialog.confirm({
      title: `‘${task.title}’ 할 일을 지울까요?`,
      message: "지운 할 일은 30일 동안 보관되고, 그동안 관리자가 되살릴 수 있어요.",
      confirmLabel: "삭제",
      tone: "danger",
    });
    if (!ok) return;
    // 곧 지울 할 일이니 저장하지 않은 초안은 묻지 않고 버린다.
    onClose();
    const deleted = await mutate(removeTask, () => actions.queued(() => sendJson(`/api/tasks/${task.id}`, "DELETE")), "할 일을 지우지 못했습니다.");
    if (deleted) toast.show("할 일을 지웠어요.", "success");
  }

  async function transfer(target: { projectId: string; projectTitle: string; stageId: string }) {
    // 초안은 함께 옮겨지지 않는다 — 버려도 되는지 먼저 묻는다.
    if (dirty && !(await dialog.confirm(DISCARD_CONFIRM))) return;
    setTransferring(true);
    const ok = await mutate(
      removeTask,
      () => actions.queued(() => sendJson(`/api/tasks/${task.id}/transfer`, "POST", { projectId: target.projectId, stageId: target.stageId })),
      "다른 프로젝트로 옮기지 못했습니다.",
    );
    setTransferring(false);
    if (!ok) return;
    toast.show(`‘${target.projectTitle}’ 프로젝트로 옮겼어요.`, "success");
    onClose();
  }

  const stage = stages.find((item) => item.id === fields.stageId);
  const sheetStyle = {
    transform: drag.offset > 0 ? `translateY(${drag.offset}px)` : undefined,
    marginBottom: keyboardInset || undefined,
    maxHeight: keyboardInset ? `calc(92dvh - ${keyboardInset}px)` : undefined,
  };

  return (
    <div className="task-sheet-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) void requestClose(); }}>
      <section
        ref={sheetRef}
        className={`task-sheet${drag.offset > 0 ? " is-dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`task-sheet-title-${task.id}`}
        tabIndex={-1}
        style={sheetStyle}
      >
        <div className="task-sheet-top" {...(isPhone ? drag.handlers : {})}>
          <span className="task-sheet-handle" aria-hidden="true" />
          <div className="task-sheet-bar">
            {view === "main" ? (
              <label className={`task-sheet-stage${changed("stageId") ? " is-changed" : ""}`}>
                <span className="stage-dot" style={{ background: stage?.color }} aria-hidden="true" />
                <span className="sr-only">카드</span>
                <select value={fields.stageId} onChange={(event) => draft.set("stageId", event.target.value)}>
                  {stages.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            ) : (
              <button type="button" className="sheet-back" onClick={() => setView("main")}><ChevronLeft size={18} aria-hidden="true" /> 할 일로</button>
            )}
            {view === "main" && viewer.membership && (
              <button
                type="button"
                className="sheet-today"
                aria-pressed={task.inToday}
                aria-label={task.inToday ? "오늘에서 빼기" : "오늘에 담기"}
                onClick={() => {
                  const op = todayOp(task.id, !task.inToday);
                  void actions.change(op.update, op.request, op.failMessage);
                }}
              >
                <Sun size={16} aria-hidden="true" /> 오늘
              </button>
            )}
            <div className="task-sheet-menu">
              <button type="button" className="icon-button" aria-label="더 보기" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
                <MoreHorizontal size={20} />
              </button>
              {menuOpen && (
                <div className="task-menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => openView("transfer")}>
                    <ArrowRightLeft size={16} aria-hidden="true" /> 다른 프로젝트로 옮기기
                  </button>
                  {task.canViewHistory && (
                    <button type="button" role="menuitem" onClick={() => openView("history")}>
                      <History size={16} aria-hidden="true" /> 수정 이력
                    </button>
                  )}
                  {task.canDelete && (
                    <button type="button" role="menuitem" className="is-danger" onClick={() => void deleteTask()}>
                      <Trash2 size={16} aria-hidden="true" /> 삭제
                    </button>
                  )}
                </div>
              )}
            </div>
            <button type="button" className="sheet-close" aria-label="할 일 닫기" onClick={() => void requestClose()}><X size={18} /></button>
          </div>
        </div>

        <div className="task-sheet-body" onFocus={revealFocused}>
          {view === "history" && (
            <>
              <h2 id={`task-sheet-title-${task.id}`} className="task-sheet-subtitle">수정 이력 · {task.title}</h2>
              <TaskHistory
                taskId={task.id}
                current={{
                  title: task.title, content: task.content, linkUrl: task.linkUrl, dueDate: task.dueDate, assignees: task.assignees,
                  checklist: task.checklist.map(({ text, done: checked }) => ({ text, done: checked })),
                  labels: labels.filter((label) => task.labelIds.includes(label.id)),
                }}
                onRestored={reload}
              />
            </>
          )}
          {view === "transfer" && (
            <>
              <h2 id={`task-sheet-title-${task.id}`} className="task-sheet-subtitle">다른 프로젝트로 옮기기 · {task.title}</h2>
              <TaskTransfer projectId={projectId} allProjects={viewer.isSiteAdmin} busy={transferring} onSubmit={(target) => void transfer(target)} />
            </>
          )}
          {view === "main" && (
            <>
              <div className={`task-sheet-title${changed("title") ? " is-changed" : ""}`}>
                <button type="button" className={`task-check${done ? " is-checked" : ""}`} role="checkbox" aria-checked={done} aria-label={done ? "완료 취소" : "완료로 표시"} onClick={toggleDone}>
                  <span className="task-check-box">{done && <Check size={15} strokeWidth={3} />}</span>
                </button>
                <h2 id={`task-sheet-title-${task.id}`} className="sr-only">{task.title}</h2>
                <textarea
                  className={done ? "is-done" : undefined}
                  value={fields.title}
                  rows={1}
                  maxLength={TITLE_MAX}
                  aria-label="제목"
                  enterKeyHint="done"
                  onChange={(event) => draft.set("title", event.target.value.replace(/\n/g, " "))}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || isImeComposing(event)) return;
                    event.preventDefault();
                    event.currentTarget.blur();
                  }}
                />
              </div>
              <p className="task-sheet-meta">
                {task.author.name} 님이 {formatSeoulDateTime(task.createdAt)}에 만듦
                {task.completedAt && task.completedBy && ` · ${task.completedBy.name} 님이 완료`}
              </p>

              <div className="sheet-fields">
                <AssigneeField people={people} value={fields.assigneeIds} changed={changed("assigneeIds")} onChange={(ids) => draft.set("assigneeIds", ids)} />
                <DueField taskId={task.id} value={fields.dueDate} changed={changed("dueDate")} onChange={(due) => draft.set("dueDate", due)} />
              </div>

              <TaskLabels task={task} labels={labels} projectId={projectId} actions={actions} mutate={mutate} usage={labelUsage} />

              <section
                className={`sheet-section sheet-content${changed("content") ? " is-changed" : ""}`}
                aria-label="내용"
                onFocus={() => setEditorFocused(true)}
                onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setEditorFocused(false); }}
              >
                <MarkdownEditor
                  key={draft.version}
                  name="content"
                  defaultValue={fields.content}
                  maxLength={CONTENT_MAX}
                  placeholder="내용을 적어 주세요"
                  ariaLabel="내용"
                  onChange={(content) => draft.set("content", content)}
                  onReady={(markdown) => draft.adoptEditor(task.content, markdown)}
                />
              </section>

              <TaskChecklist task={task} actions={actions} actor={actor} />

              <div className="sheet-fields">
                <LinkField taskId={task.id} value={fields.linkUrl} saved={task.linkUrl} changed={changed("linkUrl")} onChange={(link) => draft.set("linkUrl", link)} />
                <FileField task={task} actions={actions} />
              </div>

              <TaskComments task={task} actor={actor} actions={actions} members={members} />
            </>
          )}
        </div>
        {view === "main" && (
          <TaskSaveBar dirty={dirty} saving={draft.saving} problem={draft.problem} onSave={() => void draft.save()} onCancel={draft.reset} />
        )}
      </section>
    </div>
  );
}
