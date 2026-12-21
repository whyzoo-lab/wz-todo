import { NextResponse } from "next/server";
import { z } from "zod";
import { isBoardBackground } from "@/lib/backgrounds";
import { apiError } from "@/lib/http";
import { canManageProject } from "@/lib/permissions";
import { getProjectPayload } from "@/lib/project-data";
import { deleteProject, updateProject } from "@/lib/projects";
import { requireProject } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

const patchSchema = z
  .object({
    title: z.string().trim().min(2, "프로젝트 이름은 2자 이상이어야 합니다.").max(120, "프로젝트 이름은 120자까지 쓸 수 있습니다.").optional(),
    description: z.string().trim().max(2000, "설명은 2000자까지 쓸 수 있습니다.").optional(),
    background: z.string().refine(isBoardBackground, "없는 배경입니다.").optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), "변경할 내용이 없습니다.");

const DENIED = "프로젝트를 관리할 권한이 없습니다.";

export const dynamic = "force-dynamic";

/** 프로젝트 보드 한 화면에 필요한 데이터. 접속 표시는 프로젝트 실시간 스트림(presence.ts)이 맡는다. */
export async function GET(_request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  return NextResponse.json(await getProjectPayload(access), { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  if (!canManageProject(access)) return apiError(DENIED, 403);
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "변경할 정보를 확인해 주세요.");
  await updateProject(access, parsed.data);
  return NextResponse.json({ ok: true });
}

export async function DELETE(_request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  if (!canManageProject(access)) return apiError(DENIED, 403);
  await deleteProject(access);
  return NextResponse.json({ ok: true });
}
