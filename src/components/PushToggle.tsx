"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { BellOff, BellRing } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import { apiFetch, ApiError, errorMessage, sendJson } from "@/lib/client-api";

// "이 기기에서 알림 받기". 켜기: 서비스 워커 등록 → 알림 허용 요청(버튼 누름 안에서) → 푸시 구독 → 서버에 저장.
// 끄기: 구독 해지 → 서버에서 지움. 구독은 기기(브라우저)마다 따로다.

type Status =
  | "checking"     // 확인 중
  | "unsupported"  // 이 브라우저는 웹 푸시를 못 한다(iOS 는 홈 화면에 추가한 앱에서만 된다)
  | "unavailable"  // 서버에 푸시 키가 없다
  | "denied"       // 브라우저 설정에서 알림이 막혀 있다
  | "off"
  | "on";

function pushSupported() {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** VAPID 공개 키(base64url) → applicationServerKey 바이트. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = `${base64url}${"=".repeat((4 - (base64url.length % 4)) % 4)}`.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return registration ? registration.pushManager.getSubscription() : null;
}

/**
 * 브라우저에 구독이 남아 있고 알림이 허용돼 있으면 서버에 다시 저장한다. 서버 행이 다른 회원(이 기기를 앞서 쓴 사람) 것일 수 있어서다 —
 * 다시 저장하면 그 endpoint 가 지금 회원 것으로 옮겨진다. 저장됐으면 true, 구독·허용이 없거나 저장하지 못했으면 false.
 */
async function syncSubscription(): Promise<boolean> {
  if (Notification.permission !== "granted") return false;
  const subscription = await currentSubscription();
  if (!subscription) return false;
  const saved = await sendJson("/api/push", "POST", subscription.toJSON());
  return saved.ok;
}

let syncedUserId: string | null = null;

/**
 * 화면(AppShell)이 페이지를 열 때 부른다: 회원마다 한 번, 이 기기의 구독을 지금 회원 것으로 다시 저장한다 —
 * 같은 기기를 쓰는 다음 사람이 내 정보 화면을 열지 않아도 자기 알림을 받게. 조용히, 기다리지 않고, 실패해도 넘어간다.
 */
export function resyncPushSubscription(userId: string): void {
  if (syncedUserId === userId || !pushSupported()) return;
  syncedUserId = userId;
  void syncSubscription().catch(() => false);
}

const RELEASE_TIMEOUT_MS = 3_000;

/**
 * 로그아웃 직전에 부른다: 이 기기의 푸시 구독을 서버에서 지우고(아직 로그인돼 있을 때) 브라우저 구독도 푼다.
 * 같은 기기를 다른 사람이 쓰게 될 때 앞사람의 알림이 계속 오지 않게 한다. 실패해도 던지지 않고, 3초 넘게 붙잡지 않는다.
 */
export async function releasePushSubscription(): Promise<void> {
  if (!pushSupported()) return;
  const release = async () => {
    const subscription = await currentSubscription();
    if (!subscription) return;
    await sendJson("/api/push", "DELETE", { endpoint: subscription.endpoint }).catch(() => undefined);
    await subscription.unsubscribe().catch(() => false);
  };
  await Promise.race([
    release().catch(() => undefined),
    new Promise<void>((resolve) => window.setTimeout(resolve, RELEASE_TIMEOUT_MS)),
  ]);
}

/** 알림 화면의 배너에서 숨기는 상태: 아직 확인 중·이미 켜짐·서버에 키 없음(누를 게 없다)·브라우저 미지원(아이폰은 InstallHint 가 안내한다). */
const BANNER_HIDDEN: Status[] = ["checking", "on", "unavailable", "unsupported"];

/**
 * banner 를 주면 알림 화면용 작은 카드로 그리고, 이 기기에서 알림이 꺼져 있을 때(켤 수 있거나 막혀 있을 때)만 보인다.
 * 내 정보 화면은 banner 없이 늘 보인다. 켜기·끄기 동작은 같다.
 */
