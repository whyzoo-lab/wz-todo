import { randomUUID } from "node:crypto";
import { isInternalPath } from "@/lib/client-api";
import { all, get, run, transaction } from "@/lib/db";
import { notifyUser } from "@/lib/events";
import { objectParticle } from "@/lib/korean";
import { findMentions } from "@/lib/mentions";
import { sendPush } from "@/lib/push";
import { lockProject } from "@/lib/stages";
import type { NotificationKind, NotificationView, SessionUser, TaskVerb } from "@/lib/types";

// 알림: 받는 사람 계산·묶기·저장·문구. next/headers 를 쓰지 않는다.
// 받는 사람은 언제나 그 프로젝트의 멤버이고 행동한 본인은 빠진다(멤버가 아닌 사이트 관리자는 받지 않는다).
// notify* 함수는 행만 쓰고 무엇을 보낼지(NotifyResult)를 돌려준다. 실제 전달(deliver)은 트랜잭션이 끝난 뒤에 한다.

/** 같은 사람이 같은 할 일에 한 일은, 받는 사람의 안 읽은 알림이 이 시간 안에 갱신됐으면 그 알림에 더한다. */
export const NOTIFY_GROUP_WINDOW_MS = 5 * 60_000;
/** 같은 프로젝트 메시지 푸시는 한 사람에게 이 시간에 한 번까지. */
export const MESSAGE_PUSH_THROTTLE_MS = 30_000;
/** 같은 사람이 같은 할 일의 담당으로 지정한 푸시는 받는 사람에게 이 시간에 한 번까지(넣었다 뺐다 되풀이해도 폰이 울리지 않게). */
export const ASSIGNED_PUSH_THROTTLE_MS = 5 * 60_000;

const EXCERPT_MAX = 80;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export type PushJob = { userId: string; notification: NotificationView };
/** 새로 만들거나 갱신한 알림 하나와 그 주인. 주인의 회원 채널(SSE)로 보낸다. */
export type TouchedNotification = { userId: string; notification: NotificationView };
/** touched = 새로 만들거나 갱신한 알림 전부(화면 실시간 전달), push = 그중 폰 푸시 대상. */
export type NotifyResult = { push: PushJob[]; touched: TouchedNotification[] };

const emptyResult = (): NotifyResult => ({ push: [], touched: [] });

// 문구 ---------------------------------------------------------------------------------

const VERB_PHRASES: Record<TaskVerb, { joining: string; final: string }> = {
  create: { joining: "추가하고", final: "추가했어요" },
  update: { joining: "수정하고", final: "수정했어요" },
  move: { joining: "옮기고", final: "옮겼어요" },
  complete: { joining: "완료하고", final: "완료했어요" },
  reopen: { joining: "다시 열고", final: "다시 열었어요" },
  delete: { joining: "삭제하고", final: "삭제했어요" },
};

const isTaskVerb = (value: string): value is TaskVerb => Object.hasOwn(VERB_PHRASES, value);

/** "김태선님이 '보고서'를 수정하고 완료했어요". 같은 동사는 처음 나온 자리에 한 번만 쓴다. */
export function describeTaskActivity(actorName: string, taskTitle: string, verbs: TaskVerb[]): string {
  const unique = [...new Set(verbs)];
  const phrases = unique.map((verb, index) => (index === unique.length - 1 ? VERB_PHRASES[verb].final : VERB_PHRASES[verb].joining));
  return `${actorName}님이 '${taskTitle}'${objectParticle(taskTitle)} ${phrases.join(" ")}`;
}

/** 본문 미리보기: 줄바꿈·연속 공백을 한 칸으로 줄이고 길면 자른다. */
function excerptOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_MAX ? `${flat.slice(0, EXCERPT_MAX)}…` : flat;
}

/** 알림 링크는 앱 내부 경로만: `/` 로 시작하고 `//`·`/\` 로 시작하지 않는다(브라우저가 다른 사이트 주소로 읽는다). 화면도 같은 규칙을 쓴다. */
export const isInternalLink = isInternalPath;

