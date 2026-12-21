import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, clientIp, rateLimitedShared } from "@/lib/http";
import { rejectCrossSite } from "@/lib/route-guards";
import { createUser, emailSchema, nameSchema, newPasswordSchema } from "@/lib/users";

// 규칙(길이·형식)과 문구는 users.ts 한 곳에 있다 — 초대 가입·내 정보·관리자 변경과 같다.
const schema = z.object({ email: emailSchema, name: nameSchema, password: newPasswordSchema }, { error: "가입 정보를 확인해 주세요." });

export async function POST(request: Request) {
  const crossSite = await rejectCrossSite(request);
  if (crossSite) return crossSite;
  const ip = clientIp(request);
  if (await rateLimitedShared(`signup:${ip}`, 6, 30 * 60_000)) return apiError("가입 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.", 429);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "가입 정보를 확인해 주세요.");
  // 가입은 승인 대기(pending)로 만들어진다. 관리자가 승인해야 로그인할 수 있다.
  const result = await createUser({ ...parsed.data, status: "pending" });
  if (!result.ok) return apiError(result.error, result.status);
  return NextResponse.json({ ok: true, pending: true }, { status: 201 });
}
