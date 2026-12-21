import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, rateLimited } from "@/lib/http";
import { getVapidPublicKey, hasSubscription, isAllowedPushEndpoint, removeSubscription, saveSubscription } from "@/lib/push";
import { requireUser } from "@/lib/route-guards";

const USER_AGENT_MAX = 300;

const subscribeSchema = z.object({
  endpoint: z.string().max(2048).startsWith("https://"),
  keys: z.object({ p256dh: z.string().min(1).max(256), auth: z.string().min(1).max(256) }),
});
const unsubscribeSchema = z.object({ endpoint: z.string().min(1).max(2048) });

/** 브라우저가 구독할 때 쓰는 VAPID 공개 키. 키가 설정돼 있지 않으면 null(푸시 꺼짐). */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  return NextResponse.json({ publicKey: getVapidPublicKey() }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * 이 기기의 푸시 구독을 저장한다. 같은 endpoint 가 이미 있으면 지금 로그인한 회원 것으로 갱신된다.
 * 새 구독(이미 내 것인 endpoint 가 아닌 것)은 한 사람 시간당 10번까지 — 화면을 열 때마다 하는 다시 저장은 세지 않는다.
 */
export async function POST(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const parsed = subscribeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("알림 구독 정보를 확인해 주세요.");
  if (!isAllowedPushEndpoint(parsed.data.endpoint)) return apiError("지원하지 않는 푸시 주소입니다.");
  if (!(await hasSubscription(user.id, parsed.data.endpoint)) && rateLimited(`push-sub:${user.id}`, 10, 60 * 60_000)) {
    return apiError("알림 구독 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.", 429);
  }
  const userAgent = (request.headers.get("user-agent") ?? "").slice(0, USER_AGENT_MAX);
  await saveSubscription(user.id, parsed.data, userAgent);
  return NextResponse.json({ ok: true });
}

/** `{ endpoint }` — 이 기기의 푸시 구독을 지운다(본인 것만). */
export async function DELETE(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const parsed = unsubscribeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("알림 구독 정보를 확인해 주세요.");
  await removeSubscription(user.id, parsed.data.endpoint);
  return NextResponse.json({ ok: true });
}
