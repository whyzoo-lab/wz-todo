import { expect, test } from "vitest";
import { objectParticle } from "@/lib/korean";

test("object particle follows the final syllable's batchim", () => {
  expect(objectParticle("보고서")).toBe("를");
  expect(objectParticle("회의록")).toBe("을");
  expect(objectParticle("일정 정리")).toBe("를");
  expect(objectParticle("예산안")).toBe("을");
});

test("non-Hangul endings get 를", () => {
  expect(objectParticle("API")).toBe("를");
  expect(objectParticle("보고서 2")).toBe("를");
  expect(objectParticle("")).toBe("를");
});
