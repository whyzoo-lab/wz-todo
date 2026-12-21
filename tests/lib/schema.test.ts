import { afterEach, beforeEach, expect, test } from "vitest";
import { all, getDriver, run } from "@/lib/db";
import { applySchema } from "@/lib/schema";
import { resetDb } from "../helpers/db";

const ENV_KEYS = ["ADMIN_EMAIL", "ADMIN_PASSWORD"] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  await resetDb();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

test("schema creates every table", async () => {
  const d = await getDriver();
  for (const t of ["users", "projects", "project_members", "stages", "files", "tasks", "task_assignees",
    "task_checklist_items", "task_revisions", "task_comments", "project_messages", "notifications",
    "push_subscriptions", "audit_logs", "project_snapshots", "presence", "rate_limits", "project_invitations", "invitation_mail_log",
    "project_labels", "task_labels", "project_favorites", "my_day_tasks", "scheduled_runs"])
    expect((await d.columns(t)).length).toBeGreaterThan(0);
});

test("an invitation_mail_log made before inviter_id existed gets the column (additive, idempotent)", async () => {
  const d = await getDriver();
  await d.exec("DROP TABLE IF EXISTS invitation_mail_log");
  await d.exec("CREATE TABLE invitation_mail_log (email TEXT NOT NULL, sent_at TEXT NOT NULL)");
  await d.run("INSERT INTO invitation_mail_log (email, sent_at) VALUES (?, ?)", ["old@example.com", "2026-10-27T00:00:00.000Z"]);
  await applySchema(d);
  await applySchema(d);
  expect(await d.columns("invitation_mail_log")).toContain("inviter_id");
  expect(await d.all("SELECT email, inviter_id FROM invitation_mail_log", [])).toEqual([{ email: "old@example.com", inviter_id: null }]);
});

test("task_revisions made before labels existed gets a nullable labels_json column (additive, idempotent)", async () => {
  const d = await getDriver();
  await d.exec("ALTER TABLE task_revisions DROP COLUMN labels_json");
  expect(await d.columns("task_revisions")).not.toContain("labels_json");
  await applySchema(d);
  await applySchema(d);
  expect(await d.columns("task_revisions")).toContain("labels_json");
});

test("users made before session versions get session_version = 0 and keep their rows (additive, idempotent)", async () => {
  const d = await getDriver();
  const at = "2026-10-27T00:00:00.000Z";
  await d.run(
    "INSERT INTO users (id, email, name, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'member', 'active', ?, ?)",
    ["old-user", "old@example.com", "예전 회원", "hash", at, at],
  );
  await d.exec("ALTER TABLE users DROP COLUMN session_version");
  expect(await d.columns("users")).not.toContain("session_version");
  await applySchema(d);
  await applySchema(d);
  expect(await d.columns("users")).toContain("session_version");
  const rows = (await d.all("SELECT email, session_version FROM users", [])) as { email: string; session_version: number }[];
  expect(rows.map((row) => [row.email, Number(row.session_version)])).toEqual([["old@example.com", 0]]);
});

test("adding session_version starts non-active members at 1 (only when the column is newly added)", async () => {
  const d = await getDriver();
  const at = "2026-10-27T00:00:00.000Z";
  for (const [id, status] of [["u-active", "active"], ["u-pending", "pending"], ["u-disabled", "disabled"]]) {
    await d.run(
      "INSERT INTO users (id, email, name, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, 'hash', 'member', ?, ?, ?)",
      [id, `${id}@example.com`, id, status, at, at],
    );
  }
  await d.exec("ALTER TABLE users DROP COLUMN session_version");
  await applySchema(d);
  const versions = async () => Object.fromEntries(
    ((await d.all("SELECT id, session_version FROM users ORDER BY id", [])) as { id: string; session_version: number }[])
      .map((row) => [row.id, Number(row.session_version)]),
  );
  expect(await versions()).toEqual({ "u-active": 0, "u-disabled": 1, "u-pending": 1 });
  // 열이 이미 있으면 다시 올리지 않는다(기동할 때마다 돌지 않는다).
  await applySchema(d);
  expect(await versions()).toEqual({ "u-active": 0, "u-disabled": 1, "u-pending": 1 });
});

test("env admin seed recovers when every admin is disabled", async () => {
  const d = await getDriver();
  const at = "2026-10-27T00:00:00.000Z";
  await d.run(
    "INSERT INTO users (id, email, name, password_hash, role, status, session_version, created_at, updated_at) VALUES (?, ?, ?, 'old-hash', 'admin', 'disabled', 3, ?, ?)",
    ["off-admin", "off-admin@example.com", "꺼진 관리자", at, at],
  );
  process.env.ADMIN_PASSWORD = "seed-password-1";

  // 다른 이메일로 시드하면 새 활성 관리자가 생긴다.
  process.env.ADMIN_EMAIL = "rescue@example.com";
  await applySchema(d);
  expect(await d.all("SELECT email FROM users WHERE role = 'admin' AND status = 'active'", [])).toEqual([{ email: "rescue@example.com" }]);

  // 활성 관리자가 있으면 다시 돌아도 건드리지 않는다.
  process.env.ADMIN_EMAIL = "off-admin@example.com";
  await applySchema(d);
  expect(await d.all("SELECT status FROM users WHERE id = 'off-admin'", [])).toEqual([{ status: "disabled" }]);

  // 활성 관리자가 하나도 없고 시드 이메일이 꺼진 관리자의 것이면 되살리고, 옛 세션은 끝낸다(버전 +1).
  await d.run("UPDATE users SET status = 'disabled' WHERE email = ?", ["rescue@example.com"]);
  await applySchema(d);
  const row = (await d.all("SELECT role, status, session_version, password_hash FROM users WHERE id = 'off-admin'", []))[0] as
    { role: string; status: string; session_version: number; password_hash: string };
  expect({ role: row.role, status: row.status, sv: Number(row.session_version) }).toEqual({ role: "admin", status: "active", sv: 4 });
  expect(row.password_hash).not.toBe("old-hash");
});

