import { all } from "@/lib/db";
import { dueBucket, todayInSeoul } from "@/lib/dates";
import { listTaskViews } from "@/lib/project-data";
import type { DueBucket, MemberRole, MyTaskRow, ProjectAccess, SessionUser, TaskView } from "@/lib/types";

// 내 할 일: 내가 멤버인 프로젝트에서 내 몫이거나 내가 오늘에 담은, 끝나지 않고 지워지지 않은 할 일.
// next/headers 를 쓰지 않는다.

const BUCKET_ORDER: Record<DueBucket, number> = { overdue: 0, today: 1, week: 2, later: 3, none: 4 };

/** 승인된(active) 담당자가 있는 할 일인가 — 비활성화해도 담당 지정은 남으므로 회원 상태까지 본다. */
const HAS_ACTIVE_ASSIGNEE_SQL = "EXISTS (SELECT 1 FROM task_assignees x JOIN users xu ON xu.id = x.user_id AND xu.status = 'active' WHERE x.task_id = t.id)";

/**
 * 할 일을 챙길 사람 `(task_id, user_id)`: 승인된 담당자, 없으면(마감이 있는 일만) 작성자 — 빠른 추가로 만든 일은 대개 담당자가 없어서
 * 이 규칙이 없으면 마감을 아무도 챙기지 않는다. 마감 알림(due-reminders.ts)도 같은 기준을 쓴다. 멤버 여부·완료·삭제는 부르는 쪽이 거른다.
 */
export const TASK_OWNERS_SQL = `
  SELECT a.task_id, a.user_id FROM task_assignees a JOIN users au ON au.id = a.user_id AND au.status = 'active'
  UNION
  SELECT t.id AS task_id, t.author_id AS user_id FROM tasks t WHERE t.due_date IS NOT NULL AND NOT ${HAS_ACTIVE_ASSIGNEE_SQL}`;

type Row = {
  id: string; project_id: string; project_title: string; stage_name: string; due_date: string | null; position: number; role: MemberRole;
  unassigned: number;
};

/**
 * 지남 → 오늘 → 이번 주 → 나중 → 없음 순, 같은 묶음 안에서는 마감일(빠른 것 먼저) → position 순.
 * "오늘" 은 서울 달력으로 now 가 속한 날이다. 멤버가 아닌 프로젝트(예: 빠진 뒤 남은 지정)의 할 일은 싣지 않는다.
 */
export async function listMyTasks(user: SessionUser, now: Date): Promise<MyTaskRow[]> {
  const today = todayInSeoul(now);
  const rows = await all<Row>(
    `SELECT t.id, t.project_id, p.title AS project_title, s.name AS stage_name, t.due_date, t.position, m.role,
            CASE WHEN ${HAS_ACTIVE_ASSIGNEE_SQL} THEN 0 ELSE 1 END AS unassigned
       FROM (${TASK_OWNERS_SQL} UNION SELECT task_id, user_id FROM my_day_tasks) mine
       JOIN tasks t ON t.id = mine.task_id
       JOIN projects p ON p.id = t.project_id
       JOIN stages s ON s.id = t.stage_id
       JOIN project_members m ON m.project_id = t.project_id AND m.user_id = mine.user_id
      WHERE mine.user_id = ? AND t.deleted_at IS NULL AND t.completed_at IS NULL`,
    user.id,
  );

  // 화면용 할 일(권한 포함)은 프로젝트별로 한 번씩 만든다.
  const views = new Map<string, TaskView>();
  const byProject = new Map<string, Row[]>();
  for (const row of rows) byProject.set(row.project_id, [...(byProject.get(row.project_id) ?? []), row]);
  for (const [projectId, projectRows] of byProject) {
    const access: ProjectAccess = { projectId, user, membership: projectRows[0].role, isSiteAdmin: user.role === "admin" };
    for (const view of await listTaskViews(access, projectRows.map((row) => row.id))) views.set(view.id, view);
  }

  return rows
    .flatMap((row) => {
      const task = views.get(row.id);
      return task
        ? [{ row, bucket: dueBucket(row.due_date, today), item: { task, projectId: row.project_id, projectTitle: row.project_title, stageName: row.stage_name } }]
        : [];
    })
    .sort((x, y) =>
      BUCKET_ORDER[x.bucket] - BUCKET_ORDER[y.bucket]
      || (x.row.due_date ?? "").localeCompare(y.row.due_date ?? "")
      || x.row.position - y.row.position
      || x.row.project_title.localeCompare(y.row.project_title)
      || x.row.id.localeCompare(y.row.id))
    .map(({ row, bucket, item }): MyTaskRow => ({ ...item, bucket, unassigned: Number(row.unassigned) === 1 }));
}
