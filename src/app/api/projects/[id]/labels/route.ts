import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, rateLimited, resultResponse } from "@/lib/http";
import { LABEL_COLORS } from "@/lib/label-colors";
import { createLabel, LABEL_NAME_MAX, listLabels } from "@/lib/labels";
import { requireProject } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({
  name: z.string().trim().max(LABEL_NAME_MAX, `라벨 이름은 ${LABEL_NAME_MAX}자까지 쓸 수 있습니다.`),
  color: z.enum(LABEL_COLORS, { error: "라벨 색을 확인해 주세요." }),
});

/** 이 프로젝트의 라벨 목록(순서대로). */
export async function GET(_request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  return NextResponse.json({ labels: await listLabels(access.projectId) });
}

/** 라벨 만들기(멤버 누구나). 알림은 보내지 않는다. */
export async function POST(request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  if (rateLimited(`label:${access.user.id}`, 30, 60_000)) return apiError("라벨을 너무 빠르게 만들고 있습니다.", 429);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "라벨 정보를 확인해 주세요.");
  return resultResponse(await createLabel(access, parsed.data), (id) => ({ id }), 201);
}
