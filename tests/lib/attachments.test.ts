import { expect, test } from "vitest";
import { isThumbnailImage, MAX_ATTACHMENT_BYTES, pickPastedImage, quickAddTitle } from "@/lib/attachments";

const file = (type: string, size = 1024, name = "image.png") => ({ type, size, name });

test("pickPastedImage: a pasted screenshot becomes the attachment", () => {
  const shot = file("image/png");
  expect(pickPastedImage([shot], "", "")).toEqual({ kind: "image", file: shot, extra: 0 });
});

test("pickPastedImage: nothing to do for plain text or non-image files", () => {
  expect(pickPastedImage([], "장보기", "")).toEqual({ kind: "none" });
  expect(pickPastedImage([], "", "")).toEqual({ kind: "none" });
  expect(pickPastedImage([file("application/pdf", 10, "a.pdf")], "", "")).toEqual({ kind: "none" });
});

test("pickPastedImage: several images → the first image, and how many were left out", () => {
  const first = file("image/jpeg", 10, "a.jpg");
  const second = file("image/png", 10, "b.png");
  expect(pickPastedImage([file("text/plain", 3, "memo.txt"), first, second], "", "")).toEqual({ kind: "image", file: first, extra: 1 });
});

test("pickPastedImage: a spreadsheet/document copy (real text in the html) stays a text paste", () => {
  // 엑셀은 복사한 칸의 그림도 함께 올린다 — 글을 붙이려던 사람에게 그림이 따라붙으면 안 된다.
  const excel = '<html><head><style>td { mso-number-format: General; }</style></head><body><table><tr><td>광파오븐</td><td>39만원</td></tr></table></body></html>';
  expect(pickPastedImage([file("image/png")], "광파오븐\t39만원\r\n", excel)).toEqual({ kind: "none" });
  expect(pickPastedImage([file("image/png")], "", "<p>회의 메모</p>")).toEqual({ kind: "none" });
});

test("pickPastedImage: multi-line or tabbed plain text (no html) stays a text paste", () => {
  expect(pickPastedImage([file("image/png")], "첫 줄\n둘째 줄", "")).toEqual({ kind: "none" });
  expect(pickPastedImage([file("image/png")], "가\t나", "")).toEqual({ kind: "none" });
});

test("pickPastedImage: a browser 'copy image' (<img>-only html + its URL as text) attaches the image", () => {
  const shot = file("image/png");
  const html = '<meta charset="utf-8"><img src="https://example.com/a.png" alt="">';
  expect(pickPastedImage([shot], "https://example.com/a.png", html)).toEqual({ kind: "image", file: shot, extra: 0 });
});

test("pickPastedImage: text that is just the file name (Finder file copy) or a single-line URL attaches the image", () => {
  const photo = file("image/jpeg", 10, "IMG_0001.jpg");
  expect(pickPastedImage([photo], "IMG_0001.jpg", "")).toEqual({ kind: "image", file: photo, extra: 0 });
  const shot = file("image/png");
  expect(pickPastedImage([shot], "https://example.com/a.png", "")).toEqual({ kind: "image", file: shot, extra: 0 });
  // 공백뿐인 글도 글로 치지 않는다.
  expect(pickPastedImage([shot], " \n", "")).toEqual({ kind: "image", file: shot, extra: 0 });
});

test("pickPastedImage: an image over 50MB is refused", () => {
  expect(pickPastedImage([file("image/png", MAX_ATTACHMENT_BYTES + 1)], "", "")).toEqual({ kind: "too-large" });
  const exact = file("image/png", MAX_ATTACHMENT_BYTES);
  expect(pickPastedImage([exact], "", "")).toEqual({ kind: "image", file: exact, extra: 0 });
});

test("quickAddTitle: the typed title (trimmed), or '이미지' when only an image is attached", () => {
  expect(quickAddTitle("  광파오븐 사기 ", false)).toBe("광파오븐 사기");
  expect(quickAddTitle("영수증", true)).toBe("영수증");
  expect(quickAddTitle("   ", true)).toBe("이미지");
  expect(quickAddTitle("", true)).toBe("이미지");
  expect(quickAddTitle("  ", false)).toBeNull();
});

test("isThumbnailImage: only image types the file route serves inline (never svg)", () => {
  for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]) expect(isThumbnailImage(type)).toBe(true);
  for (const type of ["image/svg+xml", "image/bmp", "application/pdf", "text/plain", ""]) expect(isThumbnailImage(type)).toBe(false);
});
