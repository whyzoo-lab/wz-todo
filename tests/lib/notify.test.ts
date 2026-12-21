import { beforeEach, expect, test } from "vitest";
import { all, get, run } from "@/lib/db";
import { subscribeUser } from "@/lib/events";
import {
  deliver, describeTaskActivity, isInternalLink, listNotifications, markAllRead, markRead, mergeResults, notifyAssigned,
  notifyComment, notifyInvite, notifyInviteSignup, notifyMessage, notifyTaskActivity, notifyTaskChange, purgeOldNotifications, resetMessagePushThrottle, unreadCount,
  type NotifyResult,
} from "@/lib/notify";
import { getProjectAccess } from "@/lib/permissions";
import { removeMember } from "@/lib/projects";
import { updateUser } from "@/lib/users";
import { addChecklistItem, createTask, moveTask, transferTask, updateChecklistItem } from "@/lib/tasks";
import type { NotificationView, SessionUser, TaskResult, TaskVerb } from "@/lib/types";
import { makeProject, makeUser, resetDb } from "../helpers/db";

beforeEach(async () => {
  await resetDb();
  resetMessagePushThrottle();
});

const T0 = new Date("2026-10-26T01:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const MINUTE = 60_000;

async function accessOf(projectId: string, user: SessionUser) {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

function ok<T>(result: TaskResult<T>): T {
  if (!result.ok) throw new Error(`실패: ${result.status} ${result.error}`);
  return result.value;
}

type NotificationRow = {
  id: string; user_id: string; project_id: string; actor_id: string | null; kind: string; task_id: string | null;
  verbs: string; title: string; body: string; link: string; group_key: string | null; read_at: string | null;
  created_at: string; updated_at: string;
};

/** 작성자(=소유자)가 담당자를 지정해 만든 할 일 하나, 행동할 멤버, 구경하는 멤버, 멤버가 아닌 사이트 관리자. */
async function setup() {
  const author = await makeUser({ name: "작성자" });
  const assignee = await makeUser({ name: "담당자" });
  const actor = await makeUser({ name: "김태선" });
  const bystander = await makeUser({ name: "구경꾼" });
  const admin = await makeUser({ name: "관리자", role: "admin" });
  const { projectId, stageIds } = await makeProject(author, [assignee, actor, bystander]);
  const authorAccess = await accessOf(projectId, author);
  const taskId = ok(await createTask(authorAccess, { stageId: stageIds.todo, title: "보고서", assigneeIds: [assignee.id] }));
  const project = await get<{ title: string }>("SELECT title FROM projects WHERE id = ?", projectId);
  return { author, assignee, actor, bystander, admin, projectId, stageIds, authorAccess, taskId, projectTitle: project!.title };
}

type Setup = Awaited<ReturnType<typeof setup>>;

function activity(s: Setup, verb: TaskVerb, at: Date, actor: SessionUser = s.actor) {
  return notifyTaskActivity({ projectId: s.projectId, actor, taskId: s.taskId, taskTitle: "보고서", verb, at });
}

async function rowsFor(userId: string) {
  return all<NotificationRow>("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at, id", userId);
}

const pushedTo = (result: NotifyResult) => result.push.map((job) => job.userId).sort();
const touchedFor = (result: NotifyResult) => result.touched.map((item) => item.userId).sort();

test("describeTaskActivity joins distinct verbs with the right particle", () => {
  expect(describeTaskActivity("김태선", "보고서", ["update", "complete"])).toBe("김태선님이 '보고서'를 수정하고 완료했어요");
  expect(describeTaskActivity("김태선", "보고서", ["create"])).toBe("김태선님이 '보고서'를 추가했어요");
  expect(describeTaskActivity("김태선", "회의록", ["move", "reopen", "delete"])).toBe("김태선님이 '회의록'을 옮기고 다시 열고 삭제했어요");
  expect(describeTaskActivity("김태선", "보고서", ["update", "update", "complete", "update"])).toBe("김태선님이 '보고서'를 수정하고 완료했어요");
});

test("actor never notifies themselves", async () => {
  const s = await setup();
  const result = await activity(s, "update", T0);

  expect(await rowsFor(s.actor.id)).toHaveLength(0);
  expect(touchedFor(result)).not.toContain(s.actor.id);
  expect(pushedTo(result)).not.toContain(s.actor.id);

  // 작성자 본인이 행동하면 작성자에게는 아무것도 가지 않는다.
  const own = await activity(s, "update", T0, s.author);
  expect(touchedFor(own)).toEqual([s.assignee.id, s.actor.id, s.bystander.id].sort());
  expect(pushedTo(own)).toEqual([s.assignee.id]);
  expect(await rowsFor(s.author.id)).toHaveLength(1); // 앞서 김태선이 한 것 하나뿐
});

test("in-app goes to every member but push only to author and assignees", async () => {
  const s = await setup();
  const result = await activity(s, "create", T0);

  expect(touchedFor(result)).toEqual([s.author.id, s.assignee.id, s.bystander.id].sort());
  expect(pushedTo(result)).toEqual([s.author.id, s.assignee.id].sort());
  for (const user of [s.author, s.assignee, s.bystander]) {
    const rows = await rowsFor(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "task", project_id: s.projectId, actor_id: s.actor.id, task_id: s.taskId, verbs: "create",
      title: s.projectTitle, body: "김태선님이 '보고서'를 추가했어요",
      link: `/projects/${s.projectId}?task=${s.taskId}`, group_key: `task:${s.taskId}:${s.actor.id}`, read_at: null,
    });
  }
  const view = result.push.find((job) => job.userId === s.author.id)!.notification;
  expect(view).toMatchObject({ kind: "task", projectId: s.projectId, title: s.projectTitle, read: false, link: `/projects/${s.projectId}?task=${s.taskId}` });
});

test("edits by the same actor within 5 minutes collapse into one notification and one push", async () => {
  const s = await setup();
  const first = await activity(s, "update", T0);
  const second = await activity(s, "update", later(1 * MINUTE));
  const third = await activity(s, "update", later(2 * MINUTE));
  const fourth = await activity(s, "complete", later(3 * MINUTE));

  expect(pushedTo(first)).toEqual([s.author.id, s.assignee.id].sort());
  for (const result of [second, third, fourth]) {
    expect(result.push).toEqual([]);
    expect(touchedFor(result)).toEqual([s.author.id, s.assignee.id, s.bystander.id].sort());
  }
  for (const user of [s.author, s.assignee, s.bystander]) {
    const rows = await rowsFor(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      verbs: "update,complete", body: "김태선님이 '보고서'를 수정하고 완료했어요",
      created_at: T0.toISOString(), updated_at: later(3 * MINUTE).toISOString(),
    });
  }
  const touched = fourth.touched.find((item) => item.userId === s.author.id)!.notification;
  expect(touched).toMatchObject({ body: "김태선님이 '보고서'를 수정하고 완료했어요", updatedAt: later(3 * MINUTE).toISOString() });

  // 다른 사람이 같은 할 일을 고치면 따로 묶는다.
  const otherActor = await activity(s, "update", later(4 * MINUTE), s.bystander);
  expect(pushedTo(otherActor)).toEqual([s.author.id, s.assignee.id].sort());
  expect(await rowsFor(s.author.id)).toHaveLength(2);
});

