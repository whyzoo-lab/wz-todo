import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/http";
import { notifyAfterCommit, notifyInvite } from "@/lib/notify";
import { canManageProject } from "@/lib/permissions";
import { addMember } from "@/lib/projects";
import { requireProject } from "@/lib/route-guards";
import { getUserById } from "@/lib/users";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({ userId: z.string().min(1).max(100) });

export async function POST(request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  if (!canManageProject(access)) return apiError("멤버를 관리할 권한이 없습니다.", 403);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("추가할 회원을 확인해 주세요.");
  const target = await getUserById(parsed.data.userId);
  if (!target) return apiError("회원을 찾을 수 없습니다.", 404);
  // addMember 도 승인되지 않은 회원은 무시하지만, 그 사실을 호출한 사람에게 알려 준다.
  if (target.status !== "active") return apiError("승인된 회원만 멤버로 추가할 수 있습니다.", 409);
  if (await addMember(access, target.id)) {
    await notifyAfterCommit(() => notifyInvite({ projectId: access.projectId, actor: access.user, inviteeId: target.id }));
  }
  return NextResponse.json({ ok: true });
}
