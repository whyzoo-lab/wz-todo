import { resultResponse } from "@/lib/http";
import { setInMyDay } from "@/lib/my-day";
import { requireTask } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

// 오늘에 담기 — 보는 사람 자신의 것만. 들어갈 수 없는 할 일은 404(requireTask), 멤버가 아니면 403. 활동 기록·알림은 없다.

async function setToday(context: Context, on: boolean) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  return resultResponse(await setInMyDay(found.access, found.task.id, on), () => ({ ok: true, inToday: on }));
}

/** 담기(이미 담겨 있어도 성공). */
export async function PUT(_request: Request, context: Context) {
  return setToday(context, true);
}

/** 빼기(담겨 있지 않아도 성공). */
export async function DELETE(_request: Request, context: Context) {
  return setToday(context, false);
}
