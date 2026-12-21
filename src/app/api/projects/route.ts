import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/http";
import { createProject, listProjects } from "@/lib/projects";
import { requireUser } from "@/lib/route-guards";

const createSchema = z.object({
  title: z.string().trim().min(2, "프로젝트 이름은 2자 이상이어야 합니다.").max(120, "프로젝트 이름은 120자까지 쓸 수 있습니다."),
  description: z.string().trim().max(2000, "설명은 2000자까지 쓸 수 있습니다.").optional(),
});

/** `?scope=all` 은 관리자만 의미가 있다 — 일반 회원이 보내도 내 프로젝트만 나온다. */
export async function GET(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const scope = new URL(request.url).searchParams.get("scope") === "all" ? "all" : "mine";
  return NextResponse.json(await listProjects(user, scope), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "프로젝트 정보를 확인해 주세요.");
  const id = await createProject(user, parsed.data);
  return NextResponse.json({ id }, { status: 201 });
}
