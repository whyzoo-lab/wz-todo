// 로고 후보 SVG 를 읽어 용도별(앱 아이콘·maskable·단색 뱃지) 이미지로 만드는 공용 함수.
// 후보 SVG 규칙: viewBox 0 0 512 512, 바탕은 class="tile" 인 rect 하나, 글자 획은 아래 색 상수만 쓴다.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const LOGO_DIR = path.join(ROOT, "design", "logo");
export const CANDIDATES = ["candidate-a", "candidate-b", "candidate-c"];

// 앱에 쓰는 로고. 바꾸려면 이 한 줄을 고치고 `npm run icons` 를 다시 돌린다.
export const CHOSEN = "candidate-a";

// src/app/globals.css 토큰과 같은 값
export const COLORS = {
  ink: "#100f0d", // 라이트 --ink (아이콘 바탕)
  canvas: "#f1ede6", // 라이트 --canvas (획, manifest 바탕·테마 색)
  check: "#56d3a0", // 다크 --ok (체크 획)
  darkCanvas: "#07070f", // 다크 --canvas
};

export async function readCandidate(name) {
  return readFile(path.join(LOGO_DIR, `${name}.svg`), "utf8");
}

// maskable 은 OS 가 원·물방울 등으로 자르므로 글자를 지름 80% 안전 영역 안으로 줄인다.
export const MASKABLE_SCALE = 0.86;

/** 바탕을 모서리 없이 꽉 채운다 — maskable·apple 아이콘용(OS 가 모양을 잘라 낸다). glyphScale 로 글자를 가운데 기준으로 줄인다. */
export function fullBleed(svg, glyphScale = 1) {
  const tile = svg.match(/<rect class="tile"[^>]*\/>/)?.[0];
  if (!tile) throw new Error('후보 SVG 에 class="tile" 바탕이 없다');
  const square = tile.replace(/\s+rx="[^"]*"/, "");
  const open = `<g transform="translate(256 256) scale(${glyphScale}) translate(-256 -256)">`;
  return svg.replace(tile, `${square}${open}`).replace("</svg>", "</g></svg>");
}

/** 바탕을 빼고 획을 모두 흰색으로 — 안드로이드 상태 표시줄 뱃지용. */
export function monochrome(svg) {
  return svg
    .replace(/<rect class="tile"[^>]*\/>/, "")
    .replaceAll(COLORS.canvas, "#ffffff")
    .replaceAll(COLORS.check, "#ffffff");
}

/** SVG 를 size×size PNG 로 — 브라우저처럼 그 크기에서 바로 그린다(512 원본은 72dpi 기준 512px).
 *  opaque 면 투명 채널을 뺀다(꽉 찬 바탕 아이콘: iOS 는 투명을 검게 칠한다). */
export function renderPng(svg, size, { opaque = false } = {}) {
  const image = sharp(Buffer.from(svg), { density: (72 * size) / 512 }).resize(size, size);
  return (opaque ? image.flatten({ background: COLORS.ink }) : image).png().toBuffer();
}

/** 단색 뱃지: 획만 잘라 내 가운데 두고 size 의 inner 비율만큼 채운다. */
export async function renderBadge(svg, size, inner = 0.84) {
  const glyph = await sharp(Buffer.from(monochrome(svg)), { density: 288 }).trim().png().toBuffer();
  const box = Math.round(size * inner);
  const fitted = await sharp(glyph).resize(box, box, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const pad = Math.floor((size - box) / 2);
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: fitted, left: pad, top: pad }])
    .png()
    .toBuffer();
}
