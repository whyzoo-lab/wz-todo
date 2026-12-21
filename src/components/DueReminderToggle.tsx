"use client";

import { useId, useState } from "react";
import { Clock } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import { requestOrReport, sendJson } from "@/lib/client-api";

/** 마감 알림 받기(회원마다, 기기와 상관없이). 끄면 화면 알림도 푸시도 오지 않는다. 먼저 바꾸고 실패하면 되돌린다. */
export function DueReminderToggle({ initial }: { initial: boolean }) {
  const toast = useToast();
  const labelId = useId();
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);

  async function toggle() {
    const next = !on;
    setOn(next);
    setBusy(true);
    const response = await requestOrReport(
      () => sendJson("/api/auth/me", "PATCH", { dueReminders: next }),
      "마감 알림 설정을 바꾸지 못했습니다.",
      (message) => toast.show(message, "error"),
    );
    if (!response) setOn(!next);
    setBusy(false);
  }

  return (
    <div className="settings-row due-reminder-toggle">
      <span className="settings-row-icon" aria-hidden="true"><Clock size={20} /></span>
      <div className="settings-row-copy">
        <b id={labelId}>마감 알림</b>
        <small>평일 아침·저녁에 마감이 다가온 일을 묶어서 알려요.</small>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-labelledby={labelId} className="switch" disabled={busy} onClick={() => void toggle()}>
        <span className="switch-thumb" />
      </button>
    </div>
  );
}
