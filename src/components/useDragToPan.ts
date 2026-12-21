"use client";

import { useEffect } from "react";
import {
  canStartPan, isOnScrollbar, momentumStep, panPosition, pastPanThreshold, pressLost, releaseVelocity,
  type PanPathNode, type PanSample,
} from "@/lib/board-pan";

/** 눌린 요소부터 스크롤 상자 바로 아래까지의 요소들(판정용 요약). */
function pathTo(target: EventTarget | null, container: HTMLElement): PanPathNode[] {
  const path: PanPathNode[] = [];
  let element = target instanceof Element ? target : null;
  while (element && element !== container) {
    path.push({
      tag: element.tagName,
      classes: Array.from(element.classList),
      role: element.getAttribute("role"),
      editable: element instanceof HTMLElement && element.isContentEditable,
      noPan: element.hasAttribute("data-no-pan"),
    });
    element = element.parentElement;
  }
  return path;
}

const PANNING_CLASS = "is-panning";

/**
 * 데스크톱 보드: 빈 배경을 마우스 왼쪽 버튼으로 누른 채 끌면 열 영역(container)이 가로·세로로 움직인다(Trello 처럼).
 * container 는 상태로 받은 요소다(데이터를 불러온 뒤에야 그려지므로 ref 객체로는 다시 붙지 않는다).
 * - 카드·할 일 줄·단추·입력칸 위에서는 시작하지 않는다(`canStartPan`) — @dnd-kit 끌기·제목 편집·단추는 그대로.
 * - pointerdown 을 막지 않는다: 빠른 추가의 "바깥 누르면 닫기"(문서 capture)·입력칸 blur 는 평소처럼 일어난다.
 * - 끄는 동안 글자 선택을 막고, 조금이라도 끌었으면 놓은 뒤 따라오는 click 하나를 삼킨다. 놓을 때 빠르면 가벼운 관성.
 */
export function useDragToPan(container: HTMLElement | null, enabled: boolean) {
  useEffect(() => {
    if (!enabled || !container) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let press: { pointerId: number; x: number; y: number; scrollLeft: number; scrollTop: number; moved: boolean; samples: PanSample[] } | null = null;
    let momentum = 0;

    const stopMomentum = () => {
      if (momentum) window.cancelAnimationFrame(momentum);
      momentum = 0;
    };

    const glide = (velocity: { vx: number; vy: number }) => {
      let last = performance.now();
      let current = velocity;
      const frame = (now: number) => {
        const step = momentumStep(current, Math.max(0, Math.min(now - last, 48)));
        last = now;
        if (!step) { momentum = 0; return; }
        current = step.velocity;
        container.scrollBy(step.dx, step.dy);
        momentum = window.requestAnimationFrame(frame);
      };
      momentum = window.requestAnimationFrame(frame);
    };

    // 놓은 뒤 따라오는 click 하나를 삼킨다(끌기를 끝낸 곳의 단추가 눌리지 않게). click 이 안 오면 다음 틱에 거둔다.
    const swallowNextClick = () => {
      const swallow = (event: MouseEvent) => { event.stopPropagation(); event.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    };

    /** 누름 상태를 거둔다(끌기 표시·포인터 캡처). 누름이 있었으면 그 누름을 돌려준다. */
    const release = (pointerId: number) => {
      const ended = press;
      press = null;
      container.classList.remove(PANNING_CLASS);
      if (container.hasPointerCapture(pointerId)) container.releasePointerCapture(pointerId);
      return ended;
    };

    const end = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.pointerId) return;
      const ended = release(event.pointerId);
      if (!ended) return;
      const { moved, samples } = ended;
      if (!moved) return;
      swallowNextClick();
      if (event.type === "pointerup" && !reduceMotion) {
        const velocity = releaseVelocity(samples, event.timeStamp);
        if (velocity.vx !== 0 || velocity.vy !== 0) glide(velocity);
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      stopMomentum();
      const rect = container.getBoundingClientRect();
      const onScrollbar = isOnScrollbar({ x: event.clientX, y: event.clientY }, {
        left: rect.left, top: rect.top, clientLeft: container.clientLeft, clientTop: container.clientTop,
        clientWidth: container.clientWidth, clientHeight: container.clientHeight,
      });
      if (!canStartPan(event, pathTo(event.target, container), onScrollbar)) return;
      press = {
        pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        scrollLeft: container.scrollLeft, scrollTop: container.scrollTop, moved: false,
        samples: [{ x: event.clientX, y: event.clientY, t: event.timeStamp }],
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.pointerId) return;
      // 놓친 pointerup(버튼을 누른 채 창 바꾸기 등): 이미 손을 뗐으니 조용히 끝낸다 — 관성도, click 삼키기도 없이.
      if (pressLost(event.buttons)) {
        release(event.pointerId);
        return;
      }
      if (!press.moved) {
        if (!pastPanThreshold(event.clientX - press.x, event.clientY - press.y)) return;
        press.moved = true;
        container.classList.add(PANNING_CLASS);
        // 창 밖으로 나가도 계속 따라오게.
        container.setPointerCapture(event.pointerId);
        window.getSelection()?.removeAllRanges();
      }
      const { left, top } = panPosition(press, { x: event.clientX, y: event.clientY });
      container.scrollTo(left, top);
      press.samples.push({ x: event.clientX, y: event.clientY, t: event.timeStamp });
      if (press.samples.length > 12) press.samples.shift();
    };

    // 누른 채 움직이는 동안(배경에서 시작한 경우만) 글자 선택·그림 끌기를 막는다.
    const onSelectStart = (event: Event) => { if (press) event.preventDefault(); };

    container.addEventListener("pointerdown", onPointerDown);
    // 움직임·떼기는 창에서 받는다 — 문턱을 넘기 전(포인터 캡처 전)에 열 영역 밖에서 떼도 누름 상태가 남지 않게.
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    container.addEventListener("lostpointercapture", end);
    container.addEventListener("wheel", stopMomentum, { passive: true });
    document.addEventListener("selectstart", onSelectStart);
    document.addEventListener("dragstart", onSelectStart);
    return () => {
      stopMomentum();
      container.classList.remove(PANNING_CLASS);
      container.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      container.removeEventListener("lostpointercapture", end);
      container.removeEventListener("wheel", stopMomentum);
      document.removeEventListener("selectstart", onSelectStart);
      document.removeEventListener("dragstart", onSelectStart);
    };
  }, [container, enabled]);
}
