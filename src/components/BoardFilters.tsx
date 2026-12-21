"use client";

import { Search, SlidersHorizontal } from "lucide-react";
import { activeFilterCount, EMPTY_FILTER, toggleLabelFilter, type TaskFilter } from "@/lib/board-view";
import { labelDisplayName, labelStyle } from "@/lib/label-colors";
import type { LabelView } from "@/lib/types";

/** 이 줄 안에 걸려 있는 거르기 수(제목 검색 포함, 담당자는 늘 보이는 탭이라 뺀다) — 폰의 검색·필터 단추에 숫자로 보인다. */
export function filterBadgeCount(filter: TaskFilter) {
  return activeFilterCount({ ...filter, assignee: "all" }) + (filter.query.trim() ? 1 : 0);
}

/** 폰 보드 머리 줄의 검색·필터 단추. 누르면 아래에 검색·필터 줄이 펼쳐진다(데스크톱에서는 줄이 늘 보여 숨는다). */
export function BoardFilterToggle({ filter, open, onToggle }: { filter: TaskFilter; open: boolean; onToggle(): void }) {
  const count = filterBadgeCount(filter);
  return (
    <button
      type="button"
      className="board-members-button board-filter-toggle"
      aria-expanded={open}
      aria-controls="board-filters"
      aria-label={count > 0 ? `검색·필터 (${count}개 걸림)` : "검색·필터"}
      onClick={onToggle}
    >
      <SlidersHorizontal size={18} aria-hidden="true" />
      {count > 0 && <span className="filter-count" aria-hidden="true">{count}</span>}
    </button>
  );
}

/**
 * 검색·필터 줄: 제목 검색 · 마감 · 라벨(담당자는 보드 위 MemberTabs). 데스크톱은 보드 머리 줄 안에 한 줄로, 폰은 머리 줄 아래에 펼쳐서 보인다.
 * 화면에서만 거른다(완료된 할 일은 늘 카드 아래 "완료된 항목"으로 따로 모인다).
 * 마감 칸은 앞에 이름표를 붙이지 않고 고른 값 자체가 뜻을 말한다("오늘 마감") — "마감 전체"처럼 이름표와 값이 한 낱말로
 * 읽혀 헷갈렸다(사용자 요청 2026-10-29). 거르는 중이면 테두리가 진하다. 라벨은 여러 개를 고를 수 있고, 고른 것 중 하나라도 붙은 할 일이 남는다. 프로젝트에 라벨이 없으면 라벨 칸을 보이지 않는다.
 */
export function BoardFilters({ filter, onChange, labels, open }: {
  filter: TaskFilter; onChange(next: TaskFilter): void; labels: LabelView[]; open: boolean;
}) {
  return (
    <div id="board-filters" className={`board-filters${open ? " is-open" : ""}`}>
      <label className="board-search">
        <Search size={16} aria-hidden="true" />
        <input type="search" value={filter.query} onChange={(event) => onChange({ ...filter, query: event.target.value })} placeholder="제목 검색" aria-label="할 일 제목 검색" maxLength={100} data-shortcut="search" />
      </label>
      <label className={`board-filter-select${filter.due !== "all" ? " is-active" : ""}`}>
        <span className="sr-only">마감일로 거르기</span>
        <select value={filter.due} onChange={(event) => onChange({ ...filter, due: event.target.value as TaskFilter["due"] })}>
          <option value="all">마감일 모두</option>
          <option value="overdue">기한 지남</option>
          <option value="today">오늘 마감</option>
          <option value="week">이번 주 마감</option>
        </select>
      </label>
      {labels.length > 0 && (
        <div className="board-filter-labels" role="group" aria-label="라벨(고른 것 중 하나라도)">
          {labels.map((label) => {
            const name = labelDisplayName(label);
            return (
              <button
                key={label.id}
                type="button"
                className="label-filter-chip"
                aria-pressed={filter.labels.includes(label.id)}
                style={labelStyle(label.color)}
                title={name}
                onClick={() => onChange(toggleLabelFilter(filter, label.id))}
              >
                <span className="label-filter-swatch" aria-hidden="true" />{name}
              </button>
            );
          })}
        </div>
      )}
      {filterBadgeCount(filter) > 0 && <button type="button" className="filter-reset" onClick={() => onChange({ ...EMPTY_FILTER, assignee: filter.assignee })}>초기화</button>}
    </div>
  );
}
