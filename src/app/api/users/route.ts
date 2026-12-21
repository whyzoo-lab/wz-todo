import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { USER_SEARCH_LIMIT, userSearchQuery } from "@/lib/invite-view";
import { requireUser } from "@/lib/route-guards";
import { listUsers, searchActiveUsers } from "@/lib/users";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * `?q=` 가 있으면 로그인한 회원 누구나 멤버 초대용 검색(사이트 관리자가 아니면 2자 이상, 10명까지 — 짧으면 빈 목록), 없으면 관리자만 전체 목록.
 */
export async function GET(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const q = new URL(request.url).searchParams.get("q");
  if (q !== null) {
    const query = userSearchQuery(q, user.role === "admin");
    return NextResponse.json(query === null ? [] : await searchActiveUsers(query, USER_SEARCH_LIMIT), { headers: NO_STORE });
  }
  if (user.role !== "admin") return apiError("관리자만 접근할 수 있습니다.", 403);
  return NextResponse.json(await listUsers(), { headers: NO_STORE });
}
