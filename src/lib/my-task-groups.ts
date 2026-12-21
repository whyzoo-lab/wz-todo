import type { MyTaskRow } from "@/lib/types";

// 내 할 일 묶음 나누기(화면용 순수 함수). 서버 정렬(마감 순)을 묶음 안에서 그대로 둔다.

export type MyTaskGroup = { key: "today" | "overdue" | "week" | "later" | "none"; label: string; rows: MyTaskRow[] };

const GROUPS: Pick<MyTaskGroup, "key" | "label">[] = [
  { key: "today", label: "오늘" },
  { key: "overdue", label: "지남" },
  { key: "week", label: "이번 주" },
  { key: "later", label: "나중" },
  { key: "none", label: "마감 없음" },
];

/** 오늘(내가 담은 일 + 오늘 마감) → 지남 → 이번 주 → 나중 → 마감 없음. 오늘에 있는 일은 아래에 다시 나오지 않고, 빈 묶음은 뺀다. */
export function myTaskGroups(rows: MyTaskRow[]): MyTaskGroup[] {
  const keyOf = (row: MyTaskRow) => (row.task.inToday ? "today" : row.bucket);
  return GROUPS
    .map((group) => ({ ...group, rows: rows.filter((row) => keyOf(row) === group.key) }))
    .filter((group) => group.rows.length > 0);
}
