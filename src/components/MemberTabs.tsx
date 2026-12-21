"use client";

import { assigneeTabs, type TaskFilter } from "@/lib/board-view";
import type { MemberView } from "@/lib/types";

/**
 * 보드 위 담당자 탭(멤버가 둘 이상인 프로젝트만): 전체 보기 · 나 · 다른 멤버 · 담당자 없음. 누르면 그 사람이 담당인 할 일만 남는다.
 * 카드(단계) 탭과 달리 화면을 바꾸지 않고 거르기만 해서 role="tab" 이 아니라 누름 단추다. 폰은 옆으로 넘긴다.
 */
export function MemberTabs({ filter, onChange, members, userId }: {
  filter: TaskFilter; onChange(next: TaskFilter): void; members: MemberView[]; userId: string;
}) {
  if (members.length < 2) return null;
  return (
    <div className="member-tabs" role="group" aria-label="담당자별로 보기">
      {assigneeTabs(members, userId).map((tab) => (
        <button
          key={tab.value}
          type="button"
          className="member-tab"
          aria-pressed={filter.assignee === tab.value}
          title={tab.label}
          onClick={() => onChange({ ...filter, assignee: tab.value })}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
