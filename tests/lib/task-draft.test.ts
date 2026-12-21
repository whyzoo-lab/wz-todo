import { expect, test } from "vitest";
import {
  adoptEditorContent, applyDraftPatch, canonicalLink, changedFields, draftFromTask, draftProblem, isPlausibleDate, mergeServer, savePlan, serverFields, type DraftFields,
} from "@/lib/task-draft";

const base: DraftFields = {
  title: "회의 준비", content: "안건 정리", linkUrl: "", dueDate: "2026-10-30", assigneeIds: ["u1", "u2"], stageId: "s1",
};
const none = () => false;

test("draftFromTask: null link·due become empty strings, assignees become ids", () => {
  expect(draftFromTask({
    title: "a", content: "b", linkUrl: null, dueDate: null, stageId: "s9",
    assignees: [{ id: "u2", name: "둘" }, { id: "u1", name: "하나" }],
  })).toEqual({ title: "a", content: "b", linkUrl: "", dueDate: "", assigneeIds: ["u2", "u1"], stageId: "s9" });
});

test("changedFields: nothing changed → clean", () => {
  expect(changedFields({ ...base }, base)).toEqual([]);
});

test("changedFields: compares the way the server saves (trim, link canonical form, assignee set)", () => {
  // 앞뒤 공백만 다르면 바뀐 게 아니다(서버가 뺀다).
  expect(changedFields({ ...base, title: " 회의 준비  ", content: "안건 정리\n" }, base)).toEqual([]);
  // 담당자 순서만 다르면 같은 사람들이다.
  expect(changedFields({ ...base, assigneeIds: ["u2", "u1"] }, base)).toEqual([]);
  // 서버는 링크를 URL 표준형으로 저장한다(끝의 / 등).
  expect(changedFields({ ...base, linkUrl: "https://example.com/" }, { ...base, linkUrl: "https://example.com/" })).toEqual([]);
  expect(changedFields({ ...base, linkUrl: " https://example.com " }, { ...base, linkUrl: "https://example.com/" })).toEqual([]);
});

test("changedFields: lists each field that really changed", () => {
  const draft = { ...base, title: "회의 끝", dueDate: "", assigneeIds: ["u1"], stageId: "s2" };
  expect(changedFields(draft, base)).toEqual(["title", "dueDate", "assigneeIds", "stageId"]);
  expect(changedFields({ ...base, content: "새 안건", linkUrl: "https://a.kr" }, base)).toEqual(["content", "linkUrl"]);
});

test("canonicalLink: valid http(s) links take the URL standard form, others are just trimmed", () => {
  expect(canonicalLink("  https://example.com  ")).toBe("https://example.com/");
  expect(canonicalLink("")).toBe("");
  expect(canonicalLink(" example.com ")).toBe("example.com");
  expect(canonicalLink("javascript:alert(1)")).toBe("javascript:alert(1)");
});

test("mergeServer: same server values → nothing to do", () => {
  expect(mergeServer({ base, draft: { ...base, title: "고치는 중" } }, { ...base }, none)).toBeNull();
});

test("mergeServer: follows someone else's change on fields I have not touched", () => {
  const server = { ...base, dueDate: "2026-11-01", content: "다른 사람이 고친 안건" };
  const merged = mergeServer({ base, draft: { ...base } }, server, none);
  expect(merged?.draft).toEqual(server);
  expect(merged?.base).toEqual(server);
  expect(merged?.followed).toEqual(["content", "dueDate"]);
});

test("mergeServer: keeps my draft on fields I changed, follows the rest (per field)", () => {
  const draft = { ...base, title: "내가 고친 제목" };
  const server = { ...base, title: "남이 고친 제목", dueDate: "2026-11-01" };
  const merged = mergeServer({ base, draft }, server, none);
  expect(merged?.draft).toEqual({ ...base, title: "내가 고친 제목", dueDate: "2026-11-01" });
  expect(merged?.base).toEqual(server);
  expect(merged?.followed).toEqual(["dueDate"]);
  // 내 제목은 여전히 바뀐 것으로 남는다 → 저장하면 내 제목이 들어간다.
  expect(changedFields(merged!.draft, merged!.base)).toEqual(["title"]);
});

