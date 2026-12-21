import { afterEach, beforeEach, expect, test, vi, type MockInstance } from "vitest";
import { all, get, run } from "@/lib/db";
import { deliver } from "@/lib/notify";
import {
  getVapidPublicKey, hasSubscription, isAllowedPushEndpoint, MAX_SUBSCRIPTIONS_PER_USER, PUSH_SEND_CONCURRENCY, removeSubscription,
  saveSubscription, sendPush, setPushSenderForTests, type PushSender,
} from "@/lib/push";
import type { NotificationView } from "@/lib/types";
import { updateUser } from "@/lib/users";
import { makeUser, resetDb } from "../helpers/db";

const VAPID_KEYS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] as const;
const savedEnv: Record<string, string | undefined> = {};
let errorLog: MockInstance<typeof console.error>;

beforeEach(async () => {
  await resetDb();
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {}); // 실패는 로그만 남긴다 — 출력은 조용히, 호출 여부는 확인한다
  for (const key of VAPID_KEYS) savedEnv[key] = process.env[key];
  // 가짜 sender 를 쓰므로 값은 아무거나 괜찮다(실제 서명은 하지 않는다).
  process.env.VAPID_PUBLIC_KEY = "test-public-key";
  process.env.VAPID_PRIVATE_KEY = "test-private-key";
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
});

afterEach(() => {
  vi.restoreAllMocks();
  setPushSenderForTests(null);
  for (const key of VAPID_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

const sub = (name: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: `p256dh-${name}`, auth: `auth-${name}` } });

const notification = (id = "n-1"): NotificationView => ({
  id, kind: "task", projectId: "p-1", title: "프로젝트", body: "김태선님이 '보고서'를 추가했어요", link: "/projects/p-1?task=t-1",
  read: false, createdAt: "2026-10-26T01:00:00.000Z", updatedAt: "2026-10-26T01:00:00.000Z",
});

type Sent = { endpoint: string; payload: { title: string; body: string; url: string; tag: string } };

/** 보낸 것을 기록하는 가짜 sender. respond 가 상태 코드를 정하거나(숫자) 던진다. */
function recordingSender(respond: (endpoint: string) => number | Error = () => 201) {
  const sent: Sent[] = [];
  const sender: PushSender = async (target, payload) => {
    sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload) });
    const outcome = respond(target.endpoint);
    if (outcome instanceof Error) throw outcome;
    return { statusCode: outcome };
  };
  setPushSenderForTests(sender);
  return sent;
}

const rowCount = async () => (await all("SELECT id FROM push_subscriptions")).length;

test("sends to every subscription of the user", async () => {
  const user = await makeUser();
  const other = await makeUser();
  await saveSubscription(user.id, sub("phone"), "iPhone");
  await saveSubscription(user.id, sub("laptop"), "Chrome");
  await saveSubscription(other.id, sub("other"), "Pixel");
  const sent = recordingSender();

  await sendPush([{ userId: user.id, notification: notification("n-7") }]);

  expect(sent.map((item) => item.endpoint).sort()).toEqual([sub("laptop").endpoint, sub("phone").endpoint]);
  expect(sent[0].payload).toEqual({
    title: "프로젝트", body: "김태선님이 '보고서'를 추가했어요", url: "/projects/p-1?task=t-1", tag: "n-7",
  });
  const used = await all<{ endpoint: string; last_used_at: string | null }>("SELECT endpoint, last_used_at FROM push_subscriptions");
  expect(used.find((row) => row.endpoint === sub("phone").endpoint)?.last_used_at).not.toBeNull();
  expect(used.find((row) => row.endpoint === sub("other").endpoint)?.last_used_at).toBeNull();
});

