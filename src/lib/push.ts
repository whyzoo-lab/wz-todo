import { randomUUID } from "node:crypto";
import webpush from "web-push";
import { all, get, run, transaction } from "@/lib/db";
import type { PushJob } from "@/lib/notify";

// Web Push: 구독 저장과 발송. next/headers 를 쓰지 않는다.
// 발송은 notify.ts 의 deliver 가 트랜잭션이 끝난 뒤에 부른다. 어떤 실패도 호출한 쪽으로 던지지 않는다.

export type PushSubscriptionInput = { endpoint: string; keys: { p256dh: string; auth: string } };
export type PushSender = (sub: PushSubscriptionInput, payload: string) => Promise<{ statusCode: number }>;

/** 구독 하나에 보내는 데 기다리는 최대 시간. 멈춘 푸시 서버가 다른 구독을 붙잡지 않게 한다. */
export const PUSH_SEND_TIMEOUT_MS = 10_000;
/** 한 번에 동시에 보내는 수. 구독이 많아도 DNS·소켓을 한꺼번에 붙잡지 않게 나눠 보낸다. */
export const PUSH_SEND_CONCURRENCY = 10;
/** 회원 한 사람이 둘 수 있는 구독(기기) 수. 넘으면 가장 오래 쓰지 않은 것부터 지운다. */
export const MAX_SUBSCRIPTIONS_PER_USER = 10;
const PUSH_TTL_SECONDS = 86_400;

type VapidConfig = { subject: string; publicKey: string; privateKey: string };

/** 셋 다 설정돼 있을 때만 값을 돌려준다. 개발 환경은 비워 두면 푸시가 꺼진다. */
function vapidConfig(): VapidConfig | null {
  const subject = process.env.VAPID_SUBJECT?.trim();
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  return subject && publicKey && privateKey ? { subject, publicKey, privateKey } : null;
}

export function getVapidPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY?.trim() || null;
}

// 구독 ---------------------------------------------------------------------------------

// 서버가 구독 endpoint 로 직접 POST 하므로 아무 주소나 받으면 내부망으로 요청을 보내게 만들 수 있다(SSRF).
// 브라우저 푸시 서비스의 알려진 호스트만 허용한다.
const PUSH_HOST_EXACT = ["fcm.googleapis.com"];
const PUSH_HOST_SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];

/** https 만, 사용자 정보·기본 포트가 아닌 포트 없이, 알려진 푸시 서비스 호스트일 때만 true. */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false; // 443 은 URL 이 빈 값으로 정리한다
  const host = url.hostname;
  return PUSH_HOST_EXACT.includes(host) || PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * 같은 endpoint 가 이미 있으면(기기 주인이 바뀐 경우 포함) 그 행을 지금 사용자·키로 갱신한다.
 * 회원마다 MAX_SUBSCRIPTIONS_PER_USER 개까지: 넘으면 방금 저장한 것을 빼고 가장 오래 쓰지 않은 것(마지막 전송, 없으면 만든 시각)부터 지운다.
 */