test("mergeServer: after my own save lands, the draft is clean (trimmed values compare equal)", () => {
  const draft = { ...base, title: "새 제목 ", linkUrl: "https://a.kr" };
  const server = { ...base, title: "새 제목", linkUrl: "https://a.kr/" };
  const merged = mergeServer({ base, draft }, server, none);
  expect(merged).not.toBeNull();
  expect(changedFields(merged!.draft, merged!.base)).toEqual([]);
});

test("mergeServer: held fields (focused body editor, saving) keep both base and draft as they were", () => {
  const server = { ...base, content: "남이 고친 안건", dueDate: "2026-11-01" };
  const merged = mergeServer({ base, draft: { ...base } }, server, (field) => field === "content");
  expect(merged?.draft.content).toBe("안건 정리");
  expect(merged?.base.content).toBe("안건 정리");
  expect(merged?.draft.dueDate).toBe("2026-11-01");
  expect(merged?.followed).toEqual(["dueDate"]);
  // 모든 칸을 붙잡으면 바뀌는 게 없다.
  expect(mergeServer({ base, draft: { ...base } }, server, () => true)).toBeNull();
});

test("savePlan: one PATCH with only the changed fields, normalized like the server", () => {
  const draft = { ...base, title: "  새 제목 ", linkUrl: " https://a.kr ", dueDate: "", assigneeIds: ["u3"] };
  expect(savePlan(draft, base)).toEqual({
    patch: { title: "새 제목", linkUrl: "https://a.kr/", dueDate: null, assigneeIds: ["u3"] },
    stageId: null,
  });
});

test("savePlan: a cleared link is null; content is trimmed", () => {
  expect(savePlan({ ...base, linkUrl: "", content: " 새 안건\n" }, { ...base, linkUrl: "https://a.kr/" })).toEqual({
    patch: { content: "새 안건", linkUrl: null },
    stageId: null,
  });
});

test("savePlan: a card change is a separate move; no PATCH when only the card changed", () => {
  expect(savePlan({ ...base, stageId: "s2" }, base)).toEqual({ patch: null, stageId: "s2" });
  expect(savePlan({ ...base, stageId: "s2", title: "새" }, base)).toEqual({ patch: { title: "새" }, stageId: "s2" });
  expect(savePlan({ ...base }, base)).toEqual({ patch: null, stageId: null });
});

test("draftProblem: blocks saving with a Korean message (only for fields the user changed)", () => {
  expect(draftProblem(base, base)).toBeNull();
  expect(draftProblem({ ...base, title: "   " }, base)).toBe("제목을 입력해 주세요.");
  expect(draftProblem({ ...base, content: "가".repeat(5001) }, base)).toMatch(/5,000자/);
  expect(draftProblem({ ...base, content: ` ${"가".repeat(5000)} ` }, base)).toBeNull();
  expect(draftProblem({ ...base, linkUrl: "example.com" }, base)).toMatch(/http/);
  expect(draftProblem({ ...base, linkUrl: "" }, base)).toBeNull();
  expect(draftProblem({ ...base, dueDate: "0002-10-30" }, base)).toMatch(/마감일/);
  expect(draftProblem({ ...base, dueDate: "" }, base)).toBeNull();
});

test("draftProblem: a due date the server already holds (outside 2000–2099) does not block an unrelated edit", () => {
  const old = { ...base, dueDate: "1999-12-31" };
  expect(draftProblem({ ...old, title: "다른 제목" }, old)).toBeNull();
  // 사용자가 그 이상한 날짜로 바꾼 것이면 막는다.
  expect(draftProblem({ ...base, dueDate: "1999-12-31" }, base)).toMatch(/마감일/);
});

