import { deleteMessage } from "@/lib/discussion";
import { resultResponse } from "@/lib/http";
import { requireMessage } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, context: Context) {
  const messageId = (await context.params).id;
  const access = await requireMessage(messageId);
  if (access instanceof Response) return access;
  return resultResponse(await deleteMessage(access, messageId));
}
