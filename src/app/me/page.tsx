import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { MyTasks } from "@/components/MyTasks";
import { loginPath } from "@/lib/login-redirect";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = { title: "내 할 일" };

/** 내 할 일: 내가 챙길 일과 오늘 묶음. 데이터는 MyTasks 가 불러온다(마감 알림의 링크가 여기로 온다). */
export default async function MyTasksPage() {
  const user = await getSessionUser();
  if (!user) redirect(loginPath("/me"));
  return (
    <AppShell user={user}>
      <MyTasks />
    </AppShell>
  );
}
