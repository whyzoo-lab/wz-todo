import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { BoardErrorBoundary } from "@/components/BoardErrorBoundary";
import { ProjectBoard } from "@/components/ProjectBoard";
import { loginPath } from "@/lib/login-redirect";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = { title: "프로젝트 보드" };

/** 프로젝트 보드. 데이터는 ProjectBoard 가 불러온다(권한이 없으면 그 안에서 안내). `?task=<id>` 면 그 할 일을 연다. */
export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { id } = await params;
  const { task } = await searchParams;
  const user = await getSessionUser();
  if (!user) {
    // 초대 안내 메일·알림의 링크로 들어온 사람이 로그인한 뒤 이 화면으로 돌아오게.
    const back = `/projects/${encodeURIComponent(id)}${typeof task === "string" && task ? `?task=${encodeURIComponent(task)}` : ""}`;
    redirect(loginPath(back));
  }
  return (
    <AppShell user={user}>
      <BoardErrorBoundary key={id}>
        <ProjectBoard projectId={id} initialTaskId={typeof task === "string" && task ? task : undefined} />
      </BoardErrorBoundary>
    </AppShell>
  );
}
