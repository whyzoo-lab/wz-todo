import { expect, test } from "vitest";
import { hasScrollbar, setDifference } from "@/lib/scrollbar-activity";

const box = { overflowX: "visible", overflowY: "visible", scrollWidth: 100, clientWidth: 100, scrollHeight: 100, clientHeight: 100 };

test("hasScrollbar: overflow 가 auto·scroll 이고 내용이 넘칠 때만", () => {
  expect(hasScrollbar({ ...box, overflowY: "auto", scrollHeight: 300 })).toBe(true);
  expect(hasScrollbar({ ...box, overflowX: "scroll", scrollWidth: 101 })).toBe(true);
  expect(hasScrollbar({ ...box, overflowY: "auto" })).toBe(false); // 넘치지 않으면 막대가 없다
  expect(hasScrollbar({ ...box, overflowY: "hidden", scrollHeight: 300 })).toBe(false);
  expect(hasScrollbar({ ...box, overflowX: "clip", scrollWidth: 300 })).toBe(false);
  expect(hasScrollbar({ ...box, scrollHeight: 300 })).toBe(false); // visible 은 제 막대가 없다
});

test("setDifference: 새로 들어온 것과 빠진 것", () => {
  const a = { id: "a" }, b = { id: "b" }, c = { id: "c" };
  const { added, removed } = setDifference(new Set([a, b]), new Set([b, c]));
  expect(added).toEqual([c]);
  expect(removed).toEqual([a]);
});
