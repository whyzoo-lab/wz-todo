"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useToast } from "@/components/ToastProvider";
import { apiFetch } from "@/lib/client-api";
import { redirectToLogin } from "@/lib/login-redirect";
import type { NotificationView } from "@/lib/types";

// 내 알림 상태. 화면 여러 곳(위 종, 아래 탭 배지, 알림 화면)이 이 훅을 같이 써도
// 실시간 연결(/api/me/events)은 하나만 연다 — 상태는 모듈 하나에 두고 구독자 수로 연결을 열고 닫는다.

/** loaded: 첫 목록을 받았다 / failed: 첫 목록을 받지 못했다(다시 시도 단추) / hasMore: 서버에 더 오래된 알림이 남아 있을 수 있다. */
type State = { items: NotificationView[]; unread: number; loaded: boolean; failed: boolean; hasMore: boolean };
type Announcer = (notification: NotificationView) => void;
type NotificationListener = (notification: NotificationView) => void;

/** /api/notifications 가 한 번에 주는 개수. */
const PAGE_SIZE = 20;

const RECONNECT_MS = 3_000;
const MAX_RECONNECT_MS = 60_000;
/** 서버가 회원별 스트림 상한 때문에 이 스트림을 밀어냈으면 이만큼 쉬었다 붙는다 — 곧바로 붙으면 다른 탭을 밀어내며 돌고 돈다. */
const EVICTED_RECONNECT_MS = 60_000;
const POLL_MS = 60_000;
// 화면을 옮기면 틀(AppShell)이 내려갔다 다시 올라온다. 그 사이에 연결을 끊었다 다시 잇지 않게 조금 기다렸다 닫는다.
const STOP_GRACE_MS = 3_000;

const EMPTY: State = { items: [], unread: 0, loaded: false, failed: false, hasMore: false };
let state: State = EMPTY;
const listeners = new Set<() => void>();
const announcers = new Set<Announcer>();
const eventListeners = new Set<NotificationListener>();
let loadingMore: Promise<void> | null = null;
// stop 할 때마다 늘린다 — 그 전에 보낸 요청의 응답(앞사람 알림)이 다음 회원의 목록에 섞이지 않게.
let generation = 0;
let subscribers = 0;
let running = false;
let stopTimer: number | undefined;
let source: EventSource | null = null;
let reconnectTimer: number | undefined;
let pollTimer: number | undefined;
let failedAttempts = 0;

function setState(next: State) {
  state = next;
  for (const listener of listeners) listener();
}

type Page = { items: NotificationView[]; unread: number };

/** 목록 순서(최근에 갱신된 것 먼저, 같으면 id 내림차순)에서 a 가 b 보다 뒤(더 오래된 것)인지 — 서버 정렬과 같다. */
const isOlder = (a: NotificationView, b: NotificationView) =>
  a.updatedAt < b.updatedAt || (a.updatedAt === b.updatedAt && a.id < b.id);

/** started: 요청을 보낼 때의 generation. */
async function fetchPage(started: number, before?: string): Promise<Page | null> {
  const query = before ? `?before=${encodeURIComponent(before)}` : "";
  const response = await apiFetch(`/api/notifications${query}`, { cache: "no-store" });
  // 세션이 끝났으면(다른 기기에서 비밀번호를 바꿈·비활성화) 옛 화면에 머물지 않고 로그인 화면으로. 그새 로그아웃·정지됐으면
  // (로그아웃 뒤에 도착한 앞 요청의 401) 옮기지 않는다 — 로그아웃 화면 전환과 겹쳐 앞사람이 보던 화면이 next 로 남지 않게.
  if (response.status === 401 && running && started === generation) redirectToLogin();
  return response.ok ? ((await response.json()) as Page) : null;
}

/**
 * 첫 쪽을 다시 받는다. "더 보기"로 받아 둔 더 오래된 알림은 그대로 둔다 — 새 첫 쪽의 마지막보다 오래된 것만 뒤에 잇는다
 * (그 사이 갱신돼 위로 올라온 알림은 새 첫 쪽에 들어 있다).
 */
