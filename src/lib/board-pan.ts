/**
 * 데스크톱 보드의 "배경 끌어 이동"(Trello 처럼) 판정과 계산. DOM 을 만지지 않는 순수 함수만 둔다 — 화면 쪽은 `useDragToPan`.
 */

/** 눌린 곳에서 열 영역(스크롤 상자)까지 거슬러 올라간 요소 하나(스크롤 상자 자신은 빼고, 눌린 요소부터). */
export type PanPathNode = {
  tag: string;
  classes: readonly string[];
  role: string | null;
  /** contenteditable 등 글을 고칠 수 있는 곳. */
  editable: boolean;
  /** `data-no-pan` — 이 아래에서는 끌기를 시작하지 않는다(따로 막아야 할 곳의 탈출구). */
  noPan: boolean;
};

export type PanPointer = { button: number; pointerType: string; isPrimary: boolean };

/** 누르면 제 할 일이 있는 요소(그 위에서는 원래 동작). */
const INTERACTIVE_TAGS = new Set(["button", "a", "input", "textarea", "select", "label", "summary", "option", "img", "video", "audio", "iframe"]);
const INTERACTIVE_ROLES = new Set(["button", "checkbox", "link", "textbox", "menuitem", "option", "tab", "switch", "slider", "combobox", "dialog"]);
/** 보드 위의 물건 — 카드(단계)와 할 일 줄. 그 안의 빈 곳(여백·"아직 할 일이 없어요")도 배경이 아니다. */
const BOARD_ITEM_CLASSES = ["stage-column", "task-card", "task-card-slot"];

/**
 * 끌기를 시작해도 되는가: 마우스 왼쪽 버튼(주 포인터)으로 빈 배경을 눌렀을 때만.
 * 손가락·펜은 브라우저 스크롤에 맡긴다. 스크롤바를 누른 것(onScrollbar)도 브라우저 몫이다.
 */
export function canStartPan(pointer: PanPointer, path: readonly PanPathNode[], onScrollbar: boolean): boolean {
  if (pointer.button !== 0 || !pointer.isPrimary || pointer.pointerType !== "mouse") return false;
  if (onScrollbar) return false;
  return path.every((item) =>
    !item.noPan
    && !item.editable
    && !INTERACTIVE_TAGS.has(item.tag.toLowerCase())
    && !(item.role !== null && INTERACTIVE_ROLES.has(item.role))
    && !item.classes.some((name) => BOARD_ITEM_CLASSES.includes(name)));
}

/** 눌린 점(화면 좌표)이 스크롤 상자의 안쪽(client) 영역 밖 = 스크롤바 위인가. box 의 left/top 은 getBoundingClientRect. */
export function isOnScrollbar(
  point: { x: number; y: number },
  box: { left: number; top: number; clientLeft: number; clientTop: number; clientWidth: number; clientHeight: number },
): boolean {
  const x = point.x - box.left - box.clientLeft;
  const y = point.y - box.top - box.clientTop;
  return x >= box.clientWidth || y >= box.clientHeight;
}

/** 이만큼(px) 넘게 움직여야 끌기다. 그 전에 떼면 평범한 클릭으로 둔다. */
export const PAN_THRESHOLD = 4;

export function pastPanThreshold(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > PAN_THRESHOLD;
}

/** 배경을 손으로 잡아 미는 것처럼: 끄는 방향과 반대로 스크롤한다. */
export function panPosition(
  start: { x: number; y: number; scrollLeft: number; scrollTop: number },
  now: { x: number; y: number },
): { left: number; top: number } {
  return { left: start.scrollLeft - (now.x - start.x), top: start.scrollTop - (now.y - start.y) };
}

/**
 * 누른 채 움직이는 중인데 왼쪽 버튼이 이미 떨어져 있는가(`PointerEvent.buttons` 의 1번 비트).
 * 버튼을 누른 채 창을 바꾸면(Alt+Tab) pointerup 을 못 받을 수 있다 — 그러면 손을 뗀 채 마우스만 움직여도 보드가 끌려온다.
 */
export function pressLost(buttons: number): boolean {
  return (buttons & 1) === 0;
}

export type PanSample = { x: number; y: number; t: number };
export type PanVelocity = { vx: number; vy: number };

/** 놓는 순간의 속도를 이 시간(ms) 안의 움직임으로 잰다. 마지막 움직임이 이보다 오래전이면 멈춘 채 놓은 것. */
const VELOCITY_WINDOW_MS = 100;
/** 관성 속도 상한(px/ms). 아래 마찰로 치면 많아야 300px 남짓 더 미끄러진다 — 확 던져도 보드 끝까지 날아가지 않는다. */
const MAX_RELEASE_SPEED = 2;

/** 놓는 순간의 스크롤 속도(px/ms, 스크롤 방향 = 끈 방향의 반대). 멈췄다 놓았으면 0. */
export function releaseVelocity(samples: readonly PanSample[], now: number): PanVelocity {
  const last = samples.at(-1);
  if (!last || now - last.t > VELOCITY_WINDOW_MS / 2) return { vx: 0, vy: 0 };
  const first = samples.find((sample) => last.t - sample.t <= VELOCITY_WINDOW_MS) ?? last;
  const dt = last.t - first.t;
  if (dt <= 0) return { vx: 0, vy: 0 };
  const vx = -(last.x - first.x) / dt;
  const vy = -(last.y - first.y) / dt;
  const speed = Math.hypot(vx, vy);
  const scale = speed > MAX_RELEASE_SPEED ? MAX_RELEASE_SPEED / speed : 1;
  return { vx: vx * scale, vy: vy * scale };
}

/** 16ms 마다 속도에 곱하는 값(가벼운 관성 — 반 초 남짓이면 멈춘다). */
const FRICTION_PER_FRAME = 0.9;
const STOP_SPEED = 0.03;

/** 관성 한 프레임: 이번에 움직일 거리와 줄어든 속도. 충분히 느려졌으면 null(멈춤). */
export function momentumStep(velocity: PanVelocity, dtMs: number): { dx: number; dy: number; velocity: PanVelocity } | null {
  if (Math.hypot(velocity.vx, velocity.vy) < STOP_SPEED) return null;
  const decay = FRICTION_PER_FRAME ** (dtMs / 16);
  return {
    dx: velocity.vx * dtMs,
    dy: velocity.vy * dtMs,
    velocity: { vx: velocity.vx * decay, vy: velocity.vy * decay },
  };
}
