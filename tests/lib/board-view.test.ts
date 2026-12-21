import { expect, test } from "vitest";
import {
  activeFilterCount, AVATAR_TONES, avatarTone, applyStageMove, applyTaskMove, dueLabel, dueTone, filterTasks, gridColumns, initials, placementFor, quickAddMessage, splitByStage, toggleChecklistItem, completesTask,
  stagesInOrder, subtaskWindow, EMPTY_FILTER, SUBTASK_LIMIT, assigneesForNewTask, assigneeTabs, knownAssigneeFilter, knownLabelFilter, labelsOfTask, toggleLabelFilter, hasBody, toggleAssignee, toggleAssigneeOnTask,
} from "@/lib/board-view";
import type { StageView, TaskView } from "@/lib/types";

const me = { id: "u-me", name: "김태호" };
const other = { id: "u-2", name: "이영희" };

function task(id: string, stageId: string, position: number, extra: Partial<TaskView> = {}): TaskView {
  return {
    id, stageId, title: `할 일 ${id}`, content: "", linkUrl: null, file: null, author: me, assignees: [], dueDate: null,
    completedAt: null, completedBy: null, checklist: [], comments: [], position,
    createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z", canDelete: true, canViewHistory: true, labelIds: [], inToday: false,
    ...extra,
  };
}

function stage(id: string, gridCol: number, position: number): StageView {
  return { id, name: id, color: "#64748b", gridCol, position };
}

const ids = (tasks: TaskView[], stageId: string) =>
  tasks.filter((item) => item.stageId === stageId).sort((a, b) => a.position - b.position).map((item) => item.id);

test("filterTasks: assignee all / me / none / specific person", () => {
  const tasks = [
    task("a", "s1", 0, { assignees: [me] }),
    task("b", "s1", 1, { assignees: [other] }),
    task("c", "s1", 2),
  ];
  const ctx = { userId: me.id, today: "2026-10-26" };
  expect(filterTasks(tasks, EMPTY_FILTER, ctx).map((t) => t.id)).toEqual(["a", "b", "c"]);
  expect(filterTasks(tasks, { ...EMPTY_FILTER, assignee: "me" }, ctx).map((t) => t.id)).toEqual(["a"]);
  expect(filterTasks(tasks, { ...EMPTY_FILTER, assignee: "none" }, ctx).map((t) => t.id)).toEqual(["c"]);
  expect(filterTasks(tasks, { ...EMPTY_FILTER, assignee: other.id }, ctx).map((t) => t.id)).toEqual(["b"]);
});

test("filterTasks: due overdue / today / this week, completed tasks are never overdue", () => {
  const tasks = [
    task("late", "s1", 0, { dueDate: "2026-10-25" }),
    task("lateDone", "s1", 1, { dueDate: "2026-10-20", completedAt: "2026-10-21T00:00:00.000Z" }),
    task("today", "s1", 2, { dueDate: "2026-10-26" }),
    task("sixDays", "s1", 3, { dueDate: "2026-11-01" }),
    task("later", "s1", 4, { dueDate: "2026-11-02" }),
    task("none", "s1", 5),
  ];
  const ctx = { userId: me.id, today: "2026-10-26" };
  expect(filterTasks(tasks, { ...EMPTY_FILTER, due: "overdue" }, ctx).map((t) => t.id)).toEqual(["late"]);
  expect(filterTasks(tasks, { ...EMPTY_FILTER, due: "today" }, ctx).map((t) => t.id)).toEqual(["today"]);
  expect(filterTasks(tasks, { ...EMPTY_FILTER, due: "week" }, ctx).map((t) => t.id)).toEqual(["today", "sixDays"]);
});

test("filterTasks: title search (case-insensitive, trimmed) also finds completed tasks", () => {
  const tasks = [
    task("a", "s1", 0, { title: "Report 작성" }),
    task("b", "s1", 1, { title: "보고서 검토", completedAt: "2026-10-21T00:00:00.000Z" }),
  ];
  const ctx = { userId: me.id, today: "2026-10-26" };
  expect(filterTasks(tasks, { ...EMPTY_FILTER, query: "  report " }, ctx).map((t) => t.id)).toEqual(["a"]);
  expect(filterTasks(tasks, { ...EMPTY_FILTER, query: "검토" }, ctx).map((t) => t.id)).toEqual(["b"]);
});

