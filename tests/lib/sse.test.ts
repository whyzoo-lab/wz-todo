import { afterEach, beforeEach, expect, test } from "vitest";
import { run } from "@/lib/db";
import { notifyProject, onUserRevoked, revokeUserStreams, subscribeUser } from "@/lib/events";
import { getProjectAccess } from "@/lib/permissions";
import { presentUsers } from "@/lib/presence";
import { eventStream, MAX_STREAMS_PER_USER, projectEventStream } from "@/lib/sse";
import type { ProjectAccess, SessionUser } from "@/lib/types";
import { makeProject, makeUser, resetDb } from "../helpers/db";

const decoder = new TextDecoder();
const aborts: AbortController[] = [];

beforeEach(resetDb);
afterEach(() => {
  // 열어 둔 스트림을 닫아 슬롯을 돌려준다(다음 테스트의 상한 계산에 남지 않게).
  while (aborts.length) aborts.pop()?.abort();
});

function signal() {
  const controller = new AbortController();
  aborts.push(controller);
  return controller.signal;
}

type Reader = ReadableStreamDefaultReader<Uint8Array>;

/** 다음 조각(문자열), 스트림이 끝났으면 null. */
async function next(reader: Reader): Promise<string | null> {
  const { done, value } = await reader.read();
  return done ? null : decoder.decode(value);
}

/** 아무것도 구독하지 않는 스트림 하나. */
function idleStream(channel: string, userId: string) {
  return eventStream({ channel, userId }, () => () => {}, signal());
}

async function accessOf(projectId: string, user: SessionUser): Promise<ProjectAccess> {
  const access = await getProjectAccess(projectId, user);
  if (!access) throw new Error("접근 권한이 없습니다.");
  return access;
}

test("a revoked user's open stream stops and closes", async () => {
  const response = eventStream(
    { channel: "u:revoked-user", userId: "revoked-user" },
    (send, close) => {
      const offNotification = subscribeUser("revoked-user", () => send("알림"));
      const offRevoked = onUserRevoked("revoked-user", close);
      return () => {
        offNotification();
        offRevoked();
      };
    },
    signal(),
  );
  const reader = response.body!.getReader();
  expect(await next(reader)).toContain("data: connected");

  revokeUserStreams("someone-else"); // 다른 회원의 차단은 이 스트림과 무관하다
  revokeUserStreams("revoked-user");
  expect(await next(reader)).toBeNull();
});

test("one user holds at most MAX_STREAMS_PER_USER streams: the oldest is closed and told to wait before reconnecting", async () => {
  const readers: Reader[] = [];
  for (let i = 0; i < MAX_STREAMS_PER_USER; i += 1) {
    const response = idleStream(i % 2 === 0 ? "u:greedy" : `p:project-${i}`, "greedy");
    expect(response.status).toBe(200);
    readers.push(response.body!.getReader());
    await next(readers[i]); // connected
  }
  const neighbour = idleStream("u:neighbour", "neighbour").body!.getReader();
  await next(neighbour);

  const newest = idleStream("p:project-x", "greedy");
  expect(newest.status).toBe(200);

  // 가장 먼저 연 것이 닫힌다 — 닫기 전에 다시 붙기를 늦추라는 retry 를 보낸다.
  const evicted = await next(readers[0]);
  expect(evicted).toMatch(/^retry: \d{5,}/);
  // 직접 다시 붙는 알림 스트림은 retry 를 보지 않으므로 밀려났다는 표시도 함께 보낸다.
  expect(evicted).toContain("data: evicted");
  expect(await next(readers[0])).toBeNull();

  // 나머지와 다른 회원의 스트림은 그대로다: 하나 더 열면 그다음으로 오래된 것만 닫힌다.
  idleStream("u:greedy", "greedy");
  await next(readers[1]);
  expect(await next(readers[1])).toBeNull();
  const stillOpen = await Promise.race([next(readers[2]).then(() => "read"), new Promise((resolve) => setTimeout(() => resolve("open"), 30))]);
  expect(stillOpen).toBe("open");
  const neighbourOpen = await Promise.race([next(neighbour).then(() => "read"), new Promise((resolve) => setTimeout(() => resolve("open"), 30))]);
  expect(neighbourOpen).toBe("open");
});

