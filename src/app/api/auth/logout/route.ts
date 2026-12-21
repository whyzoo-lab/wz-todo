import { NextResponse } from "next/server";
import { rejectCrossSite } from "@/lib/route-guards";
import { clearSession } from "@/lib/session";

export async function POST(request: Request) {
  // 다른 사이트의 폼이 사용자를 몰래 로그아웃시키지 못하게.
  const crossSite = await rejectCrossSite(request);
  if (crossSite) return crossSite;
  await clearSession();
  return NextResponse.json({ ok: true });
}
