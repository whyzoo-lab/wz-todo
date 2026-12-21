"use client";

import { useState, useSyncExternalStore } from "react";
import Image from "next/image";
import { Share, SquarePlus, X } from "lucide-react";

// 아이폰·아이패드 사파리는 홈 화면에 추가한 앱에서만 웹 푸시를 받을 수 있다. 그 방법을 알려 준다.
// 닫으면 30일 동안 숨긴다.

const HIDE_KEY = "wztodo_install_hint_hidden_until";
const HIDE_MS = 30 * 24 * 60 * 60 * 1000;

function isIosSafari() {
  const ua = navigator.userAgent;
  // iPadOS 13+ 사파리는 맥으로 자신을 소개한다 — 터치 지점 수로 가린다.
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const otherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|GSA\//.test(ua);
  return ios && !otherBrowser;
}

function isStandalone() {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
    || window.matchMedia("(display-mode: standalone)").matches;
}

function hiddenByUser() {
  try {
    return Number(localStorage.getItem(HIDE_KEY) ?? 0) > Date.now();
  } catch {
    return false;
  }
}

const noSubscribe = () => () => {};
const shouldShow = () => isIosSafari() && !isStandalone() && !hiddenByUser();

export function InstallHint() {
  const eligible = useSyncExternalStore(noSubscribe, shouldShow, () => false);
  const [closed, setClosed] = useState(false);
  if (!eligible || closed) return null;

  function close() {
    try {
      localStorage.setItem(HIDE_KEY, String(Date.now() + HIDE_MS));
    } catch {
      // 저장하지 못하면 이번 화면에서만 숨긴다.
    }
    setClosed(true);
  }

  return (
    <aside className="install-hint" aria-label="홈 화면에 추가 안내">
      <button type="button" className="install-hint-close" aria-label="안내 닫기" onClick={close}><X size={18} /></button>
      <b>홈 화면에 추가하면 알림을 받을 수 있어요</b>
      <ol>
        <li>
          <span className="install-hint-icon" aria-hidden="true"><Share size={18} /></span>
          <span>사파리 아래쪽(아이패드는 위쪽)의 <strong>공유</strong> 버튼을 눌러요.</span>
        </li>
        <li>
          <span className="install-hint-icon" aria-hidden="true"><SquarePlus size={18} /></span>
          <span>목록에서 <strong>홈 화면에 추가</strong>를 고르고 <strong>추가</strong>를 눌러요.</span>
        </li>
        <li>
          <span className="install-hint-icon install-hint-app" aria-hidden="true"><Image src="/icon.svg" alt="" width={18} height={18} unoptimized /></span>
          <span>홈 화면의 <strong>WZ todo</strong>로 열고 <strong>이 기기에서 알림 받기</strong>를 켜요.</span>
        </li>
      </ol>
    </aside>
  );
}
