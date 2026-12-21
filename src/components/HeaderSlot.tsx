"use client";

import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** 앱 머리 가운데 자리(AppShell 이 만든다). 화면마다 그 자리에 무언가를 띄울 때 쓴다 — 지금은 보드의 접속 표시. */
export const HeaderSlotContext = createContext<HTMLElement | null>(null);

/** children 을 앱 머리 가운데에 그린다. 머리가 아직 없으면(첫 렌더) 아무것도 그리지 않는다. */
export function HeaderSlot({ children }: { children: ReactNode }) {
  const slot = useContext(HeaderSlotContext);
  return slot ? createPortal(children, slot) : null;
}
