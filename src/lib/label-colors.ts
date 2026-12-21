import type { CSSProperties } from "react";

// 라벨 색 10가지(Trello 와 같은 묶음). DB 에는 색 키만 저장하고, 실제 색은 여기 한 곳에서 정한다(서버 검증·화면이 같이 쓴다).
// 라이트: 밝은 바탕 + 짙은 남색 글자, 다크: 짙은 바탕 + 흰 글자 — 둘 다 라벨 이름 글자가 4.5:1 이상(tests/lib/label-colors.test.ts).
// 할 일 줄의 색 막대는 글자가 없는 표시라 두 테마 모두 밝은 색을 쓴다(다크 배경에서 잘 보이게).

export const LABEL_COLORS = ["green", "yellow", "orange", "red", "purple", "blue", "sky", "lime", "pink", "gray"] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];

export const LABEL_COLOR_NAMES: Record<LabelColor, string> = {
  green: "초록", yellow: "노랑", orange: "주황", red: "빨강", purple: "보라",
  blue: "파랑", sky: "하늘", lime: "연두", pink: "분홍", gray: "회색",
};

export const LABEL_TEXT = { light: "#172b4d", dark: "#ffffff" } as const;

export const LABEL_SWATCHES: Record<LabelColor, { light: string; dark: string }> = {
  green: { light: "#4bce97", dark: "#216e4e" },
  yellow: { light: "#f5cd47", dark: "#7f5f01" },
  orange: { light: "#fea362", dark: "#a54800" },
  red: { light: "#f87168", dark: "#ae2e24" },
  purple: { light: "#9f8fef", dark: "#5e4db2" },
  blue: { light: "#579dff", dark: "#0055cc" },
  sky: { light: "#6cc3e0", dark: "#206a83" },
  lime: { light: "#94c748", dark: "#4c6b1f" },
  pink: { light: "#e774bb", dark: "#943d73" },
  gray: { light: "#9fadbc", dark: "#596773" },
};

export function isLabelColor(value: unknown): value is LabelColor {
  return typeof value === "string" && (LABEL_COLORS as readonly string[]).includes(value);
}

/** 알 수 없는 키(앞으로 색을 줄이거나 바꿨을 때)는 회색으로 그린다. */
export function swatchOf(color: string): { light: string; dark: string } {
  return isLabelColor(color) ? LABEL_SWATCHES[color] : LABEL_SWATCHES.gray;
}

/** 라벨 칩·막대가 쓰는 CSS 변수. globals.css 가 테마에 맞는 쪽을 고른다. */
export function labelStyle(color: string): CSSProperties {
  const swatch = swatchOf(color);
  return { "--label-light": swatch.light, "--label-dark": swatch.dark } as CSSProperties;
}

/** 이름이 없는 라벨은 색 이름으로 부른다(막대의 툴팁·읽어 주기). */
export function labelDisplayName(label: { name: string; color: string }): string {
  return label.name.trim() || `${isLabelColor(label.color) ? LABEL_COLOR_NAMES[label.color] : "회색"} 라벨`;
}

// WCAG 2.x 대비 -------------------------------------------------------------------------

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const value = parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 두 #rrggbb 색의 대비(1~21). */
export function contrastRatio(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}
