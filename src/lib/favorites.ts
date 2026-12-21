import { get, run } from "@/lib/db";
import type { ProjectAccess } from "@/lib/types";

// 프로젝트 즐겨찾기(별표) — 회원마다 따로. 들어갈 수 있는 프로젝트(멤버·사이트 관리자)만 라우트가 넘긴다.
// 멤버에서 빠져도 행은 남지만 listProjects 가 들어갈 수 있는 프로젝트만 보여 주므로 나오지 않는다(다시 들어오면 별표가 돌아온다).
// 프로젝트·회원이 지워지면 ON DELETE CASCADE 로 함께 지워진다. next/headers 를 쓰지 않는다.

/** 이 프로젝트를 보는 사람의 즐겨찾기를 켜거나 끈다. 여러 번 해도 같다(멱등). 활동 기록·알림은 남기지 않는다. */
export async function setProjectFavorite(access: ProjectAccess, on: boolean): Promise<void> {
  if (on) {
    await run(
      "INSERT INTO project_favorites (user_id, project_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
      access.user.id, access.projectId, new Date().toISOString(),
    );
  } else {
    await run("DELETE FROM project_favorites WHERE user_id = ? AND project_id = ?", access.user.id, access.projectId);
  }
}

export async function isProjectFavorite(userId: string, projectId: string): Promise<boolean> {
  return Boolean(await get("SELECT 1 AS found FROM project_favorites WHERE user_id = ? AND project_id = ?", userId, projectId));
}