export function PushToggle({ banner = false }: { banner?: boolean }) {
  const toast = useToast();
  const labelId = useId();
  const [status, setStatus] = useState<Status>("checking");
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    if (!pushSupported()) { setStatus("unsupported"); return; }
    try {
      const response = await apiFetch("/api/push", { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as { publicKey?: string | null };
      if (!response.ok || !data.publicKey) { setStatus("unavailable"); return; }
      setPublicKey(data.publicKey);
      if (Notification.permission === "denied") { setStatus("denied"); return; }
      // 서버에 지금 회원 것으로 저장돼야 "켜짐"이라고 보인다.
      setStatus((await syncSubscription()) ? "on" : "off");
    } catch {
      setStatus("unavailable");
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void check(), 0);
    return () => window.clearTimeout(timer);
  }, [check]);

  async function turnOn() {
    if (!publicKey) return;
    setBusy(true);
    try {
      // 등록을 먼저 시작하고, 허용 요청은 기다리지 않고 바로 띄운다 — 사파리는 버튼 누름과 떨어진 요청을 막는다.
      const registering = navigator.serviceWorker.register("/sw.js", { scope: "/" });
      const permission = await Notification.requestPermission();
      await registering;
      if (permission !== "granted") {
        setStatus(permission === "denied" ? "denied" : "off");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = (await registration.pushManager.getSubscription())
        ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const response = await sendJson("/api/push", "POST", subscription.toJSON());
      if (!response.ok) {
        const message = await errorMessage(response, "알림 구독을 저장하지 못했습니다.");
        await subscription.unsubscribe().catch(() => false);
        throw new ApiError(message, response.status);
      }
      setStatus("on");
      toast.show("이 기기에서 알림을 받아요.", "success");
    } catch (reason) {
      // 서버 문구만 그대로 보인다 — 브라우저가 던진 오류(영어 문구: 연결 실패·푸시 서비스 거절 등)는 한국어 문구로.
      toast.show(reason instanceof ApiError ? reason.message : "알림을 켜지 못했습니다. 잠시 후 다시 시도해 주세요.", "error", 4500);
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      const subscription = await currentSubscription();
      if (subscription) {
        const { endpoint } = subscription;
        await subscription.unsubscribe();
        await sendJson("/api/push", "DELETE", { endpoint });
      }
      setStatus("off");
      toast.show("이 기기에서 알림을 껐어요.", "success");
    } catch {
      toast.show("알림을 끄지 못했습니다. 잠시 후 다시 시도해 주세요.", "error", 4500);
    } finally {
      setBusy(false);
    }
  }

  const on = status === "on";
  const description: Record<Status, string> = {
    checking: "이 기기의 알림 상태를 확인하고 있어요.",
    unsupported: "이 브라우저에서는 알림을 받을 수 없어요. 아이폰은 홈 화면에 추가한 앱에서 켤 수 있어요.",
    unavailable: "지금은 서버에서 알림을 보낼 수 없어요.",
    denied: "브라우저 설정에서 이 사이트의 알림이 막혀 있어요. 설정에서 허용한 뒤 다시 켜 주세요.",
    off: "새 할 일·담당·댓글 소식을 이 기기로 받아요.",
    on: "이 기기로 알림을 받고 있어요.",
  };

  if (banner && BANNER_HIDDEN.includes(status)) return null;

  const row = (
    <div className="settings-row push-toggle">
      <span className="settings-row-icon" aria-hidden="true">{on ? <BellRing size={20} /> : <BellOff size={20} />}</span>
      <div className="settings-row-copy">
        <b id={labelId}>이 기기에서 알림 받기</b>
        <small>{description[status]}</small>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={labelId}
        className="switch"
        disabled={busy || (status !== "on" && status !== "off")}
        onClick={() => void (on ? turnOff() : turnOn())}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  );
  return banner ? <div className="settings-card push-banner">{row}</div> : row;
}
