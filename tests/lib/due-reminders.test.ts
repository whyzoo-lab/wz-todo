import { beforeEach, expect, test } from "vitest";
import { all } from "@/lib/db";
import { dueDigest, dueReminderSlot, runDueReminders } from "@/lib/due-reminders";
import { notifyDueDigest } from "@/lib/notify";
import { setDueReminders, updateUser } from "@/lib/users";
import { insertRawTask, makeProject, makeUser, resetDb } from "../helpers/db";

const kst = (iso: string) => dueReminderSlot(new Date(iso));

// 2026-11-03 은 화요일, 11-06 은 금요일. 서울 = UTC+9.
test("dueReminderSlot: 아침 창", () => {
  expect(kst("2026-11-02T23:59:00.000Z")).toBeNull(); // 화 08:59
  expect(kst("2026-11-03T00:00:00.000Z")).toMatchObject({
    key: "due:2026-11-03:morning", kind: "morning", today: "2026-11-03", from: "2026-10-27", to: "2026-11-03", untilMonday: false,
  }); // 화 09:00
  expect(kst("2026-11-03T02:59:00.000Z")?.kind).toBe("morning"); // 화 11:59
  expect(kst("2026-11-03T03:00:00.000Z")).toBeNull(); // 화 12:00
});

test("dueReminderSlot: 저녁 창", () => {
  expect(kst("2026-11-03T08:59:00.000Z")).toBeNull(); // 화 17:59
  expect(kst("2026-11-03T09:00:00.000Z")).toMatchObject({ key: "due:2026-11-03:evening", kind: "evening", from: "2026-11-04", to: "2026-11-04", untilMonday: false });
  expect(kst("2026-11-03T11:59:00.000Z")?.kind).toBe("evening"); // 화 20:59
  expect(kst("2026-11-03T12:00:00.000Z")).toBeNull(); // 화 21:00
});

test("dueReminderSlot: 금요일 저녁은 월요일까지, 주말은 없음", () => {
  expect(kst("2026-11-06T09:00:00.000Z")).toMatchObject({ from: "2026-11-07", to: "2026-11-09", untilMonday: true });
  expect(kst("2026-11-07T00:00:00.000Z")).toBeNull(); // 토 09:00
  expect(kst("2026-11-08T09:00:00.000Z")).toBeNull(); // 일 18:00
});

const morning = dueReminderSlot(new Date("2026-11-03T00:00:00.000Z"))!;
const evening = dueReminderSlot(new Date("2026-11-03T09:00:00.000Z"))!;
const friday = dueReminderSlot(new Date("2026-11-06T09:00:00.000Z"))!;

test("dueDigest: 아침, 오늘 + 지난", () => {
  expect(dueDigest(morning, [
    { title: "옛일", dueDate: "2026-11-01" }, { title: "보고서", dueDate: "2026-11-03" }, { title: "회의", dueDate: "2026-11-03" },
  ])).toEqual({ title: "오늘 마감", body: "오늘 마감 2건 · 지난 마감 1건: ‘보고서’ 외 2건" });
});

test("dueDigest: 한 건이면 '외'가 없다", () => {
  expect(dueDigest(morning, [{ title: "보고서", dueDate: "2026-11-03" }]).body).toBe("오늘 마감 1건: ‘보고서’");
});

test("dueDigest: 지난 마감뿐이면 제목도 지난 마감", () => {
  expect(dueDigest(morning, [{ title: "옛일", dueDate: "2026-11-01" }])).toEqual({ title: "지난 마감", body: "지난 마감 1건: ‘옛일’" });
});

test("dueDigest: 저녁", () => {
  expect(dueDigest(evening, [{ title: "회의", dueDate: "2026-11-04" }, { title: "보고서", dueDate: "2026-11-04" }]))
    .toEqual({ title: "내일 마감", body: "2건: ‘보고서’ 외 1건" });
  expect(dueDigest(friday, [{ title: "보고서", dueDate: "2026-11-09" }]).title).toBe("다음 주 월요일까지 마감");
});

