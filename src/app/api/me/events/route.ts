import { onUserRevoked, subscribeUser } from "@/lib/events";
import { requireUser } from "@/lib/route-guards";
import { supportsRealtimePush } from "@/lib/runtime";
import { eventStream } from "@/lib/sse";

export const dynamic = "force-dynamic";

/** 회원 채널: 내 알림이 새로 생기거나 갱신될 때마다 `data: {"type":"notification", ...알림}` 을 보낸다. */
export async function GET(request: Request) {
  // 프로세스 내 pub/sub 은 다른 인스턴스에 닿지 않는다 — 서버리스에서는 클라이언트가 주기적으로 불러온다.
  if (!supportsRealtimePush()) return new Response(null, { status: 501 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  return eventStream(
    { channel: `u:${user.id}`, userId: user.id },
    (send, close) => {
      const offNotification = subscribeUser(user.id, (notification) => send(JSON.stringify({ type: "notification", ...notification })));
      // 관리자가 이 회원을 비활성으로 바꾸면 열린 스트림을 닫는다(다시 연결하면 로그인 확인에서 막힌다).
      const offRevoked = onUserRevoked(user.id, close);
      return () => {
        offNotification();
        offRevoked();
      };
    },
    request.signal,
  );
}
