"use client";

import { useState, type FormEvent } from "react";
import { Check, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { useDialog } from "@/components/DialogProvider";
import type { Mutate } from "@/components/useProjectData";
import type { TaskActions } from "@/components/useTaskActions";
import { isImeComposing, sendJson } from "@/lib/client-api";
import { isLabelColor, LABEL_COLOR_NAMES, LABEL_COLORS, labelDisplayName, labelStyle, type LabelColor } from "@/lib/label-colors";
import type { LabelView, ProjectPayload, TaskView } from "@/lib/types";

const NAME_MAX = 30;

type Props = {
  task: TaskView; labels: LabelView[]; projectId: string; actions: TaskActions; mutate: Mutate;
  /** 라벨마다 붙은 (보드의) 할 일 수 — 지우기 확인 문구에 쓴다. */
  usage: Map<string, number>;
};

/** 라벨 만들기·고치기 칸: 이름(0~30자) + 색 10가지. 지우기는 고칠 때만. */
function LabelEditor({ initial, submitLabel, onSubmit, onCancel, onDelete }: {
  initial: { name: string; color: LabelColor };
  submitLabel: string;
  onSubmit(value: { name: string; color: LabelColor }): Promise<boolean>;
  onCancel(): void;
  onDelete?(): void;
}) {
  const [name, setName] = useState(initial.name);
  const [color, setColor] = useState<LabelColor>(initial.color);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const ok = await onSubmit({ name: name.trim(), color });
    setBusy(false);
    if (ok) onCancel();
  }

  return (
    <form
      className="label-editor"
      onSubmit={(event) => void submit(event)}
      // Esc 는 시트를 닫지 않고 이 칸만 닫는다.
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}
    >
      <div className="label-editor-preview">
        <span className="label-chip" style={labelStyle(color)}>{name.trim() || `${LABEL_COLOR_NAMES[color]} 라벨`}</span>
      </div>
      <label className="label-editor-name">
        <span>이름 (비워 두면 색만)</span>
        <input
          value={name}
          maxLength={NAME_MAX}
          autoFocus
          enterKeyHint="done"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && isImeComposing(event)) event.preventDefault(); }}
        />
      </label>
      <div className="label-color-grid" role="radiogroup" aria-label="라벨 색">
        {LABEL_COLORS.map((key) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={color === key}
            aria-label={LABEL_COLOR_NAMES[key]}
            title={LABEL_COLOR_NAMES[key]}
            className="label-color-option"
            style={labelStyle(key)}
            onClick={() => setColor(key)}
          >
            {color === key && <Check size={16} strokeWidth={3} aria-hidden="true" />}
          </button>
        ))}
      </div>
      <div className="label-editor-actions">
        <button type="submit" className="primary-button compact" disabled={busy}>{submitLabel}</button>
        <button type="button" className="secondary-button compact" onClick={onCancel}>취소</button>
        {onDelete && (
          <button type="button" className="label-delete" onClick={onDelete}><Trash2 size={16} aria-hidden="true" /> 지우기</button>
        )}
      </div>
    </form>
  );
}

/**
 * 할 일 시트의 "라벨" 칸(Trello 처럼): 프로젝트 라벨마다 체크해 붙이거나 떼고, 새 라벨을 만들고, 이름·색을 고치거나 지운다.
 * 체크리스트처럼 누르는 즉시 저장한다(저장 단추의 초안이 아니다). 붙이기·떼기는 할 일 수정(이력·알림), 라벨 정의 바꾸기는 알림 없음.
 * 새로 만든 라벨은 이 할 일에 바로 붙는다.
 */
