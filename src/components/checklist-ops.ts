import type { TaskActions } from "@/components/useTaskActions";
import { toggleChecklistItem } from "@/lib/board-view";
import { sendJson, uid } from "@/lib/client-api";
import type { ChecklistItem, TaskView, UserRef } from "@/lib/types";

// 체크리스트 요청: 할 일 시트(TaskChecklist)와 목록의 체크항목(TaskSubtasks)이 같이 쓴다 — 서버의 이력·알림 규칙도 같다
// (순서만 바꾸면 알림 없음). 모두 화면을 먼저 바꾸고, 실패하면 TaskActions.change 가 되돌리고 오류 토스트를 띄운다.

const TEMP_PREFIX = "tmp-";

/** 아직 서버 id 를 받지 못한(추가 중인) 항목 — 체크·이름 고치기·지우기를 막는다. */
export const isTempItem = (item: ChecklistItem) => item.id.startsWith(TEMP_PREFIX);

/** 항목 목록을 0..n-1 로 다시 매긴다(서버 renumberItems 와 같다). */
const renumber = (items: ChecklistItem[]) => items.map((item, position) => (item.position === position ? item : { ...item, position }));

export type ChecklistOps = {
  /** 맨 끝에 추가. 성공하면 새 id 를 받으려고 다시 불러온다. 실패하면 false(쓰던 글을 돌려줄 때 쓴다). */
  add(text: string): Promise<boolean>;
  toggle(item: ChecklistItem): Promise<boolean>;
  rename(item: ChecklistItem, text: string): Promise<boolean>;
  remove(item: ChecklistItem): Promise<boolean>;
  /** from → to 자리로 옮긴다(목록 안 index). */
  move(itemId: string, from: number, to: number): Promise<boolean>;
};

/** actor 는 마지막 항목을 체크해 할 일이 완료될 때 화면에 먼저 보일 "완료한 사람"이다(서버 규칙은 toggleChecklistItem 과 같다). */
export function checklistOps(task: TaskView, actions: TaskActions, actor: UserRef): ChecklistOps {
  const edit = (itemId: string, change: Partial<ChecklistItem>, fail: string) => actions.change(
    (current) => ({ ...current, checklist: current.checklist.map((item) => (item.id === itemId ? { ...item, ...change } : item)) }),
    () => sendJson(`/api/checklist/${itemId}`, "PATCH", change),
    fail,
  );

  return {
    async add(text) {
      const temp: ChecklistItem = { id: `${TEMP_PREFIX}${uid()}`, text, done: false, position: task.checklist.length };
      const ok = await actions.change(
        (current) => ({ ...current, checklist: [...current.checklist, { ...temp, position: current.checklist.length }] }),
        () => sendJson(`/api/tasks/${task.id}/checklist`, "POST", { text }),
        "체크리스트 항목을 추가하지 못했습니다.",
      );
      if (ok) actions.reload();
      return ok;
    },
    toggle: (item) => actions.change(
      (current) => toggleChecklistItem(current, item.id, actor, new Date().toISOString()),
      () => sendJson(`/api/checklist/${item.id}`, "PATCH", { done: !item.done }),
      "체크리스트 항목을 바꾸지 못했습니다.",
    ),
    rename: (item, text) => edit(item.id, { text }, "체크리스트 항목 이름을 바꾸지 못했습니다."),
    remove: (item) => actions.change(
      (current) => ({ ...current, checklist: renumber(current.checklist.filter((entry) => entry.id !== item.id)) }),
      () => sendJson(`/api/checklist/${item.id}`, "DELETE"),
      "체크리스트 항목을 지우지 못했습니다.",
    ),
    move: (itemId, from, to) => actions.change(
      (current) => {
        const next = [...current.checklist];
        const [moved] = next.splice(from, 1);
        if (moved) next.splice(to, 0, moved);
        return { ...current, checklist: renumber(next) };
      },
      () => sendJson(`/api/checklist/${itemId}`, "PATCH", { position: to }),
      "체크리스트 순서를 바꾸지 못했습니다.",
    ),
  };
}
