import { get, run } from "@/lib/db";
import type { ProjectAccess, TaskResult } from "@/lib/types";

// 오늘: 회원이 자기 "오늘" 묶음에 담은 할 일. 나만 보므로 활동 기록·알림·실시간 갱신을 만들지 않는다.
// 끝내거나 지워도 행은 두고 목록(listMyTasks)이 거른다 — 다시 열거나 복구하면 돌아온다. next/headers 를 쓰지 않는다.

/**
 * 이 할 일을 담거나 뺀다. 여러 번 해도 같다(멱등). 멤버만 — 멤버가 아닌 관리자의 내 할 일에는 그 프로젝트가 나오지 않는다.
 * 이 프로젝트의 지워지지 않은 할 일만 다룬다(삭제 표시된 것은 휴지통 — 관리자만 다룬다): 아니면 404. 담아 둔 채 지워진 행은 그대로 둔다.
 */
export async function setInMyDay(access: ProjectAccess, taskId: string, on: boolean, at: Date = new Date()): Promise<TaskResult> {
  const task = await get<{ id: string }>(
    "SELECT id FROM tasks WHERE id = ? AND project_id = ? AND deleted_at IS NULL", taskId, access.projectId,
  );
  if (!task) return { ok: false, status: 404, error: "할 일을 찾을 수 없습니다." };
  if (!access.membership) return { ok: false, status: 403, error: "프로젝트 멤버만 오늘에 담을 수 있습니다." };
  if (on) {
    await run(
      "INSERT INTO my_day_tasks (user_id, task_id, added_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
      access.user.id, taskId, at.toISOString(),
    );
  } else {
    await run("DELETE FROM my_day_tasks WHERE user_id = ? AND task_id = ?", access.user.id, taskId);
  }
  return { ok: true, value: undefined };
}
