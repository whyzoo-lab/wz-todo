// 로고 점검 시트: 후보마다 16·32·64·192·512px(라이트·다크 바탕), maskable 자르기(원·둥근 사각, 안전 영역 80%),
// 폰 홈 화면 모형, 단색 뱃지를 한 장에 모아 design/logo/check-sheet.png 로 저장한다.
// 실행: node scripts/logo-sheet.mjs
import path from "node:path";
import sharp from "sharp";
import { CANDIDATES, CHOSEN, COLORS, LOGO_DIR, MASKABLE_SCALE, fullBleed, readCandidate, renderBadge, renderPng } from "./logo-lib.mjs";

const LABELS = {
  "candidate-a": "A  둥근 사각 + W 획이 체크로",
  "candidate-b": "B  WZ 모노그램 + 이어지는 체크",
  "candidate-c": "C  말풍선(알림) + 체크",
};

const WIDTH = 1900;
const BLOCK = 600;
const TOP = 70;
const HEIGHT = TOP + BLOCK * CANDIDATES.length;
const FONT = "font-family=\"Malgun Gothic, Noto Sans KR, sans-serif\"";

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const text = (x, y, s, size = 18, fill = COLORS.ink, weight = 400) =>
  `<text x="${x}" y="${y}" ${FONT} font-size="${size}" font-weight="${weight}" fill="${fill}">${esc(s)}</text>`;

/** 확대해서 보는 용도: 작은 PNG 를 픽셀 그대로(최근접) 키운다. */
const magnify = (png, size) => sharp(png).resize(size, size, { kernel: "nearest" }).png().toBuffer();

/** 모양(원·둥근 사각)으로 잘라 낸다. */
async function crop(png, size, shape) {
  const mask = shape === "circle"
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${size * 0.22}"/></svg>`;
  return sharp(png).resize(size, size).composite([{ input: Buffer.from(mask), blend: "dest-in" }]).png().toBuffer();
}

