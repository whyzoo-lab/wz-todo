import { beforeEach, expect, test } from "vitest";
import * as db from "@/lib/db";
import { all, transaction } from "@/lib/db";
import { lockProject as lockFromStages } from "@/lib/stages";
import { makeProject, makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

test("lockProject 는 db 한 곳에 있고 stages 는 같은 함수를 다시 내보낸다", () => {
  expect(typeof db.lockProject).toBe("function");
  expect(lockFromStages).toBe(db.lockProject);
});

test("lockProject 는 트랜잭션이 끝날 때까지 그 프로젝트 행을 잠근다", async () => {
  const owner = await makeUser();
  const { projectId } = await makeProject(owner);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let onLocked!: () => void;
  const locked = new Promise<void>((resolve) => { onLocked = resolve; });
  const holder = transaction(async () => {
    await db.lockProject(projectId);
    onLocked();
    await gate;
  });
  await Promise.race([locked, holder]); // 잠그다 실패하면 기다리지 않고 바로 실패한다
  // 다른 연결에서 같은 행을 기다리지 않고 잠그려 하면 실패한다(55P03 lock_not_available).
  await expect(all("SELECT id FROM projects WHERE id = ? FOR UPDATE NOWAIT", projectId)).rejects.toMatchObject({ code: "55P03" });
  release();
  await holder;
  expect(await all("SELECT id FROM projects WHERE id = ? FOR UPDATE NOWAIT", projectId)).toHaveLength(1);
});
