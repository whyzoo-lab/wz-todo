import { EventEmitter } from "node:events";
import type { NotificationView } from "@/lib/types";

// 프로세스 내부 pub/sub. 앱 인스턴스 하나만 쓰는 구성을 전제로 한다.
// 채널: 프로젝트 `p:<id>`(화면 갱신 신호), 접속 표시 `v:<id>`(보는 사람이 바뀜, presence.ts), 회원 `u:<id>`(알림 내용),
// 회원 차단 `x:<id>`(그 회원의 열린 스트림을 닫는다).
const emitter = new EventEmitter();
emitter.setMaxListeners(0);

const projectChannel = (projectId: string) => `p:${projectId}`;
const presenceChannel = (projectId: string) => `v:${projectId}`;
const userChannel = (userId: string) => `u:${userId}`;
const revokeChannel = (userId: string) => `x:${userId}`;

export function notifyProject(projectId: string) {
  emitter.emit(projectChannel(projectId));
}

export function subscribeProject(projectId: string, listener: () => void) {
  emitter.on(projectChannel(projectId), listener);
  return () => {
    emitter.off(projectChannel(projectId), listener);
  };
}

export function notifyPresence(projectId: string) {
  emitter.emit(presenceChannel(projectId));
}

export function subscribePresence(projectId: string, listener: () => void) {
  emitter.on(presenceChannel(projectId), listener);
  return () => {
    emitter.off(presenceChannel(projectId), listener);
  };
}

export function notifyUser(userId: string, payload: NotificationView) {
  emitter.emit(userChannel(userId), payload);
}

export function subscribeUser(userId: string, listener: (payload: NotificationView) => void) {
  emitter.on(userChannel(userId), listener);
  return () => {
    emitter.off(userChannel(userId), listener);
  };
}

/** 이 회원이 연 실시간 스트림(회원·프로젝트 채널)을 모두 닫게 한다. 비활성으로 바꾼 뒤 부른다. */
export function revokeUserStreams(userId: string) {
  emitter.emit(revokeChannel(userId));
}

export function onUserRevoked(userId: string, listener: () => void) {
  emitter.on(revokeChannel(userId), listener);
  return () => {
    emitter.off(revokeChannel(userId), listener);
  };
}
