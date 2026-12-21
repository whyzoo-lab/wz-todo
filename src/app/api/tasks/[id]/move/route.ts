import { z } from "zod";
import { apiError, resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireTask } from "@/lib/route-guards";
import { moveTask } from "@/lib/tasks";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({
  stageId: z.string().min(1).max(100),
  targetTaskId: z.string().min(1).max(100).optional(),
  placement: z.enum(["before", "after"]).optional(),
});

export async function POST(request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("이동할 위치를 확인해 주세요.");
  const { access, task } = found;
  const result = await moveTask(access, task.id, parsed.data);
  // 같은 단계 안에서 순서만 바뀐 것은 알리지 않는다. 옮기기는 완료 상태를 바꾸지 않는다(moveTask).
  if (result.ok && result.value.stageChanged) {
    await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId: task.id, verbs: ["move"] }));
  }
  return resultResponse(result, (moved) => ({ ok: true, ...moved }));
}
