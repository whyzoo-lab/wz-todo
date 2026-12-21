import { resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireTask } from "@/lib/route-guards";
import { restoreTask } from "@/lib/tasks";

type Context = { params: Promise<{ id: string }> };

/** 삭제 표시된 할 일을 되살린다(관리자만). 새 할 일처럼 보이지 않게 "수정"으로 알린다. */
export async function POST(_request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  const { access, task } = found;
  const result = await restoreTask(access, task.id);
  if (result.ok) await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId: task.id, verbs: ["update"] }));
  return resultResponse(result);
}
