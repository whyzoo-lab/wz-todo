import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight, Users } from "lucide-react";
import { AccountSettings, LogoutButton } from "@/components/AccountSettings";
import { AppShell } from "@/components/AppShell";
import { DueReminderToggle } from "@/components/DueReminderToggle";
import { InstallHint } from "@/components/InstallHint";
import { PushToggle } from "@/components/PushToggle";
import { loginPath } from "@/lib/login-redirect";
import { getSessionUser } from "@/lib/session";
import { getDueReminders } from "@/lib/users";

export const metadata: Metadata = { title: "내 정보" };

export default async function SettingsPage() {
  const user = await getSessionUser();
  if (!user) redirect(loginPath("/settings"));
  const dueReminders = await getDueReminders(user.id);
  return (
    <AppShell user={user}>
      <section className="page-section settings-page">
        <div className="page-heading">
          <div>
            <h1>내 정보</h1>
            <p>이름·비밀번호와 이 기기의 알림을 정해요.</p>
          </div>
        </div>

        <InstallHint />

        <div className="settings-card">
          <h2>알림</h2>
          <PushToggle />
          <DueReminderToggle initial={dueReminders} />
        </div>

        <AccountSettings user={user} />

        {user.role === "admin" && (
          <Link href="/admin/users" className="settings-card settings-link">
            <span className="settings-row-icon" aria-hidden="true"><Users size={20} /></span>
            <span className="settings-row-copy"><b>회원 관리</b><small>가입 승인 · 비활성 · 관리자 지정</small></span>
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
        )}

        <LogoutButton />
      </section>
    </AppShell>
  );
}
