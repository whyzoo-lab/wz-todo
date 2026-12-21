import { NextResponse } from "next/server";
import { z } from "zod";
import { revokeUserStreams } from "@/lib/events";
import { apiError, rateLimitedShared } from "@/lib/http";
import { requireUser } from "@/lib/route-guards";
import { setUserSession } from "@/lib/session";
import {
  changePassword, getUserById, nameSchema, newPasswordSchema, PASSWORD_INPUT_MAX, setDueReminders, toSessionUser, updateUserName,
} from "@/lib/users";

export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  return NextResponse.json(user, { headers: { "Cache-Control": "no-store" } });
}

// 이름·새 비밀번호 규칙과 문구는 users.ts 한 곳에 있다(가입·초대 가입·관리자 변경과 같다).
const patchSchema = z.object({
  name: nameSchema.optional(),
  currentPassword: z.string({ error: "현재 비밀번호를 확인해 주세요." })
    .max(PASSWORD_INPUT_MAX, "현재 비밀번호를 확인해 주세요.").optional(),
  newPassword: newPasswordSchema.optional(),
  dueReminders: z.boolean({ error: "마감 알림 설정을 확인해 주세요." }).optional(),
}, { error: "바꿀 정보를 확인해 주세요." });

/** 내 정보 고치기: `{ name?, currentPassword?, newPassword?, dueReminders? }`. 새 비밀번호는 현재 비밀번호가 맞아야 바뀐다. */
export async function PATCH(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "바꿀 정보를 확인해 주세요.");
  const { name, currentPassword, newPassword, dueReminders } = parsed.data;
  if (name === undefined && newPassword === undefined && dueReminders === undefined) return apiError("바꿀 정보를 확인해 주세요.");

  // 비밀번호를 먼저 확인한다 — 틀리면 이름도 바꾸지 않는다.
  if (newPassword !== undefined) {
    if (!currentPassword) return apiError("현재 비밀번호를 입력해 주세요.");
    // 세션을 손에 넣은 사람이 현재 비밀번호를 대입해 보지 못하게 회원별로 묶는다.
    if (await rateLimitedShared(`password-change:${user.id}`, 10, 10 * 60_000)) {
      return apiError("비밀번호 확인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.", 429);
    }
    const changed = await changePassword(user.id, currentPassword, newPassword);
    if (!changed.ok) return apiError(changed.error, 400, "WRONG_PASSWORD");
    // 세션 버전이 올라 다른 기기는 로그아웃된다. 지금 기기는 새 버전으로 다시 발급해 로그인을 이어 간다.
    await setUserSession({ id: user.id, sessionVersion: changed.sessionVersion });
    // 다른 기기에 열려 있던 실시간 스트림도 닫는다(지금 기기는 새 쿠키로 다시 연결한다).
    revokeUserStreams(user.id);
  }
  if (name !== undefined) await updateUserName(user.id, name);
  if (dueReminders !== undefined) await setDueReminders(user.id, dueReminders);

  const row = await getUserById(user.id);
  return NextResponse.json(row ? toSessionUser(row) : user, { headers: { "Cache-Control": "no-store" } });
}
