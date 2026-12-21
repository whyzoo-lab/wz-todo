import { onUserRevoked, subscribePresence, subscribeProject } from "@/lib/events";
import { getProjectAccess } from "@/lib/permissions";
import { joinPresence, presentUsers } from "@/lib/presence";
import type { ProjectAccess } from "@/lib/types";

// 채널 하나를 Server-Sent Events 로 흘려보내는 스트림. 프로젝트 채널(화면 갱신)과 회원 채널(알림)이 함께 쓴다.

// 열린 스트림마다 리스너와 타이머를 하나씩 붙잡으므로 수를 묶는다: 채널 하나(또는 말썽 부리는 클라이언트 하나)가
// 서버 자원을 끝없이 잡지 못하게 한다.
const MAX_STREAMS_PER_CHANNEL = 200;
const MAX_STREAMS_TOTAL = 1000;
/**
 * 회원 한 사람이 동시에 열 수 있는 스트림 수(모든 채널 합). 넘으면 그 회원의 가장 오래된 스트림을 닫는다.
 * 보드 탭 하나가 두 개(프로젝트 + 알림)를 여므로, 탭을 여럿 띄워 두는 사람도 닿지 않게 넉넉히 둔다.
 */
export const MAX_STREAMS_PER_USER = 20;
/** 밀려 닫힌 스트림의 브라우저가 다시 붙기 전에 기다릴 시간(SSE retry). 탭이 많을 때 서로 밀어내며 3초마다 다시 붙지 않게. */
const EVICTED_RETRY_MS = 60_000;
const KEEPALIVE_MS = 25_000;
const openStreams = new Map<string, number>();
let totalStreams = 0;
// 회원별로 연 순서대로(Set 은 넣은 순서를 지킨다). 값은 그 스트림을 밀어내 닫는 함수.
const userStreams = new Map<string, Set<() => void>>();

/** 이 회원의 스트림이 상한에 닿았으면 가장 오래된 것부터 닫는다(닫히면서 슬롯을 돌려준다). */
function makeRoomFor(userId: string) {
  const mine = userStreams.get(userId);
  while (mine && mine.size >= MAX_STREAMS_PER_USER) {
    const oldest = mine.values().next().value!;
    mine.delete(oldest);
    oldest();
  }
}

function acquireSlot(channelKey: string) {
  const current = openStreams.get(channelKey) ?? 0;
  if (current >= MAX_STREAMS_PER_CHANNEL || totalStreams >= MAX_STREAMS_TOTAL) return false;
  openStreams.set(channelKey, current + 1);
  totalStreams += 1;
  return true;
}

function releaseSlot(channelKey: string) {
  const current = openStreams.get(channelKey) ?? 0;
  if (current <= 1) openStreams.delete(channelKey); else openStreams.set(channelKey, current - 1);
  totalStreams = Math.max(0, totalStreams - 1);
}

/**
 * slot.channel 은 채널별 상한을 세는 단위(예: `p:<projectId>`, `u:<userId>`), slot.userId 는 회원별 상한을 세는 단위다.
 * subscribe 는 send 를 받아 구독하고 해제 함수를 돌려준다 — send 에는 `data:` 뒤에 붙일 한 줄을 넘긴다.
 * close 를 부르면 서버 쪽에서 스트림을 끝낸다(예: 회원이 비활성이 됐을 때). 연결되면 `data: connected` 를 먼저 보내고, 25초마다 ping 주석을 보낸다.
 */
