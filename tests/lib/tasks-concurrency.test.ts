import { beforeEach, expect, test } from "vitest";
import { all, get } from "@/lib/db";
import { getProjectAccess } from "@/lib/permissions";
import { addChecklistItem, createTask, setCompleted, updateChecklistItem, updateTask } from "@/lib/tasks";
import type { SessionUser, TaskResult } from "@/lib/types";
import { makeProject, makeUser, resetDb } from "../helpers/db";

// 같은 할 일을 동시에 고치는 요청: 프로젝트를 잠가 차례로 돌므로 하나가 500 으로 깨지거나 완료가 빠지지 않는다.

beforeEach(resetDb);

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

async function setup() {
  const owner = await makeUser({ name: "소유자" });
  const member = await makeUser({ name: "멤버" });
  const helper = await makeUser({ name: "도우미" });
  const project = await makeProject(owner, [member, helper]);
  return {
    owner, member, helper, ...project,
    ownerAccess: await accessOf(project.projectId, owner),
    memberAccess: await accessOf(project.projectId, member),
  };
}

test("two edits adding the same assignee at once both succeed and leave one assignment", async () => {
  const { ownerAccess, memberAccess, helper, stageIds } = await setup();
  for (let round = 0; round < 5; round += 1) {
    const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: `할 일 ${round}` }));
    const results = await Promise.all([
      updateTask(ownerAccess, id, { title: `소유자가 고침 ${round}`, assigneeIds: [helper.id] }),
      updateTask(memberAccess, id, { content: `멤버가 고침 ${round}`, assigneeIds: [helper.id] }),
    ]);
    const values = results.map(ok);
    // 담당이 새로 된 것은 한 번뿐이다(알림도 한 번)
    expect(values.flatMap((value) => value.newlyAssigned)).toEqual([helper.id]);
    expect(await all("SELECT user_id FROM task_assignees WHERE task_id = ?", id)).toEqual([{ user_id: helper.id }]);
    // 두 편집 모두 반영된다
    expect(await get("SELECT title, content FROM tasks WHERE id = ?", id))
      .toEqual({ title: `소유자가 고침 ${round}`, content: `멤버가 고침 ${round}` });
  }
});

test("checking done twice at once completes once", async () => {
  const { ownerAccess, memberAccess, stageIds } = await setup();
  for (let round = 0; round < 5; round += 1) {
    const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: `할 일 ${round}` }));
    const results = await Promise.all([setCompleted(ownerAccess, id, true), setCompleted(memberAccess, id, true)]);
    expect(results.map((result) => ok(result).changed).sort()).toEqual([false, true]);
  }
});

test("checking the last two open items at once completes the task", async () => {
  const { ownerAccess, memberAccess, stageIds } = await setup();
  for (let round = 0; round < 5; round += 1) {
    const id = ok(await createTask(ownerAccess, { stageId: stageIds.todo, title: `할 일 ${round}` }));
    const first = ok(await addChecklistItem(ownerAccess, id, "하나"));
    const second = ok(await addChecklistItem(ownerAccess, id, "둘"));
    const results = await Promise.all([
      updateChecklistItem(ownerAccess, first, { done: true }),
      updateChecklistItem(memberAccess, second, { done: true }),
    ]);
    expect(results.map((result) => ok(result).completion).filter(Boolean)).toEqual(["complete"]);
    expect((await get<{ completed_at: string | null }>("SELECT completed_at FROM tasks WHERE id = ?", id))?.completed_at).not.toBeNull();
  }
});
