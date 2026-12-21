"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, CircleUserRound, FolderKanban, ListTodo, LogOut, Users } from "lucide-react";
import { Brand } from "@/components/Brand";
import { HeaderSlotContext } from "@/components/HeaderSlot";
import { NotificationBell } from "@/components/NotificationBell";
import { resyncPushSubscription } from "@/components/PushToggle";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useLogout } from "@/components/useLogout";
import { useNotifications } from "@/components/useNotifications";
import { useScrollbarActivity } from "@/components/useScrollbarActivity";
import type { SessionUser } from "@/lib/types";

type NavItem = { href: string; label: string; icon: typeof ListTodo; match: (path: string) => boolean };

const NAV: NavItem[] = [
  { href: "/projects", label: "프로젝트", icon: FolderKanban, match: (path) => path === "/projects" || path.startsWith("/projects/") },
  { href: "/me", label: "내 할 일", icon: ListTodo, match: (path) => path === "/me" || path.startsWith("/me/") },
  { href: "/notifications", label: "알림", icon: Bell, match: (path) => path.startsWith("/notifications") },
  { href: "/settings", label: "내 정보", icon: CircleUserRound, match: (path) => path.startsWith("/settings") },
];

const ADMIN_ITEM: NavItem = { href: "/admin/users", label: "회원 관리", icon: Users, match: (path) => path.startsWith("/admin") };

/**
 * 로그인한 화면의 틀. 위: 로고·알림 종·테마·로그아웃. 폰(768px 미만)은 아래 탭 막대, 데스크톱은 위 가로 메뉴.
 * 회원 관리는 관리자만 — 폰에서는 내 정보 화면의 링크로 들어간다. 이 기기의 푸시 구독도 지금 회원 것으로 맞춘다.
 * 머리 가운데 빈자리는 화면이 채운다(HeaderSlot — 프로젝트 보드의 접속 표시).
 */
export function AppShell({ user, children }: { user: SessionUser; children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const { unread } = useNotifications();
  // 이 기기에 남은 푸시 구독을 지금 회원 것으로 다시 저장한다(회원마다 한 번, 조용히).
  useEffect(() => resyncPushSubscription(user.id), [user.id]);
  // 얇은 스크롤바: 마우스를 올리거나 스크롤 중인 상자에서 조금 진하게(globals.css).
  useScrollbarActivity();
  const desktopItems = user.role === "admin" ? [...NAV, ADMIN_ITEM] : NAV;
  // 회원 관리 화면에 있으면 폰 탭에서는 내 정보가 켜진 것으로 보인다.
  const tabActive = (item: NavItem) => item.match(pathname) || (item.href === "/settings" && ADMIN_ITEM.match(pathname));
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);

  return (
    <HeaderSlotContext.Provider value={headerSlot}>
      <div className="app-shell">
        <header className="app-header">
          <Brand />
          <nav className="app-nav" aria-label="주 메뉴">
            {desktopItems.map((item) => (
              <Link key={item.href} href={item.href} className="app-nav-link" aria-current={item.match(pathname) ? "page" : undefined}>
                {item.label}
                {item.href === "/notifications" && unread > 0 && <span className="unread-dot" aria-label={`안 읽은 알림 ${unread}개`} />}
              </Link>
            ))}
          </nav>
          <div ref={setHeaderSlot} className="app-header-center" />
          <div className="app-header-actions">
            <NotificationBell />
            <ThemeToggle />
            <HeaderLogoutButton />
          </div>
        </header>

        <main className="app-main">{children}</main>

        <nav className="app-tabbar" aria-label="아래 탭">
          {NAV.map((item) => {
            const Icon = item.icon;
            const showBadge = item.href === "/notifications" && unread > 0;
            return (
              <Link key={item.href} href={item.href} className="app-tab" aria-current={tabActive(item) ? "page" : undefined}>
                <span className="app-tab-icon">
                  <Icon size={22} aria-hidden="true" />
                  {showBadge && <span className="unread-badge" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
                </span>
                <span className="app-tab-label">{item.label}</span>
                {showBadge && <span className="sr-only">안 읽은 알림 {unread}개</span>}
              </Link>
            );
          })}
        </nav>
      </div>
    </HeaderSlotContext.Provider>
  );
}

/** 머리 오른쪽 끝의 로그아웃 아이콘 단추(데스크톱·폰 모두). 확인 없이 바로 로그아웃한다. */
function HeaderLogoutButton() {
  const { busy, logout } = useLogout();
  return (
    <button type="button" className="topbar-icon" onClick={() => void logout()} disabled={busy} aria-label="로그아웃" title="로그아웃">
      <LogOut size={18} aria-hidden="true" />
    </button>
  );
}
