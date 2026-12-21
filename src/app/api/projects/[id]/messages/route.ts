import { z } from "zod";
import { postMessage } from "@/lib/discussion";
import { apiError, rateLimited, resultResponse } from "@/lib/http";
import { notifyAfterCommit, notifyMessage } from "@/lib/notify";
import { requireProject } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({
  content: z.string().trim().min(1, "메시지를 입력해 주세요.").max(1000, "메시지는 1,000자까지 쓸 수 있습니다."),
});

export async function POST(request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  if (rateLimited(`message:${access.user.id}`, 20, 60_000)) return apiError("메시지를 너무 빠르게 보내고 있습니다.", 429);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "메시지를 확인해 주세요.");
  const at = new Date();
  const result = await postMessage(access, parsed.data.content, at);
  if (result.ok) {
    await notifyAfterCommit(() => notifyMessage({ projectId: access.projectId, actor: access.user, excerpt: parsed.data.content, at }));
  }
  return resultResponse(result, (id) => ({ id }), 201);
}
