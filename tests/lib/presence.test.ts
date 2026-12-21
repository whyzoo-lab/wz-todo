import { afterEach, expect, test } from "vitest";
import { subscribePresence } from "@/lib/events";
import { joinPresence, presentUsers } from "@/lib/presence";

const leaves: (() => void)[] = [];
afterEach(() => { while (leaves.length) leaves.pop()?.(); });
const join = (projectId: string, id: string, name: string) => {
  const leave = joinPresence(projectId, { id, name });
  leaves.push(leave);
  return leave;
};

test("viewers are listed in the order they arrived, once each", () => {
  join("p1", "a", "가나");
  join("p1", "b", "다라");
  join("p1", "a", "가나"); // 두 번째 탭
  expect(presentUsers("p1")).toEqual([{ id: "a", name: "가나" }, { id: "b", name: "다라" }]);
  expect(presentUsers("other")).toEqual([]);
});

test("a viewer with two tabs stays until the last tab closes", () => {
  const first = join("p2", "a", "가나");
  const second = join("p2", "a", "가나");
  first();
  first(); // 두 번 불러도 한 번만 빠진다
  expect(presentUsers("p2").map((user) => user.id)).toEqual(["a"]);
  second();
  expect(presentUsers("p2")).toEqual([]);
});

test("the project hears about arrivals and departures, not about extra tabs", () => {
  let changes = 0;
  const off = subscribePresence("p3", () => { changes += 1; });
  const first = join("p3", "a", "가나");
  const second = join("p3", "a", "가나");
  expect(changes).toBe(1);
  first();
  expect(changes).toBe(1);
  second();
  expect(changes).toBe(2);
  off();
});
