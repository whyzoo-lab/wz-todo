import { NextResponse } from "next/server";
import { setProjectFavorite } from "@/lib/favorites";
import { requireProject } from "@/lib/route-guards";

type Context = { params: Promise<{ id: string }> };

// 프로젝트 즐겨찾기(별표) — 보는 사람 자신의 것만. 들어갈 수 없는 프로젝트는 404(requireProject). 활동 기록·알림은 없다.

/** 별표 켜기(이미 켜져 있어도 성공). */
export async function PUT(_request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  await setProjectFavorite(access, true);
  return NextResponse.json({ ok: true, isFavorite: true });
}

/** 별표 끄기(이미 꺼져 있어도 성공). */
export async function DELETE(_request: Request, context: Context) {
  const access = await requireProject((await context.params).id);
  if (access instanceof Response) return access;
  await setProjectFavorite(access, false);
  return NextResponse.json({ ok: true, isFavorite: false });
}
