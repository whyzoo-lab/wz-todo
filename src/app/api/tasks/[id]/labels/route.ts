import { z } from "zod";
import { apiError, resultResponse } from "@/lib/http";
import { LABELS_PER_PROJECT_MAX, setTaskLabels } from "@/lib/labels";
import { notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireTask } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({ labelIds: z.array(z.string().min(1).max(100)).max(LABELS_PER_PROJECT_MAX) });

/** 할 일의 라벨을 이 목록으로 맞춘다. 바뀌었으면 할 일 "수정"으로 알린다(이력도 남는다). */
export async function PUT(request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("라벨을 확인해 주세요.");
  const { access, task } = found;
  const result = await setTaskLabels(access, task.id, parsed.data.labelIds);
  if (result.ok && result.value.changed) {
    await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId: task.id, verbs: ["update"] }));
  }
  return resultResponse(result);
}
