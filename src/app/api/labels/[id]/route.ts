import { z } from "zod";
import { apiError, resultResponse } from "@/lib/http";
import { LABEL_COLORS } from "@/lib/label-colors";
import { deleteLabel, LABEL_NAME_MAX, updateLabel } from "@/lib/labels";
import { requireLabel } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

const patchSchema = z
  .object({
    name: z.string().trim().max(LABEL_NAME_MAX, `라벨 이름은 ${LABEL_NAME_MAX}자까지 쓸 수 있습니다.`).optional(),
    color: z.enum(LABEL_COLORS, { error: "라벨 색을 확인해 주세요." }).optional(),
  })
  .refine((value) => value.name !== undefined || value.color !== undefined, "변경할 내용이 없습니다.");

/** 라벨 이름·색 고치기(멤버 누구나). 정의만 바뀌므로 알림은 보내지 않는다(화면은 다시 불러온다). */
export async function PATCH(request: Request, context: Context) {
  const labelId = (await context.params).id;
  const access = await requireLabel(labelId);
  if (access instanceof Response) return access;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "라벨 정보를 확인해 주세요.");
  return resultResponse(await updateLabel(access, labelId, parsed.data));
}

/** 라벨 지우기(멤버 누구나). 붙어 있던 할 일에서도 떨어진다. 알림은 보내지 않는다. */
export async function DELETE(_request: Request, context: Context) {
  const labelId = (await context.params).id;
  const access = await requireLabel(labelId);
  if (access instanceof Response) return access;
  return resultResponse(await deleteLabel(access, labelId));
}
