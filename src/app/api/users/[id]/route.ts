import { NextResponse } from "next/server";
import { z } from "zod";
import { revokeUserStreams } from "@/lib/events";
import { apiError } from "@/lib/http";
import { requireAdmin } from "@/lib/route-guards";
import { setUserSession } from "@/lib/session";
import { adminUpdateUser, describeAdminChange, getUserDetail } from "@/lib/users";

type Context = { params: Promise<{ id: string }> };

const NO_STORE = { "Cache-Control": "no-store" };

/** 회원 상세(관리자만): 이름·이메일·역할·상태·가입일과 참여 중인 프로젝트. */
export async function GET(_request: Request, context: Context) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const { id } = await context.params;
  const detail = await getUserDetail(id);
  if (!detail) return apiError("회원을 찾을 수 없습니다.", 404);
  return NextResponse.json(detail, { headers: NO_STORE });
}

// 길이·형식의 자세한 규칙(이름 1~NAME_MAX 자, 이메일 형식·중복)은 adminUpdateUser 가 지금 값과 비교해 판단한다 — 여기서는 크기만 막는다.
const patchSchema = z
  .object({
    name: z.string().max(200).optional(),
    email: z.string().max(320).optional(),
    role: z.enum(["admin", "member"]).optional(),
    status: z.enum(["pending", "active", "disabled"]).optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined));

/**
 * 관리자의 회원 정보 변경 `{ name?, email?, role?, status? }`. 자기 역할·상태는 바꿀 수 없다(409), 이메일 중복·마지막 활성 관리자도 409.
 * 이메일이 바뀌거나 승인 이외로 바뀌면 그 회원의 모든 세션이 끝나고(세션 버전) 푸시 구독이 지워진다 — 커밋 뒤 열린 실시간 스트림도 닫는다.
 */
export async function PATCH(request: Request, context: Context) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  const { id } = await context.params;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("변경할 정보를 확인해 주세요.");

  const result = await adminUpdateUser(admin, id, parsed.data);
  if (!result.ok) return apiError(result.error, result.status);
  const { changed, previousEmail, revokeStreams, sessionVersion } = result.value;
  const detail = await getUserDetail(id);
  // 관리자가 자기 이메일을 바꾼 경우: 다른 기기는 끝나고 지금 기기는 올린 바로 그 버전으로 로그인을 이어 간다.
  if (id === admin.id && sessionVersion !== null) await setUserSession({ id, sessionVersion });
  // 이메일 변경·승인 이외·관리자에서 내려감: 열린 실시간 스트림을 닫는다(다시 연결하면 지금 권한으로 다시 확인한다).
  if (revokeStreams) revokeUserStreams(id);
  const line = describeAdminChange(admin, { id, email: detail?.email ?? previousEmail }, result.value);
  if (line) console.info(line);
  return NextResponse.json({ ok: true, changed, user: detail }, { headers: NO_STORE });
}
