/**
 * 얇은 스크롤바를 "마우스를 올리거나 스크롤 중일 때" 조금 진하게 — Chrome 은 스크롤 상자의 :hover 가 바뀌어도
 * ::-webkit-scrollbar-thumb 를 다시 그리지 않으므로, 화면 쪽(`useScrollbarActivity`)이 속성(data-scroll-hover·data-scrolling)을
 * 붙였다 뗀다(속성이 바뀌면 바로 다시 그린다). 여기는 DOM 없는 판정만.
 */

export type ScrollBox = {
  overflowX: string; overflowY: string;
  scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number;
};

const SCROLLS = new Set(["auto", "scroll"]);

/** 제 스크롤바가 보이는 상자인가(overflow 가 auto·scroll 이고 실제로 넘친다). */
export function hasScrollbar(box: ScrollBox): boolean {
  return (SCROLLS.has(box.overflowX) && box.scrollWidth > box.clientWidth)
    || (SCROLLS.has(box.overflowY) && box.scrollHeight > box.clientHeight);
}

/** 이전 묶음과 새 묶음의 차이(속성을 붙일 것·뗄 것). */
export function setDifference<T>(previous: ReadonlySet<T>, next: ReadonlySet<T>): { added: T[]; removed: T[] } {
  return {
    added: [...next].filter((item) => !previous.has(item)),
    removed: [...previous].filter((item) => !next.has(item)),
  };
}