test("dueDigest: 대표 제목은 40자에서 자른다", () => {
  const body = dueDigest(morning, [{ title: "가".repeat(200), dueDate: "2026-11-03" }]).body;
  expect(body).toBe(`오늘 마감 1건: ‘${"가".repeat(40)}…’`);
});

// 보내기 -------------------------------------------------------------------------------

const NOW = new Date("2026-11-03T00:00:00.000Z"); // 화 09:00
const TODAY = "2026-11-03";

beforeEach(resetDb);

const dueRows = () => all<{ user_id: string; kind: string; project_id: string | null; actor_id: string | null; link: string; group_key: string; body: string }>(
  "SELECT user_id, kind, project_id, actor_id, link, group_key, body FROM notifications WHERE kind = 'due'",
);
const dueUsers = async () => (await dueRows()).map((row) => row.user_id).sort();

test("runDueReminders: 사람마다 한 통, 프로젝트를 묶는다", async () => {
  const me = await makeUser();
  const first = await makeProject(me);
  const second = await makeProject(me);
  await insertRawTask({ projectId: first.projectId, stageId: first.stageIds.todo, authorId: me.id, title: "보고서", dueDate: TODAY, assigneeIds: [me.id] });
  await insertRawTask({ projectId: second.projectId, stageId: second.stageIds.todo, authorId: me.id, title: "회의", dueDate: TODAY, assigneeIds: [me.id] });

  expect(await runDueReminders(NOW)).toBe(1);
  expect(await dueRows()).toEqual([{
    user_id: me.id, kind: "due", project_id: null, actor_id: null, link: "/me",
    group_key: `due:${me.id}:2026-11-03:morning`, body: "오늘 마감 2건: ‘보고서’ 외 1건",
  }]);
});

test("runDueReminders: 담당자, 담당 없음이면 작성자, 비활성 담당자뿐이면 작성자", async () => {
  const author = await makeUser();
  const assignee = await makeUser();
  const gone = await makeUser();
  const loner = await makeUser();
  const { projectId, stageIds } = await makeProject(author, [assignee, gone, loner]);
  const base = { projectId, stageId: stageIds.todo, dueDate: TODAY };
  await insertRawTask({ ...base, authorId: author.id, assigneeIds: [assignee.id] }); // 담당자에게만
  await insertRawTask({ ...base, authorId: loner.id }); // 담당 없음 → 작성자
  await insertRawTask({ ...base, authorId: author.id, assigneeIds: [gone.id] }); // 비활성뿐 → 작성자
  await updateUser(gone.id, { status: "disabled" });

  await runDueReminders(NOW);
  expect(await dueUsers()).toEqual([author.id, assignee.id, loner.id].sort());
});

test("runDueReminders: 끝낸 일·지운 일·멤버 아님·비활성·알림 끔·8일 지남은 빠진다", async () => {
  const owner = await makeUser();
  const out = await makeUser();
  const off = await makeUser();
  const disabled = await makeUser();
  const { projectId, stageIds } = await makeProject(owner, [off, disabled]);
  const base = { projectId, stageId: stageIds.todo, authorId: owner.id };
  await insertRawTask({ ...base, dueDate: TODAY, assigneeIds: [owner.id], completedAt: "2026-11-02T00:00:00.000Z" });
  await insertRawTask({ ...base, dueDate: TODAY, assigneeIds: [owner.id], deletedAt: "2026-11-02T00:00:00.000Z" });
  await insertRawTask({ ...base, dueDate: "2026-10-26", assigneeIds: [owner.id] }); // 8일 지남
  await insertRawTask({ ...base, dueDate: TODAY, assigneeIds: [out.id] }); // 멤버 아님
  await insertRawTask({ ...base, dueDate: TODAY, assigneeIds: [off.id] });
  await insertRawTask({ ...base, dueDate: TODAY, assigneeIds: [disabled.id] });
  await setDueReminders(off.id, false);
  await updateUser(disabled.id, { status: "disabled" });

  // 비활성 담당자의 일은 작성자에게 간다 — 그 한 건만 남는다.
  expect(await runDueReminders(NOW)).toBe(1);
  expect(await dueRows()).toMatchObject([{ user_id: owner.id, body: "오늘 마감 1건: ‘할 일’" }]);
});

