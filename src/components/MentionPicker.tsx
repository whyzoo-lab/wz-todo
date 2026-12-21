"use client";

import type { MentionMember } from "@/lib/mentions";

export const MENTION_LIST_ID = "comment-mention-list";
export const mentionOptionId = (memberId: string) => `comment-mention-${memberId}`;

/**
 * 댓글 입력칸 위에 뜨는 멤버 목록. 키보드는 입력칸이 맡고 여기서는 그리기와 누르기만 한다.
 * 누를 때 입력칸의 초점을 뺏지 않으려고 mousedown 에서 막는다(폰 키보드가 내려가지 않게).
 */
export function MentionPicker({ members, activeIndex, onPick }: {
  members: MentionMember[]; activeIndex: number; onPick(member: MentionMember): void;
}) {
  return (
    <ul id={MENTION_LIST_ID} className="mention-picker" role="listbox" aria-label="부를 멤버">
      {members.map((member, index) => (
        <li
          key={member.id}
          id={mentionOptionId(member.id)}
          role="option"
          aria-selected={index === activeIndex}
          className={index === activeIndex ? "is-active" : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(member)}
        >
          {member.name}
        </li>
      ))}
    </ul>
  );
}
