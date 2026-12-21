import { expect, test } from "vitest";
import {
  isTypingTarget, SHORTCUT_HELP, shortcutAction, shortcutDecision, shortcutKey,
  type ShortcutContext, type ShortcutKeyInput,
} from "@/lib/board-shortcuts";

const key = (k: string, extra: Partial<ShortcutKeyInput> = {}): ShortcutKeyInput => ({
  key: k, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, composing: false, repeat: false, ...extra,
});
const ready: ShortcutContext = { enabled: true, typing: false, overlayOpen: false, dragging: false, hoveredTask: true };

test("shortcutKey: 영문 글자는 소문자로, 한글 자판(ㅜ·ㄷ…)은 자리(code)로 읽는다", () => {
  expect(shortcutKey(key("n"))).toBe("n");
  expect(shortcutKey(key("E"))).toBe("e");
  expect(shortcutKey(key("ㅜ", { code: "KeyN" }))).toBe("n");
  expect(shortcutKey(key("ㄷ", { code: "KeyE" }))).toBe("e");
  expect(shortcutKey(key("/", { code: "Slash" }))).toBe("/");
  expect(shortcutKey(key("?", { code: "Slash", shiftKey: true }))).toBe("?");
  expect(shortcutKey(key("/", { code: "Slash", shiftKey: true }))).toBe("?"); // Shift+/ 가 key "/" 로 오는 환경
  expect(shortcutKey(key(" ", { code: "Space" }))).toBe("space");
  expect(shortcutKey(key("Enter", { code: "Enter" }))).toBe("enter");
  expect(shortcutKey(key("Escape", { code: "Escape" }))).toBe("escape");
  expect(shortcutKey(key("ArrowDown", { code: "ArrowDown" }))).toBe(null);
  expect(shortcutKey(key("Tab", { code: "Tab" }))).toBe(null);
});

test("shortcutAction: 보드 전체 단축키 — n 빠른 추가, / 검색, ? 도움말, Esc 닫기(마우스가 할 일 위에 없어도)", () => {
  const free = { ...ready, hoveredTask: false };
  expect(shortcutAction(key("n"), free)).toBe("quick-add");
  expect(shortcutAction(key("/"), free)).toBe("search");
  expect(shortcutAction(key("?", { shiftKey: true }), free)).toBe("help");
  expect(shortcutAction(key("Escape"), free)).toBe("close");
});

test("shortcutAction: 마우스가 올라간 할 일에 — e 제목, c 완료, space 나를 담당, d 마감, Enter 상세", () => {
  expect(shortcutAction(key("e"), ready)).toBe("edit-title");
  expect(shortcutAction(key("c"), ready)).toBe("toggle-done");
  expect(shortcutAction(key(" ", { code: "Space" }), ready)).toBe("toggle-me");
  expect(shortcutAction(key("d"), ready)).toBe("open-due");
  expect(shortcutAction(key("Enter"), ready)).toBe("open");
  // 할 일 위에 없으면 아무것도 하지 않는다.
  const free = { ...ready, hoveredTask: false };
  for (const k of ["e", "c", " ", "d", "Enter"]) expect(shortcutAction(key(k), free)).toBe(null);
});

test("shortcutAction: 입력 중·IME 조합 중·Ctrl/Meta/Alt 조합·폰·창이 열린 동안·끄는 동안은 무시", () => {
  expect(shortcutAction(key("n"), { ...ready, typing: true })).toBe(null);
  expect(shortcutAction(key("Escape"), { ...ready, typing: true })).toBe(null);
  expect(shortcutAction(key("n", { composing: true }), ready)).toBe(null);
  expect(shortcutAction(key("n", { ctrlKey: true }), ready)).toBe(null);
  expect(shortcutAction(key("c", { metaKey: true }), ready)).toBe(null);
  expect(shortcutAction(key("e", { altKey: true }), ready)).toBe(null);
  expect(shortcutAction(key("n"), { ...ready, enabled: false })).toBe(null);
  expect(shortcutAction(key("n"), { ...ready, overlayOpen: true })).toBe(null);
  // 창(시트·대화 상자)은 Esc 를 스스로 받는다 — 보드가 한 번 더 닫지 않는다.
  expect(shortcutAction(key("Escape"), { ...ready, overlayOpen: true })).toBe(null);
  expect(shortcutAction(key(" "), { ...ready, dragging: true })).toBe(null);
});

test("shortcutAction: Shift 는 ? 에만 — Shift+N 등은 무시", () => {
  expect(shortcutAction(key("N", { shiftKey: true }), ready)).toBe(null);
  expect(shortcutAction(key("Enter", { shiftKey: true }), ready)).toBe(null);
  expect(shortcutAction(key("?", { shiftKey: true }), ready)).toBe("help");
});