const projectLink = (projectId: string) => `/projects/${projectId}`;
const taskLink = (projectId: string, taskId: string) => `/projects/${projectId}?task=${encodeURIComponent(taskId)}`;

// 저장 ---------------------------------------------------------------------------------

type NotificationRow = {
  id: string; kind: NotificationKind; project_id: string | null; verbs: string; title: string; body: string; link: string;
  read_at: string | null; created_at: string; updated_at: string;
};
/** NotificationRow 를 채우는 열(SELECT·RETURNING 이 같이 쓴다). */
const NOTIFICATION_COLUMNS = "id, kind, project_id, verbs, title, body, link, read_at, created_at, updated_at";
/** 알림 한 줄을 넣을 때의 열 순서. */
const INSERT_COLUMNS = "id, user_id, project_id, actor_id, kind, task_id, verbs, title, body, link, group_key, read_at, created_at, updated_at";

function toView(row: NotificationRow): NotificationView {
  return {
    id: row.id,
    kind: row.kind,
    projectId: row.project_id,
    title: row.title,
    body: row.body,
    link: row.link,
    read: row.read_at !== null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

type NotificationInput = {
  userId: string; projectId: string; actorId: string; kind: NotificationKind; taskId: string | null; verbs: TaskVerb[];
  title: string; body: string; link: string; groupKey: string | null; at: Date;
};

async function insertNotification(input: NotificationInput): Promise<NotificationView> {
  if (!isInternalLink(input.link)) throw new Error(`알림 링크는 앱 내부 경로여야 합니다: ${input.link}`);
  const row: NotificationRow = {
    id: randomUUID(), kind: input.kind, project_id: input.projectId, verbs: input.verbs.join(","), title: input.title,
    body: input.body, link: input.link, read_at: null, created_at: input.at.toISOString(), updated_at: input.at.toISOString(),
  };
  await run(
    `INSERT INTO notifications (${INSERT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    row.id, input.userId, row.project_id, input.actorId, row.kind, input.taskId, row.verbs, row.title, row.body, row.link,
    input.groupKey, row.created_at, row.updated_at,
  );
  return toView(row);
}

/** 받는 사람마다 묶지 않은 알림을 한 줄씩 만든다. 화면 알림은 모두에게, 푸시는 push(userId) 가 참인 사람에게만. */
async function fanOut(
  userIds: string[], build: (userId: string) => NotificationInput, push: (userId: string) => boolean,
): Promise<NotifyResult> {
  const result = emptyResult();
  for (const userId of userIds) {
    const notification = await insertNotification(build(userId));
    result.touched.push({ userId, notification });
    if (push(userId)) result.push.push({ userId, notification });
  }
  return result;
}

async function projectTitle(projectId: string): Promise<string | null> {
  const row = await get<{ title: string }>("SELECT title FROM projects WHERE id = ?", projectId);
  return row?.title ?? null;
}

/** 행동한 사람을 뺀 지금의 멤버 중 승인된(active) 회원. 비활성·대기 회원은 알림을 받지 않는다. */
async function recipientsOf(projectId: string, actorId: string): Promise<string[]> {
  const rows = await all<{ user_id: string }>(
    `SELECT m.user_id FROM project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ? AND m.user_id <> ? AND u.status = 'active' ORDER BY m.user_id`,
    projectId, actorId,
  );
  return rows.map((row) => row.user_id);
}

/** ids 중 지금 승인된(active) 회원. */
async function activeAmong(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE status = 'active' AND id IN (${ids.map(() => "?").join(", ")})`, ...ids,
  );
  return new Set(rows.map((row) => row.id));
}

/** 할 일의 작성자와 담당자 — 할 일 관련 폰 푸시를 받는 사람. */
async function stakeholdersOf(taskId: string): Promise<Set<string>> {
  const task = await get<{ author_id: string }>("SELECT author_id FROM tasks WHERE id = ?", taskId);
  const assignees = await all<{ user_id: string }>("SELECT user_id FROM task_assignees WHERE task_id = ?", taskId);
  return new Set([...(task ? [task.author_id] : []), ...assignees.map((row) => row.user_id)]);
}

// 할 일 --------------------------------------------------------------------------------

/**
 * 할 일 등록·수정·이동·완료·삭제. 받는 사람마다 (받는 사람, 행동한 사람, 할 일) 로 묶는다(프로젝트 간 이동 뒤에는 프로젝트별로 따로): 안 읽었고 5분 안에 갱신된
 * 같은 묶음 알림이 있으면 동사를 더해 문구·시각만 갱신하고(푸시 없음), 없으면 새로 만든다.
 * 새로 만든 알림은 받는 사람이 그 할 일의 작성자·담당자일 때만 푸시한다. formerAssignees 는 이 동작으로 담당에서 빠진 사람 —
 * 동작하던 순간에는 담당자였으므로 푸시 대상에 넣는다(예: 다른 프로젝트로 옮겨 담당이 풀린 사람).
 */
export async function notifyTaskActivity(input: {
  projectId: string; actor: SessionUser; taskId: string; taskTitle: string; verb: TaskVerb; at: Date; formerAssignees?: string[];
}): Promise<NotifyResult> {
  const { projectId, actor, taskId, taskTitle, verb, at } = input;
  return transaction(async () => {
    // 같은 프로젝트의 알림 묶기를 한 줄로 세운다 — 동시에 들어온 두 편집이 묶음을 둘 만들지 않게.
    await lockProject(projectId);
    const title = await projectTitle(projectId);
    if (title === null) return emptyResult();
    const recipients = await recipientsOf(projectId, actor.id);
    if (recipients.length === 0) return emptyResult();
    const stakeholders = await stakeholdersOf(taskId);
    for (const userId of input.formerAssignees ?? []) stakeholders.add(userId);

    const groupKey = `task:${taskId}:${actor.id}`;
    const link = verb === "delete" ? projectLink(projectId) : taskLink(projectId, taskId);
    const stamp = at.toISOString();
    const windowStart = new Date(at.getTime() - NOTIFY_GROUP_WINDOW_MS).toISOString();
    const result = emptyResult();

    for (const userId of recipients) {
      const open = await get<NotificationRow>(
        `SELECT ${NOTIFICATION_COLUMNS} FROM notifications
          WHERE group_key = ? AND user_id = ? AND project_id = ? AND read_at IS NULL AND updated_at > ?
          ORDER BY updated_at DESC, id DESC LIMIT 1`,
        groupKey, userId, projectId, windowStart,
      );
      if (open) {
        const verbs = [...new Set([...open.verbs.split(",").filter(isTaskVerb), verb])];
        const body = describeTaskActivity(actor.name, taskTitle, verbs);
        // 링크도 마지막 동작을 따른다: 삭제된 할 일은 프로젝트로 연결한다.
        await run("UPDATE notifications SET verbs = ?, body = ?, link = ?, updated_at = ? WHERE id = ?", verbs.join(","), body, link, stamp, open.id);
        result.touched.push({ userId, notification: toView({ ...open, verbs: verbs.join(","), body, link, updated_at: stamp }) });
        continue;
      }
      const notification = await insertNotification({
        userId, projectId, actorId: actor.id, kind: "task", taskId, verbs: [verb], title,
        body: describeTaskActivity(actor.name, taskTitle, [verb]), link, groupKey, at,
      });
      result.touched.push({ userId, notification });
      if (stakeholders.has(userId)) result.push.push({ userId, notification });
    }
    return result;
  });
}

/**
 * 라우트용: 할 일 하나에 일어난 일을 알린다. 제목은 지금 저장된 것을 쓴다. 새 담당자가 있으면 담당 지정 알림을 함께 만들고,
 * 그 사람의 푸시는 담당 지정 것 하나만 남긴다(mergeResults). projectId 를 주면 그 프로젝트로 알린다(다른 프로젝트로 옮긴 경우).
 * formerAssignees 는 notifyTaskActivity 와 같다(이 동작으로 담당에서 빠졌지만 푸시는 받을 사람).
 */
export async function notifyTaskChange(input: {
  actor: SessionUser; taskId: string; verbs: TaskVerb[]; newlyAssigned?: string[]; projectId?: string; at?: Date; formerAssignees?: string[];
}): Promise<NotifyResult> {
  const task = await get<{ project_id: string; title: string }>("SELECT project_id, title FROM tasks WHERE id = ?", input.taskId);
  if (!task) return emptyResult();
  const base = { projectId: input.projectId ?? task.project_id, actor: input.actor, taskId: input.taskId, taskTitle: task.title };
  const at = input.at ?? new Date();
  const results: NotifyResult[] = [];
  if (input.newlyAssigned?.length) results.push(await notifyAssigned({ ...base, assigneeIds: input.newlyAssigned, at }));
  for (const verb of input.verbs) results.push(await notifyTaskActivity({ ...base, verb, at, formerAssignees: input.formerAssignees }));
  return mergeResults(...results);
}

/**
 * 담당자로 지정된 사람 각각(본인 제외, 지금 멤버인 사람만). 놓치면 안 되므로 묶지 않고 화면 알림을 모두 만든다.
 * 푸시는 (받는 사람, 지정한 사람, 할 일) 마다 ASSIGNED_PUSH_THROTTLE_MS 에 한 번 — 커밋된 뒤에 잰다.
 */
export async function notifyAssigned(input: {
  projectId: string; actor: SessionUser; taskId: string; taskTitle: string; assigneeIds: string[]; at?: Date;
}): Promise<NotifyResult> {
  const { projectId, actor, taskId, taskTitle } = input;
  const wanted = new Set(input.assigneeIds);
  if (wanted.size === 0) return emptyResult();
  const at = input.at ?? new Date();
  const result = await transaction(async () => {
    const title = await projectTitle(projectId);
    if (title === null) return emptyResult();
    return fanOut((await recipientsOf(projectId, actor.id)).filter((id) => wanted.has(id)), (userId) => ({
      userId, projectId, actorId: actor.id, kind: "assigned", taskId, verbs: [], title,
      body: `${actor.name}님이 회원님을 '${taskTitle}' 담당자로 지정했어요`, link: taskLink(projectId, taskId), groupKey: null, at,
    }), () => true);
  });
  result.push = result.push.filter((job) => assignedPushes.claim(`${job.userId}:${actor.id}:${taskId}`, at.getTime()));
  return result;
}

/**
 * 댓글: 화면 알림은 멤버 전원(본인 제외), 푸시는 그 할 일의 작성자·담당자만.
 * 글에서 불린 멤버(`@이름`)에게는 댓글 알림 대신 멘션 알림 하나가 가고 언제나 푸시한다. excerpt 에는 댓글 전문이 온다.
 */
export async function notifyComment(input: {
  projectId: string; actor: SessionUser; taskId: string; taskTitle: string; excerpt: string;
}): Promise<NotifyResult> {
  const { projectId, actor, taskId, taskTitle } = input;
  return transaction(async () => {
    const title = await projectTitle(projectId);
    if (title === null) return emptyResult();
    const stakeholders = await stakeholdersOf(taskId);
    const members = await all<{ id: string; name: string }>(
      "SELECT u.id, u.name FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ?", projectId,
    );
    const mentioned = new Set(findMentions(input.excerpt, members));
    const excerpt = excerptOf(input.excerpt);
    const commentBody = `${actor.name}님이 '${taskTitle}'에 댓글을 남겼어요: ${excerpt}`;
    const mentionBody = `${actor.name}님이 '${taskTitle}' 댓글에서 회원님을 불렀어요: ${excerpt}`;
    const at = new Date();
    return fanOut(await recipientsOf(projectId, actor.id), (userId) => ({
      userId, projectId, actorId: actor.id, kind: mentioned.has(userId) ? "mention" : "comment", taskId, verbs: [], title,
      body: mentioned.has(userId) ? mentionBody : commentBody, link: taskLink(projectId, taskId), groupKey: null, at,
    }), (userId) => mentioned.has(userId) || stakeholders.has(userId));
  });
}

// 푸시 간격 --------------------------------------------------------------------------------

const THROTTLE_PRUNE_AT = 5_000;

/** 열쇠 → 마지막으로 푸시한 시각(ms). 프로세스 안에만 있다(재시작하면 비워진다). claim 은 보낼 차례면 시각을 남기고 true. */
function pushThrottle(windowMs: number) {
  const last = new Map<string, number>();
  return {
    claim(key: string, atMs: number): boolean {
      const previous = last.get(key);
      if (previous !== undefined && atMs - previous < windowMs) return false;
      last.set(key, atMs);
      if (last.size > THROTTLE_PRUNE_AT) {
        for (const [entry, time] of last) if (atMs - time >= windowMs) last.delete(entry);
      }
      return true;
    },
    clear() {
      last.clear();
    },
  };
}

/** 메시지: (받는 사람, 프로젝트). */
const messagePushes = pushThrottle(MESSAGE_PUSH_THROTTLE_MS);
/** 담당 지정: (받는 사람, 지정한 사람, 할 일). */
const assignedPushes = pushThrottle(ASSIGNED_PUSH_THROTTLE_MS);

/** 테스트용: 푸시 간격 기록(메시지·담당 지정)을 비운다. */
export function resetMessagePushThrottle() {
  messagePushes.clear();
  assignedPushes.clear();
}

/** 프로젝트 메시지: 멤버 전원(본인 제외)에게 알림과 푸시. 단 같은 (받는 사람, 프로젝트) 푸시는 30초에 한 번까지. 묶지 않는다. */
export async function notifyMessage(input: { projectId: string; actor: SessionUser; excerpt: string; at: Date }): Promise<NotifyResult> {
  const { projectId, actor, at } = input;
  const result = await transaction(async () => {
    const title = await projectTitle(projectId);
    if (title === null) return emptyResult();
    const body = `${actor.name}님: ${excerptOf(input.excerpt)}`;
    return fanOut(await recipientsOf(projectId, actor.id), (userId) => ({
      userId, projectId, actorId: actor.id, kind: "message", taskId: null, verbs: [], title, body, link: projectLink(projectId), groupKey: null, at,
    }), () => false); // 푸시는 커밋 뒤에 간격을 재서 고른다
  });
  // 커밋된 뒤에 간격을 잰다 — 롤백된 알림이 다음 푸시를 막지 않게.
  result.push = result.touched.filter((item) => messagePushes.claim(`${item.userId}:${projectId}`, at.getTime()));
  return result;
}

/** 프로젝트 초대: 초대받은 사람에게만(본인이 자신을 넣은 경우·멤버가 아닌 경우는 없음). */
export async function notifyInvite(input: { projectId: string; actor: SessionUser; inviteeId: string }): Promise<NotifyResult> {
  const { projectId, actor, inviteeId } = input;
  return transaction(async () => {
    const title = await projectTitle(projectId);
    if (title === null || inviteeId === actor.id) return emptyResult();
    // 받는 사람 규칙(recipientsOf)과 같다: 지금 멤버이고 승인된 회원일 때만.
    const invitee = await get(
      `SELECT 1 AS found FROM project_members m JOIN users u ON u.id = m.user_id
        WHERE m.project_id = ? AND m.user_id = ? AND u.status = 'active'`,
      projectId, inviteeId,
    );
    if (!invitee) return emptyResult();
    return fanOut([inviteeId], (userId) => ({
      userId, projectId, actorId: actor.id, kind: "invite", taskId: null, verbs: [], title,
      body: `${actor.name}님이 '${title}' 프로젝트에 초대했어요`, link: projectLink(projectId), groupKey: null, at: new Date(),
    }), () => true);
  });
}

/**
 * 초대 링크로 새 계정이 만들어졌다(관리자 승인 없이 바로 활성) → 승인된 사이트 관리자 모두에게(초대한 사람이 관리자여도) 알림 + 폰 푸시.
 * 관리자가 회원 관리(/admin/users)에서 누가 들어왔는지 볼 수 있게. 초대한 사람의 계정이 없어졌으면 "알 수 없음".
 */
export async function notifyInviteSignup(input: {
  projectId: string; user: { id: string; name: string; email: string }; inviterId: string | null;
}): Promise<NotifyResult> {
  const { projectId, user, inviterId } = input;
  return transaction(async () => {
    const title = await projectTitle(projectId);
    if (title === null) return emptyResult();
    const inviter = inviterId ? await get<{ name: string }>("SELECT name FROM users WHERE id = ?", inviterId) : undefined;
    const admins = await all<{ id: string }>(
      "SELECT id FROM users WHERE role = 'admin' AND status = 'active' AND id <> ? ORDER BY id", user.id,
    );
    const at = new Date();
    const body = `‘${user.name}’(${user.email})님이 ‘${title}’ 프로젝트 초대로 가입했어요 (초대: ${inviter?.name ?? "알 수 없음"})`;
    return fanOut(admins.map((admin) => admin.id), (userId) => ({
      userId, projectId, actorId: user.id, kind: "signup", taskId: null, verbs: [], title: "초대로 새 회원이 가입했어요",
      body, link: "/admin/users", groupKey: null, at,
    }), () => true);
  });
}

/**
 * 한 요청에서 나온 결과를 합친다. 같은 알림이 여러 번 갱신됐으면 마지막 모습 하나만 남기고(화면에 한 번만 보내도록),
 * 푸시는 한 사람에게 한 번만 보낸다(앞에 놓인 결과의 것이 남는다). 푸시 내용도 그 알림의 마지막 모습으로 맞춘다
 * (수정하고 완료한 요청이 "수정했어요"만 푸시하지 않게).
 */
export function mergeResults(...results: NotifyResult[]): NotifyResult {
  const latest = new Map<string, TouchedNotification>();
  for (const item of results.flatMap((result) => result.touched)) {
    latest.delete(item.notification.id); // 다시 넣어 마지막 갱신 순서로 둔다
    latest.set(item.notification.id, item);
  }
  const touched = [...latest.values()];
  const seen = new Set<string>();
  const push = results.flatMap((result) => result.push).filter((job) => {
    if (seen.has(job.userId)) return false;
    seen.add(job.userId);
    return true;
  }).map((job) => ({ userId: job.userId, notification: latest.get(job.notification.id)?.notification ?? job.notification }));
  return { push, touched };
}

/**
 * 마감 묶음 알림 한 통. 프로젝트를 묶으므로 프로젝트·행동한 사람·할 일이 없고, 언제나 푸시한다.
 * groupKey 가 이미 있으면(부분 유일 인덱스) 아무것도 하지 않는다 — 슬롯을 다시 돌려도 한 사람에게 한 통이다.
 */
export async function notifyDueDigest(input: { userId: string; groupKey: string; title: string; body: string; at: Date }): Promise<NotifyResult> {
  const stamp = input.at.toISOString();
  const [row] = await all<NotificationRow>(
    `INSERT INTO notifications (${INSERT_COLUMNS})
     VALUES (?, ?, NULL, NULL, 'due', NULL, '', ?, ?, '/me', ?, NULL, ?, ?)
     ON CONFLICT DO NOTHING
     RETURNING ${NOTIFICATION_COLUMNS}`,
    randomUUID(), input.userId, input.title, input.body, input.groupKey, stamp, stamp,
  );
  if (!row) return emptyResult();
  const job = { userId: input.userId, notification: toView(row) };
  return { touched: [job], push: [job] };
}

// 전달 ---------------------------------------------------------------------------------

/**
 * 트랜잭션 밖에서 부른다. touched 는 회원 채널(SSE)로, push 는 폰 푸시로. 실패는 로그만 남긴다.
 * 알림을 만든 뒤 보내기 전에 비활성이 된 회원에게는 보내지 않는다.
 */
export async function deliver(result: NotifyResult): Promise<void> {
  let active: Set<string>;
  try {
    active = await activeAmong([...new Set([...result.touched, ...result.push].map((item) => item.userId))]);
  } catch (error) {
    console.error("알림 받을 회원을 확인하지 못했습니다.", error);
    return;
  }
  for (const { userId, notification } of result.touched.filter((item) => active.has(item.userId))) {
    try {
      notifyUser(userId, notification);
    } catch (error) {
      console.error("알림을 실시간으로 보내지 못했습니다.", error);
    }
  }
  try {
    await sendPush(result.push.filter((job) => active.has(job.userId)));
  } catch (error) {
    console.error("푸시 알림을 보내지 못했습니다.", error);
  }
}

/**
 * 라우트용: 변경이 커밋된 뒤 알림 행을 만들고(work) 트랜잭션 밖에서 보낸다.
 * 변경은 이미 끝났으므로 알림이 실패해도 요청을 실패로 돌리지 않는다 — 로그만 남긴다.
 */
export async function notifyAfterCommit(work: () => Promise<NotifyResult>): Promise<void> {
  let result: NotifyResult;
  try {
    result = await work();
  } catch (error) {
    console.error("알림을 만들지 못했습니다.", error);
    return;
  }
  void deliver(result).catch(console.error);
}

// 목록·읽음 ----------------------------------------------------------------------------

/** 최근에 갱신된 것부터. before 는 앞 쪽에서 마지막으로 받은 알림 id(그보다 오래된 것을 준다). */
export async function listNotifications(userId: string, opts: { limit?: number; before?: string } = {}): Promise<NotificationView[]> {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_PAGE_SIZE), 1), MAX_PAGE_SIZE);
  if (opts.before === undefined) {
    const rows = await all<NotificationRow>(
      `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?`, userId, limit,
    );
    return rows.map(toView);
  }
  const cursor = await get<{ id: string; updated_at: string }>(
    "SELECT id, updated_at FROM notifications WHERE id = ? AND user_id = ?", opts.before, userId,
  );
  if (!cursor) return [];
  const rows = await all<NotificationRow>(
    `SELECT ${NOTIFICATION_COLUMNS} FROM notifications
      WHERE user_id = ? AND (updated_at < ? OR (updated_at = ? AND id < ?))
      ORDER BY updated_at DESC, id DESC LIMIT ?`,
    userId, cursor.updated_at, cursor.updated_at, cursor.id, limit,
  );
  return rows.map(toView);
}