async function refresh() {
  const started = generation;
  // 첫 목록을 받지 못했으면 "불러오는 중"에 머물지 않고 오류와 다시 시도 단추를 보인다(이미 받은 목록은 그대로 둔다).
  const fail = () => {
    if (running && started === generation && !state.loaded && !state.failed) setState({ ...state, failed: true });
  };
  try {
    const page = await fetchPage(started);
    if (!page) {
      fail();
      return;
    }
    if (!running || started !== generation) return; // 그새 로그아웃·정지됐으면 앞사람 알림을 다시 채우지 않는다
    const last = page.items.at(-1);
    const fresh = new Set(page.items.map((item) => item.id));
    const older = last ? state.items.filter((item) => !fresh.has(item.id) && isOlder(item, last)) : [];
    setState({
      items: [...page.items, ...older],
      unread: page.unread,
      loaded: true,
      failed: false,
      hasMore: older.length > 0 ? state.hasMore : page.items.length === PAGE_SIZE,
    });
  } catch {
    // 네트워크가 잠깐 끊긴 것 — 다음 폴링·재연결 때 다시 불러온다.
    fail();
  }
}

/** 첫 목록을 받지 못했을 때의 "다시 시도". */
function retry() {
  if (state.failed) setState({ ...state, failed: false });
  void refresh();
}

/** 지금 목록의 마지막 알림보다 오래된 것을 한 쪽 더 받아 뒤에 잇는다. 이미 받는 중이면 그것을 기다린다. */
function loadMore(): Promise<void> {
  loadingMore ??= (async () => {
    try {
      const last = state.items.at(-1);
      if (!last || !state.hasMore) return;
      const started = generation;
      const page = await fetchPage(started, last.id);
      if (!page) throw new Error("알림을 더 불러오지 못했습니다.");
      if (!running || started !== generation) return;
      const known = new Set(state.items.map((item) => item.id));
      setState({
        ...state,
        items: [...state.items, ...page.items.filter((item) => !known.has(item.id))],
        unread: page.unread,
        hasMore: page.items.length === PAGE_SIZE,
      });
    } finally {
      loadingMore = null;
    }
  })();
  return loadingMore;
}

/** 실시간으로 받은 알림을 목록 맨 위에 넣는다. 묶여서 갱신된 알림은 원래 안 읽은 것이라 개수는 그대로다. */
function receive(notification: NotificationView) {
  const known = state.items.some((item) => item.id === notification.id);
  const items = [notification, ...state.items.filter((item) => item.id !== notification.id)];
  setState({ ...state, items, unread: state.unread + (!known && !notification.read ? 1 : 0) });
  if (!known && !notification.read) announcers.values().next().value?.(notification);
  for (const listener of eventListeners) listener(notification);
}

/**
 * 회원 채널로 알림이 새로 오거나 갱신될 때마다 부른다(내 할 일 화면이 다시 불러오는 데 쓴다).
 * 연결은 useNotifications 를 쓰는 화면(AppShell)이 떠 있을 때만 열려 있다. 돌려받은 함수로 그만 듣는다.
 */
export function subscribeNotificationEvents(listener: NotificationListener): () => void {
  eventListeners.add(listener);
  return () => { eventListeners.delete(listener); };
}

function connect() {
  if (source || !running || typeof EventSource === "undefined") return;
  const events = new EventSource("/api/me/events");
  source = events;
  let opened = false;
  let evicted = false;
  events.onopen = () => {
    opened = true;
    failedAttempts = 0;
    void refresh(); // 끊겨 있던 동안 놓친 것
  };
  events.onmessage = (event) => {
    if (event.data === "connected") return;
    if (event.data === "evicted") { evicted = true; return; }
    try {
      const { type, ...notification } = JSON.parse(event.data) as { type?: string } & NotificationView;
      if (type === "notification") receive(notification);
    } catch {
      // 모르는 형식은 버린다.
    }
  };
  events.onerror = () => {
    // 브라우저의 자동 재연결에 맡기지 않고 닫은 뒤 직접 다시 연다(서버가 501·503 을 주면 브라우저는 포기한다).
    events.close();
    if (source === events) source = null;
    if (!running) return;
    // 한 번도 열리지 못하고 거듭 실패하면(실시간 미지원 등) 간격을 늘린다 — 그동안은 60초 폴링이 대신한다.
    failedAttempts = opened ? 0 : failedAttempts + 1;
    const delay = evicted ? EVICTED_RECONNECT_MS : Math.min(RECONNECT_MS * 2 ** Math.max(0, failedAttempts - 1), MAX_RECONNECT_MS);
    window.clearTimeout(reconnectTimer);
    reconnectTimer = window.setTimeout(connect, delay);
  };
}

function onVisible() {
  if (document.visibilityState === "visible") void refresh();
}