test("shortcutAction: 마우스가 줄 위에 있으면 Space·Enter 는 그 줄의 단축키(마우스로 누른 단추에 초점이 남아 있어도)", () => {
  expect(shortcutAction(key(" "), ready)).toBe("toggle-me");
  expect(shortcutAction(key("Enter"), ready)).toBe("open");
  // 키보드로 다니는 중(화면 쪽이 hoveredTask=false)이면 Space·Enter 는 초점 있는 단추·끌기 손잡이에 그대로 간다.
  expect(shortcutAction(key(" "), { ...ready, hoveredTask: false })).toBe(null);
  expect(shortcutAction(key("Enter"), { ...ready, hoveredTask: false })).toBe(null);
});

test("shortcutDecision: 처음 누름은 실행, 누르고 있어 반복되는 키는 삼키기만(다음 줄 완료·담당 PATCH 연사·새 입력칸에 eee 방지)", () => {
  expect(shortcutDecision(key("c"), ready)).toEqual({ kind: "run", action: "toggle-done" });
  for (const k of ["c", " ", "e", "n", "d", "Enter", "/", "?", "Escape"]) {
    expect(shortcutDecision(key(k, { repeat: true }), ready)).toEqual({ kind: "swallow" });
  }
  // 단축키가 아니었을 키의 반복은 건드리지 않는다(입력 중·창·수정키·아무 키).
  expect(shortcutDecision(key("c", { repeat: true }), { ...ready, typing: true })).toBe(null);
  expect(shortcutDecision(key("c", { repeat: true }), { ...ready, overlayOpen: true })).toBe(null);
  expect(shortcutDecision(key("c", { repeat: true, ctrlKey: true }), ready)).toBe(null);
  expect(shortcutDecision(key("x", { repeat: true }), ready)).toBe(null);
  expect(shortcutDecision(key("x"), ready)).toBe(null);
  // 단축키로 눌러 아직 떼지 않은 키(held)의 반복은, 그 단축키가 연 입력칸에 초점이 가 있어도(typing) 삼킨다 — "eee"·"nnn" 방지.
  expect(shortcutDecision(key("e", { repeat: true }), { ...ready, typing: true, held: true })).toEqual({ kind: "swallow" });
  expect(shortcutDecision(key("n", { repeat: true }), { ...ready, typing: true, overlayOpen: true, held: true })).toEqual({ kind: "swallow" });
  // held 라도 반복이 아닌 새 누름은 보통 판정(입력 중이면 null).
  expect(shortcutDecision(key("e"), { ...ready, typing: true, held: true })).toBe(null);
  // shortcutAction 은 반복을 보지 않는다(반복이 "단축키였을" 키인지 가리는 데 쓴다).
  expect(shortcutAction(key("c", { repeat: true }), ready)).toBe("toggle-done");
});

test("isTypingTarget: 글을 쓰는 곳(입력칸·글 상자·선택 상자·편집 가능한 곳)만", () => {
  expect(isTypingTarget({ tag: "INPUT", type: "text", editable: false })).toBe(true);
  expect(isTypingTarget({ tag: "INPUT", type: "search", editable: false })).toBe(true);
  expect(isTypingTarget({ tag: "TEXTAREA", type: null, editable: false })).toBe(true);
  expect(isTypingTarget({ tag: "SELECT", type: null, editable: false })).toBe(true);
  expect(isTypingTarget({ tag: "DIV", type: null, editable: true })).toBe(true);
  expect(isTypingTarget({ tag: "INPUT", type: "checkbox", editable: false })).toBe(false);
  expect(isTypingTarget({ tag: "BUTTON", type: "button", editable: false })).toBe(false);
  expect(isTypingTarget({ tag: "BODY", type: null, editable: false })).toBe(false);
});

test("SHORTCUT_HELP: 도움말 창 목록에 모든 단축키가 있다", () => {
  const keys = SHORTCUT_HELP.flatMap((group) => group.items.map((item) => item.keys.join(" ")));
  for (const k of ["N", "/", "?", "Esc", "E", "C", "Space", "D", "Enter"]) expect(keys).toContain(k);
});

test("t: 마우스 아래 할 일을 오늘에 담는다(한글 자판도)", () => {
  expect(shortcutKey({ key: "t", code: "KeyT" })).toBe("t");
  expect(shortcutKey({ key: "ㅅ", code: "KeyT" })).toBe("t");
  const input = { key: "t", code: "KeyT", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, composing: false, repeat: false };
  const context = { enabled: true, typing: false, overlayOpen: false, dragging: false, hoveredTask: true };
  expect(shortcutAction(input, context)).toBe("toggle-today");
  expect(shortcutAction(input, { ...context, hoveredTask: false })).toBeNull();
});

test("도움말에 T 가 있다", () => {
  expect(SHORTCUT_HELP.flatMap((group) => group.items).some((item) => item.keys.includes("T"))).toBe(true);
});