test("expired subscription is removed and failures never throw", async () => {
  const user = await makeUser();
  for (const name of ["gone", "missing", "broken", "thrown", "fine"]) await saveSubscription(user.id, sub(name), "ua");
  recordingSender((endpoint) => {
    if (endpoint.endsWith("/gone")) return 410;
    if (endpoint.endsWith("/missing")) return 404;
    if (endpoint.endsWith("/broken")) return 500;
    if (endpoint.endsWith("/thrown")) return new Error("네트워크 오류");
    return 201;
  });

  await expect(sendPush([{ userId: user.id, notification: notification() }])).resolves.toBeUndefined();

  const left = (await all<{ endpoint: string }>("SELECT endpoint FROM push_subscriptions")).map((row) => row.endpoint.split("/").pop()).sort();
  expect(left).toEqual(["broken", "fine", "thrown"]);
  expect(errorLog).toHaveBeenCalledTimes(2); // 500 과 throw 는 로그만 남긴다
});

test("a send that never answers times out without blocking the others", async () => {
  const user = await makeUser();
  await saveSubscription(user.id, sub("hung"), "ua");
  await saveSubscription(user.id, sub("fine"), "ua");
  const delivered: string[] = [];
  setPushSenderForTests(async (target) => {
    if (target.endpoint.endsWith("/hung")) return new Promise<never>(() => {});
    delivered.push(target.endpoint);
    return { statusCode: 201 };
  });

  await sendPush([{ userId: user.id, notification: notification() }], { timeoutMs: 30 });

  expect(delivered).toEqual([sub("fine").endpoint]);
  expect(await rowCount()).toBe(2);
  expect(errorLog).toHaveBeenCalledTimes(1);
});

test("same endpoint re-subscribed by another user moves to that user", async () => {
  const first = await makeUser();
  const second = await makeUser();
  await saveSubscription(first.id, sub("shared"), "old");
  await saveSubscription(second.id, { ...sub("shared"), keys: { p256dh: "new-p256dh", auth: "new-auth" } }, "new");

  const rows = await all<{ user_id: string; p256dh: string; auth: string; user_agent: string }>(
    "SELECT user_id, p256dh, auth, user_agent FROM push_subscriptions",
  );
  expect(rows).toEqual([{ user_id: second.id, p256dh: "new-p256dh", auth: "new-auth", user_agent: "new" }]);

  const sent = recordingSender();
  await sendPush([{ userId: first.id, notification: notification() }]);
  expect(sent).toEqual([]);
  await sendPush([{ userId: second.id, notification: notification() }]);
  expect(sent).toHaveLength(1);
});

test("no VAPID keys means no send", async () => {
  const user = await makeUser();
  await saveSubscription(user.id, sub("phone"), "ua");
  const sent = recordingSender();
  delete process.env.VAPID_PRIVATE_KEY;

  await sendPush([{ userId: user.id, notification: notification() }]);

  expect(sent).toEqual([]);
  expect(await rowCount()).toBe(1);
  delete process.env.VAPID_PUBLIC_KEY;
  expect(getVapidPublicKey()).toBeNull();
});

test("getVapidPublicKey returns the configured key", () => {
  expect(getVapidPublicKey()).toBe("test-public-key");
});

test("removeSubscription only removes the caller's own endpoint", async () => {
  const owner = await makeUser();
  const stranger = await makeUser();
  await saveSubscription(owner.id, sub("phone"), "ua");

  await removeSubscription(stranger.id, sub("phone").endpoint);
  expect(await rowCount()).toBe(1);

  await removeSubscription(owner.id, sub("phone").endpoint);
  expect(await rowCount()).toBe(0);
  expect(await get("SELECT id FROM push_subscriptions")).toBeUndefined();
});

test("deliver hands the push jobs to sendPush", async () => {
  const user = await makeUser();
  await saveSubscription(user.id, sub("phone"), "ua");
  const sent = recordingSender();

  await deliver({ push: [{ userId: user.id, notification: notification("n-9") }], touched: [] });

  expect(sent.map((item) => item.payload.tag)).toEqual(["n-9"]);
});

