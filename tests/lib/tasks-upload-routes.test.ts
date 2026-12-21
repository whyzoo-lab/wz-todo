import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { all, run } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import { createTask } from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import {
  ATTACHMENT_TOO_LARGE, PROJECT_STORAGE_FULL, PROJECT_STORAGE_LIMIT_BYTES, UPLOAD_RATE_LIMIT, UPLOAD_TOO_FREQUENT,
} from "@/lib/upload-limits";
import { makeProject, makeUser, resetDb } from "../helpers/db";

// 두 업로드 라우트(할 일 만들기·첨부 바꾸기)의 관문: 본문 길이, 회원별 업로드 횟수, 프로젝트 용량.
// 세션 쿠키(next/headers)는 테스트에서 읽을 수 없으므로 getSessionUser 만 바꿔 끼운다.

const session = vi.hoisted(() => ({ user: null as SessionUser | null }));
// 관문(requireUser)은 교차 사이트 요청을 막으려고 요청 헤더(next/headers)를 읽는다 — 같은 출처 요청처럼 빈 헤더를 준다.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  getSessionUser: async () => session.user,
  setUserSession: async () => undefined,
  clearSession: async () => undefined,
}));
// 알림 전달은 이 테스트의 관심이 아니다
vi.mock("@/lib/notify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notify")>()),
  notifyAfterCommit: async () => undefined,
}));

const fileRoute = await import("@/app/api/tasks/[id]/file/route");
const tasksRoute = await import("@/app/api/projects/[id]/tasks/route");

const uploadRoot = mkdtempSync(path.join(tmpdir(), "wztodo-upload-routes-"));
process.env.UPLOAD_DIR = uploadRoot;

beforeEach(async () => {
  session.user = null;
  await resetDb();
});
afterEach(() => rmSync(uploadRoot, { recursive: true, force: true }));

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

async function setup() {
  const owner = await makeUser();
  const { projectId, stageIds } = await makeProject(owner);
  const access = (await getProjectAccess(projectId, owner))!;
  const taskId = ok(await createTask(access, { stageId: stageIds.todo, title: "첨부" }));
  session.user = owner;
  return { owner, projectId, stageIds, taskId };
}

function form(fields: Record<string, string>, file?: { name: string; body: string }) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  if (file) data.set("file", new File([file.body], file.name, { type: "text/plain" }));
  return data;
}

const putFile = (taskId: string, body: FormData, headers: Record<string, string> = {}) =>
  fileRoute.PUT(new Request(`http://localhost/api/tasks/${taskId}/file`, { method: "PUT", body, headers }), { params: Promise.resolve({ id: taskId }) });
const postTask = (projectId: string, body: FormData, headers: Record<string, string> = {}) =>
  tasksRoute.POST(new Request(`http://localhost/api/projects/${projectId}/tasks`, { method: "POST", body, headers }), { params: Promise.resolve({ id: projectId }) });

test("a declared body over the limit is refused with 413 before it is read", async () => {
  const { projectId, stageIds, taskId } = await setup();
  const huge = { "content-length": String(60 * 1024 * 1024) };

  const put = await putFile(taskId, form({}, { name: "a.txt", body: "a" }), huge);
  expect(put.status).toBe(413);
  expect(await put.json()).toMatchObject({ error: ATTACHMENT_TOO_LARGE });
  const post = await postTask(projectId, form({ stageId: stageIds.todo, title: "새 것" }, { name: "a.txt", body: "a" }), huge);
  expect(post.status).toBe(413);
  expect(await all("SELECT id FROM files")).toHaveLength(0);
});

