import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/http";
import { requireProject } from "@/lib/route-guards";
import { createStage, STAGE_COLOR_PATTERN } from "@/lib/stages";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({
  name: z.string().trim().min(1, "단계 이름을 입력해 주세요.").max(40, "단계 이름은 40자까지 쓸 수 있습니다."),
  color: z.string().regex(STAGE_COLOR_PATTERN, "색은 #rrggbb 형식이어야 합니다.").optional(),
  gridCol: z.number().int().min(0).max(50).optional(),
});

export async function POST(request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "단계 정보를 확인해 주세요.");
  const id = await createStage(access, parsed.data);
  return NextResponse.json({ id }, { status: 201 });
}
