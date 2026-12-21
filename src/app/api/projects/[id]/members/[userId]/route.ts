import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { canManageProject } from "@/lib/permissions";
import { ProjectRuleError, removeMember } from "@/lib/projects";
import { requireProject } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string; userId: string }> };

export async function DELETE(_request: Request, context: Context) {
  const { id, userId } = await context.params;
  const access = await requireProject(id);
  if (access instanceof Response) return access;
  if (!canManageProject(access)) return apiError("멤버를 관리할 권한이 없습니다.", 403);
  try {
    await removeMember(access, userId);
  } catch (error) {
    if (error instanceof ProjectRuleError) return apiError(error.message, 409);
    throw error;
  }
  return NextResponse.json({ ok: true });
}
