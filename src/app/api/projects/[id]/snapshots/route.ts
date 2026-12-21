import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, resultResponse } from "@/lib/http";
import { canManageProject } from "@/lib/permissions";
import { createSnapshot, listSnapshots, recordAction, restoreSnapshot } from "@/lib/project-data";
import { requireProject } from "@/lib/route-guards";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const DENIED = "스냅숏은 프로젝트 소유자와 관리자만 다룰 수 있습니다.";

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    label: z.string().trim().min(1, "스냅숏 이름을 입력해 주세요.").max(100, "스냅숏 이름은 100자까지 쓸 수 있습니다."),
  }),
  z.object({ action: z.literal("restore"), snapshotId: z.string().min(1, "되돌릴 스냅숏을 골라 주세요.").max(100) }),
]);

export async function GET(_request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  if (!canManageProject(access)) return apiError(DENIED, 403);
  return NextResponse.json({ snapshots: await listSnapshots(access.projectId) }, { headers: { "Cache-Control": "no-store" } });
}

/** `{ action: "save", label }` 로 지금 상태를 저장하고, `{ action: "restore", snapshotId }` 로 되돌린다. */
export async function POST(request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  if (!canManageProject(access)) return apiError(DENIED, 403);
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "요청 내용을 확인해 주세요.");

  if (parsed.data.action === "restore") return resultResponse(await restoreSnapshot(access, parsed.data.snapshotId));
  const id = await createSnapshot(access.projectId, parsed.data.label, "final");
  await recordAction(access.projectId, access.user, "스냅숏을 저장했습니다", "snapshot", id, { label: parsed.data.label });
  return NextResponse.json({ id }, { status: 201 });
}
