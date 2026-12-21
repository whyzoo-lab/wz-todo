import { NextResponse } from "next/server";
import { listActivity } from "@/lib/project-data";
import { requireProject } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

/** 활동 기록: 프로젝트에 들어올 수 있는 사람 모두. `?before=<id>` 면 그 줄보다 오래된 쪽. */
export async function GET(request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  const before = new URL(request.url).searchParams.get("before") ?? undefined;
  return NextResponse.json({ entries: await listActivity(access, { before }) }, { headers: { "Cache-Control": "no-store" } });
}
