import { resultResponse } from "@/lib/http";
import { requireProject } from "@/lib/route-guards";
import { listDeletedTasks } from "@/lib/tasks";

type Context = { params: Promise<{ id: string }> };

/** 휴지통: 삭제 표시된 할 일(관리자만). */
export async function GET(_request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  return resultResponse(await listDeletedTasks(access), (tasks) => ({ tasks }));
}
