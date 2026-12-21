import { deleteComment } from "@/lib/discussion";
import { resultResponse } from "@/lib/http";
import { requireComment } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, context: Context) {
  const commentId = (await context.params).id;
  const access = await requireComment(commentId);
  if (access instanceof Response) return access;
  return resultResponse(await deleteComment(access, commentId));
}
