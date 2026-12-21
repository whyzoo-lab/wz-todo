import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/http";
import { listNotifications, markAllRead, unreadCount } from "@/lib/notify";
import { requireUser } from "@/lib/route-guards";

const PAGE_SIZE = 20;

/** 내 알림 20개씩(최근 것부터). `?before=<알림 id>` 이면 그보다 오래된 것. 안 읽은 개수를 함께 준다. */
export async function GET(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const before = new URL(request.url).searchParams.get("before")?.trim() || undefined;
  if (before && before.length > 100) return apiError("알림 위치를 확인해 주세요.");
  const [items, unread] = await Promise.all([listNotifications(user.id, { limit: PAGE_SIZE, before }), unreadCount(user.id)]);
  return NextResponse.json({ items, unread }, { headers: { "Cache-Control": "no-store" } });
}

const actionSchema = z.object({ action: z.literal("read-all") });

/** `{ action: "read-all" }` — 내 알림을 모두 읽음으로. */
export async function POST(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("알 수 없는 요청입니다.");
  await markAllRead(user.id);
  return NextResponse.json({ ok: true, unread: 0 });
}
