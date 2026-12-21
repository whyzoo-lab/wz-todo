import { expect, test } from "vitest";
import { inlineCommitValue, inlineKeyAction } from "@/lib/inline-edit";

test("inlineKeyAction: Enter saves, Escape cancels, other keys do nothing", () => {
  expect(inlineKeyAction("Enter", false)).toBe("save");
  expect(inlineKeyAction("Escape", false)).toBe("cancel");
  expect(inlineKeyAction("a", false)).toBeNull();
  expect(inlineKeyAction("Tab", false)).toBeNull();
});

test("inlineKeyAction: while the IME is composing Hangul, Enter and Escape only end the composition", () => {
  expect(inlineKeyAction("Enter", true)).toBeNull();
  expect(inlineKeyAction("Escape", true)).toBeNull();
});

test("inlineCommitValue: trims and returns the new value when it changed", () => {
  expect(inlineCommitValue("광파오븐", "  광파오븐 사기 ")).toBe("광파오븐 사기");
});

test("inlineCommitValue: empty or whitespace-only keeps the original (no save)", () => {
  expect(inlineCommitValue("광파오븐", "")).toBeNull();
  expect(inlineCommitValue("광파오븐", "   ")).toBeNull();
});

test("inlineCommitValue: unchanged after trimming is not a save", () => {
  expect(inlineCommitValue("광파오븐", "광파오븐")).toBeNull();
  expect(inlineCommitValue("광파오븐", " 광파오븐  ")).toBeNull();
});
