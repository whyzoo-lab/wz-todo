"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { releasePushSubscription } from "@/components/PushToggle";
import { useToast } from "@/components/ToastProvider";
import { resetNotifications } from "@/components/useNotifications";
import { sendJson } from "@/lib/client-api";
import { holdLoginRedirect } from "@/lib/login-redirect";

/**
 * 이 기기에서 로그아웃한다. 세션을 지우기 전에 이 기기의 푸시 구독을 푼다(다음 사람이 앞사람 알림을 받지 않게 —
 * 실패해도 로그아웃은 계속한다). 로그아웃했으면 true. 옮겨 갈 화면은 부르는 쪽이 정한다.
 */
export async function signOut(): Promise<boolean> {
  await releasePushSubscription();
  // 이제부터 다른 요청이 받는 401 은 로그아웃 때문이다 — 로그인 화면으로 옮기지 않는다(실패하면 푼다).
  holdLoginRedirect();
  try {
    const response = await sendJson("/api/auth/logout", "POST");
    if (!response.ok) {
      holdLoginRedirect(0);
      return false;
    }
  } catch {
    holdLoginRedirect(0);
    return false;
  }
  resetNotifications();
  return true;
}

/** 로그아웃 단추용: 누르면 확인 없이 로그아웃하고 로그인 화면으로. 실패하면 토스트. 머리의 단추와 내 정보 화면이 같이 쓴다. */
export function useLogout() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function logout() {
    if (busy) return;
    setBusy(true);
    if (await signOut()) {
      router.replace("/login");
      router.refresh();
    } else {
      toast.show("로그아웃하지 못했습니다. 잠시 후 다시 시도해 주세요.", "error", 4500);
      setBusy(false);
    }
  }

  return { busy, logout };
}