test("activeFilterCount: counts assignee and due, not the search (there is no 'hide completed' any more)", () => {
  expect(activeFilterCount(EMPTY_FILTER)).toBe(0);
  expect(activeFilterCount({ ...EMPTY_FILTER, query: "x" })).toBe(0);
  expect(activeFilterCount({ ...EMPTY_FILTER, assignee: "me", due: "today" })).toBe(2);
  // 라벨은 몇 개를 골라도 거르기 하나로 센다.
  expect(activeFilterCount({ ...EMPTY_FILTER, labels: ["l1", "l2"] })).toBe(1);
  expect(Object.keys(EMPTY_FILTER).sort()).toEqual(["assignee", "due", "labels", "query"]);
});

test("filterTasks: labels match when the task has any of the chosen labels", () => {
  const tasks = [
    task("red", "s1", 0, { labelIds: ["l-red"] }),
    task("both", "s1", 1, { labelIds: ["l-red", "l-blue"] }),
    task("blue", "s1", 2, { labelIds: ["l-blue"] }),
    task("none", "s1", 3),
  ];
  const ctx = { userId: me.id, today: "2026-10-26" };
  expect(filterTasks(tasks, { ...EMPTY_FILTER, labels: ["l-red"] }, ctx).map((t) => t.id)).toEqual(["red", "both"]);
  expect(filterTasks(tasks, { ...EMPTY_FILTER, labels: ["l-red", "l-blue"] }, ctx).map((t) => t.id)).toEqual(["red", "both", "blue"]);
  expect(filterTasks(tasks, { ...EMPTY_FILTER, labels: [] }, ctx).map((t) => t.id)).toEqual(["red", "both", "blue", "none"]);
  // 다른 거르기와는 모두 맞아야(AND) 한다.
  expect(filterTasks([...tasks, task("mine", "s1", 4, { labelIds: ["l-red"], assignees: [me] })], { ...EMPTY_FILTER, labels: ["l-red"], assignee: "me" }, ctx)
    .map((t) => t.id)).toEqual(["mine"]);
});

test("toggleLabelFilter adds or removes one label; knownLabelFilter drops labels that no longer exist", () => {
  const start = { ...EMPTY_FILTER, labels: ["a"] };
  expect(toggleLabelFilter(start, "b").labels).toEqual(["a", "b"]);
  expect(toggleLabelFilter(start, "a").labels).toEqual([]);
  expect(start.labels).toEqual(["a"]); // 원본은 그대로
  const filter = { ...EMPTY_FILTER, labels: ["a", "gone"] };
  expect(knownLabelFilter(filter, ["a", "b"]).labels).toEqual(["a"]);
  // 바뀔 게 없으면 같은 객체(렌더마다 새 필터를 만들지 않게).
  const clean = { ...EMPTY_FILTER, labels: ["a"] };
  expect(knownLabelFilter(clean, ["a"])).toBe(clean);
});

test("labelsOfTask: the task's labels in project label order, skipping unknown ids", () => {
  const labels = [
    { id: "l1", name: "긴급", color: "red", position: 0 },
    { id: "l2", name: "디자인", color: "blue", position: 1 },
  ];
  expect(labelsOfTask(task("t", "s1", 0, { labelIds: ["l2", "missing", "l1"] }), labels).map((label) => label.id)).toEqual(["l1", "l2"]);
  expect(labelsOfTask(task("t", "s1", 0), labels)).toEqual([]);
});

test("splitByStage: open tasks by position, completed ones apart (latest first), every stage present", () => {
  const tasks = [
    task("b", "s1", 1),
    task("a", "s1", 0),
    task("old", "s1", 2, { completedAt: "2026-10-20T00:00:00.000Z" }),
    task("new", "s1", 3, { completedAt: "2026-10-25T00:00:00.000Z" }),
    task("c", "s2", 0, { completedAt: "2026-10-22T00:00:00.000Z" }),
    task("ghost", "gone", 0),
  ];
  const lists = splitByStage(tasks, ["s1", "s2", "s3"]);
  expect(lists.open).toEqual({ s1: ["a", "b"], s2: [], s3: [] });
  expect(lists.done).toEqual({ s1: ["new", "old"], s2: ["c"], s3: [] });
});

test("splitByStage: unchecking moves a task back to the open list at its position", () => {
  const tasks = [task("a", "s1", 0), task("x", "s1", 1, { completedAt: "2026-10-25T00:00:00.000Z" }), task("b", "s1", 2)];
  expect(splitByStage(tasks, ["s1"]).open.s1).toEqual(["a", "b"]);
  const reopened = tasks.map((item) => item.id === "x" ? { ...item, completedAt: null } : item);
  expect(splitByStage(reopened, ["s1"])).toEqual({ open: { s1: ["a", "x", "b"] }, done: { s1: [] } });
});

