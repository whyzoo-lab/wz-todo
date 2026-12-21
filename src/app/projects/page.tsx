import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { ProjectList } from "@/components/ProjectList";
import { loginPath } from "@/lib/login-redirect";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = { title: "프로젝트" };

export default async function ProjectsPage() {
  const user = await getSessionUser();
  if (!user) redirect(loginPath("/projects"));
  return (
    <AppShell user={user}>
      <ProjectList user={user} />
    </AppShell>
  );
}