export async function saveSubscription(userId: string, sub: PushSubscriptionInput, userAgent: string): Promise<void> {
  if (!isAllowedPushEndpoint(sub.endpoint)) throw new Error("지원하지 않는 푸시 주소입니다.");
  await transaction(async () => {
    await run(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh,
         auth = excluded.auth, user_agent = excluded.user_agent`,
      randomUUID(), userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, userAgent, new Date().toISOString(),
    );
    await run(
      `DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint <> ? AND id NOT IN (
         SELECT id FROM push_subscriptions WHERE user_id = ? AND endpoint <> ?
          ORDER BY COALESCE(last_used_at, created_at) DESC, created_at DESC, id DESC LIMIT ?)`,
      userId, sub.endpoint, userId, sub.endpoint, MAX_SUBSCRIPTIONS_PER_USER - 1,
    );
  });
}

/** 이 endpoint 가 이미 이 회원의 구독인지. 같은 기기를 다시 저장하는 것(화면을 열 때마다)은 새 구독으로 세지 않는다. */
export async function hasSubscription(userId: string, endpoint: string): Promise<boolean> {
  return (await get("SELECT 1 AS found FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", userId, endpoint)) !== undefined;
}

/** 본인 구독만 지운다. */
export async function removeSubscription(userId: string, endpoint: string): Promise<void> {
  await run("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", userId, endpoint);
}

// 발송 ---------------------------------------------------------------------------------

/** web-push 는 2xx 가 아니면 던진다. 상태 코드를 돌려받아 같은 방식으로 다룰 수 있게 바꾼다. */
const realSender = (vapid: VapidConfig): PushSender => async (sub, payload) => {
  try {
    const response = await webpush.sendNotification(sub, payload, {
      TTL: PUSH_TTL_SECONDS,
      urgency: "normal",
      timeout: PUSH_SEND_TIMEOUT_MS,
      vapidDetails: vapid,
    });
    return { statusCode: response.statusCode };
  } catch (error) {
    if (error instanceof webpush.WebPushError) return { statusCode: error.statusCode };
    throw error;
  }
};

let testSender: PushSender | null = null;

/** 테스트용: 실제 푸시 서버 대신 쓸 sender. null 이면 원래대로. */
export function setPushSenderForTests(fn: PushSender | null) {
  testSender = fn;
}

type SubscriptionRow = { id: string; user_id: string; endpoint: string; p256dh: string; auth: string };

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`푸시 서버가 ${ms}ms 안에 답하지 않았습니다.`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * 푸시 서버가 이 구독을 다시 받아 주지 않는다는 응답: 404·410 은 만료, 400 은 잘못된 구독. 다시 보내도 같으므로 지운다 —
 * 기기가 다시 구독하면 새로 저장된다.
 */
const GONE_STATUSES = new Set([400, 404, 410]);
/**
 * 401·403 은 키가 맞지 않음(VAPID 키를 바꾼 뒤의 옛 구독 등). 그런데 서버 쪽 VAPID 설정이 틀려도(키·subject 를 잘못 바꿈, 시계가 어긋남) 온다 —
 * 그때 지우면 모든 회원의 구독이 한꺼번에 사라진다. 그래서 같은 sendPush 에서 한 곳이라도 받아 줬을 때(우리 키는 맞다)만 지운다.
 */
const AUTH_REJECTED_STATUSES = new Set([401, 403]);

type SendOutcome = "ok" | "auth-rejected" | "other";

async function sendOne(sender: PushSender, row: SubscriptionRow, payload: string, timeoutMs: number): Promise<SendOutcome> {
  try {
    const { statusCode } = await withTimeout(
      sender({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload),
      timeoutMs,
    );
    if (GONE_STATUSES.has(statusCode)) {
      await run("DELETE FROM push_subscriptions WHERE id = ?", row.id); // 만료됐거나 받아 주지 않는 구독
    } else if (AUTH_REJECTED_STATUSES.has(statusCode)) {
      return "auth-rejected"; // 지울지는 묶음이 끝난 뒤 sendPush 가 정한다
    } else if (statusCode >= 200 && statusCode < 300) {
      await run("UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?", new Date().toISOString(), row.id);
      return "ok";
    } else {
      console.error(`푸시 알림 전송이 거절됐습니다. (${statusCode})`);
    }
  } catch (error) {
    console.error("푸시 알림을 보내지 못했습니다.", error);
  }
  return "other";
}

/** 일을 limit 개씩 동시에 돌린다(하나가 끝나면 다음 것을 시작). 일은 던지지 않는다고 본다. */
async function runLimited(work: (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < work.length) await work[next++]();
  };
  await Promise.all(Array.from({ length: Math.min(limit, work.length) }, worker));
}

/** 받는 사람의 모든 기기에 PUSH_SEND_CONCURRENCY 개씩 병렬로 보낸다. VAPID 키가 없으면 아무것도 하지 않고, 어떤 실패도 던지지 않는다. */
export async function sendPush(jobs: PushJob[], opts: { timeoutMs?: number } = {}): Promise<void> {
  try {
    const vapid = vapidConfig();
    if (!vapid || jobs.length === 0) return;
    const sender = testSender ?? realSender(vapid);

    const userIds = [...new Set(jobs.map((job) => job.userId))];
    // 승인된(active) 회원의 구독만: 비활성으로 바꿀 때 구독을 지우지만, 남아 있더라도 보내지 않는다.
    const rows = await all<SubscriptionRow>(
      `SELECT s.id, s.user_id, s.endpoint, s.p256dh, s.auth FROM push_subscriptions s JOIN users u ON u.id = s.user_id
        WHERE u.status = 'active' AND s.user_id IN (${userIds.map(() => "?").join(", ")})`,
      ...userIds,
    );
    const timeoutMs = opts.timeoutMs ?? PUSH_SEND_TIMEOUT_MS;
    // 허용 목록 도입 전에 저장됐거나 DB 에 직접 들어간 주소는 보내지 않고 지운다.
    for (const row of rows.filter((item) => !isAllowedPushEndpoint(item.endpoint))) {
      await run("DELETE FROM push_subscriptions WHERE id = ?", row.id);
    }
    const allowed = rows.filter((row) => isAllowedPushEndpoint(row.endpoint));
    let accepted = false; // 한 곳이라도 2xx 를 받았는지
    const authRejected = new Set<string>();
    const sends = jobs.flatMap((job) => {
      const payload = JSON.stringify({
        title: job.notification.title, body: job.notification.body, url: job.notification.link, tag: job.notification.id,
      });
      return allowed.filter((row) => row.user_id === job.userId).map((row) => async () => {
        const outcome = await sendOne(sender, row, payload, timeoutMs);
        if (outcome === "ok") accepted = true;
        else if (outcome === "auth-rejected") authRejected.add(row.id);
      });
    });
    await runLimited(sends, PUSH_SEND_CONCURRENCY);
    if (authRejected.size > 0) {
      if (accepted) {
        for (const id of authRejected) await run("DELETE FROM push_subscriptions WHERE id = ?", id);
      } else {
        console.error(`푸시 서버가 키를 받아 주지 않았습니다(401/403, ${authRejected.size}곳). VAPID 설정을 확인하세요. 구독은 지우지 않았습니다.`);
      }
    }
  } catch (error) {
    console.error("푸시 알림을 보내지 못했습니다.", error);
  }
}
