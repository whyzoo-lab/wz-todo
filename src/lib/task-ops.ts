// 할 일 완료 체크·"오늘에 담기"의 낙관적 반영 + 요청 + 실패 문구. 보드 목록(ProjectBoard)·할 일 시트(TaskSheet)·
// 내 할 일(MyTasks)이 같이 쓴다(체크리스트의 checklist-ops 와 같은 역할). 브라우저 쪽 순수 로직이다.
import { sendJson } from "@/lib/client-api";
import type { TaskView, UserRef } from "@/lib/types";

/** 화면에 먼저 보일 값(update), 서버 요청(request), 실패 문구(failMessage). */
export type TaskOp = { update(task: TaskView): TaskView; request(): Promise<Response>; failMessage: string };

/**
 * 지금 회원 — 완료한 사람으로 응답 전에 먼저 보인다. 멤버가 아닌 사이트 관리자는 멤버 목록에 이름이 없어 "나"로 보인다
 * (곧 다시 불러온 서버 값의 이름으로 바뀐다). 보드와 시트가 같은 값을 쓰도록 이 함수 하나로 만든다.
 */
export function boardActor(members: { id: string; name: string }[], userId: string): UserRef {
  const me = members.find((member) => member.id === userId);
  return { id: userId, name: me?.name ?? "나" };
}

/** 완료 체크·취소. */
export function completionOp(taskId: string, completed: boolean, actor: UserRef): TaskOp {
  return {
    update: (task) => ({ ...task, completedAt: completed ? new Date().toISOString() : null, completedBy: completed ? actor : null }),
    request: () => sendJson(`/api/tasks/${encodeURIComponent(taskId)}`, "PATCH", { completed }),
    failMessage: completed ? "할 일을 완료하지 못했습니다." : "완료를 취소하지 못했습니다.",
  };
}

/** 오늘에 담기·빼기(나만 보인다). */
export function todayOp(taskId: string, on: boolean): TaskOp {
  return {
    update: (task) => ({ ...task, inToday: on }),
    request: () => sendJson(`/api/tasks/${encodeURIComponent(taskId)}/today`, on ? "PUT" : "DELETE"),
    failMessage: on ? "오늘에 담지 못했습니다." : "오늘에서 빼지 못했습니다.",
  };
}

/** 보드 데이터에서 그 할 일만 바꾼다. */
export function updateTaskIn<T extends { tasks: TaskView[] }>(board: T, taskId: string, update: (task: TaskView) => TaskView): T {
  return { ...board, tasks: board.tasks.map((task) => (task.id === taskId ? update(task) : task)) };
}
