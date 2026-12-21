import { expect, test } from "vitest";
import { formatSeoulDate, formatSeoulDateTime, formatSeoulTime, seoulDayLabel, seoulHour, weekdayOf } from "@/lib/dates";

test("formatSeoulDateTime: Seoul wall clock, 24h, year only when not this year", () => {
  const now = new Date("2026-10-26T09:00:00.000Z");
  // 05:03Z = 서울 14:03
  expect(formatSeoulDateTime("2026-10-26T05:03:00.000Z", now)).toBe("10월 26일 14:03");
  // 서울 자정을 넘기면 다음 날
  expect(formatSeoulDateTime("2026-10-26T15:30:00.000Z", now)).toBe("10월 27일 00:30");
  // 연도도 서울 기준: UTC 로는 작년이지만 서울로는 올해
  expect(formatSeoulDateTime("2025-12-31T23:59:00.000Z", now)).toBe("1월 1일 08:59");
  expect(formatSeoulDateTime("2025-03-01T00:00:00.000Z", now)).toBe("2025년 3월 1일 09:00");
});

test("formatSeoulTime: 서울 시각 24시간제", () => {
  expect(formatSeoulTime("2026-10-31T05:03:00.000Z")).toBe("14:03");
});

test("seoulDayLabel: 오늘·어제·이번 해·다른 해", () => {
  const now = new Date("2026-10-31T03:00:00.000Z");
  expect(seoulDayLabel("2026-10-31T00:10:00.000Z", now)).toBe("오늘");
  expect(seoulDayLabel("2026-10-30T14:59:00.000Z", now)).toBe("어제"); // 서울 10월 30일 23:59
  expect(seoulDayLabel("2026-10-28T03:00:00.000Z", now)).toBe("10월 28일");
  expect(seoulDayLabel("2025-03-01T03:00:00.000Z", now)).toBe("2025년 3월 1일");
});

test("seoulHour: 서울 시(0~23)", () => {
  expect(seoulHour(new Date("2026-11-03T00:00:00.000Z"))).toBe(9);
  expect(seoulHour(new Date("2026-11-02T15:00:00.000Z"))).toBe(0); // 서울 자정
});

test("weekdayOf: 0 = 일요일", () => {
  expect(weekdayOf("2026-11-01")).toBe(0);
  expect(weekdayOf("2026-11-03")).toBe(2);
  expect(weekdayOf("2026-11-07")).toBe(6);
});

test("formatSeoulDate: 서울 날짜, 연도까지(가입일)", () => {
  expect(formatSeoulDate("2026-10-26T05:03:00.000Z")).toBe("2026년 10월 26일");
  // UTC 로는 전날이지만 서울로는 다음 날
  expect(formatSeoulDate("2025-12-31T23:59:00.000Z")).toBe("2026년 1월 1일");
});
