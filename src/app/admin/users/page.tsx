import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { UserAdmin } from "@/components/UserAdmin";
import { loginPath } from "@/lib/login-redirect";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = { title: "회원 관리" };

/** 관리자만. 일반 회원에게는 없는 화면처럼 404 를 보인다. */
export default async function AdminUsersPage() {
  const user = await getSessionUser();
  if (!user) redirect(loginPath("/admin/users"));
  if (user.role !== "admin") notFound();
  return (
    <AppShell user={user}>
      <UserAdmin currentUserId={user.id} />
    </AppShell>
  );
}
