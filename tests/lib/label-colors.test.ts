import { expect, test } from "vitest";
import {
  contrastRatio, isLabelColor, LABEL_COLOR_NAMES, LABEL_COLORS, LABEL_SWATCHES, LABEL_TEXT, labelDisplayName, labelStyle, swatchOf,
} from "@/lib/label-colors";

test("there are exactly 10 label colors, each with a Korean name and both theme swatches", () => {
  expect(LABEL_COLORS).toHaveLength(10);
  expect(new Set(LABEL_COLORS).size).toBe(10);
  for (const color of LABEL_COLORS) {
    expect(LABEL_COLOR_NAMES[color]).toMatch(/\S/);
    expect(LABEL_SWATCHES[color].light).toMatch(/^#[0-9a-f]{6}$/);
    expect(LABEL_SWATCHES[color].dark).toMatch(/^#[0-9a-f]{6}$/);
  }
});

test("label name text passes 4.5:1 on every swatch in light and dark themes", () => {
  for (const color of LABEL_COLORS) {
    expect(contrastRatio(LABEL_TEXT.light, LABEL_SWATCHES[color].light), `${color} light`).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(LABEL_TEXT.dark, LABEL_SWATCHES[color].dark), `${color} dark`).toBeGreaterThanOrEqual(4.5);
  }
});

test("row bars (bright swatch) stand out on the dark glass surface", () => {
  for (const color of LABEL_COLORS) expect(contrastRatio(LABEL_SWATCHES[color].light, "#1a1b2a"), color).toBeGreaterThanOrEqual(3);
});

test("contrastRatio matches known values", () => {
  expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrastRatio("#777777", "#777777")).toBeCloseTo(1, 5);
});

test("isLabelColor / swatchOf / labelStyle / labelDisplayName", () => {
  expect(isLabelColor("green")).toBe(true);
  expect(isLabelColor("#00ff00")).toBe(false);
  expect(isLabelColor(undefined)).toBe(false);
  expect(swatchOf("nope")).toEqual(LABEL_SWATCHES.gray);
  expect(labelStyle("blue")).toEqual({ "--label-light": LABEL_SWATCHES.blue.light, "--label-dark": LABEL_SWATCHES.blue.dark });
  expect(labelDisplayName({ name: " 긴급 ", color: "red" })).toBe("긴급");
  expect(labelDisplayName({ name: "", color: "red" })).toBe("빨강 라벨");
});
