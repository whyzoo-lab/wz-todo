import { resultResponse } from "@/lib/http";
import { cancelInvitation } from "@/lib/invitations";
import { requireInvitation } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

/** 받지 않은 초대를 취소한다(그 프로젝트의 관리자만). 링크는 바로 무효가 된다. */
export async function DELETE(_request: Request, context: Context) {
  const { id } = await context.params;
  const access = await requireInvitation(id);
  if (access instanceof Response) return access;
  return resultResponse(await cancelInvitation(access, id));
}