test("only known push-service endpoints are allowed", () => {
  for (const url of [
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
    "https://web.push.apple.com/abc",
    "https://fcm.googleapis.com:443/fcm/send/abc",
  ]) expect(isAllowedPushEndpoint(url), url).toBe(true);
  for (const url of [
    "https://127.0.0.1/x",
    "https://evil.com/x",
    "https://fcm.googleapis.com.evil.com/x",
    "https://evil.com/?https://fcm.googleapis.com/x",
    "https://user@fcm.googleapis.com/x",
    "https://user:pass@fcm.googleapis.com/x",
    "https://fcm.googleapis.com:8443/x",
    "http://fcm.googleapis.com/x",
    "https://push.apple.com/x",
    "https://evilpush.apple.com/x",
    "not a url",
  ]) expect(isAllowedPushEndpoint(url), url).toBe(false);
});

test("saveSubscription rejects a disallowed endpoint", async () => {
  const user = await makeUser();
  const evil = { endpoint: "https://127.0.0.1/x", keys: { p256dh: "a", auth: "b" } };
  await expect(saveSubscription(user.id, evil, "ua")).rejects.toThrow("지원하지 않는 푸시 주소입니다.");
  expect(await rowCount()).toBe(0);
});

test("a stored disallowed row is deleted and never sent", async () => {
  const user = await makeUser();
  await saveSubscription(user.id, sub("fine"), "ua");
  await run(
    "INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    "legacy", user.id, "https://127.0.0.1/internal", "p", "a", new Date().toISOString(),
  );
  const sent = recordingSender();

  await sendPush([{ userId: user.id, notification: notification() }]);

  expect(sent.map((item) => item.endpoint)).toEqual([sub("fine").endpoint]);
  expect((await all<{ endpoint: string }>("SELECT endpoint FROM push_subscriptions")).map((row) => row.endpoint)).toEqual([sub("fine").endpoint]);
});

test("disabling a user removes their subscriptions, and pushes never reach a non-active user", async () => {
  const user = await makeUser();
  const other = await makeUser();
  await saveSubscription(user.id, sub("phone"), "iPhone");
  await saveSubscription(other.id, sub("other"), "Pixel");

  await updateUser(user.id, { status: "disabled" });
  expect(await all("SELECT user_id FROM push_subscriptions")).toEqual([{ user_id: other.id }]);
  await updateUser(other.id, { name: "이름만 바꿈" });
  expect(await rowCount()).toBe(1); // 상태를 바꾸지 않으면 구독은 그대로

  // 백스톱: 비활성 회원의 구독이 어떻게든 남아 있어도 보내지 않는다.
  await saveSubscription(user.id, sub("again"), "iPhone");
  const sent = recordingSender();
  await sendPush([{ userId: user.id, notification: notification("n-1") }, { userId: other.id, notification: notification("n-2") }]);
  expect(sent.map((item) => item.endpoint)).toEqual([sub("other").endpoint]);

  // 승인 대기로 되돌려도(활성이 아니면) 구독을 지운다.
  await updateUser(other.id, { status: "pending" });
  expect(await rowCount()).toBe(1); // 남은 것은 위에서 다시 넣은 비활성 회원의 구독뿐
  expect(await all("SELECT 1 FROM push_subscriptions WHERE user_id = ?", other.id)).toHaveLength(0);
});

