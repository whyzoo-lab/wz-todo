import { notifyPresence } from "@/lib/events";
import type { UserRef } from "@/lib/types";

// 지금 이 프로젝트 보드를 열어 둔 사람(접속 표시). 프로젝트 실시간 스트림(SSE)이 열려 있는 동안을 "보고 있다"로 친다.
// 프로세스 메모리에만 둔다 — events.ts 처럼 앱 인스턴스 하나를 전제로 한다(서버리스에서는 스트림이 꺼져 표시도 없다).
// 한 사람이 탭을 여러 개 열면 스트림 수를 세어, 마지막 탭을 닫을 때 빠진다. 사람이 들고 날 때만 프로젝트에 알린다.
const rooms = new Map<string, Map<string, { name: string; streams: number }>>();

/** 이 프로젝트를 보고 있는 사람들(먼저 들어온 순). */
export function presentUsers(projectId: string): UserRef[] {
  return [...(rooms.get(projectId) ?? new Map()).entries()].map(([id, viewer]) => ({ id, name: viewer.name }));
}

/** 스트림 하나가 열렸다. 돌려주는 함수를 스트림이 닫힐 때 한 번 부른다(두 번 불러도 한 번만 빠진다). */
export function joinPresence(projectId: string, user: UserRef): () => void {
  let room = rooms.get(projectId);
  if (!room) {
    room = new Map();
    rooms.set(projectId, room);
  }
  const viewer = room.get(user.id);
  if (viewer) viewer.streams += 1;
  else {
    room.set(user.id, { name: user.name, streams: 1 });
    notifyPresence(projectId);
  }

  let left = false;
  return () => {
    if (left) return;
    left = true;
    const current = rooms.get(projectId);
    const entry = current?.get(user.id);
    if (!current || !entry) return;
    entry.streams -= 1;
    if (entry.streams > 0) return;
    current.delete(user.id);
    if (current.size === 0) rooms.delete(projectId);
    notifyPresence(projectId);
  };
}
