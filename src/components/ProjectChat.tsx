"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowDown, MessagesSquare, Send, Trash2, X } from "lucide-react";
import { useDialog } from "@/components/DialogProvider";
import { useEscape } from "@/components/useEscape";
import { useKeyboardInset } from "@/components/useKeyboardInset";
import type { Mutate } from "@/components/useProjectData";
import { isImeComposing, sendJson, uid } from "@/lib/client-api";
import { formatSeoulDateTime, todayInSeoul } from "@/lib/dates";
import type { MessageView, UserRef } from "@/lib/types";

const TEMP_PREFIX = "tmp-";
const MESSAGE_MAX = 1000;
// 맨 아래에서 이만큼 안쪽이면 "맨 아래에 있다"고 본다 — 새 메시지가 오면 따라 내려간다.
const NEAR_BOTTOM_PX = 80;

type Props = {
  projectId: string;
  messages: MessageView[];
  /** 지금 보는 사람 — 내 메시지를 오른쪽에 두고, 보내는 중인 메시지의 작성자로 쓴다. */
  viewer: UserRef;
  /** 보드 데이터의 낙관적 반영(useProjectData). 메시지는 보드 payload 에 함께 온다. */
  mutate: Mutate;
  reload(): void;
  /** panel: 폰 전체 화면 / side: 데스크톱 보드 옆 패널. */
  variant: "panel" | "side";
  onClose(): void;
};

/** 오늘 보낸 것은 `14:03`, 그 전은 `10월 25일 14:03`(서울 시각). */
function messageTime(iso: string, now: Date): string {
  const full = formatSeoulDateTime(iso, now);
  return todayInSeoul(new Date(iso)) === todayInSeoul(now) ? full.slice(full.lastIndexOf(" ") + 1) : full;
}

/**
 * 프로젝트 대화. 폰: 전체 화면 패널(키보드 위로 입력창), 데스크톱: 보드 옆 패널.
 * Enter 로 보내고 Shift+Enter 는 줄바꿈, 한글 조합 중에는 보내지 않는다. 지우기는 쓴 사람·소유자·관리자(canDelete).
 * 새 메시지가 오면 맨 아래에 있을 때만 따라 내려간다 — 위로 올려 읽는 중이면 "새 메시지" 단추만 띄운다.
 */