export async function unreadCount(userId: string): Promise<number> {
  const row = await get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", userId);
  return Number(row?.n ?? 0);
}

/** 이 회원의 알림이면 읽음으로 두고 true, 없거나 남의 알림이면 false. */
export async function markRead(userId: string, id: string, at: Date = new Date()): Promise<boolean> {
  const row = await get<{ id: string }>("SELECT id FROM notifications WHERE id = ? AND user_id = ?", id, userId);
  if (!row) return false;
  await run("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL", at.toISOString(), id, userId);
  return true;
}

export async function markAllRead(userId: string, at: Date = new Date()): Promise<void> {
  await run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", at.toISOString(), userId);
}

// 정리 ---------------------------------------------------------------------------------

/** 읽은 알림은 읽은 지 이만큼, 안 읽은 알림도 만든 지 이만큼 지나면 지운다. */
export const NOTIFICATION_READ_RETENTION_DAYS = 90;
export const NOTIFICATION_MAX_AGE_DAYS = 180;
const DAY_MS = 86_400_000;

/**
 * 오래된 알림을 지우고 지운 수를 돌려준다(instrumentation-node.ts 의 정기 정리가 부른다).
 * 마감 알림(due)의 "한 슬롯에 한 통" 막기는 슬롯 재실행 창(3시간)보다 훨씬 오래된 것만 지우므로 그대로다.
 */
export async function purgeOldNotifications(at: Date): Promise<number> {
  const readCutoff = new Date(at.getTime() - NOTIFICATION_READ_RETENTION_DAYS * DAY_MS).toISOString();
  const ageCutoff = new Date(at.getTime() - NOTIFICATION_MAX_AGE_DAYS * DAY_MS).toISOString();
  const removed = await all<{ id: string }>(
    "DELETE FROM notifications WHERE (read_at IS NOT NULL AND read_at < ?) OR created_at < ? RETURNING id",
    readCutoff, ageCutoff,
  );
  return removed.length;
}
