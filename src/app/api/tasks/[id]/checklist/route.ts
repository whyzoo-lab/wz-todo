import { z } from "zod";
import { apiError, resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyTaskChange } from "@/lib/notify";
import { requireTask } from "@/lib/route-guards";
import { addChecklistItem } from "@/lib/tasks";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({ text: z.string().trim().min(1, "항목 내용을 입력해 주세요.").max(200, "항목은 200자까지 쓸 수 있습니다.") });

export async function POST(request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "항목을 확인해 주세요.");
  const { access, task } = found;
  const result = await addChecklistItem(access, task.id, parsed.data.text);
  if (result.ok) await notifyAfterCommit(() => notifyTaskChange({ actor: access.user, taskId: task.id, verbs: ["update"] }));
  return resultResponse(result, (id) => ({ id }), 201);
}