test("after 5 minutes or once read, a new notification starts", async () => {
  const s = await setup();
  await activity(s, "update", T0);

  // 5분이 지나면 새 알림, 새 푸시.
  const afterWindow = await activity(s, "move", later(5 * MINUTE + 1));
  expect(pushedTo(afterWindow)).toEqual([s.author.id, s.assignee.id].sort());
  expect((await rowsFor(s.bystander.id)).map((row) => row.verbs)).toEqual(["update", "move"]);

  // 읽은 알림에는 더하지 않는다: 작성자만 읽었으니 작성자만 새 알림·새 푸시.
  const [, latest] = await rowsFor(s.author.id);
  expect(await markRead(s.author.id, latest.id, later(6 * MINUTE))).toBe(true);
  const afterRead = await activity(s, "complete", later(7 * MINUTE));
  expect(pushedTo(afterRead)).toEqual([s.author.id]);
  expect((await rowsFor(s.author.id)).map((row) => row.verbs)).toEqual(["update", "move", "complete"]);
  expect((await rowsFor(s.assignee.id)).map((row) => row.verbs)).toEqual(["update", "move,complete"]);
});

test("delete links to the project, other verbs to the task", async () => {
  const s = await setup();
  await activity(s, "update", T0);
  await activity(s, "delete", later(MINUTE));
  const [row] = await rowsFor(s.bystander.id);
  expect(row).toMatchObject({ verbs: "update,delete", link: `/projects/${s.projectId}`, body: "김태선님이 '보고서'를 수정하고 삭제했어요" });
});

