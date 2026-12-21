import { z } from "zod";
import { addComment } from "@/lib/discussion";
import { apiError, rateLimited, resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyComment } from "@/lib/notify";
import { requireTask } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({
  content: z.string().trim().min(1, "댓글을 입력해 주세요.").max(2000, "댓글은 2,000자까지 쓸 수 있습니다."),
});

export async function POST(request: Request, context: Context) {
  const found = await requireTask((await context.params).id);
  if (found instanceof Response) return found;
  if (rateLimited(`comment:${found.access.user.id}`, 30, 60_000)) return apiError("댓글을 너무 빠르게 남기고 있습니다.", 429);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "댓글을 확인해 주세요.");
  const { access, task } = found;
  const result = await addComment(access, task.id, parsed.data.content);
  if (result.ok) {
    await notifyAfterCommit(() => notifyComment({
      projectId: access.projectId, actor: access.user, taskId: task.id, taskTitle: task.title, excerpt: parsed.data.content,
    }));
  }
  return resultResponse(result, (id) => ({ id }), 201);
}