function start() {
  if (running) return;
  running = true;
  void refresh();
  connect();
  pollTimer = window.setInterval(() => {
    if (!source || source.readyState !== EventSource.OPEN) void refresh();
  }, POLL_MS);
  document.addEventListener("visibilitychange", onVisible);
}

function stop() {
  if (!running) return;
  running = false;
  source?.close();
  source = null;
  window.clearTimeout(reconnectTimer);
  window.clearInterval(pollTimer);
  document.removeEventListener("visibilitychange", onVisible);
  failedAttempts = 0;
  generation += 1;
  state = EMPTY; // 로그아웃 뒤 같은 탭에서 다른 회원이 들어와도 앞사람 알림이 비치지 않게
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  subscribers += 1;
  window.clearTimeout(stopTimer);
  start();
  return () => {
    listeners.delete(listener);
    subscribers -= 1;
    if (subscribers === 0) stopTimer = window.setTimeout(stop, STOP_GRACE_MS);
  };
}

/** 로그아웃할 때 부른다: 기다리지 않고 연결을 닫고 앞사람의 알림을 지운다. */
export function resetNotifications() {
  window.clearTimeout(stopTimer);
  stop();
  for (const listener of listeners) listener();
}

const getSnapshot = () => state;
const getServerSnapshot = () => EMPTY;

/** 화면이 가려져 있고 알림이 허용돼 있으면 브라우저 알림으로 띄운다. 폰 푸시와 같은 tag 라 겹치면 하나로 합쳐진다. */
async function showSystemNotification(notification: NotificationView) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const options: NotificationOptions = { body: notification.body, tag: notification.id, icon: "/icons/icon-192.png", data: { url: notification.link } };
  try {
    const registration = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration("/") : undefined;
    if (registration) await registration.showNotification(notification.title, options);
    else new Notification(notification.title, options);
  } catch {
    // 브라우저가 막으면 조용히 넘어간다.
  }
}

async function patchRead(url: string, init: RequestInit) {
  const response = await apiFetch(url, { ...init, headers: { "Content-Type": "application/json" } });
  if (response.status === 401) redirectToLogin();
  if (!response.ok) throw new Error("알림을 읽음으로 바꾸지 못했습니다.");
  const data = (await response.json().catch(() => ({}))) as { unread?: number };
  return typeof data.unread === "number" ? data.unread : null;
}

export function useNotifications(): {
  unread: number;
  items: NotificationView[];
  /** 첫 목록을 받았는지(알림 화면의 "불러오는 중" 표시). */
  loaded: boolean;
  /** 첫 목록을 받지 못했는지(오류 문구와 다시 시도 단추). */
  failed: boolean;
  /** 첫 목록을 다시 불러온다. */
  retry(): void;
  /** 더 오래된 알림이 남아 있을 수 있는지. */
  hasMore: boolean;
  markAllRead(): Promise<void>;
  markRead(id: string): Promise<void>;
  /** 한 쪽(20개) 더. 실패하면 던진다. */
  loadMore(): Promise<void>;
} {
  const toast = useToast();
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  // 새 알림 안내는 화면에 떠 있는 훅 하나만 한다(여러 곳에서 써도 토스트가 겹치지 않게).
  useEffect(() => {
    const announce: Announcer = (notification) => {
      if (document.hidden) void showSystemNotification(notification);
      else toast.show(notification.body ? `${notification.title} · ${notification.body}` : notification.title, "info", 5000);
    };
    announcers.add(announce);
    return () => { announcers.delete(announce); };
  }, [toast]);

  const markRead = useCallback(async (id: string) => {
    const target = state.items.find((item) => item.id === id);
    const unread = await patchRead(`/api/notifications/${encodeURIComponent(id)}`, { method: "PATCH" });
    setState({
      ...state,
      items: state.items.map((item) => (item.id === id ? { ...item, read: true } : item)),
      unread: unread ?? Math.max(0, state.unread - (target && !target.read ? 1 : 0)),
    });
  }, []);

  const markAllRead = useCallback(async () => {
    await patchRead("/api/notifications", { method: "POST", body: JSON.stringify({ action: "read-all" }) });
    setState({ ...state, items: state.items.map((item) => ({ ...item, read: true })), unread: 0 });
  }, []);

  return {
    unread: current.unread, items: current.items, loaded: current.loaded, failed: current.failed, hasMore: current.hasMore,
    markRead, markAllRead, loadMore, retry,
  };
}
