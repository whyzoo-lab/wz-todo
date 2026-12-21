"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AtSign, Bell, CheckCheck, Clock, ListTodo, MessageSquare, MessagesSquare, RefreshCw, UserCheck, UserPlus } from "lucide-react";
import { InstallHint } from "@/components/InstallHint";
import { PushToggle } from "@/components/PushToggle";
import { useToast } from "@/components/ToastProvider";
import { useMediaQuery } from "@/components/useMediaQuery";
import { useNotifications } from "@/components/useNotifications";
import { isInternalPath } from "@/lib/client-api";
import { formatSeoulDateTime } from "@/lib/dates";
import type { NotificationKind, NotificationView } from "@/lib/types";

const DESKTOP_QUERY = "(min-width: 768px)";
const DROPDOWN_COUNT = 10;

const LOAD_FAILED = "알림을 불러오지 못했습니다.";

const KIND_ICON: Record<NotificationKind, typeof Bell> = {
  task: ListTodo, assigned: UserCheck, comment: MessageSquare, mention: AtSign, message: MessagesSquare, invite: UserPlus, signup: UserPlus, due: Clock,
};

/** 알림을 누르면: 안 읽었으면 읽음으로(기다리지 않는다), 앱 안 경로면 그리로 옮겨 간다. */
function useOpenNotification(afterOpen?: () => void) {
  const router = useRouter();
  const toast = useToast();
  const { markRead } = useNotifications();
  return (item: NotificationView) => {
    if (!item.read) void markRead(item.id).catch(() => toast.show("알림을 읽음으로 바꾸지 못했습니다.", "error"));
    afterOpen?.();
    // 링크는 서버가 검사해 저장하지만, 옮겨 가기 전에 한 번 더 본다(다른 사이트 주소로 나가지 않게).
    if (isInternalPath(item.link)) router.push(item.link);
  };
}

function useMarkAllRead() {
  const toast = useToast();
  const { markAllRead } = useNotifications();
  return () => void markAllRead().catch(() => toast.show("알림을 읽음으로 바꾸지 못했습니다.", "error"));
}

