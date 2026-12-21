import { randomUUID } from "node:crypto";
import type { Driver } from "@/lib/driver";
import { hashPassword } from "@/lib/password";

// 아래 테이블 정의는 단순한 문법만 쓴다: TEXT/INTEGER 열, 복합 키·인덱스, CHECK 제약, ON DELETE 동작.
// 시각은 ISO 문자열, 불리언은 0/1 정수다(운영 DB 에 이미 이 모양으로 쌓여 있다).
// 열 이름이 곧 계약이다 — 바꾸면 이후 모든 모듈이 깨진다.
const TABLES = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled')),
    session_version INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    background TEXT NOT NULL DEFAULT 'default',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_members (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS stages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    grid_col INTEGER NOT NULL DEFAULT 0,
    is_done INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    original_name TEXT NOT NULL,
    stored_name TEXT UNIQUE NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    stage_id TEXT NOT NULL REFERENCES stages(id),
    author_id TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    link_url TEXT,
    file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
    due_date TEXT,
    completed_at TEXT,
    completed_by TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    last_editor_id TEXT,
    last_edited_at TEXT,
    deleted_at TEXT,
    deleted_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS task_assignees (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS task_checklist_items (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS task_revisions (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    editor_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    link_url TEXT,
    due_date TEXT,
    assignees_json TEXT NOT NULL DEFAULT '[]',
    checklist_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS task_comments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_messages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    actor_id TEXT,
    kind TEXT NOT NULL,
    task_id TEXT,
    verbs TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL,
    group_key TEXT,
    read_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );
  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    actor_id TEXT,
    actor_name TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_snapshots (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('auto', 'final')),
    state_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS presence (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_seen TEXT NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS rate_limits (
    bucket TEXT NOT NULL,
    hit_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_invitations (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    token_hash TEXT UNIQUE NOT NULL,
    invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    accepted_at TEXT,
    accepted_user_id TEXT REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE TABLE IF NOT EXISTS invitation_mail_log (
    email TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    inviter_id TEXT
  );
  CREATE TABLE IF NOT EXISTS project_labels (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS task_labels (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    label_id TEXT NOT NULL REFERENCES project_labels(id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, label_id)
  );
  CREATE TABLE IF NOT EXISTS project_favorites (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, project_id)
  );
  CREATE TABLE IF NOT EXISTS my_day_tasks (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (user_id, task_id)
  );
  CREATE TABLE IF NOT EXISTS scheduled_runs (
    key TEXT PRIMARY KEY,
    finished_at TEXT NOT NULL
  );
`;

const INDEXES = `
  CREATE INDEX IF NOT EXISTS tasks_project_stage_idx ON tasks(project_id, stage_id, position);
  CREATE INDEX IF NOT EXISTS tasks_deleted_idx ON tasks(deleted_at);
  CREATE INDEX IF NOT EXISTS task_assignees_user_idx ON task_assignees(user_id);
  CREATE INDEX IF NOT EXISTS task_revisions_task_idx ON task_revisions(task_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS task_comments_task_idx ON task_comments(task_id, created_at);
  CREATE INDEX IF NOT EXISTS project_members_user_idx ON project_members(user_id);
  CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id, read_at, updated_at DESC);
  CREATE INDEX IF NOT EXISTS notifications_group_idx ON notifications(group_key, user_id);
  CREATE INDEX IF NOT EXISTS project_messages_project_idx ON project_messages(project_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS audit_logs_project_idx ON audit_logs(project_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS project_snapshots_project_idx ON project_snapshots(project_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS rate_limits_bucket_idx ON rate_limits(bucket, hit_at);
  CREATE INDEX IF NOT EXISTS project_invitations_project_idx ON project_invitations(project_id, email);
  CREATE INDEX IF NOT EXISTS invitation_mail_log_email_idx ON invitation_mail_log(email, sent_at);
  CREATE INDEX IF NOT EXISTS invitation_mail_log_sent_idx ON invitation_mail_log(sent_at);
  CREATE INDEX IF NOT EXISTS invitation_mail_log_inviter_idx ON invitation_mail_log(inviter_id, sent_at);
  CREATE INDEX IF NOT EXISTS project_labels_project_idx ON project_labels(project_id, position);
  CREATE INDEX IF NOT EXISTS task_labels_label_idx ON task_labels(label_id);
  CREATE INDEX IF NOT EXISTS project_favorites_project_idx ON project_favorites(project_id);
  CREATE UNIQUE INDEX IF NOT EXISTS notifications_due_once_idx ON notifications(group_key) WHERE kind = 'due';
  CREATE INDEX IF NOT EXISTS my_day_tasks_task_idx ON my_day_tasks(task_id);
  -- 외래 키 열은 PostgreSQL 이 저절로 인덱스를 만들지 않는다. 자주 거르는 열과 연쇄 삭제·SET NULL 이 훑는 열.
  CREATE INDEX IF NOT EXISTS task_checklist_items_task_idx ON task_checklist_items(task_id, position);
  CREATE INDEX IF NOT EXISTS tasks_file_idx ON tasks(file_id);
  CREATE INDEX IF NOT EXISTS tasks_stage_idx ON tasks(stage_id, position);
  CREATE INDEX IF NOT EXISTS stages_project_idx ON stages(project_id, grid_col, position);
  CREATE INDEX IF NOT EXISTS files_project_idx ON files(project_id);
  CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions(user_id);
  CREATE INDEX IF NOT EXISTS notifications_project_idx ON notifications(project_id);
  -- 알림 목록(notify.ts listNotifications)의 정렬 그대로. notifications_user_idx 는 안 읽은 수(read_at IS NULL)가 쓴다.
  CREATE INDEX IF NOT EXISTS notifications_user_updated_idx ON notifications(user_id, updated_at DESC, id DESC);
`;

/**
 * 이미 있는 표에 새 열을 더한다(더하기만, 멱등). 인덱스가 그 열을 쓰므로 INDEXES 보다 먼저 돈다.
 * - invitation_mail_log.inviter_id: 초대한 사람별 하루 메일 상한. 처음 만든 표에는 없었다(기록은 남은 채 열만 더한다).
 *   FK 를 두지 않는다 — 회원이 지워져도 발송 기록은 상한 계산용으로 남는다.
 * - task_revisions.labels_json: 그때 붙어 있던 라벨 id(JSON 배열). 라벨이 생기기 전의 이력은 NULL 로 남는다
 *   (되돌려도 라벨은 건드리지 않는다 — task-revisions.ts).
 * - users.session_version: 세션 토큰의 `sv` 와 맞아야 로그인이 이어진다. 비밀번호·이메일 변경, 비활성화 때 올라간다
 *   (session-token.ts). 있던 회원은 0 — 배포 전 토큰(sv 없음)도 0 으로 보므로 배포만으로 로그아웃되지 않는다.
 * - users.due_reminders: 마감 알림(due-reminders.ts)을 받는가. 기본 켜짐.
 * - notifications.project_id 의 NOT NULL 을 푼다: 마감 알림은 프로젝트를 묶어 한 통이라 프로젝트가 없다.
 */
async function addMissingColumns(driver: Driver) {
  if (!(await driver.columns("users")).includes("session_version")) {
    await driver.exec("ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0");
    // 배포 때 이미 승인 대기·비활성인 회원의 옛 토큰(sv 없음 = 0)이 다시 활성화될 때 살아나지 않게 1 에서 시작한다.
    // 열을 처음 더할 때 한 번만 돈다.
    await driver.exec("UPDATE users SET session_version = 1 WHERE status <> 'active'");
  }
  if (!(await driver.columns("invitation_mail_log")).includes("inviter_id")) {
    await driver.exec("ALTER TABLE invitation_mail_log ADD COLUMN inviter_id TEXT");
  }
  if (!(await driver.columns("task_revisions")).includes("labels_json")) {
    await driver.exec("ALTER TABLE task_revisions ADD COLUMN labels_json TEXT");
  }
  if (!(await driver.columns("users")).includes("due_reminders")) {
    await driver.exec("ALTER TABLE users ADD COLUMN due_reminders INTEGER NOT NULL DEFAULT 1");
  }
  await driver.exec("ALTER TABLE notifications ALTER COLUMN project_id DROP NOT NULL");
}

async function migrate(driver: Driver) {
  await driver.exec(TABLES);
  await addMissingColumns(driver);
  await driver.exec(INDEXES);
  await seedAdmin(driver);
}

/**
 * 스키마 부트스트랩을 한 번 돌린다. advisory lock 으로 감싼다: 프로세스(또는 서버리스 콜드 스타트)가
 * 동시에 여러 개 뜨면 CREATE TABLE / CREATE INDEX 가 시스템 카탈로그에서 서로 부딪힌다.
 */
export async function applySchema(driver: Driver) {
  const LOCK_KEY = 8_147_326_155; // 임의지만 고정된 값, 이 앱 전용
  await driver.exec(`SELECT pg_advisory_lock(${LOCK_KEY})`);
  try {
    await migrate(driver);
  } finally {
    await driver.exec(`SELECT pg_advisory_unlock(${LOCK_KEY})`);
  }
}

// 첫 로그인이 되도록 env 로 관리자 계정을 하나 심는다. **활성** 관리자가 이미 있으면 건드리지 않는다 —
// 관리자가 모두 비활성이 되면 env 로 되살릴 수 있다. 그 이메일 계정이 있으면 관리자·활성·새 비밀번호로 바꾸고 옛 세션을 끝낸다.
async function seedAdmin(driver: Driver) {
  const email = (process.env.ADMIN_EMAIL ?? "admin@example.com").trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return;
  const existing = await driver.all("SELECT 1 FROM users WHERE role = 'admin' AND status = 'active' LIMIT 1", []);
  if (existing.length > 0) return;
  const timestamp = new Date().toISOString();
  await driver.run(
    `INSERT INTO users (id, email, name, password_hash, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'admin', 'active', ?, ?)
     ON CONFLICT (email) DO UPDATE SET role = 'admin', status = 'active',
       password_hash = excluded.password_hash, session_version = users.session_version + 1, updated_at = excluded.updated_at`,
    [randomUUID(), email, "관리자", hashPassword(password), timestamp, timestamp],
  );
}
