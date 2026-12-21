/**
 * 데스크톱 보드 단축키(Trello 처럼) 판정. DOM 을 만지지 않는 순수 함수만 둔다 — 화면 쪽은 `useBoardShortcuts`.
 */

export type ShortcutAction =
  | "quick-add" | "search" | "help" | "close"
  | "edit-title" | "toggle-done" | "toggle-me" | "toggle-today" | "open-due" | "open";

/**
 * keydown 에서 판정에 쓰는 것만 옮긴 값. composing = 한글 입력기가 글자를 조합하는 중(isImeComposing),
 * repeat = 키를 누르고 있어 자동으로 반복되는 keydown.
 */
export type ShortcutKeyInput = {
  key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; composing: boolean; repeat: boolean;
};

export type ShortcutContext = {
  /** 데스크톱(마우스 + 768px 이상)일 때만 켠다 — 폰에는 없다. */
  enabled: boolean;
  /** 초점이 글을 쓰는 곳(입력칸·글 상자·선택 상자·편집기)에 있다. */
  typing: boolean;
  /** 시트·대화 상자·패널(aria-modal) 같은 창이 떠 있다. */
  overlayOpen: boolean;
  /** 카드·할 일을 끄는 중(키보드 끌기는 Space·Enter·화살표·Esc 를 쓴다). */
  dragging: boolean;
  /**
   * 마우스가 할 일 줄 위에 있다. 키보드로 다니는 중(Tab)에는 화면 쪽이 false 로 둔다 — 그때 Space·Enter 는 초점 있는 단추·끌기 손잡이 몫이다.
   * 마우스가 줄 위에 있으면 초점이 어디 있든(마우스로 누른 단추에 남은 초점 포함) 그 줄에 먹는다.
   */
  hoveredTask: boolean;
  /** 이 키가 단축키로 눌린 뒤 아직 떼지 않았다(그 단축키가 연 입력칸에 초점이 가 있어도 반복을 삼키려고). */
  held?: boolean;
};

type ShortcutKey = "n" | "e" | "c" | "d" | "t" | "/" | "?" | "space" | "enter" | "escape";

const LETTERS = new Set(["n", "e", "c", "d", "t"]);

/**
 * 누른 키를 단축키 이름으로. 한글 자판(입력기가 한글 상태)에서는 key 가 "ㅜ" 같은 자모로 오므로 자판 자리(code)로 읽는다.
 * 단축키가 아닌 키는 null.
 */
export function shortcutKey(input: Pick<ShortcutKeyInput, "key" | "code"> & { shiftKey?: boolean }): ShortcutKey | null {
  const { key, code } = input;
  if (key === "Escape") return "escape";
  if (key === "Enter") return "enter";
  if (key === " " || code === "Space") return "space";
  // `?` 는 보통 Shift+/ 다. key 가 "/" 로 오는 환경(자동화·일부 자판)도 자리(Slash)+Shift 로 알아본다.
  if (key === "?" || (code === "Slash" && input.shiftKey)) return "?";
  if (key === "/") return "/";
  const letter = /^[a-z]$/i.test(key) ? key.toLowerCase() : /^Key([A-Z])$/.exec(code)?.[1].toLowerCase();
  return letter && LETTERS.has(letter) ? (letter as ShortcutKey) : null;
}

const BOARD_ACTIONS: Partial<Record<ShortcutKey, ShortcutAction>> = { n: "quick-add", "/": "search", "?": "help", escape: "close" };
const TASK_ACTIONS: Partial<Record<ShortcutKey, ShortcutAction>> = {
  e: "edit-title", c: "toggle-done", space: "toggle-me", t: "toggle-today", d: "open-due", enter: "open",
};

/**
 * 이 keydown 이 할 단축키(자동 반복인지는 보지 않는다 — 그것은 shortcutDecision). 아니면 null(브라우저·다른 처리기에 그대로 맡긴다).
 * 입력 중·IME 조합 중·Ctrl/Meta/Alt 조합·창이 떠 있는 동안·끄는 동안은 아무것도 하지 않는다. Shift 는 `?` 에만 쓴다.
 */
export function shortcutAction(input: ShortcutKeyInput, context: ShortcutContext): ShortcutAction | null {
  if (!context.enabled || context.typing || context.overlayOpen || context.dragging) return null;
  if (input.composing || input.ctrlKey || input.metaKey || input.altKey) return null;
  const name = shortcutKey(input);
  if (!name) return null;
  if (input.shiftKey && name !== "?") return null;
  const board = BOARD_ACTIONS[name];
  if (board) return board;
  if (!context.hoveredTask) return null;
  return TASK_ACTIONS[name] ?? null;
}

/** run = 그 단축키를 실행, swallow = 단축키였을 키의 자동 반복이라 아무것도 하지 않고 브라우저 기본 동작만 막는다. */
export type ShortcutDecision = { kind: "run"; action: ShortcutAction } | { kind: "swallow" };

/**
 * keydown 하나를 어떻게 할지. 단축키는 처음 누를 때만 실행한다 — 누르고 있으면 반복되는 keydown 이
 * 완료로 빠진 줄 밑으로 온 다음 줄까지 완료하거나, 담당 PATCH 를 연달아 보내거나, 방금 연 입력칸에 "eee" 를 쓴다.
 * 그런 반복은 삼킨다(기본 동작 — 글자 입력·스크롤 — 도 막는다). 단축키가 아니었을 키는 null(그대로 둔다).
 */
export function shortcutDecision(input: ShortcutKeyInput, context: ShortcutContext): ShortcutDecision | null {
  if (input.repeat && context.held) return { kind: "swallow" };
  const action = shortcutAction(input, context);
  if (!action) return null;
  return input.repeat ? { kind: "swallow" } : { kind: "run", action };
}

/** 초점이 있는 요소가 글을 쓰는 곳인가(체크 상자·단추 같은 input 은 아니다). tag 는 대문자 tagName. */
export function isTypingTarget(target: { tag: string; type: string | null; editable: boolean }): boolean {
  if (target.editable) return true;
  const tag = target.tag.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color", "image"].includes((target.type ?? "text").toLowerCase());
}

/** 도움말 창(`?`)에 보이는 목록. */
export const SHORTCUT_HELP: { title: string; items: { keys: string[]; label: string }[] }[] = [
  {
    title: "보드",
    items: [
      { keys: ["N"], label: "마우스가 올라간 카드(없으면 첫 카드)에 할 일 추가" },
      { keys: ["/"], label: "제목 검색 칸으로" },
      { keys: ["?"], label: "이 도움말" },
      { keys: ["Esc"], label: "열린 것 닫기" },
    ],
  },
  {
    title: "마우스가 올라간 할 일",
    items: [
      { keys: ["E"], label: "제목 바로 고치기" },
      { keys: ["C"], label: "완료 · 완료 취소" },
      { keys: ["Space"], label: "나를 담당자로 넣기 · 빼기" },
      { keys: ["T"], label: "오늘에 담기 · 빼기" },
      { keys: ["D"], label: "상세를 열고 마감 칸으로" },
      { keys: ["Enter"], label: "상세 열기" },
    ],
  },
];
