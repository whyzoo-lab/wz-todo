"use client";

import { Star } from "lucide-react";

/**
 * 즐겨찾기 별(누르면 켜고 끈다). 프로젝트 목록 카드와 보드 머리가 같이 쓴다.
 * 이름은 늘 "‘○○’ 즐겨찾기" 이고 켜짐은 aria-pressed 로 읽힌다. 바꾸는 요청·되돌리기는 부르는 쪽(onToggle) 몫이다.
 */
export function FavoriteButton({ on, title, className, onToggle }: { on: boolean; title: string; className?: string; onToggle(next: boolean): void }) {
  return (
    <button
      type="button"
      className={`favorite-button${className ? ` ${className}` : ""}`}
      aria-pressed={on}
      aria-label={`‘${title}’ 즐겨찾기`}
      title={on ? "즐겨찾기에서 빼기" : "즐겨찾기에 추가"}
      onClick={(event) => { event.stopPropagation(); onToggle(!on); }}
    >
      <Star size={19} aria-hidden="true" fill={on ? "currentColor" : "none"} />
    </button>
  );
}