/** 알림 목록(알림 화면·종 드롭다운 공통). 안 읽은 것은 굵게 + 점. */
function NotificationItems({ items, onOpen }: { items: NotificationView[]; onOpen(item: NotificationView): void }) {
  return (
    <ul className="notification-list">
      {items.map((item) => {
        const Icon = KIND_ICON[item.kind] ?? Bell;
        return (
          <li key={item.id} className={item.read ? "notification-item" : "notification-item unread"}>
            <button type="button" onClick={() => onOpen(item)}>
              <span className="notification-icon" aria-hidden="true"><Icon size={18} /></span>
              <span className="notification-copy">
                <b>{item.title}</b>
                <span>{item.body}</span>
                <time dateTime={item.updatedAt}>{formatSeoulDateTime(item.updatedAt)}</time>
              </span>
              {!item.read && <span className="notification-unread-dot"><span className="sr-only">안 읽음</span></span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** 데스크톱 종: 누르면 최근 알림 10개 드롭다운. 바깥을 누르거나 Escape 로 닫는다. */
function BellMenu({ label }: { label: string }) {
  const { items, unread, loaded, failed, retry } = useNotifications();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const openNotification = useOpenNotification(() => setOpen(false));
  const markAll = useMarkAllRead();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const recent = items.slice(0, DROPDOWN_COUNT);
  return (
    <div className="bell-menu" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="topbar-icon notification-bell"
        aria-label={label}
        title={label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls="bell-dropdown"
        onClick={() => setOpen((current) => !current)}
      >
        <Bell size={18} />
        {unread > 0 && <span className="unread-badge" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="bell-dropdown" id="bell-dropdown" role="region" aria-label="최근 알림">
          <div className="bell-dropdown-head">
            <b>알림</b>
            <button type="button" className="text-button" disabled={unread === 0} onClick={markAll}>
              <CheckCheck size={16} aria-hidden="true" /> 모두 읽음
            </button>
          </div>
          <div className="bell-dropdown-body">
            {!loaded && failed ? (
              <p className="bell-dropdown-empty" role="alert">
                {LOAD_FAILED} <button type="button" className="text-button" onClick={retry}><RefreshCw size={14} aria-hidden="true" /> 다시 시도</button>
              </p>
            ) : !loaded ? (
              <p className="bell-dropdown-empty">불러오는 중…</p>
            ) : recent.length === 0 ? (
              <p className="bell-dropdown-empty">아직 알림이 없어요.</p>
            ) : (
              <NotificationItems items={recent} onOpen={openNotification} />
            )}
          </div>
          <Link href="/notifications" className="bell-dropdown-all" onClick={() => setOpen(false)}>모든 알림 보기</Link>
        </div>
      )}
    </div>
  );
}

/** 위 막대의 종 + 안 읽은 수 배지. 폰: 알림 화면으로 가는 링크, 데스크톱: 최근 알림 드롭다운. */
export function NotificationBell() {
  const { unread } = useNotifications();
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const label = unread > 0 ? `알림 ${unread}개 안 읽음` : "알림";
  if (isDesktop) return <BellMenu label={label} />;
  return (
    <Link href="/notifications" className="topbar-icon notification-bell" aria-label={label} title={label}>
      <Bell size={18} />
      {unread > 0 && <span className="unread-badge" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
    </Link>
  );
}

/**
 * 알림 화면: 최근 것부터, 안 읽은 것은 굵게. 누르면 읽음 + 링크로 이동. "모두 읽음". 맨 아래에 닿으면(또는 "더 보기") 20개씩 더.
 * 맨 위에는 이 기기에서 알림이 꺼져 있을 때 "이 기기에서 알림 받기" 배너, 아이폰 사파리에서는 홈 화면 추가 안내를 둔다.
 */
export function NotificationsView() {
  const toast = useToast();
  const { items, unread, loaded, failed, retry, hasMore, loadMore } = useNotifications();
  const openNotification = useOpenNotification();
  const markAll = useMarkAllRead();
  const [loadingMore, setLoadingMore] = useState(false);
  const [autoLoad, setAutoLoad] = useState(true); // 더 불러오기에 실패하면 저절로 다시 부르지 않는다(단추로만)
  const moreRef = useRef<HTMLButtonElement>(null);

  async function more() {
    setLoadingMore(true);
    try {
      await loadMore();
      setAutoLoad(true);
    } catch {
      setAutoLoad(false);
      toast.show("알림을 더 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.", "error");
    } finally {
      setLoadingMore(false);
    }
  }
  const moreLatest = useRef(more);
  useEffect(() => { moreLatest.current = more; });

  // "더 보기" 단추가 화면에 들어오면 저절로 더 불러온다.
  useEffect(() => {
    const target = moreRef.current;
    if (!target || !autoLoad || loadingMore || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void moreLatest.current();
    }, { rootMargin: "200px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [autoLoad, hasMore, loadingMore, items.length]);

  return (
    <section className="page-section notifications-page">
      <div className="page-heading">
        <div>
          <h1>알림</h1>
          <p>{unread > 0 ? `안 읽은 알림 ${unread}개` : "내 프로젝트에서 생긴 소식이에요."}</p>
        </div>
        <button type="button" className="secondary-button" disabled={unread === 0} onClick={markAll}>
          <CheckCheck size={16} aria-hidden="true" /> 모두 읽음
        </button>
      </div>
      <InstallHint />
      <PushToggle banner />
      {!loaded && failed ? (
        <div className="error-banner" role="alert">
          <span>{LOAD_FAILED} 잠시 후 다시 시도해 주세요.</span>
          <button type="button" aria-label="다시 불러오기" onClick={retry}><RefreshCw size={16} /></button>
        </div>
      ) : !loaded ? (
        <div className="page-loading"><div className="spinner" /><p>알림을 불러오는 중…</p></div>
      ) : items.length === 0 ? (
        <div className="members-empty">아직 알림이 없어요.</div>
      ) : (
        <>
          <NotificationItems items={items} onOpen={openNotification} />
          {hasMore && (
            <button ref={moreRef} type="button" className="secondary-button notifications-more" disabled={loadingMore} onClick={() => void more()}>
              {loadingMore ? "불러오는 중…" : "더 보기"}
            </button>
          )}
        </>
      )}
    </section>
  );
}