export function eventStream(
  slot: { channel: string; userId: string },
  subscribe: (send: (data: string) => void, close: () => void) => () => void,
  signal: AbortSignal,
): Response {
  const channelKey = slot.channel;
  // 채널·전체 상한을 넘으면 거절한다. 클라이언트는 주기적인 다시 불러오기로 계속 동작한다(실시간만 빠진다).
  if (!acquireSlot(channelKey)) return new Response(null, { status: 503, headers: { "Retry-After": "30" } });
  // 한 회원이 탭(이나 스크립트)으로 전체 칸을 차지하지 못하게: 그 회원의 가장 오래된 스트림을 닫는다 —
  // 새로 연 탭이 막히지 않고, 오래 둔 탭은 잠시 뒤 다시 붙는다. 슬롯을 얻은 뒤에 닫는다(거절될 거면 있던 것을 잃지 않게).
  makeRoomFor(slot.userId);

  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  let keepalive: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let evict = () => {};
  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (keepalive) clearInterval(keepalive);
    unsubscribe();
    releaseSlot(channelKey);
    const mine = userStreams.get(slot.userId);
    mine?.delete(evict);
    if (mine?.size === 0) userStreams.delete(slot.userId);
  };

  const stream = new ReadableStream({
    start(controller) {
      const write = (chunk: string) => {
        try { controller.enqueue(encoder.encode(chunk)); } catch { /* 스트림이 닫혔다 */ }
      };
      const abort = () => {
        cleanup();
        try { controller.close(); } catch { /* 이미 닫혔다 */ }
      };
      evict = () => {
        // retry 는 브라우저가 스스로 다시 붙는 스트림(보드)에, "evicted" 는 직접 다시 붙는 알림 스트림(useNotifications)에 쓴다.
        write(`retry: ${EVICTED_RETRY_MS}\ndata: evicted\n\n`);
        abort();
      };
      const mine = userStreams.get(slot.userId) ?? new Set();
      userStreams.set(slot.userId, mine);
      mine.add(evict);
      write("retry: 3000\ndata: connected\n\n");
      // 데이터 안의 줄바꿈은 SSE 프레임을 깨뜨리므로 줄마다 data: 를 붙인다.
      const off = subscribe(
        (data) => { if (!closed) write(`${data.split("\n").map((line) => `data: ${line}`).join("\n")}\n\n`); },
        abort,
      );
      if (closed) { off(); return; } // 구독하는 사이에 닫혔다
      unsubscribe = off;
      keepalive = setInterval(() => write(": ping\n\n"), KEEPALIVE_MS);
      if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

/**
 * 프로젝트 채널: 이 프로젝트가 바뀔 때마다 `{"type":"update"}`(내용 없음 — 받으면 다시 불러온다), 보는 사람이 바뀔 때 `{"type":"presence","users":[…]}`.
 * 스트림이 열려 있는 동안 이 회원은 "보고 있는 사람"이다. 권한은 열 때(라우트의 requireProject)뿐 아니라 보내기 직전에도 다시 본다 —
 * 멤버에서 빠졌거나 프로젝트가 지워졌으면 보내지 않고 스트림을 닫는다(접속 표시에서도 빠진다). hasAccess 는 테스트용.
 */
export function projectEventStream(
  access: ProjectAccess,
  signal: AbortSignal,
  hasAccess: (access: ProjectAccess) => Promise<boolean> = async (current) => (await getProjectAccess(current.projectId, current.user)) !== null,
): Response {
  const { projectId, user } = access;
  return eventStream(
    { channel: `p:${projectId}`, userId: user.id },
    (send, close) => {
      const presence = () => JSON.stringify({ type: "presence", users: presentUsers(projectId) });
      // 보낼 것을 모아 두고 확인 한 번에 함께 보낸다 — 변경이 몰려도 스트림마다 확인 쿼리가 쌓이지 않게.
      const pending = new Set<"update" | "presence">();
      let checking = false;
      let stopped = false;
      const flush = async () => {
        if (checking) return;
        checking = true;
        try {
          while (pending.size > 0 && !stopped) {
            const kinds = [...pending];
            pending.clear();
            let allowed = true;
            try {
              // 사이트 관리자 여부는 열 때의 access.user 값을 그대로 쓴다 — 관리자 강등·비활성은 revokeUserStreams 가 스트림을 닫는다.
              allowed = await hasAccess(access);
            } catch (error) {
              // DB 가 잠시 안 될 때 모든 스트림을 한꺼번에 끊지 않는다 — 다음 확인이 정한다.
              console.error("실시간 스트림 권한을 다시 확인하지 못했습니다.", error);
            }
            if (stopped) return;
            if (!allowed) {
              close();
              return;
            }
            for (const kind of kinds) send(kind === "update" ? JSON.stringify({ type: "update" }) : presence());
          }
        } finally {
          checking = false;
        }
      };
      const queue = (kind: "update" | "presence") => {
        pending.add(kind);
        void flush();
      };
      const offUpdate = subscribeProject(projectId, () => queue("update"));
      const offRevoked = onUserRevoked(user.id, close); // 비활성이 된 회원의 스트림은 닫는다
      // 먼저 들어가(다른 사람들에게 알림) 그다음 구독하고, 이 스트림에는 지금 목록을 한 번 보낸다 — 들어온 사람도 한 번만 받는다.
      // 첫 목록은 방금 열 때 권한을 확인했으므로 바로 보낸다.
      const leave = joinPresence(projectId, { id: user.id, name: user.name });
      const offPresence = subscribePresence(projectId, () => queue("presence"));
      send(presence());
      return () => {
        stopped = true;
        offUpdate();
        offPresence();
        offRevoked();
        leave();
      };
    },
    signal,
  );
}
