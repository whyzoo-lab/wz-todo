import { NextResponse } from "next/server";
import { listMyTasks } from "@/lib/my-tasks";
import { requireUser } from "@/lib/route-guards";

export const dynamic = "force-dynamic";

/** 내 할 일: 내가 멤버인 프로젝트에서 나에게 맡겨진 끝나지 않은 할 일을 마감 묶음 순으로. */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  return NextResponse.json({ tasks: await listMyTasks(user, new Date()) }, { headers: { "Cache-Control": "no-store" } });
}
