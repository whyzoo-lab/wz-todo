import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/http";
import { requireProject, requireUser } from "@/lib/route-guards";
import { changeStage, deleteStage, getStageProjectId, STAGE_COLOR_PATTERN } from "@/lib/stages";

type Context = { params: Promise<{ id: string }> };

const patchSchema = z
  .object({
    name: z.string().trim().min(1, "단계 이름을 입력해 주세요.").max(40, "단계 이름은 40자까지 쓸 수 있습니다.").optional(),
    color: z.string().regex(STAGE_COLOR_PATTERN, "색은 #rrggbb 형식이어야 합니다.").optional(),
    move: z.object({ gridCol: z.number().int().min(0).max(50), index: z.number().int().min(0).max(1000) }).optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), "변경할 내용이 없습니다.");

const NOT_FOUND = "단계를 찾을 수 없습니다.";

/** 단계 id 로 프로젝트를 찾아 접근 권한을 확인한다. 없는 단계와 접근할 수 없는 프로젝트는 같은 404 다. */
async function requireStageAccess(stageId: string) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const projectId = await getStageProjectId(stageId);
  if (!projectId) return apiError(NOT_FOUND, 404);
  const access = await requireProject(projectId);
  return access instanceof Response ? apiError(NOT_FOUND, 404) : access;
}

export async function PATCH(request: Request, context: Context) {
  const stageId = (await context.params).id;
  const access = await requireStageAccess(stageId);
  if (access instanceof Response) return access;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "변경할 정보를 확인해 주세요.");
  const { move, ...patch } = parsed.data;
  // 고치기와 옮기기를 함께 요청해도 한 번에 처리한다 — 하나만 반영된 채 남지 않는다.
  if (!(await changeStage(access, stageId, patch, move))) return apiError(NOT_FOUND, 404);
  return NextResponse.json({ ok: true });
}

export async function DELETE(_request: Request, context: Context) {
  const stageId = (await context.params).id;
  const access = await requireStageAccess(stageId);
  if (access instanceof Response) return access;
  const result = await deleteStage(access, stageId);
  if (!result.ok) return apiError(result.error, result.error === NOT_FOUND ? 404 : 409);
  return NextResponse.json({ ok: true });
}
