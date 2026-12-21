"use client";

import { LoaderCircle, Save } from "lucide-react";

/**
 * 할 일 시트 아래에 붙은 저장 막대. 고친 것이 있어야 "저장"·"취소"가 켜진다.
 * 상태 글: 변경 없음 / 변경됨(점) / 저장을 막는 문제(빨강) / 저장 중.
 */
export function TaskSaveBar({ dirty, saving, problem, onSave, onCancel }: {
  dirty: boolean; saving: boolean; problem: string | null; onSave(): void; onCancel(): void;
}) {
  return (
    <div className={`task-save-bar${dirty ? " is-dirty" : ""}`}>
      <p className={`task-save-status${problem ? " is-problem" : ""}`} role={problem ? "alert" : "status"}>
        {saving ? "저장하는 중…" : problem ?? (dirty ? <><span className="task-save-dot" aria-hidden="true" /> 변경됨 · 저장해야 반영돼요</> : "변경 없음")}
      </p>
      <div className="task-save-actions">
        <button type="button" className="secondary-button" disabled={!dirty || saving} onClick={onCancel}>취소</button>
        <button type="button" className="primary-button task-save-button" disabled={!dirty || saving || problem !== null} onClick={onSave}>
          {saving ? <LoaderCircle size={17} className="spin" aria-hidden="true" /> : <Save size={17} aria-hidden="true" />} 저장
        </button>
      </div>
    </div>
  );
}
