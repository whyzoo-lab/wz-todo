"use client";

import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { MessageSquare, Send, Trash2 } from "lucide-react";
import { useDialog } from "@/components/DialogProvider";
import { MENTION_LIST_ID, MentionPicker, mentionOptionId } from "@/components/MentionPicker";
import type { TaskActions } from "@/components/useTaskActions";
import { isImeComposing, sendJson, uid } from "@/lib/client-api";
import { formatSeoulDateTime } from "@/lib/dates";
import { activeMentionQuery, applyMention, splitMentions, type MentionMember } from "@/lib/mentions";
import type { CommentView, TaskView, UserRef } from "@/lib/types";

const TEMP_PREFIX = "tmp-";
/** 멘션 목록에 보이는 사람 수. */
const MENTION_LIST_MAX = 6;

/** 댓글: 목록(오래된 것부터)과 입력(`@` 로 멤버 부르기). 지우기는 쓴 사람·소유자·관리자만(canDelete). */
export function TaskComments({ task, actor, actions, members }: { task: TaskView; actor: UserRef; actions: TaskActions; members: MentionMember[] }) {
  const dialog = useDialog();
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  // Esc 로 닫은 멘션의 @ 자리. 그 멘션을 다 쓰거나 지울 때까지 목록을 다시 띄우지 않는다.
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const typing = activeMentionQuery(text, caret);
  const mention = typing && typing.start !== dismissedAt ? typing : null;
  const options = mention
    ? members.filter((member) => member.id !== actor.id && member.name.includes(mention.query)).slice(0, MENTION_LIST_MAX)
    : [];
  const listOpen = options.length > 0;
  const highlighted = Math.min(activeIndex, options.length - 1);

  function pickMention(member: MentionMember) {
    if (!mention) return;
    const next = applyMention(text, mention.start, caret, member.name);
    setText(next.text);
    setCaret(next.caret);
    setActiveIndex(0);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  function onInputKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeComposing(event)) return; // 한글 조합 중의 Enter 는 글자를 끝낼 뿐이다
    // Ctrl(⌘)+Enter 로도 남긴다.
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void submit();
      return;
    }
    if (!listOpen) {
      // 쓰던 댓글은 초안이 아니라서 시트가 닫히면 묻지도 않고 사라진다 — 글이 있는 동안 Esc 는 시트까지 보내지 않는다.
      if (event.key === "Escape" && text.trim()) event.stopPropagation();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : options.length - 1;
      setActiveIndex((highlighted + step) % options.length);
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      pickMention(options[highlighted]);
    } else if (event.key === "Escape") {
      // 목록만 닫는다 — 시트의 Esc 처리기(window)까지 가지 않게.
      event.preventDefault();
      event.stopPropagation();
      setDismissedAt(mention?.start ?? null);
    }
  }

  async function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const content = text.trim();
    if (!content) return;
    // 임시 댓글을 먼저 만든 뒤에 입력칸을 비운다(여기서 예외가 나도 쓴 글이 사라지지 않게).
    const temp: CommentView = { id: `${TEMP_PREFIX}${uid()}`, author: actor, content, createdAt: new Date().toISOString(), canDelete: false };
    setText("");
    setCaret(0);
    setDismissedAt(null);
    const ok = await actions.change(
      (current) => ({ ...current, comments: [...current.comments, temp] }),
      () => sendJson(`/api/tasks/${task.id}/comments`, "POST", { content }),
      "댓글을 남기지 못했습니다.",
    );
    // 새 댓글의 id·지우기 권한을 받으려고 다시 불러온다. 실패하면 쓰던 글을 돌려준다.
    if (ok) actions.reload(); else setText((current) => current || content);
  }

  async function remove(comment: CommentView) {
    const ok = await dialog.confirm({ title: "댓글을 지울까요?", message: "지운 댓글은 되돌릴 수 없어요.", confirmLabel: "지우기", tone: "danger" });
    if (!ok) return;
    void actions.change(
      (current) => ({ ...current, comments: current.comments.filter((item) => item.id !== comment.id) }),
      () => sendJson(`/api/comments/${comment.id}`, "DELETE"),
      "댓글을 지우지 못했습니다.",
    );
  }

  return (
    <section className="sheet-section" aria-labelledby={`comments-${task.id}`}>
      <h3 id={`comments-${task.id}`}>
        <MessageSquare size={16} aria-hidden="true" /> 댓글
        {task.comments.length > 0 && <span className="panel-count">{task.comments.length}</span>}
      </h3>
      {task.comments.length > 0 && (
        <ul className="comment-list">
          {task.comments.map((comment) => (
            <li key={comment.id} className={comment.id.startsWith(TEMP_PREFIX) ? "is-pending" : undefined}>
              <div className="comment-head">
                <b>{comment.author.name}</b>
                <time dateTime={comment.createdAt}>{formatSeoulDateTime(comment.createdAt)}</time>
                {comment.canDelete && (
                  <button type="button" className="icon-button" aria-label={`${comment.author.name} 님의 댓글 지우기`} onClick={() => void remove(comment)}>
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
              <p>
                {splitMentions(comment.content, members).map((part, index) => (
                  part.mention ? <mark key={index} className="comment-mention">{part.text}</mark> : part.text
                ))}
              </p>
            </li>
          ))}
        </ul>
      )}
      <form className="comment-form" onSubmit={(event) => void submit(event)}>
        {listOpen && <MentionPicker members={options} activeIndex={highlighted} onPick={pickMention} />}
        <textarea
          ref={inputRef}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart);
            setActiveIndex(0);
            // 닫아 둔 @ 를 지웠으면(새로 쓴 @ 포함) 다시 띄운다.
            if (dismissedAt !== null && event.target.value[dismissedAt] !== "@") setDismissedAt(null);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={onInputKey}
          placeholder="댓글 남기기 (@로 멤버 부르기)"
          aria-label="댓글"
          role="combobox"
          aria-expanded={listOpen}
          aria-controls={MENTION_LIST_ID}
          aria-autocomplete="list"
          aria-activedescendant={listOpen ? mentionOptionId(options[highlighted].id) : undefined}
          maxLength={2000}
          rows={2}
        />
        <button className="primary-button compact" disabled={!text.trim()} aria-label="댓글 남기기"><Send size={16} aria-hidden="true" /> 남기기</button>
      </form>
    </section>
  );
}
