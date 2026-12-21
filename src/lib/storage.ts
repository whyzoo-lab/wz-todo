import { promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

/**
 * 첨부 파일이 어디에 있는지 정하는 유일한 곳. 저장소는 둘:
 *
 *   - 로컬 — 볼륨의 폴더(UPLOAD_DIR). 기본값이고, 운영(VPS)은 이것을 쓴다.
 *   - 버킷 — S3 호환 오브젝트 저장소(Supabase Storage). SUPABASE_URL 과 SUPABASE_SERVICE_ROLE_KEY 가 있을 때만.
 *            파일 시스템이 인스턴스마다 따로이고 사라지는 서버리스에서 쓰려고 남겨 둔 길이다.
 *
 * 호출하는 쪽은 DB 의 `stored_name` 만 넘기고, 모든 경로는 basename() 을 거쳐 만든 이름이 업로드 폴더 밖으로 나가지 못한다.
 */
export function isObjectStorage() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function bucket() {
  return process.env.SUPABASE_STORAGE_BUCKET ?? "uploads";
}

function objectUrl(storedName: string) {
  const base = (process.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
  return `${base}/storage/v1/object/${bucket()}/${encodeURIComponent(path.basename(storedName))}`;
}

function serviceHeaders() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  return { apikey: key, Authorization: `Bearer ${key}` };
}

export function uploadDir() {
  return process.env.UPLOAD_DIR ?? "/data/uploads";
}

export function uploadPath(storedName: string) {
  return path.join(/*turbopackIgnore: true*/ uploadDir(), path.basename(storedName));
}

/**
 * 내려받기용으로 파일을 연다. 전체를 메모리에 올리지 않고 스트림으로 준다. 없거나 읽을 수 없으면 던진다.
 * size 는 바이트 수(버킷이 길이를 알려 주지 않으면 null). 로컬은 먼저 열고 그 핸들로 크기를 재므로, 그 사이 지워져도 연 파일을 끝까지 보낸다.
 */
export async function openUpload(storedName: string): Promise<{ size: number | null; stream: ReadableStream<Uint8Array> }> {
  if (!isObjectStorage()) {
    const handle = await fs.open(uploadPath(storedName), "r");
    try {
      const { size } = await handle.stat();
      // 스트림이 끝나거나 끊기면(받는 쪽이 닫으면) 핸들도 닫힌다(autoClose).
      return { size, stream: Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array> };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  const response = await fetch(objectUrl(storedName), { headers: serviceHeaders(), cache: "no-store" });
  if (!response.ok || !response.body) throw new Error(`저장소 읽기 실패: ${response.status}`);
  const length = response.headers.get("content-length");
  return { size: length && /^\d+$/.test(length) ? Number(length) : null, stream: response.body };
}

export async function removeUpload(storedName: string) {
  if (!isObjectStorage()) {
    await fs.unlink(uploadPath(storedName)).catch(() => undefined);
    return;
  }
  await fetch(objectUrl(storedName), { method: "DELETE", headers: serviceHeaders() }).catch(() => undefined);
}

/**
 * 덮어쓰지 않고 쓴다: 로컬은 "wx" 플래그로, 버킷은 upsert 를 끈 채로 — 이름이 겹치면 다른 파일을 덮지 않고 실패한다.
 */
export async function writeUpload(storedName: string, data: Buffer, contentType = "application/octet-stream") {
  if (!isObjectStorage()) {
    await fs.mkdir(uploadDir(), { recursive: true });
    const target = uploadPath(storedName);
    await fs.writeFile(target, data, { flag: "wx" });
    return target;
  }
  const response = await fetch(objectUrl(storedName), {
    method: "POST",
    headers: { ...serviceHeaders(), "Content-Type": contentType, "x-upsert": "false" },
    body: new Uint8Array(data),
  });
  if (!response.ok) throw new Error(`저장소 쓰기 실패: ${response.status} ${await response.text()}`);
  return objectUrl(storedName);
}

// 올린 파일의 저장 이름. 확장자는 경로·오브젝트 키에 들어가므로 걸러 내고, 이름이 겹치지 않게 id 를 쓴다.
export function storedNameFor(fileId: string, originalName: string, fallbackExtension = "") {
  const extension = path.extname(originalName).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 12);
  return `${fileId}${extension === "." || !extension ? fallbackExtension : extension}`;
}

// Content-Type 은 올린 사람이 정한 값이라, MIME 형식으로 보일 때만 그대로 돌려준다.
const MIME_PATTERN = /^[\w.+-]+\/[\w.+-]+$/;

export function safeMimeType(value: string | null | undefined) {
  return value && MIME_PATTERN.test(value) ? value : "application/octet-stream";
}

// 브라우저가 그 자리에서 보여 줘도 되는 종류. 나머지는 모두 내려받기로 강제해, 올린 .html·.svg 가 우리 출처에서 실행되지 못하게 한다.
const INLINE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "application/pdf"]);

export function isInlineViewable(mimeType: string) {
  return INLINE_TYPES.has(mimeType);
}