export function TaskLabels({ task, labels, projectId, actions, mutate, usage }: Props) {
  const dialog = useDialog();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const attached = new Set(task.labelIds);
  const ordered = (ids: Set<string>) => labels.filter((label) => ids.has(label.id)).map((label) => label.id);

  function toggle(label: LabelView) {
    const next = new Set(attached);
    if (next.has(label.id)) next.delete(label.id); else next.add(label.id);
    const labelIds = ordered(next);
    void actions.change(
      (current) => ({ ...current, labelIds }),
      () => sendJson(`/api/tasks/${task.id}/labels`, "PUT", { labelIds }),
      "라벨을 바꾸지 못했습니다.",
    );
  }

  async function create(value: { name: string; color: LabelColor }): Promise<boolean> {
    const response = await actions.send(() => sendJson(`/api/projects/${projectId}/labels`, "POST", value), "라벨을 만들지 못했습니다.");
    if (!response) return false;
    const { id } = (await response.json()) as { id: string };
    const label: LabelView = { id, ...value, position: labels.reduce((max, item) => Math.max(max, item.position + 1), 0) };
    const labelIds = [...ordered(attached), id];
    await mutate(
      (current) => ({
        ...current,
        // 그 사이 SSE 로 다시 불러와 이미 들어와 있을 수 있다 — 두 번 넣지 않는다(같은 key 경고·중복 줄).
        labels: current.labels.some((item) => item.id === id) ? current.labels : [...current.labels, label],
        tasks: current.tasks.map((item) => (item.id === task.id ? { ...item, labelIds } : item)),
      }),
      () => actions.queued(() => sendJson(`/api/tasks/${task.id}/labels`, "PUT", { labelIds })),
      "새 라벨을 이 할 일에 붙이지 못했습니다.",
    );
    return true;
  }

  function edit(label: LabelView, value: { name: string; color: LabelColor }): Promise<boolean> {
    if (value.name === label.name && value.color === label.color) return Promise.resolve(true);
    return mutate(
      (current) => ({ ...current, labels: current.labels.map((item) => (item.id === label.id ? { ...item, ...value } : item)) }),
      () => actions.queued(() => sendJson(`/api/labels/${label.id}`, "PATCH", value)),
      "라벨을 고치지 못했습니다.",
    );
  }

  async function remove(label: LabelView, used: number) {
    const ok = await dialog.confirm({
      title: `‘${labelDisplayName(label)}’ 라벨을 지울까요?`,
      message: used > 0 ? `이 라벨이 붙은 할 일 ${used}개에서도 떨어져요.` : "이 프로젝트의 라벨 목록에서 지워요.",
      confirmLabel: "삭제",
      tone: "danger",
    });
    if (!ok) return;
    setEditing(null);
    const strip = (current: ProjectPayload): ProjectPayload => ({
      ...current,
      labels: current.labels.filter((item) => item.id !== label.id),
      tasks: current.tasks.map((item) => (item.labelIds.includes(label.id) ? { ...item, labelIds: item.labelIds.filter((id) => id !== label.id) } : item)),
    });
    await mutate(strip, () => actions.queued(() => sendJson(`/api/labels/${label.id}`, "DELETE")), "라벨을 지우지 못했습니다.");
  }

  return (
    <section className="sheet-section" aria-labelledby={`labels-${task.id}`}>
      <h3 id={`labels-${task.id}`}><Tag size={16} aria-hidden="true" /> 라벨</h3>
      {labels.length === 0 && editing !== "new" && <p className="panel-help label-empty">아직 이 프로젝트에 라벨이 없어요.</p>}
      {labels.length > 0 && (
        <ul className="label-list">
          {labels.map((label) => {
            const checked = attached.has(label.id);
            const name = labelDisplayName(label);
            return (
              <li key={label.id}>
                {editing === label.id ? (
                  <LabelEditor
                    initial={{ name: label.name, color: isLabelColor(label.color) ? label.color : "gray" }}
                    submitLabel="라벨 저장"
                    onSubmit={(value) => edit(label, value)}
                    onCancel={() => setEditing(null)}
                    onDelete={() => void remove(label, usage.get(label.id) ?? 0)}
                  />
                ) : (
                  <div className="label-row">
                    <button type="button" className="label-toggle" role="checkbox" aria-checked={checked} aria-label={`‘${name}’ 라벨 ${checked ? "떼기" : "붙이기"}`} onClick={() => toggle(label)}>
                      <span className="task-check-box">{checked && <Check size={14} strokeWidth={3} />}</span>
                      <span className="label-chip" style={labelStyle(label.color)}>{label.name || " "}</span>
                    </button>
                    <button type="button" className="icon-button" aria-label={`‘${name}’ 라벨 고치기`} onClick={() => setEditing(label.id)}>
                      <Pencil size={16} />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editing === "new" ? (
        <LabelEditor initial={{ name: "", color: "green" }} submitLabel="만들기" onSubmit={create} onCancel={() => setEditing(null)} />
      ) : (
        <button type="button" className="subtask-action label-create" onClick={() => setEditing("new")}>
          <Plus size={16} aria-hidden="true" /> {labels.length === 0 ? "라벨 만들기" : "새 라벨 만들기"}
        </button>
      )}
    </section>
  );
}
