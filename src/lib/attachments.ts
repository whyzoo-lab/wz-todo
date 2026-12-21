// 첨부 파일 규칙 중 브라우저와 서버가 함께 쓰는 것(한도·붙여넣기·썸네일). 서버 모듈을 import 하지 않는다.

/** 첨부는 팀 내부용이라 파일당 한 한도만 둔다. */
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

/** 목록에 썸네일로 그릴 그림 종류 — `/api/files` 가 inline 으로 내주는 그림만(storage.ts 의 INLINE_TYPES). svg 는 내려받기라 뺀다. */
const THUMBNAIL_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);

export function isThumbnailImage(type: string): boolean {
  return THUMBNAIL_TYPES.has(type);
}

type ClipboardFile = { type: string; size: number };

export type PastedImage<F extends ClipboardFile> =
  | { kind: "none" }
  | { kind: "too-large" }
  /** extra = 함께 붙였지만 쓰지 않은 그림 수(할 일 하나에 첨부는 하나). */
  | { kind: "image"; file: F; extra: number };

/** html 에서 주석·스타일·스크립트·머리·태그(그림 <img> 포함)를 걷어 내고 남는 글자. &nbsp; 와 공백은 글로 치지 않는다. */
function htmlText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(nbsp|#160|#xa0);/gi, " ")
    .trim();
}

/**
 * 클립보드에 "진짜 글"이 함께 있는지 — 표·문단처럼 글을 붙이려던 복사인지.
 * html 에 그림 밖의 글이 있거나(엑셀·워드의 <table>·<p>), html 이 없을 때 글에 줄바꿈·탭이 있으면 그렇다.
 * 한 줄 글은 진짜 글로 치지 않는다 — 브라우저 "이미지 복사"는 그림 주소를, 파일 복사는 파일 이름을, 대화·문서 앱은 대체 글을 함께 싣는다.
 */
function carriesRealText(text: string, html: string): boolean {
  if (html.trim()) return htmlText(html) !== "";
  return /[\n\t]/.test(text.trim());
}

/**
 * 할 일 제목 입력칸에 붙여넣은(Ctrl+V) 것 중 첨부할 그림. text·html 은 클립보드의 text/plain·text/html.
 * 클립보드가 진짜 글(carriesRealText)을 싣고 있으면 글 붙여넣기로 둔다 — 엑셀·워드는 복사한 칸의 그림도 함께 올려 두므로,
 * 글을 붙이려던 사람에게 그림이 따라붙지 않게. 그 밖에는(그림 주소·파일 이름 한 줄 등) 그림이 이긴다.
 */
export function pickPastedImage<F extends ClipboardFile>(files: readonly F[], text: string, html: string): PastedImage<F> {
  const images = files.filter((file) => file.type.startsWith("image/"));
  const [first] = images;
  if (!first || carriesRealText(text, html)) return { kind: "none" };
  if (first.size > MAX_ATTACHMENT_BYTES) return { kind: "too-large" };
  return { kind: "image", file: first, extra: images.length - 1 };
}

/** 빠른 추가로 저장할 제목: 쓴 제목(앞뒤 공백 없이), 비었는데 그림이 붙어 있으면 "이미지", 둘 다 없으면 null(저장하지 않는다). */
export function quickAddTitle(title: string, hasImage: boolean): string | null {
  const text = title.trim();
  if (text) return text;
  return hasImage ? "이미지" : null;
}
