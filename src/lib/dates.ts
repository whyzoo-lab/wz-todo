import type { DueBucket } from "@/lib/types";

// 날짜(마감일·"오늘")는 모두 Asia/Seoul 기준의 `YYYY-MM-DD` 문자열이다. 서버 프로세스의 TZ 에 기대지 않는다.

const seoulDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });

/** 서울 달력으로 now 가 속한 날(`YYYY-MM-DD`). */
export function todayInSeoul(now: Date): string {
  return seoulDay.format(now);
}

const seoulClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** ISO 시각을 서울 시각 `10월 26일 14:03` 으로(now 와 다른 해면 `2025년 3월 1일 09:00`). */
export function formatSeoulDateTime(iso: string, now: Date = new Date()): string {
  const parts = Object.fromEntries(seoulClock.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  const thisYear = todayInSeoul(now).slice(0, 4);
  const date = `${Number(parts.month)}월 ${Number(parts.day)}일 ${parts.hour}:${parts.minute}`;
  return parts.year === thisYear ? date : `${parts.year}년 ${date}`;
}

/** ISO 시각의 서울 날짜 `2026년 10월 26일`(언제나 연도까지 — 가입일처럼 오래된 날짜에 쓴다). */
export function formatSeoulDate(iso: string): string {
  const [year, month, day] = todayInSeoul(new Date(iso)).split("-").map(Number);
  return `${year}년 ${month}월 ${day}일`;
}

/** `YYYY-MM-DD` 에 days 일을 더한(음수면 뺀) 날. 달력 계산이라 시간대와 무관하다. */
export function addDays(ymd: string, days: number): string {
  const [year, month, day] = ymd.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** now 의 서울 시(0~23). */
export function seoulHour(now: Date): number {
  const hour = seoulClock.formatToParts(now).find((part) => part.type === "hour")?.value;
  return Number(hour);
}

/** `YYYY-MM-DD` 의 요일(0 = 일요일). 달력 계산이라 시간대와 무관하다. */
export function weekdayOf(ymd: string): number {
  const [year, month, day] = ymd.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** ISO 시각의 서울 시:분 `14:03`. */
export function formatSeoulTime(iso: string): string {
  const parts = Object.fromEntries(seoulClock.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  return `${parts.hour}:${parts.minute}`;
}

/** ISO 시각이 속한 서울 날을 묶음 제목으로: 오늘 · 어제 · `10월 28일`(now 와 다른 해면 `2025년 3월 1일`). */
export function seoulDayLabel(iso: string, now: Date = new Date()): string {
  const day = todayInSeoul(new Date(iso));
  const today = todayInSeoul(now);
  if (day === today) return "오늘";
  if (day === addDays(today, -1)) return "어제";
  const [year, month, date] = day.split("-").map(Number);
  const label = `${month}월 ${date}일`;
  return day.slice(0, 4) === today.slice(0, 4) ? label : `${year}년 ${label}`;
}

/** 마감일이 오늘 기준 어디에 놓이는지: 지남 / 오늘 / 이번 주(내일~6일 뒤) / 나중 / 없음. */
export function dueBucket(due: string | null, today: string): DueBucket {
  if (!due) return "none";
  if (due < today) return "overdue";
  if (due === today) return "today";
  return due <= addDays(today, 6) ? "week" : "later";
}
