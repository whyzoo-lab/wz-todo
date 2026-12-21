import { expect, test } from "vitest";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments";
import {
  ATTACHMENT_TOO_LARGE, MAX_ATTACHMENT_LABEL, PROJECT_STORAGE_FULL, PROJECT_STORAGE_LIMIT_BYTES, UPLOAD_BODY_SLACK_BYTES,
  uploadBodyTooLarge,
} from "@/lib/upload-limits";

test("the size label and message follow the limit constant", () => {
  expect(MAX_ATTACHMENT_LABEL).toBe(`${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB`);
  expect(ATTACHMENT_TOO_LARGE).toBe(`파일은 최대 ${MAX_ATTACHMENT_LABEL}까지 올릴 수 있습니다.`);
  expect(PROJECT_STORAGE_LIMIT_BYTES).toBe(5 * 1024 * 1024 * 1024);
  expect(PROJECT_STORAGE_FULL).toContain("5GB");
});

test("uploadBodyTooLarge: only a declared length over the limit plus slack is refused before reading", () => {
  const edge = MAX_ATTACHMENT_BYTES + UPLOAD_BODY_SLACK_BYTES;
  expect(uploadBodyTooLarge(String(edge))).toBe(false);
  expect(uploadBodyTooLarge(String(edge + 1))).toBe(true);
  expect(uploadBodyTooLarge(String(1024))).toBe(false);
  // 길이를 밝히지 않았거나 알아볼 수 없으면 여기서 끊지 않는다(읽은 뒤 파일 크기로 다시 본다)
  expect(uploadBodyTooLarge(null)).toBe(false);
  expect(uploadBodyTooLarge("")).toBe(false);
  expect(uploadBodyTooLarge("abc")).toBe(false);
  expect(uploadBodyTooLarge("-5")).toBe(false);
});
