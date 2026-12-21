import { expect, test } from "vitest";
import {
  canStartPan, isOnScrollbar, momentumStep, panPosition, pastPanThreshold, pressLost, releaseVelocity,
  type PanPathNode, type PanPointer,
} from "@/lib/board-pan";

const mouse: PanPointer = { button: 0, pointerType: "mouse", isPrimary: true };
const node = (tag: string, extra: Partial<PanPathNode> = {}): PanPathNode => ({ tag, classes: [], role: null, editable: false, noPan: false, ...extra });

test("canStartPan: 빈 배경(열 영역 자체·열 사이·빈 열)을 마우스 왼쪽으로 누르면 끌기 시작", () => {
  expect(canStartPan(mouse, [], false)).toBe(true); // 열 영역(board-columns) 바로 위
  expect(canStartPan(mouse, [node("div", { classes: ["board-grid-col"] })], false)).toBe(true);
  expect(canStartPan(mouse, [node("div", { classes: ["board-grid-col", "is-empty"] })], false)).toBe(true);
});

test("canStartPan: 왼쪽 버튼·주 포인터인 마우스만 — 오른쪽·가운데 버튼, 손가락, 펜은 아니다", () => {
  expect(canStartPan({ ...mouse, button: 1 }, [], false)).toBe(false);
  expect(canStartPan({ ...mouse, button: 2 }, [], false)).toBe(false);
  expect(canStartPan({ ...mouse, pointerType: "touch" }, [], false)).toBe(false);
  expect(canStartPan({ ...mouse, pointerType: "pen" }, [], false)).toBe(false);
  expect(canStartPan({ ...mouse, isPrimary: false }, [], false)).toBe(false);
});

test("canStartPan: 카드(단계)·할 일 줄 위에서는 시작하지 않는다(그 안의 빈 곳도)", () => {
  expect(canStartPan(mouse, [node("section", { classes: ["stage-column"] }), node("div", { classes: ["board-grid-col"] })], false)).toBe(false);
  expect(canStartPan(mouse, [node("p", { classes: ["stage-empty"] }), node("div", { classes: ["stage-task-list"] }), node("section", { classes: ["stage-column"] })], false)).toBe(false);
  expect(canStartPan(mouse, [node("div", { classes: ["task-card"] }), node("div", { classes: ["task-card-slot"] })], false)).toBe(false);
});

test("canStartPan: 단추·링크·입력칸·편집 가능한 곳·dnd 손잡이(role=button) 위에서는 시작하지 않는다", () => {
  for (const tag of ["button", "a", "input", "textarea", "select", "label", "summary", "img"]) {
    expect(canStartPan(mouse, [node(tag)], false), tag).toBe(false);
  }
  expect(canStartPan(mouse, [node("svg"), node("button", { classes: ["add-stage-button"] })], false)).toBe(false);
  expect(canStartPan(mouse, [node("div", { editable: true })], false)).toBe(false);
  expect(canStartPan(mouse, [node("div", { role: "button" })], false)).toBe(false);
  expect(canStartPan(mouse, [node("div", { role: "textbox" })], false)).toBe(false);
  expect(canStartPan(mouse, [node("div", { noPan: true })], false)).toBe(false);
});

test("canStartPan: 대소문자와 상관없이 태그를 본다(DOM tagName 은 대문자)", () => {
  expect(canStartPan(mouse, [node("BUTTON")], false)).toBe(false);
  expect(canStartPan(mouse, [node("DIV")], false)).toBe(true);
});

test("canStartPan: 스크롤바를 누른 것은 끌기가 아니다(스크롤바 끌기는 브라우저 몫)", () => {
  expect(canStartPan(mouse, [], true)).toBe(false);
});

test("isOnScrollbar: 안쪽(client) 영역 밖 = 오른쪽·아래 스크롤바", () => {
  const box = { left: 100, top: 50, clientLeft: 0, clientTop: 0, clientWidth: 800, clientHeight: 600 };
  expect(isOnScrollbar({ x: 500, y: 300 }, box)).toBe(false);
  expect(isOnScrollbar({ x: 899, y: 300 }, box)).toBe(false);
  expect(isOnScrollbar({ x: 903, y: 300 }, box)).toBe(true); // 세로 스크롤바
  expect(isOnScrollbar({ x: 500, y: 653 }, box)).toBe(true); // 가로 스크롤바
  expect(isOnScrollbar({ x: 500, y: 300 }, { ...box, clientLeft: 2, clientTop: 2 })).toBe(false);
});

