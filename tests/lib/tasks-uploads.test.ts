import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { all, get, run } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import { createTask, getTaskRow, projectStorageFull, purgeDeletedTasks, setTaskFile, transferTask } from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import { ATTACHMENT_TOO_LARGE, PROJECT_STORAGE_FULL, PROJECT_STORAGE_LIMIT_BYTES } from "@/lib/upload-limits";
import { makeProject, makeUser, resetDb } from "../helpers/db";

// 첨부의 용량 상한·문구·30일 정리 중 실패.

const uploadRoot = mkdtempSync(path.join(tmpdir(), "wztodo-task-uploads-"));
process.env.UPLOAD_DIR = uploadRoot;

beforeEach(resetDb);
afterEach(() => rmSync(uploadRoot, { recursive: true, force: true }));

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

const textFile = (name: string, body: string) => ({ name, type: "text/plain", bytes: Buffer.from(body) });

/** 디스크에 실제 파일 없이 files 행만 넣는다(용량 합계 계산용). size_bytes 는 INTEGER 라 한 행은 20억 바이트를 넘지 않게. */
async function fakeFileRow(projectId: string, size: number) {
  const id = randomUUID();
  await run(
    "INSERT INTO files (id, project_id, original_name, stored_name, mime_type, size_bytes, created_at) VALUES (?, ?, 'x', ?, 'text/plain', ?, ?)",
    id, projectId, `${id}.bin`, size, new Date().toISOString(),
  );
  return id;
}

/** 합계가 PROJECT_STORAGE_LIMIT_BYTES - room 이 되게 채운다. */
async function fillProject(projectId: string, room: number) {
  let left = PROJECT_STORAGE_LIMIT_BYTES - room;
  while (left > 0) {
    const size = Math.min(left, 2_000_000_000);
    await fakeFileRow(projectId, size);
    left -= size;
  }
}

test("projectStorageFull counts every file of the project and refuses what would go over the cap", async () => {
  const owner = await makeUser();
  const { projectId } = await makeProject(owner);
  const other = await makeProject(owner);
  expect(await projectStorageFull(projectId, 50 * 1024 * 1024)).toBe(false);

  await fillProject(projectId, 10);
  expect(await projectStorageFull(projectId, 10)).toBe(false);
  expect(await projectStorageFull(projectId, 11)).toBe(true);
  // 다른 프로젝트의 파일은 세지 않는다
  expect(await projectStorageFull(other.projectId, 50 * 1024 * 1024)).toBe(false);
});

test("projectStorageFull leaves out the file a replacement will remove", async () => {
  const owner = await makeUser();
  const { projectId, stageIds } = await makeProject(owner);
  const access = await accessOf(projectId, owner);
  const taskId = ok(await createTask(access, { stageId: stageIds.todo, title: "첨부", file: textFile("a.txt", "0123456789") }));
  await fillProject(projectId, 10 + 5); // 첨부 10바이트를 빼면 15바이트가 남는다

  expect(await projectStorageFull(projectId, 6)).toBe(true);
  expect(await projectStorageFull(projectId, 6, taskId)).toBe(false);
  expect(await projectStorageFull(projectId, 15, taskId)).toBe(false);
  expect(await projectStorageFull(projectId, 16, taskId)).toBe(true);
  // 첨부가 없는 할 일이면 빼 줄 것이 없다
  const bare = ok(await createTask(access, { stageId: stageIds.todo, title: "빈 것" }));
  expect(await projectStorageFull(projectId, 6, bare)).toBe(true);
});