test("serverFields: uses the editor's form of the body while the server text is the one the editor rewrote", () => {
  const raw = ["* 하나", "* 둘"].join("\n");
  const editor = ["- 하나", "- 둘"].join("\n");
  const task = { title: "a", content: raw, linkUrl: null, dueDate: null, stageId: "s1", assignees: [] };
  expect(serverFields(task, null).content).toBe(raw);
  expect(serverFields(task, { raw, editor }).content).toBe(editor);
  // 서버 본문이 바뀌면(남의 수정·내 저장) 옛 별칭은 쓰지 않는다.
  expect(serverFields({ ...task, content: "새 본문" }, { raw, editor }).content).toBe("새 본문");
});

test("adoptEditorContent: an untouched body takes the editor's serialization as its baseline (no false 바뀜)", () => {
  const state = { base: { ...base, content: "* 하나" }, draft: { ...base, content: "* 하나" }, alias: null };
  const next = adoptEditorContent(state, "* 하나", "- 하나");
  expect(next).toEqual({ base: { ...base, content: "- 하나" }, draft: { ...base, content: "- 하나" }, alias: { raw: "* 하나", editor: "- 하나" } });
  expect(changedFields(next!.draft, next!.base)).toEqual([]);
  // 별칭을 쓰면 서버 값과 기준이 같아 따라갈 것이 없다(편집기를 다시 그리지 않는다 — 되풀이 없음).
  const server = serverFields({ title: base.title, content: "* 하나", linkUrl: null, dueDate: base.dueDate, stageId: "s1", assignees: [{ id: "u1", name: "" }, { id: "u2", name: "" }] }, next!.alias);
  expect(mergeServer(next!, server, none)).toBeNull();
});

test("adoptEditorContent: leaves a body the user already changed alone, and does nothing when already adopted", () => {
  const dirty = { base: { ...base, content: "* 하나" }, draft: { ...base, content: "- 하나 고침" }, alias: null };
  expect(adoptEditorContent(dirty, "* 하나", "- 하나 고침")).toBeNull();
  const adopted = { base: { ...base, content: "- 하나" }, draft: { ...base, content: "- 하나" }, alias: { raw: "* 하나", editor: "- 하나" } };
  expect(adoptEditorContent(adopted, "* 하나", "- 하나")).toBeNull();
  // 이미 같은 모양이면 별칭 없이 그대로.
  const plain = { base, draft: { ...base }, alias: null };
  expect(adoptEditorContent(plain, base.content, base.content)).toBeNull();
});

test("isPlausibleDate: real dates in 2000–2099 only (date inputs emit 0002-…, 0020-… while typing a year)", () => {
  expect(isPlausibleDate("2026-10-30")).toBe(true);
  expect(isPlausibleDate("2099-12-31")).toBe(true);
  expect(isPlausibleDate("0002-10-30")).toBe(false);
  expect(isPlausibleDate("0202-10-30")).toBe(false);
  expect(isPlausibleDate("2026-02-30")).toBe(false);
  expect(isPlausibleDate("20260-01-01")).toBe(false);
  expect(isPlausibleDate("")).toBe(false);
});

test("applyDraftPatch: puts the saved values on the task for the optimistic board update", () => {
  const task = {
    id: "t1", title: "옛 제목", content: "옛 내용", linkUrl: null, dueDate: null,
    assignees: [{ id: "u1", name: "하나" }], stageId: "s1",
  };
  const people = [{ id: "u1", name: "하나" }, { id: "u2", name: "둘" }];
  expect(applyDraftPatch(task, { title: "새 제목", dueDate: "2026-11-01", assigneeIds: ["u2", "u9"] }, people)).toEqual({
    ...task, title: "새 제목", dueDate: "2026-11-01", assignees: [{ id: "u2", name: "둘" }],
  });
  expect(applyDraftPatch(task, { linkUrl: "https://a.kr/", content: "" }, people)).toEqual({ ...task, linkUrl: "https://a.kr/", content: "" });
});
