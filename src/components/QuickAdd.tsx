"use client";

import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import { pickPastedImage, quickAddTitle } from "@/lib/attachments";
import { isImeComposing, requestOrReport } from "@/lib/client-api";
import { quickAddMessage } from "@/lib/board-view";
import { MAX_ATTACHMENT_LABEL } from "@/lib/upload-limits";

type Props = {
  projectId: string;
  stageId: string;
  stageName: string;
  /** 새 할 일의 담당(담당자 탭을 고른 채 추가하면 그 사람). */
  assigneeIds: string[];
  onCreated(): void;
};

/** 붙여넣은 그림과 그 미리보기 주소(blob:). 주소는 그림을 빼거나 저장하거나 바꿀 때 돌려준다. */
type PastedFile = { file: File; url: string };
type Draft = { title: string; image: PastedFile | null };

/**
 * 카드(단계)별 입력 중이던 글·붙인 그림(`프로젝트:카드` → 초안). 저장하지 않고 닫아도 버리지 않고, 다시 열면 이어서 쓴다.
 * 보드를 폰·데스크톱으로 바꿔 그리면 이 컴포넌트도 새로 그려지므로 컴포넌트 상태가 아니라 여기에 둔다(새로 고치면 사라진다).
 */
const drafts = new Map<string, Draft>();

/** 클립보드의 파일들(files 가 비어 있는 브라우저는 items 에서 꺼낸다). */
function clipboardFiles(data: DataTransfer): File[] {
  if (data.files.length > 0) return Array.from(data.files);
  return Array.from(data.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

/**
 * 카드(단계) 목록 바로 아래의 "할 일 추가"(폰·데스크톱 같음 — 처음 쓰는 사람이 카드 안에서 찾는다, 사용자 요청 2026-10-29).
 * 누르면 그 자리에 제목 한 줄 입력칸이 열린다. 저장(또는 Enter)하면 성공 토스트를 띄우고 입력창을 비운 채 남겨 이어서 추가한다.
 * 입력창에 그림을 붙여넣으면(Ctrl+V) 첫 장을 첨부로 잡아 옆에 작은 미리보기를 보이고(눌러서 빼기), 저장하면 할 일과 함께 올린다.
 * 제목 없이 그림만이면 제목은 "이미지". 입력창 바깥을 누르거나 Esc 를 누르면 닫힌다(쓰던 글·그림은 그 카드의 초안으로 남는다).
 */
export function QuickAdd({ projectId, stageId, stageName, assigneeIds, onCreated }: Props) {
  const toast = useToast();
  const draftKey = `${projectId}:${stageId}`;
  const [open, setOpen] = useState(false);
  const [title, setTitleState] = useState(() => drafts.get(draftKey)?.title ?? "");
  const [image, setImageState] = useState<PastedFile | null>(() => drafts.get(draftKey)?.image ?? null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const saveDraft = useCallback((next: Partial<Draft>) => {
    const draft = { title: "", image: null, ...drafts.get(draftKey), ...next };
    if (draft.title || draft.image) drafts.set(draftKey, draft);
    else drafts.delete(draftKey);
  }, [draftKey]);

  const setTitle = useCallback((next: string) => {
    setTitleState(next);
    saveDraft({ title: next });
  }, [saveDraft]);

  /** 붙인 그림을 바꾸거나(file) 뺀다(null). 앞의 미리보기 주소는 돌려준다. */
  const setImage = useCallback((file: File | null) => {
    const previous = drafts.get(draftKey)?.image;
    if (previous) URL.revokeObjectURL(previous.url);
    const next = file ? { file, url: URL.createObjectURL(file) } : null;
    setImageState(next);
    saveDraft({ image: next });
  }, [draftKey, saveDraft]);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    // 입력창 바깥을 누르면 닫는다.
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) close();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [close, open]);

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    // 저장 중에는 받지 않는다 — 저장이 끝나면 입력칸을 비우므로 그 사이에 붙인 것이 사라진다.
    if (busy) {
      event.preventDefault();
      return;
    }
    const data = event.clipboardData;
    const choice = pickPastedImage(clipboardFiles(data), data.getData("text/plain"), data.getData("text/html"));
    if (choice.kind === "none") return; // 글 붙여넣기는 그대로 둔다.
    event.preventDefault();
    if (choice.kind === "too-large") {
      toast.show(`이미지는 최대 ${MAX_ATTACHMENT_LABEL}까지 붙일 수 있어요.`, "error");
      return;
    }
    setImage(choice.file);
    if (choice.extra > 0) toast.show("할 일 하나에 이미지 한 장만 붙어요.", "info");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = quickAddTitle(title, image !== null);
    if (!text || busy) return;
    setBusy(true);
    const form = new FormData();
    form.set("stageId", stageId);
    form.set("title", text);
    assigneeIds.forEach((id) => form.append("assigneeIds", id));
    if (image) form.set("file", image.file, image.file.name || "image.png");
    const response = await requestOrReport(
      () => fetch(`/api/projects/${projectId}/tasks`, { method: "POST", body: form }),
      "할 일을 추가하지 못했습니다.",
      (message) => toast.show(message, "error"),
    );
    if (response) {
      setTitle("");
      setImage(null);
      toast.show(quickAddMessage(text), "success");
      onCreated();
    }
    setBusy(false);
    inputRef.current?.focus();
  }

  const form = (
    <form className="quick-add-form" onSubmit={save}>
      <input
        ref={inputRef}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        // 한글 조합 중의 Enter 는 글자를 끝낼 뿐이다 — 그때 제출하면 마지막 글자가 빠지거나 두 번 저장된다.
        onKeyDown={(event) => { if (event.key === "Enter" && isImeComposing(event)) event.preventDefault(); }}
        onPaste={onPaste}
        // 저장 요청 중에는 읽기 전용(초점은 그대로) — 성공하면 비우므로 그 사이에 쓴 글이 사라지지 않게. 끝나면 이어서 쓴다.
        readOnly={busy}
        aria-busy={busy}
        maxLength={200}
        placeholder={image ? "제목 (비우면 ‘이미지’)" : "할 일 제목"}
        aria-label={`${stageName} 카드에 추가할 할 일 제목`}
        // 보드 단축키 `n` 이 찾는 자리(클래스 이름이 아니라 이것으로 찾는다).
        data-shortcut="add-task-input"
        enterKeyHint="done"
        autoFocus
      />
      {image && (
        <button
          type="button"
          className="quick-add-image"
          aria-label={`붙인 이미지 빼기: ${image.file.name}`}
          title="붙인 이미지 빼기"
          disabled={busy}
          onClick={() => { setImage(null); inputRef.current?.focus(); }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- 붙여넣은 그림의 blob: 미리보기 */}
          <img src={image.url} alt="" />
          <span className="quick-add-image-x" aria-hidden="true"><X size={12} strokeWidth={3} /></span>
        </button>
      )}
      <button className="primary-button compact" disabled={busy || !quickAddTitle(title, image !== null)}>{busy ? "저장 중…" : "저장"}</button>
    </form>
  );

  return open ? (
    <div ref={wrapRef} className="quick-add-inline">{form}</div>
  ) : (
    <button type="button" className="add-task-button" data-shortcut="add-task" aria-label={`${stageName} 카드에 할 일 추가${title || image ? " (쓰던 글 있음)" : ""}`} onClick={() => setOpen(true)}>
      <Plus size={18} aria-hidden="true" /> 할 일 추가{(title || image) && <span className="quick-add-draft-mark"> · 쓰던 글 있음</span>}
    </button>
  );
}