test("moving a task with an attachment into a project with no room is refused", async () => {
  const owner = await makeUser();
  const from = await makeProject(owner);
  const to = await makeProject(owner);
  const access = await accessOf(from.projectId, owner);
  const withFile = ok(await createTask(access, { stageId: from.stageIds.todo, title: "첨부", file: textFile("a.txt", "0123456789") }));
  const bare = ok(await createTask(access, { stageId: from.stageIds.todo, title: "첨부 없음" }));
  await fillProject(to.projectId, 9); // 받는 쪽에 9바이트만 남는다

  expect(await transferTask(access, withFile, { projectId: to.projectId, stageId: to.stageIds.todo }))
    .toEqual({ ok: false, status: 409, error: PROJECT_STORAGE_FULL });
  expect((await getTaskRow(withFile))?.project_id).toBe(from.projectId);
  // 첨부가 없는 할 일은 용량과 상관없이 옮긴다
  ok(await transferTask(access, bare, { projectId: to.projectId, stageId: to.stageIds.todo }));

  // 받는 쪽 첨부 하나를 지워 자리가 나면 옮긴다
  await run("DELETE FROM files WHERE id = (SELECT id FROM files WHERE project_id = ? LIMIT 1)", to.projectId);
  ok(await transferTask(access, withFile, { projectId: to.projectId, stageId: to.stageIds.todo }));
  expect((await getTaskRow(withFile))?.project_id).toBe(to.projectId);
});

test("an oversized attachment gets the message derived from the limit", async () => {
  const owner = await makeUser();
  const { projectId, stageIds } = await makeProject(owner);
  const access = await accessOf(projectId, owner);
  const tooBig = { name: "큰.bin", type: "application/octet-stream", bytes: Buffer.alloc(50 * 1024 * 1024 + 1) };

  expect(await createTask(access, { stageId: stageIds.todo, title: "큰 것", file: tooBig }))
    .toEqual({ ok: false, status: 400, error: ATTACHMENT_TOO_LARGE });
  const id = ok(await createTask(access, { stageId: stageIds.todo, title: "작은 것" }));
  expect(await setTaskFile(access, id, tooBig)).toEqual({ ok: false, status: 400, error: ATTACHMENT_TOO_LARGE });
});

test("purge keeps going past a task it cannot delete and removes the files of the tasks it did delete", async () => {
  const owner = await makeUser();
  const { projectId, stageIds } = await makeProject(owner);
  const access = await accessOf(projectId, owner);
  const now = new Date("2026-11-14T12:00:00.000Z");
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

  // 지운 순서대로 A(첨부) → B(지울 수 없음, 첨부) → C(첨부)
  const ids: string[] = [];
  for (const [title, age] of [["A", 50], ["실패", 45], ["C", 40]] as const) {
    const id = ok(await createTask(access, { stageId: stageIds.todo, title, file: textFile(`${title}.txt`, title) }));
    await run("UPDATE tasks SET deleted_at = ? WHERE id = ?", daysAgo(age), id);
    ids.push(id);
  }
  const stored = new Map<string, string>();
  for (const id of ids) {
    const row = await get<{ stored_name: string }>("SELECT f.stored_name FROM files f JOIN tasks t ON t.file_id = f.id WHERE t.id = ?", id);
    stored.set(id, row!.stored_name);
  }
  const [a, b, c] = ids;

  // B 의 행 지우기만 DB 가 거절하게 한다(정리 도중 DB 오류 흉내).
  await run(`CREATE OR REPLACE FUNCTION wztodo_test_block_delete() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'blocked for test'; END; $$ LANGUAGE plpgsql`);
  await run("DROP TRIGGER IF EXISTS wztodo_test_block_delete ON tasks");
  await run(`CREATE TRIGGER wztodo_test_block_delete BEFORE DELETE ON tasks
    FOR EACH ROW WHEN (OLD.title = '실패') EXECUTE FUNCTION wztodo_test_block_delete()`);
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    expect(await purgeDeletedTasks(now)).toBe(2);
    expect(logged).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
    await run("DROP TRIGGER IF EXISTS wztodo_test_block_delete ON tasks");
    await run("DROP FUNCTION IF EXISTS wztodo_test_block_delete()");
  }

  expect((await all<{ id: string }>("SELECT id FROM tasks")).map((row) => row.id)).toEqual([b]);
  expect(existsSync(path.join(uploadRoot, stored.get(a)!))).toBe(false);
  expect(existsSync(path.join(uploadRoot, stored.get(c)!))).toBe(false);
  // 지우지 못한 할 일의 첨부는 그대로 — 다음 정리 때 함께 지운다
  expect(existsSync(path.join(uploadRoot, stored.get(b)!))).toBe(true);

  expect(await purgeDeletedTasks(now)).toBe(1);
  expect(existsSync(path.join(uploadRoot, stored.get(b)!))).toBe(false);
  expect(await all("SELECT id FROM files")).toHaveLength(0);
});
