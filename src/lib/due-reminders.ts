import { addDays, seoulHour, todayInSeoul, weekdayOf } from "@/lib/dates";
import { all, get, run } from "@/lib/db";
import { TASK_OWNERS_SQL } from "@/lib/my-tasks";
import { deliver, notifyDueDigest } from "@/lib/notify";

// 마감 알림: 평일 아침·저녁에 사람마다 한 통으로 묶어 보낸다. next/headers 를 쓰지 않는다.
// 정해진 시각에 한 번 도는 슬롯이고, 서버가 그 시각에 꺼져 있었으면 창(3시간) 안에서만 뒤늦게 돈다 — 밤중에 푸시가 가지 않게.

const MORNING_HOUR = 9;
const EVENING_HOUR = 18;
/** 슬롯이 돌 수 있는 시간(시작 시각부터). */
const SLOT_WINDOW_HOURS = 3;
/** 아침 알림에 넣는 지난 마감의 한계. 넘기면 화면에는 남고 알림만 그친다(매일 같은 일로 푸시가 오면 푸시를 끈다). */
const OVERDUE_DAYS = 7;
const FRIDAY = 5;
const DIGEST_TITLE_MAX = 40;

/** from·to 는 알림에 담을 마감일의 포함 범위. key 는 이 슬롯이 끝났다는 기록(scheduled_runs)의 키. */
export type DueSlot = { key: string; kind: "morning" | "evening"; today: string; from: string; to: string; untilMonday: boolean };

/** 지금이 도는 슬롯 안이면 그 슬롯, 아니면(주말·창 밖) null. 시각은 서울 기준이다. */
export function dueReminderSlot(now: Date): DueSlot | null {
  const today = todayInSeoul(now);
  const weekday = weekdayOf(today);
  if (weekday === 0 || weekday === 6) return null;
  const hour = seoulHour(now);
  const inWindow = (start: number) => hour >= start && hour < start + SLOT_WINDOW_HOURS;
  if (inWindow(MORNING_HOUR)) {
    return { key: `due:${today}:morning`, kind: "morning", today, from: addDays(today, -OVERDUE_DAYS), to: today, untilMonday: false };
  }
  if (inWindow(EVENING_HOUR)) {
    const untilMonday = weekday === FRIDAY;
    return { key: `due:${today}:evening`, kind: "evening", today, from: addDays(today, 1), to: addDays(today, untilMonday ? 3 : 1), untilMonday };
  }
  return null;
}

const titleOf = (title: string) => (title.length > DIGEST_TITLE_MAX ? `${title.slice(0, DIGEST_TITLE_MAX)}…` : title);

/** 대표 제목과 나머지 수: `‘보고서’ 외 2건`, 한 건이면 `‘보고서’`. */
function summary(tasks: { title: string }[]): string {
  const first = `‘${titleOf(tasks[0].title)}’`;
  return tasks.length > 1 ? `${first} 외 ${tasks.length - 1}건` : first;
}

/** 한 사람에게 보낼 묶음 문구. tasks 는 슬롯 범위 안의 일이고 하나 이상이다. 대표는 오늘 마감 → 지난 마감, 같으면 마감일 → 제목 순. */
export function dueDigest(slot: DueSlot, tasks: { title: string; dueDate: string }[]): { title: string; body: string } {
  const isToday = (task: { dueDate: string }) => task.dueDate === slot.today;
  const ordered = [...tasks].sort((x, y) =>
    Number(isToday(y)) - Number(isToday(x)) || x.dueDate.localeCompare(y.dueDate) || x.title.localeCompare(y.title));
  if (slot.kind === "evening") {
    return { title: slot.untilMonday ? "다음 주 월요일까지 마감" : "내일 마감", body: `${ordered.length}건: ${summary(ordered)}` };
  }
  const todayCount = ordered.filter(isToday).length;
  const overdueCount = ordered.length - todayCount;
  const counts = [todayCount > 0 ? `오늘 마감 ${todayCount}건` : null, overdueCount > 0 ? `지난 마감 ${overdueCount}건` : null].filter(Boolean);
  return { title: todayCount > 0 ? "오늘 마감" : "지난 마감", body: `${counts.join(" · ")}: ${summary(ordered)}` };
}

/**
 * 지금 슬롯을 돌리고 새로 만든 알림 수를 돌려준다. 슬롯 밖이거나 이미 끝난 슬롯이면 아무것도 하지 않는다 —
 * 그래서 슬롯이 끝난 뒤 대상이 된 일(10:30 에 맡은 오늘 마감)은 담당 지정 알림만 받고 다음 슬롯까지 기다린다.
 * 끝났다는 기록은 맨 끝에 남긴다: 도중에 죽으면 다음 틱이 다시 돌고, 이미 받은 사람은 notifyDueDigest 가 건너뛴다.
 * 사람마다 바로 전달해서, 죽더라도 알림을 받은 사람은 푸시까지 받은 상태로 남는다.
 */
export async function runDueReminders(now: Date): Promise<number> {
  const slot = dueReminderSlot(now);
  if (!slot) return 0;
  if (await get("SELECT 1 AS found FROM scheduled_runs WHERE key = ?", slot.key)) return 0;

  const rows = await all<{ user_id: string; title: string; due_date: string }>(
    `SELECT mine.user_id, t.title, t.due_date
       FROM (${TASK_OWNERS_SQL}) mine
       JOIN tasks t ON t.id = mine.task_id
       JOIN project_members m ON m.project_id = t.project_id AND m.user_id = mine.user_id
       JOIN users u ON u.id = mine.user_id
      WHERE u.status = 'active' AND u.due_reminders = 1
        AND t.deleted_at IS NULL AND t.completed_at IS NULL AND t.due_date >= ? AND t.due_date <= ?`,
    slot.from, slot.to,
  );
  const byUser = new Map<string, { title: string; dueDate: string }[]>();
  for (const row of rows) {
    byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), { title: row.title, dueDate: row.due_date }]);
  }

  let sent = 0;
  for (const [userId, tasks] of byUser) {
    const digest = dueDigest(slot, tasks);
    const result = await notifyDueDigest({ userId, groupKey: `due:${userId}:${slot.today}:${slot.kind}`, ...digest, at: now });
    if (result.touched.length === 0) continue;
    sent += 1;
    await deliver(result);
  }
  await run("INSERT INTO scheduled_runs (key, finished_at) VALUES (?, ?) ON CONFLICT DO NOTHING", slot.key, now.toISOString());
  return sent;
}