test("splitByStage: a just-checked (settling) task stays in the open list at its place until it is let go", () => {
  const tasks = [task("a", "s1", 0), task("x", "s1", 1, { completedAt: "2026-10-25T00:00:00.000Z" }), task("b", "s1", 2)];
  expect(splitByStage(tasks, ["s1"], new Set(["x"]))).toEqual({ open: { s1: ["a", "x", "b"] }, done: { s1: [] } });
  // 아직 완료되지 않은 할 일은 settling 이어도 그대로 미완료 목록이다.
  expect(splitByStage(tasks, ["s1"], new Set(["a"]))).toEqual({ open: { s1: ["a", "b"] }, done: { s1: ["x"] } });
});

test("toggleChecklistItem: checking the last open item completes the task, unchecking one reopens it", () => {
  const items = [
    { id: "i1", text: "하나", done: true, position: 0 },
    { id: "i2", text: "둘", done: false, position: 1 },
  ];
  const open = task("t", "s1", 0, { checklist: items });
  const at = "2026-10-29T01:00:00.000Z";
  const finished = toggleChecklistItem(open, "i2", me, at);
  expect(finished.checklist.map((item) => item.done)).toEqual([true, true]);
  expect(finished).toMatchObject({ completedAt: at, completedBy: me });
  expect(completesTask(open, "i2")).toBe(true);
  expect(completesTask(open, "i1")).toBe(false);

  const reopened = toggleChecklistItem(finished, "i1", me, at);
  expect(reopened).toMatchObject({ completedAt: null, completedBy: null });
  expect(reopened.checklist.map((item) => item.done)).toEqual([false, true]);

  // 남은 항목이 있으면 체크해도 완료가 아니다. 이미 완료된 할 일의 완료 시각은 바뀌지 않는다.
  const two = task("t", "s1", 0, { checklist: [...items, { id: "i3", text: "셋", done: false, position: 2 }] });
  expect(toggleChecklistItem(two, "i2", me, at).completedAt).toBeNull();
  const done = { ...open, completedAt: "2026-10-20T00:00:00.000Z", completedBy: other };
  expect(toggleChecklistItem(done, "i2", me, at)).toMatchObject({ completedAt: "2026-10-20T00:00:00.000Z", completedBy: other });
  expect(completesTask(done, "i2")).toBe(false);
});

test("placementFor: before the next neighbour, else after the previous, else nothing", () => {
  expect(placementFor(["x", "a", "b"], "x")).toEqual({ targetTaskId: "a", placement: "before" });
  expect(placementFor(["a", "x", "b"], "x")).toEqual({ targetTaskId: "b", placement: "before" });
  expect(placementFor(["a", "b", "x"], "x")).toEqual({ targetTaskId: "b", placement: "after" });
  expect(placementFor(["x"], "x")).toEqual({});
});

test("applyTaskMove: reorders inside a stage like the server (0..n-1)", () => {
  const stages = [stage("s1", 0, 0)];
  const tasks = [task("a", "s1", 0), task("b", "s1", 1), task("c", "s1", 2)];
  const moved = applyTaskMove(tasks, stages, "c", { stageId: "s1", targetTaskId: "a", placement: "before" });
  expect(ids(moved, "s1")).toEqual(["c", "a", "b"]);
  expect(moved.filter((t) => t.stageId === "s1").map((t) => t.position).sort()).toEqual([0, 1, 2]);
  // 원본은 그대로
  expect(ids(tasks, "s1")).toEqual(["a", "b", "c"]);
});

test("applyTaskMove: across stages compacts the source and appends without target", () => {
  const stages = [stage("todo", 0, 0), stage("done", 1, 0)];
  const tasks = [task("a", "todo", 0), task("b", "todo", 1), task("c", "todo", 2), task("d", "done", 0)];
  const moved = applyTaskMove(tasks, stages, "a", { stageId: "done" });
  expect(ids(moved, "todo")).toEqual(["b", "c"]);
  expect(moved.find((t) => t.id === "b")?.position).toBe(0);
  expect(ids(moved, "done")).toEqual(["d", "a"]);
});

test("applyTaskMove: moving never changes completion (완료 카드에 넣어도 체크해야 완료)", () => {
  const stages = [stage("todo", 0, 0), stage("doing", 1, 0), stage("done", 2, 0)];
  const doneAt = "2026-10-20T00:00:00.000Z";
  const tasks = [
    task("x", "done", 0, { completedAt: doneAt, completedBy: other }),
    task("y", "todo", 0),
  ];
  const out = applyTaskMove(tasks, stages, "x", { stageId: "todo", targetTaskId: "y", placement: "after" });
  expect(out.find((t) => t.id === "x")).toMatchObject({ stageId: "todo", completedAt: doneAt, completedBy: other });
  expect(ids(out, "todo")).toEqual(["y", "x"]);
  const into = applyTaskMove(tasks, stages, "y", { stageId: "done" });
  expect(into.find((t) => t.id === "y")).toMatchObject({ stageId: "done", completedAt: null, completedBy: null });
});

