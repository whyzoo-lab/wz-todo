import { expect, test } from "vitest";
import { myTaskGroups } from "@/lib/my-task-groups";
import type { DueBucket, MyTaskRow, TaskView } from "@/lib/types";

const row = (id: string, bucket: DueBucket, inToday = false): MyTaskRow => ({
  task: { id, inToday } as TaskView, projectId: "p", projectTitle: "프로젝트", stageName: "할 일", bucket, unassigned: false,
});
const ids = (rows: MyTaskRow[]) => rows.map((item) => item.task.id);

test("myTaskGroups: 오늘 → 지남 → 이번 주 → 나중 → 마감 없음, 빈 묶음은 뺀다", () => {
  const groups = myTaskGroups([row("n", "none"), row("l", "later"), row("w", "week"), row("o", "overdue"), row("t", "today")]);
  expect(groups.map((group) => group.key)).toEqual(["today", "overdue", "week", "later", "none"]);
  expect(groups.map((group) => group.label)).toEqual(["오늘", "지남", "이번 주", "나중", "마감 없음"]);
  expect(myTaskGroups([row("w", "week")]).map((group) => group.key)).toEqual(["week"]);
  expect(myTaskGroups([])).toEqual([]);
});

test("myTaskGroups: 담은 일은 오늘로만, 아래 묶음에 다시 나오지 않는다", () => {
  const groups = myTaskGroups([row("담은 것", "week", true), row("지난 담은 것", "overdue", true), row("마감", "today"), row("그냥", "week")]);
  expect(ids(groups[0].rows)).toEqual(["담은 것", "지난 담은 것", "마감"]);
  expect(groups.map((group) => group.key)).toEqual(["today", "week"]);
  expect(ids(groups[1].rows)).toEqual(["그냥"]);
});