test("assignment is never grouped; its push goes once per 5 minutes per (assignee, actor, task)", async () => {
  const s = await setup();
  const input = { projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서" };
  const first = await notifyAssigned({ ...input, assigneeIds: [s.assignee.id, s.actor.id], at: T0 });
  // 담당을 넣었다 뺐다 되풀이해도 폰 푸시는 5분에 한 번 — 화면 알림은 그대로 간다.
  const second = await notifyAssigned({ ...input, assigneeIds: [s.assignee.id], at: later(MINUTE) });

  expect(pushedTo(first)).toEqual([s.assignee.id]);
  expect(pushedTo(second)).toEqual([]);
  expect(touchedFor(second)).toEqual([s.assignee.id]);
  // 다른 사람이 지정한 것은 따로 세고, 5분이 지나면 다시 푸시한다.
  expect(pushedTo(await notifyAssigned({ ...input, actor: s.author, assigneeIds: [s.assignee.id], at: later(2 * MINUTE) }))).toEqual([s.assignee.id]);
  expect(pushedTo(await notifyAssigned({ ...input, assigneeIds: [s.assignee.id], at: later(5 * MINUTE) }))).toEqual([s.assignee.id]);
  const rows = (await rowsFor(s.assignee.id)).filter((row) => row.actor_id === s.actor.id);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toMatchObject({ kind: "assigned", group_key: null, link: `/projects/${s.projectId}?task=${s.taskId}` });
  expect(rows[0].body).toContain("김태선");
  expect(rows[0].body).toContain("보고서");
  expect(await rowsFor(s.actor.id)).toHaveLength(0);
  expect(await rowsFor(s.bystander.id)).toHaveLength(0);
});

test("comments reach every member in-app but push only to author and assignees", async () => {
  const s = await setup();
  const result = await notifyComment({ projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", excerpt: "확인했습니다" });

  expect(touchedFor(result)).toEqual([s.author.id, s.assignee.id, s.bystander.id].sort());
  expect(pushedTo(result)).toEqual([s.author.id, s.assignee.id].sort());
  const [row] = await rowsFor(s.bystander.id);
  expect(row).toMatchObject({ kind: "comment", link: `/projects/${s.projectId}?task=${s.taskId}` });
  expect(row.body).toContain("확인했습니다");
});

test("notifyComment: 불린 사람에게 멘션 알림 하나와 푸시, 나머지는 그대로", async () => {
  const s = await setup();
  const result = await notifyComment({ projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", excerpt: "@구경꾼 봐 주세요" });

  expect(pushedTo(result)).toEqual([s.author.id, s.assignee.id, s.bystander.id].sort());
  const rows = await rowsFor(s.bystander.id);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: "mention", body: "김태선님이 '보고서' 댓글에서 회원님을 불렀어요: @구경꾼 봐 주세요" });
  expect((await rowsFor(s.author.id))[0].kind).toBe("comment");
  expect((await rowsFor(s.assignee.id))[0].kind).toBe("comment");
});

test("notifyComment: 멘션 없는 멤버는 푸시가 늘지 않는다", async () => {
  const s = await setup();
  const result = await notifyComment({ projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", excerpt: "@작성자 확인" });
  expect(pushedTo(result)).toEqual([s.author.id, s.assignee.id].sort());
  expect((await rowsFor(s.bystander.id))[0].kind).toBe("comment");
});

test("notifyComment: 작성자를 부르면 comment 없이 mention 하나", async () => {
  const s = await setup();
  await notifyComment({ projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", excerpt: "@작성자 확인" });
  const rows = await rowsFor(s.author.id);
  expect(rows.map((row) => row.kind)).toEqual(["mention"]);
});

test("notifyComment: 본인·비멤버·비활성 멤버는 멘션 알림이 없다", async () => {
  const s = await setup();
  await updateUser(s.bystander.id, { status: "disabled" });
  const result = await notifyComment({
    projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", excerpt: "@김태선 @관리자 @구경꾼 확인",
  });
  expect(touchedFor(result)).toEqual([s.author.id, s.assignee.id].sort());
  expect(await rowsFor(s.admin.id)).toHaveLength(0);
  expect(await rowsFor(s.actor.id)).toHaveLength(0);
  expect(await rowsFor(s.bystander.id)).toHaveLength(0);
});

test("message push is throttled to once per 30 seconds per person and project", async () => {
  const s = await setup();
  const others = [s.author.id, s.assignee.id, s.bystander.id].sort();
  const message = (at: Date, actor: SessionUser = s.actor) => notifyMessage({ projectId: s.projectId, actor, excerpt: "안녕하세요", at });

  expect(pushedTo(await message(T0))).toEqual(others);
  const throttled = await message(later(10_000));
  expect(throttled.push).toEqual([]);
  expect(touchedFor(throttled)).toEqual(others); // 화면 알림은 그대로 간다
  // 같은 30초 안이라도 아직 푸시를 받지 않은 사람(처음 행동한 사람)은 받는다.
  expect(pushedTo(await message(later(20_000), s.author))).toEqual([s.actor.id]);
  expect(pushedTo(await message(later(30_001)))).toEqual(others);

  // 다른 프로젝트는 따로 센다.
  const elsewhere = await makeProject(s.author, [s.actor]);
  const there = await notifyMessage({ projectId: elsewhere.projectId, actor: s.actor, excerpt: "다른 곳", at: later(30_002) });
  expect(pushedTo(there)).toEqual([s.author.id]);

  expect(await rowsFor(s.bystander.id)).toHaveLength(4);
  expect((await rowsFor(s.bystander.id))[0]).toMatchObject({ kind: "message", link: `/projects/${s.projectId}`, title: s.projectTitle });
});

test("removing a member drops access, assignments and future notifications", async () => {
  const s = await setup();
  await removeMember(s.authorAccess, s.assignee.id);
  expect(await getProjectAccess(s.projectId, s.assignee)).toBeNull();
  expect(await all("SELECT * FROM task_assignees WHERE task_id = ?", s.taskId)).toHaveLength(0);

  const result = await activity(s, "update", T0);
  expect(touchedFor(result)).not.toContain(s.assignee.id);
  expect(pushedTo(result)).toEqual([s.author.id]);
  await notifyComment({ projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", excerpt: "댓글" });
  await notifyMessage({ projectId: s.projectId, actor: s.actor, excerpt: "메시지", at: T0 });
  expect(await rowsFor(s.assignee.id)).toHaveLength(0);
});

test("a disabled member gets no notifications, pushes or assignment notices", async () => {
  const s = await setup();
  await updateUser(s.assignee.id, { status: "disabled" });

  const result = await activity(s, "update", T0);
  expect(touchedFor(result)).not.toContain(s.assignee.id);
  expect(pushedTo(result)).toEqual([s.author.id]);
  await notifyComment({ projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", excerpt: "댓글" });
  await notifyMessage({ projectId: s.projectId, actor: s.actor, excerpt: "메시지", at: T0 });
  const assigned = await notifyAssigned({
    projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", assigneeIds: [s.assignee.id],
  });
  expect(assigned).toEqual({ push: [], touched: [] });
  expect(await notifyInvite({ projectId: s.projectId, actor: s.author, inviteeId: s.assignee.id })).toEqual({ push: [], touched: [] });
  expect(await rowsFor(s.assignee.id)).toHaveLength(0);
});

test("deliver skips someone disabled after the notification was made", async () => {
  const s = await setup();
  const result = await activity(s, "update", T0);
  expect(touchedFor(result)).toContain(s.assignee.id);
  await updateUser(s.assignee.id, { status: "disabled" });

  const received: NotificationView[] = [];
  const bystander: NotificationView[] = [];
  const unsubscribe = subscribeUser(s.assignee.id, (payload) => received.push(payload));
  const unsubscribeBystander = subscribeUser(s.bystander.id, (payload) => bystander.push(payload));
  try {
    await deliver(result);
  } finally {
    unsubscribe();
    unsubscribeBystander();
  }
  expect(received).toHaveLength(0);
  expect(bystander).toHaveLength(1);
});

test("site admin who is not a member gets nothing", async () => {
  const s = await setup();
  await activity(s, "update", T0);
  await notifyComment({ projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", excerpt: "댓글" });
  await notifyMessage({ projectId: s.projectId, actor: s.actor, excerpt: "메시지", at: T0 });
  expect(await rowsFor(s.admin.id)).toHaveLength(0);

  // 관리자가 행동해도 멤버는 받는다.
  const byAdmin = await activity(s, "update", T0, s.admin);
  expect(touchedFor(byAdmin)).toEqual([s.author.id, s.assignee.id, s.actor.id, s.bystander.id].sort());
});

test("invite notifies only the invitee", async () => {
  const s = await setup();
  const result = await notifyInvite({ projectId: s.projectId, actor: s.author, inviteeId: s.bystander.id });
  expect(pushedTo(result)).toEqual([s.bystander.id]);
  expect(touchedFor(result)).toEqual([s.bystander.id]);
  const [row] = await rowsFor(s.bystander.id);
  expect(row).toMatchObject({ kind: "invite", link: `/projects/${s.projectId}`, title: s.projectTitle });
  expect(row.body).toContain("작성자");

  expect((await notifyInvite({ projectId: s.projectId, actor: s.author, inviteeId: s.author.id })).touched).toEqual([]);
});

test("an invite-link signup notifies every active site admin (the inviter too), with a push, linking to /admin/users", async () => {
  const inviterAdmin = await makeUser({ name: "관리자 김", role: "admin" });
  const otherAdmin = await makeUser({ name: "관리자 이", role: "admin" });
  const offAdmin = await makeUser({ role: "admin", status: "disabled" });
  const member = await makeUser({ name: "그냥 회원" });
  const { projectId } = await makeProject(inviterAdmin, [member]);
  const title = (await get<{ title: string }>("SELECT title FROM projects WHERE id = ?", projectId))!.title;
  const joined = await makeUser({ name: "새 팀원", email: "new@example.com" });

  const result = await notifyInviteSignup({ projectId, user: joined, inviterId: inviterAdmin.id });
  const admins = [inviterAdmin.id, otherAdmin.id].sort();
  expect(touchedFor(result)).toEqual(admins);
  expect(pushedTo(result)).toEqual(admins);
  expect(await rowsFor(offAdmin.id)).toHaveLength(0);
  expect(await rowsFor(member.id)).toHaveLength(0);
  expect(await rowsFor(joined.id)).toHaveLength(0);
  const [row] = await rowsFor(otherAdmin.id);
  expect(row).toMatchObject({
    kind: "signup", link: "/admin/users", project_id: projectId, actor_id: joined.id, title: "초대로 새 회원이 가입했어요",
    body: `‘새 팀원’(new@example.com)님이 ‘${title}’ 프로젝트 초대로 가입했어요 (초대: 관리자 김)`,
  });

  // 초대한 사람이 사라졌어도(계정 삭제) 알린다.
  const orphan = await notifyInviteSignup({ projectId, user: joined, inviterId: null });
  expect((await rowsFor(otherAdmin.id)).length).toBe(2);
  expect(orphan.touched[0].notification.body).toContain("(초대: 알 수 없음)");
});

test("external links are rejected", () => {
  expect(isInternalLink("//evil.com")).toBe(false);
  expect(isInternalLink("https://x")).toBe(false);
  expect(isInternalLink("javascript:alert(1)")).toBe(false);
  expect(isInternalLink("/\\evil.com")).toBe(false);
  expect(isInternalLink("")).toBe(false);
  expect(isInternalLink("/projects/1")).toBe(true);
  expect(isInternalLink("/projects/1?task=2")).toBe(true);
});

test("list, unread count and read marks are per user", async () => {
  const s = await setup();
  for (let i = 0; i < 25; i += 1) {
    await notifyMessage({ projectId: s.projectId, actor: s.actor, excerpt: `메시지 ${i}`, at: later(i * 1000) });
  }
  expect(await unreadCount(s.bystander.id)).toBe(25);

  const page1 = await listNotifications(s.bystander.id, {});
  expect(page1).toHaveLength(20);
  expect(page1[0].body).toContain("메시지 24"); // 최신부터
  const page2 = await listNotifications(s.bystander.id, { before: page1[19].id });
  expect(page2.map((item) => item.body)).toEqual([4, 3, 2, 1, 0].map((i) => expect.stringContaining(`메시지 ${i}`)));
  expect(await listNotifications(s.bystander.id, { limit: 3 })).toHaveLength(3);

  // 남의 알림은 읽음 처리할 수 없다.
  expect(await markRead(s.author.id, page1[0].id)).toBe(false);
  expect(await markRead(s.bystander.id, page1[0].id)).toBe(true);
  expect(await unreadCount(s.bystander.id)).toBe(24);
  expect((await listNotifications(s.bystander.id, { limit: 1 }))[0].read).toBe(true);

  await markAllRead(s.bystander.id);
  expect(await unreadCount(s.bystander.id)).toBe(0);
  expect(await unreadCount(s.author.id)).toBe(25);
});

test("mergeResults keeps every notification but one push per person", async () => {
  const s = await setup();
  const assigned = await notifyAssigned({ projectId: s.projectId, actor: s.actor, taskId: s.taskId, taskTitle: "보고서", assigneeIds: [s.assignee.id] });
  const updated = await activity(s, "update", T0);
  const merged = mergeResults(assigned, updated);

  expect(merged.touched).toHaveLength(assigned.touched.length + updated.touched.length);
  expect(pushedTo(merged)).toEqual([s.author.id, s.assignee.id].sort());
  // 앞에 놓인 결과(담당 지정)의 푸시가 남는다.
  expect(merged.push.find((job) => job.userId === s.assignee.id)!.notification.kind).toBe("assigned");
});

test("notifyTaskChange reports several verbs once per person, with the assignment push first", async () => {
  const s = await setup();
  const result = await notifyTaskChange({
    actor: s.actor, taskId: s.taskId, verbs: ["update", "complete"], newlyAssigned: [s.bystander.id], at: T0,
  });

  // 담당 지정 1건(구경꾼) + 할 일 알림 3건(갱신은 마지막 모습 하나로).
  expect(result.touched.map((item) => [item.userId, item.notification.kind]).sort()).toEqual([
    [s.author.id, "task"], [s.assignee.id, "task"], [s.bystander.id, "assigned"], [s.bystander.id, "task"],
  ].sort());
  const task = result.touched.find((item) => item.userId === s.author.id)!.notification;
  expect(task.body).toBe("김태선님이 '보고서'를 수정하고 완료했어요");
  // 푸시도 화면 알림과 같은 마지막 문구여야 한다(처음 넣을 때의 "수정했어요"가 아니라).
  for (const job of result.push.filter((item) => item.notification.kind === "task")) {
    expect(job.notification).toEqual(result.touched.find((item) => item.notification.id === job.notification.id)!.notification);
    expect(job.notification.body).toBe("김태선님이 '보고서'를 수정하고 완료했어요");
  }
  // 푸시: 작성자·담당자는 할 일 알림, 구경꾼은 담당 지정 하나만.
  expect(result.push.map((job) => [job.userId, job.notification.kind]).sort()).toEqual([
    [s.author.id, "task"], [s.assignee.id, "task"], [s.bystander.id, "assigned"],
  ].sort());

  // 다른 프로젝트로 옮긴 경우처럼 projectId 를 주면 그 프로젝트 멤버에게 간다.
  const elsewhere = await makeProject(s.actor, [s.bystander]);
  const moved = await notifyTaskChange({ actor: s.actor, taskId: s.taskId, verbs: ["create"], projectId: elsewhere.projectId, at: T0 });
  expect(touchedFor(moved)).toEqual([s.bystander.id]);
  expect(moved.touched[0].notification).toMatchObject({ projectId: elsewhere.projectId, link: `/projects/${elsewhere.projectId}?task=${s.taskId}` });
  expect(await notifyTaskChange({ actor: s.actor, taskId: "no-such-task", verbs: ["update"] })).toEqual({ push: [], touched: [] });
});

test("assignees dropped by a transfer still get the source project's delete push", async () => {
  const s = await setup();
  // 대상 프로젝트에는 작성자와 김태선만 있다 — 담당자는 옮기면서 담당에서 빠진다.
  const target = await makeProject(s.actor, [s.author]);
  const actorAccess = await accessOf(s.projectId, s.actor);
  const { removedAssignees } = ok(await transferTask(actorAccess, s.taskId, { projectId: target.projectId, stageId: target.stageIds.todo }));
  expect(removedAssignees).toEqual([s.assignee.id]);

  // 라우트와 같은 호출: 원래 프로젝트에 "삭제", 빠진 담당자도 푸시 대상.
  const source = await notifyTaskChange({ actor: s.actor, taskId: s.taskId, verbs: ["delete"], projectId: s.projectId, formerAssignees: removedAssignees, at: T0 });
  expect(pushedTo(source)).toEqual([s.author.id, s.assignee.id].sort());
  expect(touchedFor(source)).toEqual([s.author.id, s.assignee.id, s.bystander.id].sort());
  expect((await rowsFor(s.assignee.id))[0]).toMatchObject({ project_id: s.projectId, verbs: "delete", link: `/projects/${s.projectId}` });

  // formerAssignees 가 없으면(고치기 전) 담당자는 푸시를 받지 못했다.
  const without = await notifyTaskChange({ actor: s.bystander, taskId: s.taskId, verbs: ["delete"], projectId: s.projectId, at: T0 });
  expect(pushedTo(without)).toEqual([s.author.id]);
});

test("moving reports only whether the card changed and a checklist reorder is not content", async () => {
  const s = await setup();
  const actorAccess = await accessOf(s.projectId, s.actor);
  expect(ok(await moveTask(actorAccess, s.taskId, { stageId: s.stageIds.done }))).toEqual({ stageChanged: true });
  expect(ok(await moveTask(actorAccess, s.taskId, { stageId: s.stageIds.done }))).toEqual({ stageChanged: false });

  const first = ok(await addChecklistItem(actorAccess, s.taskId, "하나"));
  ok(await addChecklistItem(actorAccess, s.taskId, "둘"));
  expect(ok(await updateChecklistItem(actorAccess, first, { position: 1 }))).toMatchObject({ changed: true, contentChanged: false });
  expect(ok(await updateChecklistItem(actorAccess, first, { done: true }))).toMatchObject({ changed: true, contentChanged: true });
});

test("deliver sends every touched notification to its member's channel", async () => {
  const s = await setup();
  const received: NotificationView[] = [];
  const unsubscribe = subscribeUser(s.bystander.id, (payload) => received.push(payload));
  try {
    const result = await activity(s, "update", T0);
    await deliver(result);
  } finally {
    unsubscribe();
  }
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({ kind: "task", body: "김태선님이 '보고서'를 수정했어요" });
});

test("purgeOldNotifications: 읽은 지 90일, 만든 지 180일이 지난 알림을 지운다", async () => {
  const owner = await makeUser();
  const other = await makeUser();
  const now = new Date("2026-11-14T00:00:00.000Z");
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const insert = (id: string, userId: string, createdAt: string, readAt: string | null) => run(
    `INSERT INTO notifications (id, user_id, project_id, actor_id, kind, task_id, verbs, title, body, link, group_key, read_at, created_at, updated_at)
     VALUES (?, ?, NULL, NULL, 'due', NULL, '', '제목', '본문', '/me', NULL, ?, ?, ?)`,
    id, userId, readAt, createdAt, createdAt,
  );
  await insert("read-old", owner.id, daysAgo(120), daysAgo(91));
  await insert("read-recent", owner.id, daysAgo(120), daysAgo(89));
  await insert("unread-170", other.id, daysAgo(170), null);
  await insert("unread-181", other.id, daysAgo(181), null);
  await insert("read-just-now-but-ancient", owner.id, daysAgo(200), daysAgo(1));
  await insert("fresh", owner.id, daysAgo(0), null);

  expect(await purgeOldNotifications(now)).toBe(3);
  const left = (await all<{ id: string }>("SELECT id FROM notifications ORDER BY id")).map((row) => row.id);
  expect(left).toEqual(["fresh", "read-recent", "unread-170"]);
  expect(await purgeOldNotifications(now)).toBe(0);
});