test("applyStageMove: moves into another grid column at index and compacts the old column", () => {
  const stages = [stage("a", 0, 0), stage("b", 0, 1), stage("c", 0, 2), stage("d", 1, 0)];
  const moved = applyStageMove(stages, "b", { gridCol: 1, index: 0 });
  expect(gridColumns(moved, 0).map((col) => col.map((s) => s.id))).toEqual([["a", "c"], ["b", "d"]]);
  expect(moved.find((s) => s.id === "c")?.position).toBe(1);
  const reordered = applyStageMove(stages, "c", { gridCol: 0, index: 0 });
  expect(gridColumns(reordered, 0)[0].map((s) => s.id)).toEqual(["c", "a", "b"]);
  const clamped = applyStageMove(stages, "a", { gridCol: 1, index: 99 });
  expect(gridColumns(clamped, 0)[1].map((s) => s.id)).toEqual(["d", "a"]);
});

test("gridColumns adds trailing empty columns; stagesInOrder walks column by column", () => {
  const stages = [stage("d", 1, 0), stage("a", 0, 0), stage("c", 2, 0), stage("b", 0, 1)];
  expect(gridColumns(stages, 1).map((col) => col.map((s) => s.id))).toEqual([["a", "b"], ["d"], ["c"], []]);
  expect(gridColumns([], 1)).toEqual([[]]);
  expect(stagesInOrder(stages).map((s) => s.id)).toEqual(["a", "b", "d", "c"]);
});

test("initials: Korean names use the given name, others the first letters", () => {
  expect(initials("김태호")).toBe("태호");
  expect(initials("이솔")).toBe("이솔");
  expect(initials("Dean Kim")).toBe("DK");
  expect(initials("alice")).toBe("A");
  expect(initials("  ")).toBe("?");
});

test("dueTone: overdue and today only while not completed", () => {
  expect(dueTone("2026-10-25", false, "2026-10-26")).toBe("overdue");
  expect(dueTone("2026-10-26", false, "2026-10-26")).toBe("today");
  expect(dueTone("2026-10-27", false, "2026-10-26")).toBeNull();
  expect(dueTone("2026-10-25", true, "2026-10-26")).toBeNull();
  expect(dueTone(null, false, "2026-10-26")).toBeNull();
});

test("dueLabel: month and day this year, with the year otherwise", () => {
  expect(dueLabel("2026-10-26", "2026-10-26")).toBe("10월 26일");
  expect(dueLabel("2026-01-05", "2026-10-26")).toBe("1월 5일");
  expect(dueLabel("2027-03-01", "2026-10-26")).toBe("2027년 3월 1일");
});

test("subtaskWindow: up to five items show; the rest fold behind 'n개 더'", () => {
  const items = ["a", "b", "c", "d", "e", "f", "g"];
  expect(SUBTASK_LIMIT).toBe(5);
  expect(subtaskWindow(items, false)).toEqual({ shown: ["a", "b", "c", "d", "e"], hidden: 2, collapsible: false });
  expect(subtaskWindow(items, true)).toEqual({ shown: items, hidden: 0, collapsible: true });
});

test("subtaskWindow: five or fewer items never fold (nothing to expand or collapse)", () => {
  expect(subtaskWindow(["a", "b", "c", "d", "e"], false)).toEqual({ shown: ["a", "b", "c", "d", "e"], hidden: 0, collapsible: false });
  expect(subtaskWindow(["a"], true)).toEqual({ shown: ["a"], hidden: 0, collapsible: false });
  expect(subtaskWindow([], false)).toEqual({ shown: [], hidden: 0, collapsible: false });
});

test("quickAddMessage: 조사를 받침에 맞춘다", () => {
  expect(quickAddMessage("보고서")).toBe("‘보고서’를 추가했어요.");
  expect(quickAddMessage("보고서 작성")).toBe("‘보고서 작성’을 추가했어요.");
});

test("hasBody: 본문에 공백이 아닌 글자가 있을 때만", () => {
  expect(hasBody("")).toBe(false);
  expect(hasBody("   \n\t ")).toBe(false);
  expect(hasBody(" 　")).toBe(false);
  expect(hasBody("메모")).toBe(true);
  expect(hasBody("\n- 항목\n")).toBe(true);
});

