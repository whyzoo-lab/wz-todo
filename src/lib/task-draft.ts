// 할 일 시트의 초안 규칙(순수 계산). 브라우저와 테스트가 함께 쓴다.
// 제목·본문·담당·마감·링크·카드는 초안에 모았다가 "저장" 단추로 한 번에 보낸다(PATCH 한 번 + 카드가 바뀌면 move 한 번).

import type { TaskView } from "@/lib/types";

export const TITLE_MAX = 200;
export const CONTENT_MAX = 5000;

/** 초안. 입력창이 다루는 모양 그대로 둔다 — 없는 링크·마감은 빈 문자열. */
export type DraftFields = {
  title: string; content: string; linkUrl: string; dueDate: string; assigneeIds: string[]; stageId: string;
};
export type DraftField = keyof DraftFields;
const FIELDS: DraftField[] = ["title", "content", "linkUrl", "dueDate", "assigneeIds", "stageId"];

/** 저장할 때 보낼 PATCH 본문(바뀐 칸만). */
export type DraftPatch = { title?: string; content?: string; linkUrl?: string | null; dueDate?: string | null; assigneeIds?: string[] };

export function draftFromTask(task: Pick<TaskView, "title" | "content" | "linkUrl" | "dueDate" | "assignees" | "stageId">): DraftFields {
  return {
    title: task.title, content: task.content, linkUrl: task.linkUrl ?? "", dueDate: task.dueDate ?? "",
    assigneeIds: task.assignees.map((person) => person.id), stageId: task.stageId,
  };
}

function httpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** 서버가 저장하는 링크 모양(http·https 면 URL 표준형 — 끝의 / 등). 그 밖에는 앞뒤 공백만 뺀다. */
export function canonicalLink(raw: string): string {
  const trimmed = raw.trim();
  return trimmed ? httpUrl(trimmed) ?? trimmed : "";
}

const sortedIds = (ids: string[]) => [...new Set(ids)].sort().join("\n");

/** 서버가 저장하는 모양으로 맞춘 값 — 둘을 비교할 때 쓴다. */
function key(field: DraftField, fields: DraftFields): string {
  switch (field) {
    case "title":
    case "content":
      return fields[field].trim();
    case "linkUrl":
      return canonicalLink(fields.linkUrl);
    case "assigneeIds":
      return sortedIds(fields.assigneeIds);
    default:
      return fields[field];
  }
}

const sameField = (field: DraftField, a: DraftFields, b: DraftFields) => key(field, a) === key(field, b);

/** 초안에서 바뀐 칸들(서버가 저장하는 모양으로 비교 — 공백만 다르거나 담당 순서만 다르면 바뀐 게 아니다). */
export function changedFields(draft: DraftFields, base: DraftFields): DraftField[] {
  return FIELDS.filter((field) => !sameField(field, draft, base));
}

/**
 * 서버 값이 바뀌었을 때 초안을 맞춘다(칸마다).
 * - 내가 고치지 않은 칸(초안 = 기준)은 서버 값을 따라간다(followed 에 담는다).
 * - 내가 고친 칸은 초안을 그대로 두고 기준만 서버 값으로 옮긴다 — 저장하면 내 값이 들어간다.
 * - held 인 칸(본문 편집기에 초점·저장 중)은 기준과 초안 모두 그대로 둔다 — 풀린 뒤 다시 맞춘다.
 * 바뀔 것이 없으면 null.
 */
export function mergeServer(
  state: { base: DraftFields; draft: DraftFields },
  server: DraftFields,
  held: (field: DraftField) => boolean,
): { base: DraftFields; draft: DraftFields; followed: DraftField[] } | null {
  const base = { ...state.base };
  const draft = { ...state.draft };
  const followed: DraftField[] = [];
  let touched = false;
  for (const field of FIELDS) {
    if (sameField(field, server, state.base) || held(field)) continue;
    touched = true;
    if (sameField(field, state.draft, state.base)) {
      (draft as Record<DraftField, unknown>)[field] = server[field];
      followed.push(field);
    }
    (base as Record<DraftField, unknown>)[field] = server[field];
  }
  return touched ? { base, draft, followed } : null;
}

/**
 * 본문 편집기가 서버 본문(raw)을 읽어 들여 다시 쓴 모양(editor). 편집기는 마크다운을 자기 방식으로 다시 쓴다
 * (`*` 목록 → `-`, `1)` → `1.`, 빈 줄·escape 등) — 그 차이를 "바뀜"으로 보지 않으려고, 서버 본문이 raw 그대로인 동안은 editor 모양을 기준으로 쓴다.
 */
