import { z } from "zod";
import { CLIENT_ERROR_LIMITS, redactClientErrorReport } from "@/lib/client-errors";
import { apiError, rateLimited } from "@/lib/http";
import { requireUser } from "@/lib/route-guards";

const schema = z.object({
  message: z.string().max(CLIENT_ERROR_LIMITS.message),
  stack: z.string().max(CLIENT_ERROR_LIMITS.stack),
  componentStack: z.string().max(CLIENT_ERROR_LIMITS.componentStack),
  path: z.string().max(CLIENT_ERROR_LIMITS.path),
});

/**
 * 화면 렌더 오류 보고(ErrorBoundary·error.tsx). 운영에서는 브라우저 오류가 서버에 남지 않으므로, 원인을 찾을 수 있게
 * `[client-error]` 한 줄(JSON)로 서버 로그에 남긴다. 로그인한 회원만, 한 사람 분당 10번.
 */
export async function POST(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  if (rateLimited(`client-error:${user.id}`, 10, 60_000)) return apiError("오류 보고가 너무 많습니다.", 429);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError("오류 보고 형식이 맞지 않습니다.");
  console.error("[client-error]", JSON.stringify({
    userId: user.id,
    ...redactClientErrorReport(parsed.data), // 초대 토큰은 로그에 남기지 않는다
    userAgent: (request.headers.get("user-agent") ?? "").slice(0, 300),
  }));
  return new Response(null, { status: 204 });
}