test("pastPanThreshold: 4px 넘게 움직여야 끌기로 친다(그 전에 떼면 그냥 클릭)", () => {
  expect(pastPanThreshold(0, 0)).toBe(false);
  expect(pastPanThreshold(3, 2)).toBe(false);
  expect(pastPanThreshold(4, 0)).toBe(false);
  expect(pastPanThreshold(5, 0)).toBe(true);
  expect(pastPanThreshold(-3, -4)).toBe(true);
});

test("panPosition: 끄는 방향과 반대로 스크롤한다(배경을 손으로 잡아 미는 것처럼)", () => {
  const start = { x: 400, y: 300, scrollLeft: 200, scrollTop: 50 };
  expect(panPosition(start, { x: 300, y: 300 })).toEqual({ left: 300, top: 50 }); // 왼쪽으로 끌면 오른쪽 내용이 보인다
  expect(panPosition(start, { x: 450, y: 280 })).toEqual({ left: 150, top: 70 });
});

test("releaseVelocity: 최근 100ms 안의 움직임으로 놓는 순간 속도(px/ms, 스크롤 방향)를 잰다", () => {
  const samples = [
    { x: 0, y: 0, t: 0 },
    { x: -50, y: 0, t: 100 },
    { x: -150, y: 10, t: 200 },
  ];
  // 100~200ms 사이에 왼쪽으로 100px → 스크롤은 오른쪽(+)으로 1px/ms, 세로는 아래로 끌었으니 위로 -0.1
  const v = releaseVelocity(samples, 200);
  expect(v.vx).toBeCloseTo(1);
  expect(v.vy).toBeCloseTo(-0.1);
});

test("releaseVelocity: 멈췄다 놓으면(마지막 움직임이 오래전) 관성 없음", () => {
  expect(releaseVelocity([{ x: 0, y: 0, t: 0 }, { x: -100, y: 0, t: 50 }], 400)).toEqual({ vx: 0, vy: 0 });
  expect(releaseVelocity([], 0)).toEqual({ vx: 0, vy: 0 });
  expect(releaseVelocity([{ x: 5, y: 5, t: 10 }], 10)).toEqual({ vx: 0, vy: 0 });
});

test("releaseVelocity: 순간적으로 확 던져도 속도는 2px/ms 로 묶는다(관성은 가볍게 — 끝까지 날아가지 않게)", () => {
  const v = releaseVelocity([{ x: 0, y: 0, t: 0 }, { x: -300, y: 120, t: 2 }], 2);
  expect(v.vx).toBeCloseTo(2 * 300 / Math.hypot(300, 120));
  expect(v.vy).toBeCloseTo(-2 * 120 / Math.hypot(300, 120));
});

test("momentumStep: 프레임마다 줄어들고, 충분히 느려지면 멈춘다(null)", () => {
  const first = momentumStep({ vx: 1, vy: 0 }, 16);
  expect(first).not.toBeNull();
  expect(first!.dx).toBeGreaterThan(0);
  expect(first!.velocity.vx).toBeLessThan(1);
  expect(momentumStep({ vx: 0.01, vy: 0.01 }, 16)).toBeNull();
  // 계속 돌리면 결국 멈춘다
  let v: { vx: number; vy: number } | undefined = { vx: 2, vy: -1 };
  let frames = 0;
  while (v && frames < 1000) { v = momentumStep(v, 16)?.velocity; frames += 1; }
  expect(frames).toBeLessThan(200);
});

test("pressLost: 끄는 중 왼쪽 버튼이 이미 떨어져 있으면(창을 바꾸느라 pointerup 을 놓침) 누름을 끝낸다", () => {
  expect(pressLost(1)).toBe(false); // 왼쪽 버튼 누름
  expect(pressLost(3)).toBe(false); // 왼쪽 + 오른쪽
  expect(pressLost(0)).toBe(true); // 아무것도 안 누름
  expect(pressLost(2)).toBe(true); // 오른쪽만
});
