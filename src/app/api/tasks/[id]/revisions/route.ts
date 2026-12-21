import { z } from "zod";
import { apiError, resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireTask } from "@/lib/route-guards";
import { listTaskRevisions, restoreTaskRevision } from "@/lib/task-revisions";

type Context = { params: Promise<{ id: string }> };

const restoreSchema = z.object({ revisionId: z.string().min(1, "되돌릴 이력을 골라 주세요.").max(100) });

/** 수정 이력 목록(작성자·관리자만). */
export async function GET(_request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  return resultResponse(await listTaskRevisions(found.access, found.task.id), (revisions) => ({ revisions }));
}

/** 이 이력의 내용으로 되돌린다(작성자·관리자만). 되돌리기 전 상태도 이력에 남는다. */
export async function POST(request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  const parsed = restoreSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "되돌릴 이력을 골라 주세요.");
  const { access, task } = found;
  const result = await restoreTaskRevision(access, task.id, parsed.data.revisionId);
  if (result.ok) {
    const { newlyAssigned } = result.value;
    await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId: task.id, verbs: ["update"], newlyAssigned }));
  }
  return resultResponse(result);
}
