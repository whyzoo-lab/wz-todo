import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { NotificationsView } from "@/components/NotificationBell";
import { loginPath } from "@/lib/login-redirect";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = { title: "알림" };

/** 알림 목록. 목록·읽음·더 불러오기는 화면의 useNotifications 가 맡는다(위 종·아래 탭 배지와 같은 상태). */
export default async function NotificationsPage() {
  const user = await getSessionUser();
  if (!user) redirect(loginPath("/notifications"));
  return (
    <AppShell user={user}>
      <NotificationsView />
    </AppShell>
  );
}
