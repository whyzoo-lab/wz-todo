"use client";

import { AvatarStack } from "@/components/AvatarStack";
import type { MemberView, UserRef } from "@/lib/types";

const MAX_SHOWN = 4;

/**
 * 지금 이 보드를 함께 보고 있는 다른 사람들(앱 머리 가운데). 아무도 없으면 그리지 않는다.
 * 색은 할 일 줄의 담당자 동그라미와 같다(멤버 순서). 이름은 마우스를 올리면 보이고 화면 읽기에는 한 줄로 읽힌다.
 */
export function PresenceAvatars({ users, members }: { users: UserRef[]; members: MemberView[] }) {
  if (users.length === 0) return null;
  const names = users.map((user) => user.name).join(", ");
  return (
    <div className="presence" role="status" aria-label={`지금 함께 보는 사람 ${users.length}명: ${names}`} title={`지금 함께 보는 사람: ${names}`}>
      <span className="presence-dot" aria-hidden="true" />
      <span className="presence-avatars" aria-hidden="true">
        <AvatarStack people={users} members={members} max={MAX_SHOWN} />
      </span>
    </div>
  );
}