async function main() {
  const shapes = [];
  const layers = [];
  const overlays = []; // 아이콘 위에 겹쳐 그릴 표시(안전 영역 원)
  shapes.push(text(24, 44, "WZ todo 로고 후보 점검 — 실제 크기 + 16·32px 확대(픽셀 그대로)", 26, COLORS.ink, 700));

  for (const [index, name] of CANDIDATES.entries()) {
    const svg = await readCandidate(name);
    const maskable = await renderPng(fullBleed(svg, MASKABLE_SCALE), 512);
    const y0 = TOP + index * BLOCK;
    shapes.push(`<line x1="0" y1="${y0}" x2="${WIDTH}" y2="${y0}" stroke="#cec6b7" stroke-width="2"/>`);
    shapes.push(text(24, y0 + 36, `${LABELS[name]}${name === CHOSEN ? "   ← 지금 앱에 쓰는 로고" : ""}`, 24, COLORS.ink, 700));

    // 라이트·다크 바탕 위 실제 크기 + 확대
    for (const [row, bg, fg] of [[0, COLORS.canvas, COLORS.ink], [1, COLORS.darkCanvas, "#f2f2f7"]]) {
      const px = 24, py = y0 + 56 + row * 262, pw = 620, ph = 246;
      shapes.push(`<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="14" fill="${bg}" stroke="#cec6b7"/>`);
      shapes.push(text(px + 14, py + 26, row === 0 ? "라이트 바탕" : "다크 바탕", 15, fg));
      let x = px + 18;
      const base = py + 226;
      for (const size of [16, 32, 64, 192]) {
        layers.push({ input: await renderPng(svg, size), left: x, top: base - size });
        shapes.push(text(x, base - size - 8, `${size}`, 13, fg));
        x += size + 22;
      }
      const sixteen = await magnify(await renderPng(svg, 16), 80);
      const thirtyTwo = await magnify(await renderPng(svg, 32), 80);
      layers.push({ input: sixteen, left: px + pw - 190, top: py + 48 });
      layers.push({ input: thirtyTwo, left: px + pw - 98, top: py + 48 });
      shapes.push(text(px + pw - 190, py + 148, "16 ×5", 13, fg));
      shapes.push(text(px + pw - 98, py + 148, "32 ×2.5", 13, fg));
    }

    // 512 실제 크기
    layers.push({ input: await renderPng(svg, 512), left: 664, top: y0 + 56 });
    shapes.push(text(664, y0 + 586, "512", 13));

    // maskable: 원·둥근 사각 자르기 + 안전 영역(지름 80%) 표시
    const mx = 1190, my = y0 + 70, ms = 200;
    layers.push({ input: await crop(maskable, ms, "circle"), left: mx, top: my });
    layers.push({ input: await crop(maskable, ms, "rounded"), left: mx + 230, top: my });
    layers.push({ input: await sharp(maskable).resize(ms, ms).png().toBuffer(), left: mx + 460, top: my });
    overlays.push(`<circle cx="${mx + 460 + ms / 2}" cy="${my + ms / 2}" r="${ms * 0.4}" fill="none" stroke="#ff4d6d" stroke-width="2" stroke-dasharray="6 5"/>`);
    shapes.push(text(mx, my - 10, "maskable 원", 14));
    shapes.push(text(mx + 230, my - 10, "maskable 둥근 사각", 14));
    shapes.push(text(mx + 460, my - 10, "안전 영역 80%", 14));

    // 폰 홈 화면 모형 + 상태 표시줄 뱃지
    const hx = 1190, hy = y0 + 300, hw = 660, hh = 284;
    shapes.push(`<defs><linearGradient id="wall${index}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3b5b8c"/><stop offset="1" stop-color="#c58a6a"/></linearGradient></defs>`);
    shapes.push(`<rect x="${hx}" y="${hy}" width="${hw}" height="${hh}" rx="22" fill="url(#wall${index})"/>`);
    shapes.push(`<rect x="${hx}" y="${hy}" width="${hw}" height="36" rx="22" fill="#000" opacity=".35"/>`);
    shapes.push(text(hx + 22, hy + 25, "9:41", 16, "#fff", 700));
    layers.push({ input: await renderBadge(svg, 24), left: hx + 80, top: hy + 6 });
    shapes.push(text(hx + 112, hy + 25, "← 알림 뱃지 24px", 13, "#fff"));
    layers.push({ input: await renderBadge(svg, 72), left: hx + hw - 92, top: hy + 52 });
    shapes.push(`<rect x="${hx + hw - 96}" y="${hy + 48}" width="80" height="80" rx="10" fill="none" stroke="#fff" stroke-opacity=".5" stroke-dasharray="4 4"/>`);
    shapes.push(text(hx + hw - 104, hy + 146, "뱃지 72", 13, "#fff"));
    const tile = 112;
    const apps = ["메시지", "WZ todo", "캘린더"];
    for (const [i, label] of apps.entries()) {
      const ax = hx + 40 + i * 168, ay = hy + 78;
      if (label === "WZ todo") {
        layers.push({ input: await crop(maskable, tile, "rounded"), left: ax, top: ay });
      } else {
        shapes.push(`<rect x="${ax}" y="${ay}" width="${tile}" height="${tile}" rx="${tile * 0.22}" fill="#fff" opacity=".55"/>`);
      }
      shapes.push(`<text x="${ax + tile / 2}" y="${ay + tile + 30}" text-anchor="middle" ${FONT} font-size="19" fill="#fff">${label}</text>`);
    }
  }

  const base = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><rect width="100%" height="100%" fill="#ffffff"/>${shapes.join("")}</svg>`;
  const out = path.join(LOGO_DIR, "check-sheet.png");
  const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">${overlays.join("")}</svg>`;
  await sharp(Buffer.from(base)).composite([...layers, { input: Buffer.from(overlay), left: 0, top: 0 }]).png().toFile(out);
  console.log(`점검 시트를 만들었다: ${path.relative(process.cwd(), out)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
