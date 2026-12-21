import { expect, test } from "vitest";
import { linkedTaskStep } from "@/lib/task-route";

const base = { target: "B", current: "A", dirty: false, saving: false, asking: false };

test("linkedTaskStep: a clean sheet (or none) follows the link right away", () => {
  expect(linkedTaskStep({ ...base })).toBe("open");
  expect(linkedTaskStep({ ...base, current: null })).toBe("open");
  expect(linkedTaskStep({ ...base, target: null })).toBe("open");
  expect(linkedTaskStep({ ...base, target: "A" })).toBe("none");
});

test("linkedTaskStep: unsaved changes ask first; saving waits; an open confirm ignores the link", () => {
  expect(linkedTaskStep({ ...base, dirty: true })).toBe("ask");
  expect(linkedTaskStep({ ...base, saving: true })).toBe("wait");
  expect(linkedTaskStep({ ...base, dirty: true, saving: true })).toBe("wait");
  expect(linkedTaskStep({ ...base, dirty: true, asking: true })).toBe("ignore");
  // 고치던 시트로 다시 오는 링크는 아무것도 하지 않는다.
  expect(linkedTaskStep({ ...base, target: "A", dirty: true })).toBe("none");
});