test("a stream refused by the channel cap does not close the user's oldest stream", async () => {
  const readers: Reader[] = [];
  for (let i = 0; i < MAX_STREAMS_PER_USER; i += 1) {
    const reader = idleStream(`u:full-user-${i}`, "full-user").body!.getReader();
    await next(reader); // connected
    readers.push(reader);
  }
  // 채널 하나를 다른 회원들로 가득 채운다(채널 상한 200).
  for (let i = 0; i < 200; i += 1) expect(idleStream("p:crowded", `crowd-${i}`).status).toBe(200);

  const refused = idleStream("p:crowded", "full-user");
  expect(refused.status).toBe(503);
  // 새 스트림을 얻지 못했으니 가장 오래된 스트림도 그대로다.
  const oldestOpen = await Promise.race([next(readers[0]).then(() => "read"), new Promise((resolve) => setTimeout(() => resolve("open"), 30))]);
  expect(oldestOpen).toBe("open");
});

test("a project stream sends updates while the viewer has access and closes once they are removed", async () => {
  const owner = await makeUser({ name: "소유자" });
  const member = await makeUser({ name: "멤버" });
  const { projectId } = await makeProject(owner, [member]);

  const ownerReader = projectEventStream(await accessOf(projectId, owner), signal()).body!.getReader();
  await next(ownerReader); // connected
  await next(ownerReader); // presence(소유자만)
  const reader = projectEventStream(await accessOf(projectId, member), signal()).body!.getReader();
  expect(await next(reader)).toContain("data: connected");
  expect(JSON.parse((await next(reader))!.replace(/^data: /, ""))).toMatchObject({ type: "presence" });
  expect(await next(ownerReader)).toContain(member.id); // 소유자 화면에 멤버가 들어왔다
  expect(presentUsers(projectId).map((user) => user.id).sort()).toEqual([owner.id, member.id].sort());

  notifyProject(projectId);
  expect(await next(reader)).toContain('"type":"update"');
  await next(ownerReader);

  // 멤버에서 빠진 뒤의 변경 신호는 보내지 않고 스트림을 닫는다 — 접속 표시에서도 빠진다.
  await run("DELETE FROM project_members WHERE project_id = ? AND user_id = ?", projectId, member.id);
  notifyProject(projectId);
  expect(await next(reader)).toBeNull();
  expect(presentUsers(projectId).map((user) => user.id)).toEqual([owner.id]);
  const seen: string[] = [];
  for (let chunk = await next(ownerReader); chunk !== null; chunk = await next(ownerReader)) {
    seen.push(chunk);
    if (chunk.includes('"presence"')) break;
  }
  expect(seen.join("")).not.toContain(member.id); // 남은 소유자는 멤버가 나간 목록을 받는다
});

test("a project stream closes when the project is deleted, and on a presence change after access is gone", async () => {
  const owner = await makeUser();
  const member = await makeUser();
  const { projectId } = await makeProject(owner, [member]);
  const reader = projectEventStream(await accessOf(projectId, member), signal()).body!.getReader();
  await next(reader);
  await next(reader);
  await run("DELETE FROM projects WHERE id = ?", projectId);
  notifyProject(projectId);
  expect(await next(reader)).toBeNull();

  // 접속 표시가 바뀌어도(다른 사람이 들어옴) 보내기 전에 다시 확인한다.
  let allowed = true;
  const fake: ProjectAccess = { projectId: "p-fake", user: member, membership: "member", isSiteAdmin: false };
  const watcher = projectEventStream(fake, signal(), async () => allowed).body!.getReader();
  await next(watcher);
  await next(watcher);
  allowed = false;
  projectEventStream({ ...fake, user: owner }, signal(), async () => true);
  expect(await next(watcher)).toBeNull();
});

test("a failing access check does not close the stream (the next check decides)", async () => {
  const user = await makeUser();
  const access: ProjectAccess = { projectId: "p-flaky", user, membership: "member", isSiteAdmin: false };
  let fail = true;
  const reader = projectEventStream(access, signal(), async () => {
    if (fail) throw new Error("DB 가 잠시 끊겼다");
    return false;
  }).body!.getReader();
  await next(reader);
  await next(reader);
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    notifyProject("p-flaky");
    expect(await next(reader)).toContain('"type":"update"');
    expect(errors).toHaveLength(1);
  } finally {
    console.error = original;
  }
  fail = false;
  notifyProject("p-flaky");
  expect(await next(reader)).toBeNull();
});
