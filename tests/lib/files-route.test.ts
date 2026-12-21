import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { get, run } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import { createTask, softDeleteTask } from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import { makeProject, makeUser, resetDb } from "../helpers/db";

// GET /api/files/[id]: 로그인부터 보고, 파일을 흘려 보내며, 머리(종류·내려받기·sandbox·nosniff·길이)를 지킨다.
// 세션 쿠키(next/headers)는 테스트에서 읽을 수 없으므로 getSessionUser 만 바꿔 끼운다.

const session = vi.hoisted(() => ({ user: null as SessionUser | null }));
// 관문(requireUser)은 교차 사이트 요청을 막으려고 요청 헤더(next/headers)를 읽는다 — 같은 출처 요청처럼 빈 헤더를 준다.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  getSessionUser: async () => session.user,
  setUserSession: async () => undefined,
  clearSession: async () => undefined,
}));

const { GET } = await import("@/app/api/files/[id]/route");

const uploadRoot = mkdtempSync(path.join(tmpdir(), "wztodo-files-route-"));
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

const call = (id: string) => GET(new Request(`http://localhost/api/files/${encodeURIComponent(id)}`), { params: Promise.resolve({ id }) });

async function projectWithFile(file: { name: string; type: string; bytes: Buffer }) {
  const owner = await makeUser();
  const { projectId, stageIds } = await makeProject(owner);
  const access = (await getProjectAccess(projectId, owner))!;
  const taskId = ok(await createTask(access, { stageId: stageIds.todo, title: "첨부", file }));
  const fileId = (await get<{ file_id: string }>("SELECT file_id FROM tasks WHERE id = ?", taskId))!.file_id;
  return { owner, access, taskId, fileId };
}

test("without a session it answers 401 before looking anything up (even for a NUL id)", async () => {
  const response = await call("\u0000");
  expect(response.status).toBe(401);
  expect((await call("no-such-file")).status).toBe(401);
});

test("a NUL in the id is a plain 404 for a signed-in user", async () => {
  session.user = await makeUser();
  expect((await call("\u0000")).status).toBe(404);
  expect((await call("no-such-file")).status).toBe(404);
});

test("an image streams inline with its length and safety headers", async () => {
  const bytes = Buffer.alloc(200_000, 7);
  const { owner, fileId } = await projectWithFile({ name: "사진.png", type: "image/png", bytes });
  session.user = owner;

  const response = await call(fileId);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("content-length")).toBe(String(bytes.length));
  expect(response.headers.get("content-disposition")).toBe(`inline; filename*=UTF-8''${encodeURIComponent("사진.png")}`);
  expect(response.headers.get("content-security-policy")).toBe("sandbox;");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
});

test("html is forced to download; strangers and trashed tasks get 404; a missing file on disk is 404", async () => {
  const { owner, access, taskId, fileId } = await projectWithFile({ name: "a.html", type: "text/html", bytes: Buffer.from("<b>x</b>") });

  session.user = await makeUser();
  expect((await call(fileId)).status).toBe(404);

  session.user = owner;
  const response = await call(fileId);
  expect(response.headers.get("content-type")).toBe("text/html");
  expect(response.headers.get("content-disposition")?.startsWith("attachment;")).toBe(true);
  expect(await response.text()).toBe("<b>x</b>");

  ok(await softDeleteTask(access, taskId));
  expect((await call(fileId)).status).toBe(404);

  await run("UPDATE tasks SET deleted_at = NULL WHERE id = ?", taskId);
  rmSync(uploadRoot, { recursive: true, force: true });
  expect((await call(fileId)).status).toBe(404);
});
