"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { useEscape } from "@/components/useEscape";
import { SHORTCUT_HELP } from "@/lib/board-shortcuts";

/** 단축키 도움말 창(`?` 또는 보드 머리의 "단축키" 단추). Esc·바깥·X 로 닫고, 닫으면 열기 전 초점으로 돌아간다. */
export function ShortcutHelp({ onClose }: { onClose(): void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEscape(onClose);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="modal-card shortcut-help" role="dialog" aria-modal="true" aria-labelledby="shortcut-help-title">
        <button ref={closeRef} type="button" className="modal-close" aria-label="단축키 도움말 닫기" onClick={onClose}><X size={18} /></button>
        <h2 id="shortcut-help-title">단축키</h2>
        <p>입력칸에 글을 쓰는 중이거나 창이 떠 있을 때는 동작하지 않아요.</p>
        {SHORTCUT_HELP.map((group) => (
          <section key={group.title} className="shortcut-group">
            <h3>{group.title}</h3>
            <dl>
              {group.items.map((item) => (
                <div key={item.label} className="shortcut-row">
                  <dt>{item.keys.map((name) => <kbd key={name}>{name}</kbd>)}</dt>
                  <dd>{item.label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  );
}
