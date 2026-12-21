import { beforeEach, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import {
  canDeleteAuthored, canDeleteComment, canDeleteMessage, canDeleteTask, canManageProject, canViewTaskHistory, getProjectAccess, isMember,
} from "@/lib/permissions";
import { makeProject, makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

test("non-member gets null", async () => {
  const owner = await makeUser();
  const stranger = await makeUser();
  const { projectId } = await makeProject(owner);
  expect(await getProjectAccess(projectId, stranger)).toBeNull();
  expect(await getProjectAccess(projectId, null)).toBeNull();
  expect(await getProjectAccess(randomUUID(), owner)).toBeNull();
});

test("site admin sees any project with membership null", async () => {
  const owner = await makeUser();
  const admin = await makeUser({ role: "admin" });
  const { projectId } = await makeProject(owner);
  const access = await getProjectAccess(projectId, admin);
  expect(access).toEqual({ projectId, user: admin, membership: null, isSiteAdmin: true });
  expect(isMember(access!)).toBe(false);
  expect(canManageProject(access!)).toBe(true);
  // 없는 프로젝트는 관리자에게도 null 이다.
  expect(await getProjectAccess(randomUUID(), admin)).toBeNull();
});

test("owner can manage, member cannot", async () => {
  const owner = await makeUser();
  const member = await makeUser();
  const { projectId } = await makeProject(owner, [member]);
  const ownerAccess = (await getProjectAccess(projectId, owner))!;
  const memberAccess = (await getProjectAccess(projectId, member))!;
  expect(ownerAccess.membership).toBe("owner");
  expect(memberAccess.membership).toBe("member");
  expect(isMember(ownerAccess) && isMember(memberAccess)).toBe(true);
  expect(canManageProject(ownerAccess)).toBe(true);
  expect(canManageProject(memberAccess)).toBe(false);
});

test("delete: author, owner, admin yes; other member no", async () => {
  const owner = await makeUser();
  const author = await makeUser();
  const other = await makeUser();
  const admin = await makeUser({ role: "admin" });
  const { projectId } = await makeProject(owner, [author, other]);
  const item = { author_id: author.id };
  const access = async (u: typeof owner) => (await getProjectAccess(projectId, u))!;
  // 할 일·댓글·프로젝트 대화 메시지는 같은 규칙(쓴 사람·소유자·관리자)이다 — 이름 있는 별칭이 한 판정을 부른다.
  for (const check of [canDeleteAuthored, canDeleteTask, canDeleteComment, canDeleteMessage]) {
    expect(check(await access(author), item)).toBe(true);
    expect(check(await access(owner), item)).toBe(true);
    expect(check(await access(admin), item)).toBe(true);
    expect(check(await access(other), item)).toBe(false);
  }
});

test("history: author and admin yes; owner who is not author no", async () => {
  const owner = await makeUser();
  const author = await makeUser();
  const admin = await makeUser({ role: "admin" });
  const { projectId } = await makeProject(owner, [author]);
  const task = { author_id: author.id };
  expect(canViewTaskHistory((await getProjectAccess(projectId, author))!, task)).toBe(true);
  expect(canViewTaskHistory((await getProjectAccess(projectId, admin))!, task)).toBe(true);
  expect(canViewTaskHistory((await getProjectAccess(projectId, owner))!, task)).toBe(false);
  // 작성자 본인이 owner 이면 볼 수 있다.
  expect(canViewTaskHistory((await getProjectAccess(projectId, owner))!, { author_id: owner.id })).toBe(true);
});