test("runDueReminders: 7일 지난 일은 아직 들어간다", async () => {
  const me = await makeUser();
  const { projectId, stageIds } = await makeProject(me);
  await insertRawTask({ projectId, stageId: stageIds.todo, authorId: me.id, title: "옛일", dueDate: "2026-10-27", assigneeIds: [me.id] });
  await runDueReminders(NOW);
  expect(await dueRows()).toMatchObject([{ body: "지난 마감 1건: ‘옛일’" }]);
});

test("runDueReminders: 멤버가 아닌 사이트 관리자는 받지 않는다", async () => {
  const owner = await makeUser();
  const admin = await makeUser({ role: "admin" });
  const { projectId, stageIds } = await makeProject(owner);
  await insertRawTask({ projectId, stageId: stageIds.todo, authorId: admin.id, dueDate: TODAY });
  expect(await runDueReminders(NOW)).toBe(0);
});

test("runDueReminders: 두 번 돌려도 한 통", async () => {
  const me = await makeUser();
  const { projectId, stageIds } = await makeProject(me);
  await insertRawTask({ projectId, stageId: stageIds.todo, authorId: me.id, dueDate: TODAY, assigneeIds: [me.id] });
  expect(await runDueReminders(NOW)).toBe(1);
  expect(await runDueReminders(NOW)).toBe(0);
  expect(await all("SELECT key FROM scheduled_runs")).toEqual([{ key: "due:2026-11-03:morning" }]);
});

test("runDueReminders: 슬롯이 끝난 뒤 대상이 된 일은 그 슬롯에 보내지 않는다", async () => {
  const me = await makeUser();
  const { projectId, stageIds } = await makeProject(me);
  await runDueReminders(NOW); // 대상이 없어도 슬롯은 끝난다
  await insertRawTask({ projectId, stageId: stageIds.todo, authorId: me.id, dueDate: TODAY, assigneeIds: [me.id] });
  expect(await runDueReminders(new Date("2026-11-03T01:30:00.000Z"))).toBe(0); // 10:30
});

test("runDueReminders: 도중에 실패한 슬롯은 못 받은 사람에게만", async () => {
  const done = await makeUser();
  const left = await makeUser();
  const { projectId, stageIds } = await makeProject(done, [left]);
  const base = { projectId, stageId: stageIds.todo, authorId: done.id, dueDate: TODAY };
  await insertRawTask({ ...base, assigneeIds: [done.id] });
  await insertRawTask({ ...base, assigneeIds: [left.id] });
  // 끝났다는 기록 없이 한 사람만 받은 상태.
  await notifyDueDigest({ userId: done.id, groupKey: `due:${done.id}:2026-11-03:morning`, title: "오늘 마감", body: "앞선 알림", at: NOW });

  expect(await runDueReminders(NOW)).toBe(1);
  expect(await dueUsers()).toEqual([done.id, left.id].sort());
});

test("runDueReminders: 슬롯 밖이면 아무것도 하지 않는다", async () => {
  const me = await makeUser();
  const { projectId, stageIds } = await makeProject(me);
  await insertRawTask({ projectId, stageId: stageIds.todo, authorId: me.id, dueDate: "2026-11-07", assigneeIds: [me.id] });
  expect(await runDueReminders(new Date("2026-11-07T00:00:00.000Z"))).toBe(0); // 토 09:00
  expect(await all("SELECT key FROM scheduled_runs")).toEqual([]);
});

test("notifyDueDigest: 같은 group_key 는 두 번째부터 아무것도 내지 않는다", async () => {
  const me = await makeUser();
  const input = { userId: me.id, groupKey: "due:x", title: "오늘 마감", body: "본문", at: NOW };
  const first = await notifyDueDigest(input);
  expect(first.push.map((job) => job.userId)).toEqual([me.id]);
  expect(first.touched[0].notification).toMatchObject({ kind: "due", projectId: null, link: "/me", read: false });
  expect(await notifyDueDigest(input)).toEqual({ push: [], touched: [] });
});
