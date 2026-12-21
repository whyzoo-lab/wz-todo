import { afterEach, expect, test } from "vitest";
import { boardActor, completionOp, todayOp, updateTaskIn } from "@/lib/task-ops";
import type { TaskView } from "@/lib/types";

const me = { id: "u-me", name: "김태호" };

function task(extra: Partial<TaskView> = {}): TaskView {
  return {
    id: "t1", stageId: "s1", title: "할 일", content: "", linkUrl: null, file: null, author: me, assignees: [], dueDate: null,
    completedAt: null, completedBy: null, checklist: [], comments: [], position: 0,
    createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z", canDelete: true, canViewHistory: true, labelIds: [], inToday: false,
    ...extra,
  };
}

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function captureFetch() {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push({ url, init: init ?? {} }); return new Response("{}"); }) as typeof fetch;
  return calls;
}

test("boardActor: the viewer's member name, the same fallback everywhere when the viewer is not a member", () => {
  expect(boardActor([me, { id: "u-2", name: "이영희" }], "u-me")).toEqual(me);
  // 멤버가 아닌 사이트 관리자: 보드에서 체크하든 시트에서 체크하든 같은 이름.
  expect(boardActor([me], "u-admin")).toEqual({ id: "u-admin", name: "나" });
});

test("completionOp: completes with the actor and PATCHes completed, undo clears both", async () => {
  const calls = captureFetch();
  const done = completionOp("t1", true, me);
  const updated = done.update(task());
  expect(updated.completedAt).not.toBeNull();
  expect(updated.completedBy).toEqual(me);
  expect(done.failMessage).toBe("할 일을 완료하지 못했습니다.");
  await done.request();
  expect(calls[0].url).toBe("/api/tasks/t1");
  expect(calls[0].init.method).toBe("PATCH");
  expect(JSON.parse(String(calls[0].init.body))).toEqual({ completed: true });

  const undo = completionOp("t1", false, me);
  expect(undo.update(updated)).toMatchObject({ completedAt: null, completedBy: null });
  expect(undo.failMessage).toBe("완료를 취소하지 못했습니다.");
});

test("todayOp: PUT to add, DELETE to remove, with matching messages", async () => {
  const calls = captureFetch();
  const add = todayOp("t1", true);
  expect(add.update(task()).inToday).toBe(true);
  expect(add.failMessage).toBe("오늘에 담지 못했습니다.");
  await add.request();
  const remove = todayOp("t1", false);
  expect(remove.update(task({ inToday: true })).inToday).toBe(false);
  expect(remove.failMessage).toBe("오늘에서 빼지 못했습니다.");
  await remove.request();
  expect(calls.map((call) => [call.url, call.init.method])).toEqual([["/api/tasks/t1/today", "PUT"], ["/api/tasks/t1/today", "DELETE"]]);
});

test("updateTaskIn: changes only that task in the board payload", () => {
  const board = { tasks: [task(), task({ id: "t2" })], other: 1 };
  const next = updateTaskIn(board, "t2", (item) => ({ ...item, title: "바뀜" }));
  expect(next.tasks.map((item) => item.title)).toEqual(["할 일", "바뀜"]);
  expect(next.tasks[0]).toBe(board.tasks[0]);
  expect(next.other).toBe(1);
});
