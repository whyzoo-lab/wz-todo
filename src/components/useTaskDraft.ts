"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/ToastProvider";
import type { Mutate } from "@/components/useProjectData";
import type { TaskActions } from "@/components/useTaskActions";
import { applyTaskMove } from "@/lib/board-view";
import { sendJson } from "@/lib/client-api";
import {
  adoptEditorContent, applyDraftPatch, changedFields, draftProblem, mergeServer, savePlan, serverFields,
  type DraftField, type DraftFields, type DraftState,
} from "@/lib/task-draft";
import type { TaskView, UserRef } from "@/lib/types";

/** 저장하지 않은 변경이 있는 채로 시트를 닫거나 다른 할 일로 넘어갈 때 묻는 말(시트와 보드가 함께 쓴다). */
export const DISCARD_CONFIRM = {
  title: "저장하지 않은 변경을 버릴까요?",
  message: "고친 내용은 아직 저장되지 않았어요. 버리면 되돌릴 수 없어요.",
  confirmLabel: "버리기",
  cancelLabel: "계속 고치기",
  tone: "danger",
} as const;

type Options = {
  actions: TaskActions;
  mutate: Mutate;
  /** 담당자로 고를 수 있는 사람(이름을 찾는 데 쓴다). */
  people: UserRef[];
  /** 본문 편집기에 초점이 있다 — 편집기는 값을 바로 넣을 수 없어 새로 그려야 하므로 그동안 남의 본문 변경을 미룬다. */
  holdContent: boolean;
};

/**
 * 할 일 시트의 초안: 제목·본문·담당·마감·링크·카드. 고치면 초안만 바뀌고 "저장"(save)을 눌러야 서버로 간다.
 * 저장 = PATCH 한 번(바뀐 칸만) + 카드가 바뀌었으면 move 한 번. 실패하면 초안은 그대로 남는다.
 *
 * 서버 값이 바뀌면(남의 수정·실시간 갱신) 내가 고치지 않은 칸만 따라간다(task-draft.mergeServer). 저장 중에는 따라가지 않는다 —
 * 실패해 보드가 되돌아가도 초안이 옛 값으로 덮이지 않게. version 은 본문을 서버 값이나 취소로 바꿀 때마다 는다(편집기를 새로 그린다).
 * 본문의 기준은 편집기가 처음 그린 모양이다(adoptEditor — 편집기가 마크다운을 다시 써도 "바뀜"이 되지 않게, task-draft.ContentAlias).
 * 고친 것이 있으면 브라우저를 떠나기 전에 묻는다(beforeunload).
 */
export function useTaskDraft(task: TaskView, { actions, mutate, people, holdContent }: Options) {
  const toast = useToast();
  const [state, setState] = useState<DraftState>(() => {
    const initial = serverFields(task, null);
    return { base: initial, draft: initial, alias: null };
  });
  const server = serverFields(task, state.alias);
  const [version, setVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false); // 다시 그리기 전에 두 번 눌러도(단추 + Ctrl+S) 한 번만 보낸다

  // 서버 값 따라가기(렌더 중 상태 맞추기). 따라갈 것이 없으면 null 이라 다시 그려도 멈춘다.
  const merged = mergeServer(state, server, (field) => saving || (field === "content" && holdContent));
  if (merged) {
    setState({ base: merged.base, draft: merged.draft, alias: state.alias });
    if (merged.followed.includes("content")) setVersion((current) => current + 1);
  }

  const { draft, base } = state;
  const changed = changedFields(draft, base);
  const dirty = changed.length > 0;
  const problem = dirty ? draftProblem(draft, base) : null;

  const set = useCallback(<F extends DraftField>(field: F, value: DraftFields[F]) => {
    setState((current) => ({ ...current, draft: { ...current.draft, [field]: value } }));
  }, []);

  /** 편집기가 처음 그린 본문(서버 본문 raw 를 읽어 다시 쓴 모양)을 본문의 기준으로 받아 들인다. */
  const adoptEditor = useCallback((raw: string, editorForm: string) => {
    setState((current) => adoptEditorContent(current, raw, editorForm) ?? current);
  }, []);

  /** 초안을 버리고 서버 값으로 돌린다. */
  function reset() {
    setState((current) => ({ ...current, draft: current.base }));
    setVersion((current) => current + 1);
  }

  async function save(): Promise<boolean> {
    if (inFlight.current || !dirty || problem) return false;
    const { patch, stageId } = savePlan(draft, base);
    inFlight.current = true;
    setSaving(true);
    let ok = true;
    try {
      if (patch) {
        ok = await actions.change(
          (current) => applyDraftPatch(current, patch, people),
          () => sendJson(`/api/tasks/${task.id}`, "PATCH", patch),
          "변경을 저장하지 못했어요. 고친 내용은 그대로 있으니 다시 저장해 주세요.",
        );
      }
      if (ok && stageId) {
        ok = await mutate(
          (current) => ({ ...current, tasks: applyTaskMove(current.tasks, current.stages, task.id, { stageId }) }),
          () => actions.queued(() => sendJson(`/api/tasks/${task.id}/move`, "POST", { stageId })),
          "카드를 옮기지 못했어요.",
        );
        // 앞의 PATCH 는 이미 저장됐다 — 무엇이 남았는지 알린다(남은 카드 변경은 초안에 그대로 있다).
        if (!ok && patch) toast.show("다른 변경은 저장했어요. 카드 이동만 저장되지 않았어요 — 다시 저장해 주세요.", "info", 5000);
      }
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
    if (ok) toast.show("저장했어요", "success");
    return ok;
  }

  // 고친 것이 있으면 새로 고침·창 닫기·다른 사이트로 떠나기 전에 브라우저가 묻는다.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  return { draft, changed, dirty, problem, saving, version, set, reset, save, adoptEditor };
}