export type ContentAlias = { raw: string; editor: string } | null;

/** 초안이 비교할 서버 값. 서버 본문이 별칭의 raw 와 같으면 편집기 모양으로 바꿔 둔다. */
export function serverFields(
  task: Pick<TaskView, "title" | "content" | "linkUrl" | "dueDate" | "assignees" | "stageId">,
  alias: ContentAlias,
): DraftFields {
  const fields = draftFromTask(task);
  if (alias && alias.raw === fields.content) fields.content = alias.editor;
  return fields;
}

export type DraftState = { base: DraftFields; draft: DraftFields; alias: ContentAlias };

/**
 * 편집기가 처음 그린 본문(editorForm)을 받아 들인다: 사용자가 본문을 고치지 않았으면(초안 = 기준) 기준·초안의 본문을 편집기 모양으로 바꾸고
 * 서버 본문(raw)과 짝지어 둔다. 고친 본문이 있거나 이미 그 모양이면 null.
 */
export function adoptEditorContent(state: DraftState, raw: string, editorForm: string): DraftState | null {
  if (state.draft.content !== state.base.content) return null;
  if (state.base.content === editorForm && (raw === editorForm || (state.alias?.raw === raw && state.alias.editor === editorForm))) return null;
  return {
    base: { ...state.base, content: editorForm },
    draft: { ...state.draft, content: editorForm },
    alias: raw === editorForm ? null : { raw, editor: editorForm },
  };
}

/** 저장할 것: 바뀐 칸만 담은 PATCH 본문(없으면 null)과 옮길 카드(안 바뀌었으면 null). */
export function savePlan(draft: DraftFields, base: DraftFields): { patch: DraftPatch | null; stageId: string | null } {
  const patch: DraftPatch = {};
  const changed = changedFields(draft, base);
  for (const field of changed) {
    if (field === "title" || field === "content") patch[field] = draft[field].trim();
    else if (field === "linkUrl") patch.linkUrl = canonicalLink(draft.linkUrl) || null;
    else if (field === "dueDate") patch.dueDate = draft.dueDate || null;
    else if (field === "assigneeIds") patch.assigneeIds = [...new Set(draft.assigneeIds)];
  }
  return {
    patch: Object.keys(patch).length > 0 ? patch : null,
    stageId: changed.includes("stageId") ? draft.stageId : null,
  };
}

type PatchTarget = Pick<TaskView, "title" | "content" | "linkUrl" | "dueDate" | "assignees">;

/** 저장한 값을 할 일에 미리 입힌다(보드의 낙관적 반영). 담당자 이름은 people 에서 찾고, 모르는 id 는 뺀다. */
export function applyDraftPatch<T extends PatchTarget>(task: T, patch: DraftPatch, people: { id: string; name: string }[]): T {
  const next = { ...task };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.content !== undefined) next.content = patch.content;
  if (patch.linkUrl !== undefined) next.linkUrl = patch.linkUrl;
  if (patch.dueDate !== undefined) next.dueDate = patch.dueDate;
  if (patch.assigneeIds !== undefined) {
    next.assignees = patch.assigneeIds.flatMap((id) => people.filter((person) => person.id === id).slice(0, 1).map(({ name }) => ({ id, name })));
  }
  return next;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 2000~2099 년의 실제 날짜인지. date 입력은 연도를 한 자리씩 치면 0002-…, 0020-… 같은 값도 내놓는다 —
 * 그런 값을 저장하지 않으려고 본다.
 */
export function isPlausibleDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 2000 || year > 2099) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * 저장을 막는 문제(한국어 문구). 없으면 null. 사용자가 바꾼 칸만 본다 —
 * 서버에 이미 있는 값(예: 2000~2099 밖의 마감)이 다른 칸을 고쳐 저장하는 것을 막지 않게.
 */
export function draftProblem(draft: DraftFields, base: DraftFields): string | null {
  const changed = new Set(changedFields(draft, base));
  if (changed.has("title") && !draft.title.trim()) return "제목을 입력해 주세요.";
  const length = draft.content.trim().length;
  if (changed.has("content") && length > CONTENT_MAX) {
    return `본문은 ${CONTENT_MAX.toLocaleString("ko-KR")}자까지예요(지금 ${length.toLocaleString("ko-KR")}자).`;
  }
  const link = draft.linkUrl.trim();
  if (changed.has("linkUrl") && link && !httpUrl(link)) return "링크는 http(s):// 로 시작해야 해요.";
  if (changed.has("dueDate") && draft.dueDate && !isPlausibleDate(draft.dueDate)) return "마감일을 확인해 주세요.";
  return null;
}