test("assigneeTabs: 전체 · 나 · 다른 멤버 · 담당자 없음 순, 멤버가 아닌 관리자에게는 나 탭이 없다", () => {
  const members = [{ id: "u2", name: "민수" }, { id: "u1", name: "지민" }];
  expect(assigneeTabs(members, "u1")).toEqual([
    { value: "all", label: "전체 보기" }, { value: "me", label: "지민 (나)" }, { value: "u2", label: "민수" }, { value: "none", label: "담당자 없음" },
  ]);
  expect(assigneeTabs(members, "admin").map((tab) => tab.value)).toEqual(["all", "u2", "u1", "none"]);
});

test("knownAssigneeFilter: 빠진 멤버·사라진 탭이면 전체로, 그대로면 같은 객체", () => {
  const pick = (assignee: string) => ({ ...EMPTY_FILTER, assignee });
  const kept = pick("u2");
  expect(knownAssigneeFilter(kept, ["u1", "u2"], "u1")).toBe(kept);
  expect(knownAssigneeFilter(pick("gone"), ["u1", "u2"], "u1").assignee).toBe("all");
  expect(knownAssigneeFilter(pick("me"), ["u1", "u2"], "admin").assignee).toBe("all");
  expect(knownAssigneeFilter(pick("none"), ["u1", "u2"], "admin").assignee).toBe("none");
  // 멤버가 한 명이 되면 탭이 사라지므로 거르기도 풀린다.
  expect(knownAssigneeFilter(pick("u1"), ["u1"], "u1").assignee).toBe("all");
});

test("assigneesForNewTask: 사람 탭이면 그 사람, 전체·담당자 없음이면 없음", () => {
  expect(assigneesForNewTask({ ...EMPTY_FILTER, assignee: "me" }, "u1")).toEqual(["u1"]);
  expect(assigneesForNewTask({ ...EMPTY_FILTER, assignee: "u2" }, "u1")).toEqual(["u2"]);
  expect(assigneesForNewTask(EMPTY_FILTER, "u1")).toEqual([]);
  expect(assigneesForNewTask({ ...EMPTY_FILTER, assignee: "none" }, "u1")).toEqual([]);
});

test("toggleAssignee: 지금 담당 목록에 내가 있으면 빼고 없으면 끝에 넣는다(그때의 목록에서 계산)", () => {
  expect(toggleAssignee([other], me)).toEqual([other, me]);
  expect(toggleAssignee([me, other], me)).toEqual([other]);
  expect(toggleAssignee([], me)).toEqual([me]);
  // 연달아 두 번 = 원래대로(같은 옛 목록에서 두 번 계산하면 둘 다 "넣기"가 된다).
  expect(toggleAssignee(toggleAssignee([other], me), me)).toEqual([other]);
});

test("toggleAssigneeOnTask: 지금 목록에 그 할 일이 없으면 null(아무것도 바꾸거나 보내지 않는다)", () => {
  const tasks = [{ id: "t1", assignees: [other] }, { id: "t2", assignees: [me, other] }];
  expect(toggleAssigneeOnTask(tasks, "gone", me)).toBeNull();
  expect(toggleAssigneeOnTask<(typeof tasks)[number]>([], "t1", me)).toBeNull();
  const added = toggleAssigneeOnTask(tasks, "t1", me);
  expect(added?.assigneeIds).toEqual([other.id, me.id]);
  expect(added?.tasks[0].assignees).toEqual([other, me]);
  expect(added?.tasks[1]).toBe(tasks[1]);
  const removed = toggleAssigneeOnTask(tasks, "t2", me);
  expect(removed?.assigneeIds).toEqual([other.id]);
  // 담당이 모두 빠져 비는 것은 "찾았고 비웠다"(null 이 아니다).
  expect(toggleAssigneeOnTask([{ id: "t3", assignees: [me] }], "t3", me)?.assigneeIds).toEqual([]);
});

test("avatarTone: member order picks the colour (same person, same colour on the board and in presence)", () => {
  const members = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }, { id: "f" }, { id: "g" }];
  expect(avatarTone(members, "a")).toBe(0);
  expect(avatarTone(members, "c")).toBe(2);
  expect(avatarTone(members, "g")).toBe(6 % AVATAR_TONES);
  // 멤버가 아닌 사람(빠진 담당자 등)도 늘 같은 색 안에서 고른다.
  const outside = avatarTone(members, "outsider-id");
  expect(outside).toBe(avatarTone([], "outsider-id"));
  expect(outside).toBeGreaterThanOrEqual(0);
  expect(outside).toBeLessThan(AVATAR_TONES);
});
