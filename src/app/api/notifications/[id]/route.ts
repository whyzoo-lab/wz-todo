import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { markRead, unreadCount } from "@/lib/notify";
import { requireUser } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

/** 알림 하나를 읽음으로. 남의 알림은 없는 것과 같은 404. */
export async function PATCH(_request: Request, context: Context) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const { id } = await context.params;
  if (!(await markRead(user.id, id))) return apiError("알림을 찾을 수 없습니다.", 404);
  return NextResponse.json({ ok: true, unread: await unreadCount(user.id) });
}