test("schema has no lecture-board leftovers", async () => {
  const d = await getDriver();
  for (const t of ["instructors", "boards", "board_columns", "cards", "participants", "chat_messages"])
    expect((await d.columns(t)).length).toBe(0);
});

test("admin is seeded from env once", async () => {
  const d = await getDriver();
  process.env.ADMIN_EMAIL = "Seed-Admin@Example.com";
  process.env.ADMIN_PASSWORD = "seed-password-1";
  await applySchema(d);
  await applySchema(d);
  const rows = await d.all("SELECT email, role, status FROM users", []);
  expect(rows).toEqual([{ email: "seed-admin@example.com", role: "admin", status: "active" }]);
});

test("admin seed defaults to admin@example.com and needs a password", async () => {
  const d = await getDriver();
  delete process.env.ADMIN_EMAIL;
  delete process.env.ADMIN_PASSWORD;
  await applySchema(d);
  expect(await d.all("SELECT 1 FROM users", [])).toHaveLength(0);
  process.env.ADMIN_PASSWORD = "seed-password-1";
  await applySchema(d);
  const rows = await d.all("SELECT email FROM users WHERE role = 'admin'", []);
  expect(rows).toEqual([{ email: "admin@example.com" }]);
});

test("notifications.project_id 는 NULL 을 받고, kind 'due' 의 group_key 는 한 번만", async () => {
  const d = await getDriver();
  expect(await d.columns("users")).toContain("due_reminders");
  await run("INSERT INTO users (id, email, name, password_hash, role, status, created_at, updated_at) VALUES ('u1', 'u1@x', '회원', 'x', 'member', 'active', '2026', '2026')");
  const insert = (id: string, kind: string, key: string) => run(
    `INSERT INTO notifications (id, user_id, project_id, actor_id, kind, task_id, verbs, title, body, link, group_key, read_at, created_at, updated_at)
     VALUES (?, 'u1', NULL, NULL, ?, NULL, '', '제목', '', '/me', ?, NULL, '2026', '2026') ON CONFLICT DO NOTHING`, id, kind, key,
  );
  await insert("n1", "due", "due:u1:2026-11-03:morning");
  await insert("n2", "due", "due:u1:2026-11-03:morning");
  await insert("n3", "task", "same");
  await insert("n4", "task", "same");
  expect((await all("SELECT id FROM notifications ORDER BY id")).length).toBe(3);
  // 두 번 돌려도 된다.
  await applySchema(d);
  await applySchema(d);
});

// 외래 키 열은 PostgreSQL 이 저절로 인덱스를 만들지 않는다. 자주 거르는 열·연쇄 삭제가 훑는 열에 인덱스를 둔다.
test("lookup and cascade foreign keys are indexed, and the notification list has an index in its ORDER BY", async () => {
  const d = await getDriver();
  await applySchema(d); // 두 번째 적용도 그대로(IF NOT EXISTS)
  const rows = await all<{ indexname: string; indexdef: string }>(
    "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema()",
  );
  // "CREATE INDEX x ON public.t USING btree (a, b)" → "t (a, b)"
  const defs = new Map(rows.map((row) => [row.indexname, row.indexdef.replace(/^.* ON (\w+\.)?(\w+) USING btree /, "$2 ").replaceAll('"', "")]));
  expect(Object.fromEntries([
    "task_checklist_items_task_idx", "tasks_file_idx", "tasks_stage_idx", "stages_project_idx", "files_project_idx",
    "push_subscriptions_user_idx", "notifications_project_idx", "notifications_user_updated_idx",
  ].map((name) => [name, defs.get(name)]))).toEqual({
    task_checklist_items_task_idx: "task_checklist_items (task_id, position)",
    tasks_file_idx: "tasks (file_id)",
    tasks_stage_idx: "tasks (stage_id, position)",
    stages_project_idx: "stages (project_id, grid_col, position)",
    files_project_idx: "files (project_id)",
    push_subscriptions_user_idx: "push_subscriptions (user_id)",
    notifications_project_idx: "notifications (project_id)",
    // notify.ts listNotifications: WHERE user_id = ? ORDER BY updated_at DESC, id DESC
    notifications_user_updated_idx: "notifications (user_id, updated_at DESC, id DESC)",
  });
});
