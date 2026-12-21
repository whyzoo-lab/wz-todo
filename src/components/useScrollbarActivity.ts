"use client";

import { useEffect } from "react";
import { hasScrollbar, setDifference } from "@/lib/scrollbar-activity";

const HOVER = "data-scroll-hover";
const SCROLLING = "data-scrolling";
/** 스크롤이 멈추고 이만큼(ms) 지나면 다시 옅게. */
const SCROLL_IDLE_MS = 700;

/** 눌린·올린 요소에서 위로 올라가며 제 스크롤바가 있는 상자들. */
function scrollersOf(target: EventTarget | null): Set<Element> {
  const found = new Set<Element>();
  for (let element = target instanceof Element ? target : null; element && element !== document.documentElement; element = element.parentElement) {
    const style = getComputedStyle(element);
    const box = {
      overflowX: style.overflowX, overflowY: style.overflowY,
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
    };
    if (hasScrollbar(box)) found.add(element);
  }
  return found;
}

/**
 * 얇은 스크롤바(globals.css)를 마우스를 올린 상자·스크롤 중인 상자에서 조금 진하게 그리도록 속성을 붙인다.
 * Chrome 은 :hover 만으로는 스크롤바를 다시 그리지 않는다(속성은 바로 다시 그린다). 마우스 화면에서만 — 폰은 브라우저 기본 스크롤바.
 */
export function useScrollbarActivity() {
  useEffect(() => {
    if (!window.matchMedia("(pointer: fine)").matches) return;
    let hovered = new Set<Element>();
    const timers = new Map<Element, number>();

    const setHovered = (next: Set<Element>) => {
      const { added, removed } = setDifference(hovered, next);
      for (const element of added) element.setAttribute(HOVER, "");
      for (const element of removed) element.removeAttribute(HOVER);
      hovered = next;
    };
    const onOver = (event: PointerEvent) => { if (event.pointerType === "mouse") setHovered(scrollersOf(event.target)); };
    // 창 밖으로 나가면(relatedTarget 없음) 모두 옅게.
    const onOut = (event: PointerEvent) => { if (event.relatedTarget === null) setHovered(new Set()); };
    const onScroll = (event: Event) => {
      const element = event.target instanceof Element ? event.target : null;
      if (!element) return;
      if (!element.hasAttribute(SCROLLING)) element.setAttribute(SCROLLING, "");
      window.clearTimeout(timers.get(element));
      timers.set(element, window.setTimeout(() => {
        element.removeAttribute(SCROLLING);
        timers.delete(element);
      }, SCROLL_IDLE_MS));
    };

    document.addEventListener("pointerover", onOver, { passive: true });
    document.addEventListener("pointerout", onOut, { passive: true });
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("scroll", onScroll, { capture: true });
      setHovered(new Set());
      for (const [element, timer] of timers) { window.clearTimeout(timer); element.removeAttribute(SCROLLING); }
    };
  }, []);
}