test("a user keeps at most the newest subscriptions; the one just saved always stays", async () => {
  const user = await makeUser();
  const other = await makeUser();
  await saveSubscription(other.id, sub("other"), "ua");
  for (let i = 0; i < MAX_SUBSCRIPTIONS_PER_USER; i += 1) {
    await saveSubscription(user.id, sub(`d${i}`), "ua");
    // 시각이 겹치지 않게 만든 순서대로 과거로 민다(d0 이 가장 오래됐다).
    await run("UPDATE push_subscriptions SET created_at = ? WHERE endpoint = ?", new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), sub(`d${i}`).endpoint);
  }
  // 오래전에 만들었지만 최근에 받은 기기는 남긴다.
  await run("UPDATE push_subscriptions SET last_used_at = ? WHERE endpoint = ?", "2026-06-01T00:00:00.000Z", sub("d1").endpoint);

  await saveSubscription(user.id, sub("new"), "ua");

  const mine = (await all<{ endpoint: string }>("SELECT endpoint FROM push_subscriptions WHERE user_id = ?", user.id))
    .map((row) => row.endpoint.split("/").pop()).sort();
  expect(mine).toHaveLength(MAX_SUBSCRIPTIONS_PER_USER);
  expect(mine).toContain("new");
  expect(mine).toContain("d1");
  expect(mine).not.toContain("d0"); // 가장 오래된 것이 빠진다
  expect(await all("SELECT 1 FROM push_subscriptions WHERE user_id = ?", other.id)).toHaveLength(1); // 다른 회원 것은 그대로

  // 이미 있는 구독을 다시 저장해도 지워지지 않는다(다른 것이 밀려나지도 않는다).
  await saveSubscription(user.id, sub("d2"), "ua");
  expect(await all("SELECT 1 FROM push_subscriptions WHERE user_id = ?", user.id)).toHaveLength(MAX_SUBSCRIPTIONS_PER_USER);
  expect(await hasSubscription(user.id, sub("d2").endpoint)).toBe(true);
  expect(await hasSubscription(other.id, sub("d2").endpoint)).toBe(false);
});

test("rejected subscriptions (400/401/403/404/410) are removed; other failures stay", async () => {
  const user = await makeUser();
  const codes: Record<string, number> = { bad: 400, unauth: 401, forbidden: 403, missing: 404, gone: 410, server: 500, busy: 429, fine: 201 };
  for (const name of Object.keys(codes)) await saveSubscription(user.id, sub(name), "ua");
  recordingSender((endpoint) => codes[endpoint.split("/").pop()!]);

  await sendPush([{ userId: user.id, notification: notification() }]);

  const left = (await all<{ endpoint: string }>("SELECT endpoint FROM push_subscriptions")).map((row) => row.endpoint.split("/").pop()).sort();
  expect(left).toEqual(["busy", "fine", "server"]);
});

test("401/403 from every subscription (no send accepted) keeps them: likely our VAPID setup, not the subscriptions", async () => {
  const user = await makeUser();
  for (const name of ["a", "b", "c"]) await saveSubscription(user.id, sub(name), "ua");
  recordingSender((endpoint) => (endpoint.endsWith("/a") ? 401 : 403));

  await sendPush([{ userId: user.id, notification: notification() }]);

  expect(await rowCount()).toBe(3);
  expect(errorLog).toHaveBeenCalled();

  // 같은 묶음에서 한 곳이라도 받아 주면 키는 맞다 — 그때 401/403 인 구독은 지운다.
  await saveSubscription(user.id, sub("ok"), "ua");
  recordingSender((endpoint) => (endpoint.endsWith("/ok") ? 201 : 401));
  await sendPush([{ userId: user.id, notification: notification() }]);
  const left = (await all<{ endpoint: string }>("SELECT endpoint FROM push_subscriptions")).map((row) => row.endpoint.split("/").pop());
  expect(left).toEqual(["ok"]);
});

test("sends run at most PUSH_SEND_CONCURRENCY at a time and all of them finish", async () => {
  const users = [await makeUser(), await makeUser(), await makeUser()];
  for (const user of users) for (let i = 0; i < 8; i += 1) await saveSubscription(user.id, sub(`${user.id}-${i}`), "ua");
  let inFlight = 0;
  let peak = 0;
  let done = 0;
  setPushSenderForTests(async () => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
    done += 1;
    return { statusCode: 201 };
  });

  await sendPush(users.map((user) => ({ userId: user.id, notification: notification() })));

  expect(done).toBe(24);
  expect(peak).toBe(PUSH_SEND_CONCURRENCY);
});