test("uploads share one per-member limit; tasks without a file are not counted", async () => {
  const { projectId, stageIds, taskId } = await setup();
  // 할 일 만들기 자체의 상한(분당 30번)에 걸리지 않을 만큼만
  for (let i = 0; i < 5; i += 1) {
    expect((await postTask(projectId, form({ stageId: stageIds.todo, title: `파일 없음 ${i}` }))).status).toBe(201);
  }
  for (let i = 0; i < UPLOAD_RATE_LIMIT / 2; i += 1) {
    expect((await putFile(taskId, form({}, { name: `${i}.txt`, body: "x" }))).status).toBe(200);
    expect((await postTask(projectId, form({ stageId: stageIds.todo, title: `파일 ${i}` }, { name: `${i}.txt`, body: "x" }))).status).toBe(201);
  }
  const blocked = await putFile(taskId, form({}, { name: "넘침.txt", body: "x" }));
  expect(blocked.status).toBe(429);
  expect(await blocked.json()).toMatchObject({ error: UPLOAD_TOO_FREQUENT });
  expect((await postTask(projectId, form({ stageId: stageIds.todo, title: "넘침" }, { name: "넘침.txt", body: "x" }))).status).toBe(429);
  // 다른 회원은 따로 센다
  const other = await makeUser();
  const theirs = await makeProject(other);
  session.user = other;
  expect((await postTask(theirs.projectId, form({ stageId: theirs.stageIds.todo, title: "남의 것" }, { name: "a.txt", body: "x" }))).status).toBe(201);
});

test("a full project refuses new attachments with 413 and writes nothing", async () => {
  const { projectId, stageIds, taskId } = await setup();
  const id = randomUUID();
  await run(
    "INSERT INTO files (id, project_id, original_name, stored_name, mime_type, size_bytes, created_at) VALUES (?, ?, 'x', ?, 'text/plain', ?, ?)",
    id, projectId, `${id}.bin`, 2_000_000_000, new Date().toISOString(),
  );
  for (let left = PROJECT_STORAGE_LIMIT_BYTES - 2_000_000_000; left > 0; left -= 2_000_000_000) {
    const more = randomUUID();
    await run(
      "INSERT INTO files (id, project_id, original_name, stored_name, mime_type, size_bytes, created_at) VALUES (?, ?, 'x', ?, 'text/plain', ?, ?)",
      more, projectId, `${more}.bin`, Math.min(left, 2_000_000_000), new Date().toISOString(),
    );
  }

  const put = await putFile(taskId, form({}, { name: "a.txt", body: "a" }));
  expect(put.status).toBe(413);
  expect(await put.json()).toMatchObject({ error: PROJECT_STORAGE_FULL });
  expect((await postTask(projectId, form({ stageId: stageIds.todo, title: "새 것" }, { name: "a.txt", body: "a" }))).status).toBe(413);
  // 첨부 없는 할 일은 그대로 만든다
  expect((await postTask(projectId, form({ stageId: stageIds.todo, title: "글만" }))).status).toBe(201);
  expect(await all("SELECT id FROM tasks WHERE file_id IS NOT NULL")).toHaveLength(0);
});

test("uploads refused because the project is full do not use up the member's upload count", async () => {
  const { projectId, stageIds, taskId } = await setup();
  const filler: string[] = [];
  for (let left = PROJECT_STORAGE_LIMIT_BYTES; left > 0; left -= 2_000_000_000) {
    const id = randomUUID();
    await run(
      "INSERT INTO files (id, project_id, original_name, stored_name, mime_type, size_bytes, created_at) VALUES (?, ?, 'x', ?, 'text/plain', ?, ?)",
      id, projectId, `${id}.bin`, Math.min(left, 2_000_000_000), new Date().toISOString(),
    );
    filler.push(id);
  }
  for (let i = 0; i < UPLOAD_RATE_LIMIT; i += 1) {
    expect((await putFile(taskId, form({}, { name: `${i}.txt`, body: "x" }))).status).toBe(413);
  }
  expect((await postTask(projectId, form({ stageId: stageIds.todo, title: "새 것" }, { name: "a.txt", body: "a" }))).status).toBe(413);

  // 자리가 나면 곧바로 올릴 수 있다
  await run("DELETE FROM files WHERE id = ?", filler[0]);
  expect((await putFile(taskId, form({}, { name: "a.txt", body: "a" }))).status).toBe(200);
});
