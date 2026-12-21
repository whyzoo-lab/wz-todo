import { avatarTone, initials } from "@/lib/board-view";
import type { UserRef } from "@/lib/types";

/**
 * 사람 동그라미 줄(머리글자 + 멤버 순서 색, 넘치면 "+n"). 할 일 줄의 담당자와 보드 머리의 접속 표시가 같이 쓴다.
 * 동그라미는 화면 읽기에서 숨긴다 — 이름은 감싸는 쪽이 aria-label 로 한 줄에 읽힌다.
 */
export function AvatarStack({ people, members, max }: { people: UserRef[]; members: { id: string }[]; max: number }) {
  const shown = people.slice(0, max);
  const extra = people.length - shown.length;
  return (
    <>
      {shown.map((person) => (
        <span key={person.id} className={`avatar avatar-tone-${avatarTone(members, person.id)}`} title={person.name} aria-hidden="true">{initials(person.name)}</span>
      ))}
      {extra > 0 && <span className="avatar avatar-more" aria-hidden="true">+{extra}</span>}
    </>
  );
}
