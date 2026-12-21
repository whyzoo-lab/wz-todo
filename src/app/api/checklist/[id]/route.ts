import { z } from "zod";
import { apiError, resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireChecklistItem } from "@/lib/route-guards";
import { deleteChecklistItem, updateChecklistItem } from "@/lib/tasks";

type Context = { params: Promise<{ id: string }> };

const patchSchema = z
  .object({
    text: z.string().trim().min(1, "항목 내용을 입력해 주세요.").max(200, "항목은 200자까지 쓸 수 있습니다.").optional(),
    done: z.boolean().optional(),
    position: z.number().int().min(0).max(10_000).optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), "변경할 내용이 없습니다.");

export async function PATCH(request: Request, context: Context) {
  const itemId = (await context.params).id;
  const access = await requireChecklistItem(itemId);
  if (access instanceof Response) return access;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "항목을 확인해 주세요.");
  const result = await updateChecklistItem(access, itemId, parsed.data);
  // 순서만 바꾼 것은 알리지 않는다(같은 단계 안에서 할 일 순서만 바꾼 것과 같다). 이력은 그대로 남는다.
  // 마지막 항목을 체크해 할 일이 완료되면(풀어서 다시 열리면) "수정하고 완료했어요"로 알린다.
  if (result.ok && result.value.contentChanged) {
    const { taskId, completion } = result.value;
    await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId, verbs: completion ? ["update", completion] : ["update"] }));
  }
  return resultResponse(result);
}

export async function DELETE(_request: Request, context: Context) {
  const itemId = (await context.params).id;
  const access = await requireChecklistItem(itemId);
  if (access instanceof Response) return access;
  const result = await deleteChecklistItem(access, itemId);
  if (result.ok) {
    const { taskId } = result.value;
    await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId, verbs: ["update"] }));
  }
  return resultResponse(result);
}
