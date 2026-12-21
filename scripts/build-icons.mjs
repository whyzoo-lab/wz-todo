// 고른 로고(logo-lib.mjs 의 CHOSEN)로 앱 아이콘을 만든다. 실행: npm run icons
//   src/app/icon.svg            브라우저 탭 아이콘
//   src/app/apple-icon.png      iOS 홈 화면(180, 꽉 찬 바탕 — iOS 가 모서리를 깎는다)
//   public/icons/icon-192.png   manifest·알림 아이콘
//   public/icons/icon-512.png   manifest
//   public/icons/maskable-512.png  안드로이드 적응형(글자를 안전 영역 안으로 줄임)
//   public/icons/badge-72.png   안드로이드 상태 표시줄 뱃지(흰 글자, 투명 바탕)
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { CHOSEN, MASKABLE_SCALE, ROOT, fullBleed, readCandidate, renderBadge, renderPng } from "./logo-lib.mjs";

async function main() {
  const svg = await readCandidate(CHOSEN);
  const icons = path.join(ROOT, "public", "icons");
  await mkdir(icons, { recursive: true });

  const outputs = [
    [path.join(ROOT, "src", "app", "icon.svg"), Buffer.from(svg)],
    [path.join(ROOT, "src", "app", "apple-icon.png"), await renderPng(fullBleed(svg), 180, { opaque: true })],
    [path.join(icons, "icon-192.png"), await renderPng(svg, 192)],
    [path.join(icons, "icon-512.png"), await renderPng(svg, 512)],
    [path.join(icons, "maskable-512.png"), await renderPng(fullBleed(svg, MASKABLE_SCALE), 512, { opaque: true })],
    [path.join(icons, "badge-72.png"), await renderBadge(svg, 72)],
  ];
  for (const [file, data] of outputs) {
    await writeFile(file, data);
    console.log(`${path.relative(ROOT, file)} (${data.length} bytes)`);
  }
  console.log(`로고 ${CHOSEN} 로 아이콘 ${outputs.length}개를 만들었다.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
