"use client";

import { useSyncExternalStore } from "react";
import { Moon, Sun } from "lucide-react";

type Theme = "light" | "dark";

// layout.tsx 의 인라인 스크립트가 그리기 전에 data-theme 을 정한다. 그 값을 그대로 읽되,
// 서버 렌더와 첫 하이드레이션에는 "light" 를 쓰고 곧바로 실제 값으로 바꾼다 — 다크 모드에서 하이드레이션이 어긋나지 않게.
function readTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

export function ThemeToggle({ className = "topbar-icon" }: { className?: string }) {
  const theme = useSyncExternalStore(subscribe, readTheme, (): Theme => "light");

  function toggle() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {
      // ignore storage failures (private mode etc.)
    }
  }

  const isDark = theme === "dark";

  return (
    <button
      type="button"
      className={className}
      onClick={toggle}
      aria-label={isDark ? "라이트 모드로 전환" : "다크 모드로 전환"}
      title={isDark ? "라이트 모드로 전환" : "다크 모드로 전환"}
    >
      {isDark ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}