export function ProjectChat({ projectId, messages, viewer, mutate, reload, variant, onClose }: Props) {
  const dialog = useDialog();
  const [text, setText] = useState("");
  const rootRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const forceScroll = useRef(false);
  const keyboardInset = useKeyboardInset(variant === "panel");
  const now = new Date();
  const lastId = messages.at(-1)?.id;
  const lastAuthorId = messages.at(-1)?.author.id;
  // 화면에 그릴 "맨 아래에 있다"(nearBottom 은 effect 용으로 같은 값을 바로 읽는다).
  const [atBottom, setAtBottom] = useState(true);
  // 맨 아래에서 마지막으로 본 메시지. 위로 올려 읽는 동안 남이 새로 쓰면 "새 메시지" 단추를 띄운다.
  const [seenId, setSeenId] = useState(lastId);
  if (atBottom && seenId !== lastId) setSeenId(lastId);
  const showJump = !atBottom && seenId !== lastId && lastAuthorId !== viewer.id;

  const scrollToBottom = () => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
    nearBottom.current = true;
    setAtBottom(true);
  };

  // 처음 열 때와 새 메시지가 붙을 때: 맨 아래에 있었거나 내가 보낸 것이면 맨 아래로(아니면 읽던 자리 그대로).
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (nearBottom.current || forceScroll.current) list.scrollTop = list.scrollHeight;
    forceScroll.current = false;
  }, [lastId]);

  // 폰에서 키보드가 올라와 목록이 줄어도 맨 아래에 있던 사람은 맨 아래에 둔다.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && nearBottom.current) list.scrollTop = list.scrollHeight;
  }, [keyboardInset]);

  // 폰 패널은 열리면 패널로 초점을 옮긴다(입력창이 아니라 — 키보드가 바로 올라오지 않게). 데스크톱은 바로 쓸 수 있게 입력창으로.
  useEffect(() => {
    if (variant === "panel") rootRef.current?.focus({ preventScroll: true });
    else rootRef.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus({ preventScroll: true });
  }, [variant]);

  // 폰 패널(대화 상자)은 Escape 로 닫는다. 확인 대화가 떠 있으면 그것만 닫힌다.
  useEscape(onClose, variant === "panel");

  function onScroll() {
    const list = listRef.current;
    if (!list) return;
    nearBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < NEAR_BOTTOM_PX;
    setAtBottom(nearBottom.current);
  }

  async function send(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const content = text.trim();
    if (!content) return;
    // 임시 메시지를 먼저 만든 뒤에 입력칸을 비운다(여기서 예외가 나도 쓴 글이 사라지지 않게).
    const temp: MessageView = { id: `${TEMP_PREFIX}${uid()}`, author: viewer, content, createdAt: new Date().toISOString(), canDelete: false };
    setText("");
    forceScroll.current = true;
    const ok = await mutate(
      (current) => ({ ...current, messages: [...current.messages, temp] }),
      () => sendJson(`/api/projects/${encodeURIComponent(projectId)}/messages`, "POST", { content }),
      "메시지를 보내지 못했습니다.",
    );
    // 새 메시지의 id·지우기 권한을 받으려고 다시 불러온다. 실패하면 쓰던 글을 돌려준다.
    if (ok) reload(); else setText((current) => current || content);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || isImeComposing(event)) return;
    event.preventDefault();
    void send();
  }

  async function remove(message: MessageView) {
    const ok = await dialog.confirm({ title: "메시지를 지울까요?", message: "지운 메시지는 되돌릴 수 없어요.", confirmLabel: "지우기", tone: "danger" });
    if (!ok) return;
    void mutate(
      (current) => ({ ...current, messages: current.messages.filter((item) => item.id !== message.id) }),
      () => sendJson(`/api/messages/${encodeURIComponent(message.id)}`, "DELETE"),
      "메시지를 지우지 못했습니다.",
    );
  }

  const content = (
    <>
      <header className="chat-panel-head">
        <span className="chat-panel-icon" aria-hidden="true"><MessagesSquare size={18} /></span>
        <h2 id="project-chat-title">프로젝트 대화</h2>
        <button type="button" className="icon-button" aria-label="대화 닫기" onClick={onClose}><X size={20} /></button>
      </header>
      <div className="chat-panel-scroll">
        <div className="chat-panel-messages" ref={listRef} onScroll={onScroll} role="log" aria-labelledby="project-chat-title">
          {messages.length === 0 ? (
            <div className="chat-panel-empty">
              <MessagesSquare size={28} aria-hidden="true" />
              <b>아직 메시지가 없어요</b>
              <p>남긴 메시지는 이 프로젝트 멤버 모두에게 보여요.</p>
            </div>
          ) : (
            messages.map((message) => {
              const mine = message.author.id === viewer.id;
              const pending = message.id.startsWith(TEMP_PREFIX);
              return (
                <article key={message.id} className={`chat-bubble${mine ? " is-mine" : ""}${pending ? " is-pending" : ""}`}>
                  <header>
                    <b>{mine ? "나" : message.author.name}</b>
                    <time dateTime={message.createdAt}>{pending ? "보내는 중…" : messageTime(message.createdAt, now)}</time>
                    {message.canDelete && !pending && (
                      <button type="button" className="chat-bubble-delete" aria-label={`${message.author.name} 님의 메시지 지우기`} onClick={() => void remove(message)}>
                        <Trash2 size={15} />
                      </button>
                    )}
                  </header>
                  <p>{message.content}</p>
                </article>
              );
            })
          )}
        </div>
        {showJump && (
          <button type="button" className="chat-jump" onClick={scrollToBottom}><ArrowDown size={16} aria-hidden="true" /> 새 메시지</button>
        )}
      </div>
      <form className="chat-panel-compose" onSubmit={(event) => void send(event)}>
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="메시지 보내기"
          aria-label="메시지"
          enterKeyHint="send"
          maxLength={MESSAGE_MAX}
          rows={1}
        />
        <button type="submit" className="chat-send" disabled={!text.trim()} aria-label="메시지 보내기"><Send size={18} /></button>
      </form>
    </>
  );

  if (variant === "side") {
    return <aside ref={rootRef} className="chat-panel is-side" aria-labelledby="project-chat-title">{content}</aside>;
  }
  return (
    <div className="chat-panel-backdrop" role="presentation">
      <section
        ref={rootRef}
        className="chat-panel is-full"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-chat-title"
        tabIndex={-1}
        style={{ paddingBottom: keyboardInset ? keyboardInset : undefined }}
      >
        {content}
      </section>
    </div>
  );
}
