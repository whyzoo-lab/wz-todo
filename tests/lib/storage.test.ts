import { afterEach, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openUpload, removeUpload, writeUpload } from "@/lib/storage";

// 로컬 업로드 폴더: 쓰기·스트리밍 읽기·지우기.

const uploadRoot = mkdtempSync(path.join(tmpdir(), "wztodo-storage-"));
process.env.UPLOAD_DIR = uploadRoot;

afterEach(() => rmSync(uploadRoot, { recursive: true, force: true }));

async function readAll(stream: ReadableStream<Uint8Array>) {
  return Buffer.from(await new Response(stream).arrayBuffer());
}

test("openUpload streams the stored bytes and reports their size", async () => {
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 7, 0xab); // 스트림 한 조각(64KB)보다 훨씬 크게
  bytes.write("머리", 0);
  await writeUpload("big.bin", bytes);

  const opened = await openUpload("big.bin");
  expect(opened.size).toBe(bytes.length);
  expect((await readAll(opened.stream)).equals(bytes)).toBe(true);
});

test("openUpload refuses a missing file and never leaves the upload folder", async () => {
  await expect(openUpload("none.bin")).rejects.toThrow();
  await writeUpload("a.txt", Buffer.from("a"));
  // 저장 이름은 basename 으로만 쓴다 — 경로를 섞어도 폴더 안의 같은 이름을 연다
  expect((await readAll((await openUpload("../../a.txt")).stream)).toString()).toBe("a");

  await removeUpload("a.txt");
  await expect(openUpload("a.txt")).rejects.toThrow();
});
