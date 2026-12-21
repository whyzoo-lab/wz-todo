import { NextResponse } from "next/server";
import { z } from "zod";
import { revokeUserStreams } from "@/lib/events";
import { apiError, rateLimitedShared } from "@/lib/http";
import { requireAdmin } from "@/lib/route-guards";
import { adminSetPassword, describeAdminChange, getUserById } from "@/lib/users";

type Context = { params: Promise<{ id: string }> };

const schema = z.object({ password: z.string().max(1000) });

/**
 * 관리자가 회원의 비밀번호를 정한다 `{ password }`(8자 이상·72바이트까지 — adminSetPassword, 현재 비밀번호는 묻지 않는다). 자기 비밀번호는 내 정보에서.
 * 그 회원의 모든 기기가 로그아웃된다. 비밀번호 값은 응답·로그에 남기지 않는다.
 */
export async function PUT(request: Request, context: Context) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  // 관리자 세션을 손에 넣은 사람이 비밀번호를 마구 바꾸지 못하게 관리자별로 묶는다.
  if (await rateLimitedShared(`admin-password:${admin.id}`, 20, 10 * 60_000)) {
    return apiError("비밀번호 변경이 너무 잦습니다. 잠시 후 다시 시도해 주세요.", 429);
  }
  const { id } = await context.params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("새 비밀번호를 확인해 주세요.");

  const result = await adminSetPassword(admin, id, parsed.data.password);
  if (!result.ok) return apiError(result.error, result.status);
  revokeUserStreams(id);
  const target = await getUserById(id);
  if (target) console.info(describeAdminChange(admin, target, { changed: [], previousEmail: target.email, password: true }));
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
