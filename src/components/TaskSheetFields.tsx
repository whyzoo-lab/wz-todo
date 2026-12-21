"use client";

import { useRef, useState } from "react";
import { CalendarDays, Check, ExternalLink, Link2, Paperclip, Trash2, Upload, Users, X } from "lucide-react";
import { useDialog } from "@/components/DialogProvider";
import type { TaskActions } from "@/components/useTaskActions";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments";
import { isImeComposing, sendJson } from "@/lib/client-api";
import { addDays, todayInSeoul } from "@/lib/dates";
import type { TaskView, UserRef } from "@/lib/types";
import { ATTACHMENT_TOO_LARGE, MAX_ATTACHMENT_LABEL } from "@/lib/upload-limits";

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

const fieldClass = (changed: boolean) => `sheet-field${changed ? " is-changed" : ""}`;

/** 담당자: 프로젝트 멤버 체크 목록(지금은 멤버가 아닌 담당자도 빼지 않고 보여 준다). 바꾸면 초안만 바뀐다. */
export function AssigneeField({ people, value, changed, onChange }: {
  people: UserRef[]; value: string[]; changed: boolean; onChange(ids: string[]): void;
}) {
  const assigned = new Set(value);

  function toggle(personId: string) {
    const next = new Set(assigned);
    if (next.has(personId)) next.delete(personId); else next.add(personId);
    onChange(people.filter((person) => next.has(person.id)).map((person) => person.id));
  }

  return (
    <fieldset className={fieldClass(changed)}>
      <legend><Users size={16} aria-hidden="true" /> 담당</legend>
      <ul className="assignee-list">
        {people.map((person) => {
          const on = assigned.has(person.id);
          return (
            <li key={person.id}>
              <label className={`assignee-option${on ? " is-on" : ""}`}>
                <input type="checkbox" checked={on} onChange={() => toggle(person.id)} />
                <span className="assignee-box" aria-hidden="true">{on && <Check size={14} strokeWidth={3} />}</span>
                <span className="assignee-name">{person.name}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

/** 마감: 날짜 입력 + 오늘·내일·다음 주 칩 + 지우기(서울 날짜 기준). 바꾸면 초안만 바뀐다 — 이상한 날짜는 저장 단추가 막는다. */
export function DueField({ taskId, value, changed, onChange }: { taskId: string; value: string; changed: boolean; onChange(dueDate: string): void }) {
  const today = todayInSeoul(new Date());
  const chips = [
    { label: "오늘", value: today },
    { label: "내일", value: addDays(today, 1) },
    { label: "다음 주", value: addDays(today, 7) },
  ];
  return (
    <div className={fieldClass(changed)}>
      <label className="sheet-field-label" htmlFor={`due-${taskId}`}><CalendarDays size={16} aria-hidden="true" /> 마감</label>
      <div className="due-row">
        <input id={`due-${taskId}`} type="date" value={value} onChange={(event) => onChange(event.target.value)} />
        {value && <button type="button" className="icon-button" aria-label="마감일 지우기" onClick={() => onChange("")}><X size={18} /></button>}
      </div>
      <div className="due-chips">
        {chips.map((chip) => (
          <button type="button" key={chip.label} className="filter-chip" aria-pressed={value === chip.value} onClick={() => onChange(chip.value)}>
            {chip.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 링크(http·https) 한 개. 바꾸면 초안만 바뀐다. 열기 단추는 저장된 링크를 연다. */
export function LinkField({ taskId, value, saved, changed, onChange }: {
  taskId: string; value: string; saved: string | null; changed: boolean; onChange(link: string): void;
}) {
  return (
    <div className={fieldClass(changed)}>
      <label className="sheet-field-label" htmlFor={`link-${taskId}`}><Link2 size={16} aria-hidden="true" /> 링크</label>
      <div className="link-row">
        <input
          id={`link-${taskId}`}
          type="url"
          inputMode="url"
          value={value}
          placeholder="https://"
          maxLength={1000}
          enterKeyHint="done"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isImeComposing(event)) return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
        />
        {saved && (
          <a className="icon-button" href={saved} target="_blank" rel="noopener noreferrer" aria-label="저장된 링크 열기"><ExternalLink size={18} /></a>
        )}
      </div>
    </div>
  );
}

/** 첨부 파일 한 개(파일당 한도와 문구는 upload-limits.ts). 올리기·바꾸기·지우기. */
export function FileField({ task, actions }: { task: TaskView; actions: TaskActions }) {
  const dialog = useDialog();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function upload(file: File) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      actions.report(ATTACHMENT_TOO_LARGE);
      return;
    }
    setBusy(true);
    const form = new FormData();
    form.set("file", file);
    const response = await actions.send(() => fetch(`/api/tasks/${task.id}/file`, { method: "PUT", body: form }), "파일을 올리지 못했습니다.");
    setBusy(false);
    if (response) actions.reload();
  }

  async function remove() {
    if (!task.file) return;
    const ok = await dialog.confirm({ title: "첨부 파일을 지울까요?", message: `‘${task.file.name}’ 파일이 지워져요.`, confirmLabel: "지우기", tone: "danger" });
    if (!ok) return;
    void actions.change((current) => ({ ...current, file: null }), () => sendJson(`/api/tasks/${task.id}/file`, "DELETE"), "첨부 파일을 지우지 못했습니다.");
  }

  return (
    <div className="sheet-field">
      <span className="sheet-field-label"><Paperclip size={16} aria-hidden="true" /> 첨부</span>
      {task.file ? (
        <div className="file-row">
          <a className="file-link" href={`/api/files/${task.file.id}`} target="_blank" rel="noopener noreferrer">
            <b>{task.file.name}</b><small>{fileSize(task.file.size)}</small>
          </a>
          <button type="button" className="secondary-button compact-button" disabled={busy} onClick={() => inputRef.current?.click()}>바꾸기</button>
          <button type="button" className="icon-button" aria-label="첨부 파일 지우기" disabled={busy} onClick={() => void remove()}><Trash2 size={18} /></button>
        </div>
      ) : (
        <button type="button" className="secondary-button panel-wide-button" disabled={busy} onClick={() => inputRef.current?.click()}>
          <Upload size={16} aria-hidden="true" /> {busy ? "올리는 중…" : `파일 올리기 (최대 ${MAX_ATTACHMENT_LABEL})`}
        </button>
      )}
      {busy && task.file && <p className="panel-help" aria-live="polite">올리는 중…</p>}
      <input
        ref={inputRef}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
    </div>
  );
}
