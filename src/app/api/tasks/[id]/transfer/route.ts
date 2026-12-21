import { z } from "zod";
import { apiError, resultResponse } from "@/lib/http";
import { mergeResults, notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireTask } from "@/lib/route-guards";
import { transferTask } from "@/lib/tasks";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({ projectId: z.string().min(1).max(100), stageId: z.string().min(1).max(100) });

/** 다른 프로젝트의 단계로 옮긴다. 대상 프로젝트에도 접근할 수 있어야 한다. 원래 프로젝트에는 삭제, 대상에는 추가로 알린다. */
export async function POST(request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("옮길 프로젝트와 단계를 확인해 주세요.");
  const { access, task } = found;
  const result = await transferTask(access, task.id, parsed.data);
  if (result.ok) {
    // 대상 프로젝트 멤버가 아니라 담당에서 빠진 사람도 옮기던 순간에는 담당자였으므로 원래 프로젝트의 "삭제" 푸시를 받는다.
    const { removedAssignees } = result.value;
    await notifyAfterCommit(async () => mergeResults(
      await notifyTaskChange({
        actor: access.user, taskId: task.id, verbs: ["delete"], projectId: access.projectId, formerAssignees: removedAssignees,
      }),
      await notifyTaskChange({ actor: access.user, taskId: task.id, verbs: ["create"], projectId: parsed.data.projectId }),
    ));
  }
  return resultResponse(result);
}
