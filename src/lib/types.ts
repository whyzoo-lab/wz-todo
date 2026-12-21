export type UserRole = "admin" | "member";
export type UserStatus = "pending" | "active" | "disabled";
export type SessionUser = { id: string; name: string; email: string; role: UserRole };
export type UserRef = { id: string; name: string };
export type MemberRole = "owner" | "member";
export type ProjectAccess = { projectId: string; user: SessionUser; membership: MemberRole | null; isSiteAdmin: boolean };
export type TaskVerb = "create" | "update" | "move" | "complete" | "reopen" | "delete";
export type NotificationKind = "task" | "assigned" | "comment" | "mention" | "message" | "invite" | "signup" | "due";
export type DueBucket = "overdue" | "today" | "week" | "later" | "none";
export type ChecklistItem = { id: string; text: string; done: boolean; position: number };
export type CommentView = { id: string; author: UserRef; content: string; createdAt: string; canDelete: boolean };
export type TaskView = {
  id: string; stageId: string; title: string; content: string; linkUrl: string | null;
  file: { id: string; name: string; type: string; size: number } | null;
  author: UserRef; assignees: UserRef[]; dueDate: string | null;
  completedAt: string | null; completedBy: UserRef | null;
  checklist: ChecklistItem[]; comments: CommentView[]; position: number;
  createdAt: string; updatedAt: string; canDelete: boolean; canViewHistory: boolean;
  /** 붙은 라벨 id(프로젝트 라벨 순서). 이름·색은 ProjectPayload.labels 에서 찾는다. */
  labelIds: string[];
  /** 보는 사람이 자기 "오늘"에 담았다 — 회원마다 따로. */
  inToday: boolean;
};
/** 프로젝트 라벨. color 는 label-colors.ts 의 색 키, name 은 0~30자(비면 색만 있는 라벨). */
export type LabelView = { id: string; name: string; color: string; position: number };
export type StageView = { id: string; name: string; color: string; position: number; gridCol: number };
export type MemberView = UserRef & { email: string; role: MemberRole };
export type MessageView = { id: string; author: UserRef; content: string; createdAt: string; canDelete: boolean };
export type ProjectPayload = {
  project: { id: string; title: string; description: string; background: string; createdAt: string; updatedAt: string };
  stages: StageView[]; tasks: TaskView[]; members: MemberView[]; messages: MessageView[]; labels: LabelView[];
  snapshots: { id: string; label: string; kind: "auto" | "final"; createdAt: string }[]; // canManage 일 때만 채움
  viewer: { userId: string; membership: MemberRole | null; isSiteAdmin: boolean; canManage: boolean; isFavorite: boolean };
  realtime: boolean;
};
/** 활동 기록 한 줄. task 는 이 프로젝트에 지금 있는(지워지지 않은) 할 일일 때만 있다. */
export type ActivityView = { id: string; actorName: string; action: string; createdAt: string; task: { id: string; title: string } | null };
export type NotificationView = {
  /** projectId 는 프로젝트를 묶은 알림(due)이면 null. */
  id: string; kind: NotificationKind; projectId: string | null; title: string; body: string; link: string;
  read: boolean; createdAt: string; updatedAt: string;
};
/** unassigned = 승인된 담당자가 없어 작성자의 몫으로 온 일. */
export type MyTaskRow = { task: TaskView; projectId: string; projectTitle: string; stageName: string; bucket: DueBucket; unassigned: boolean };
export type ProjectSummary = {
  id: string; title: string; description: string; background: string;
  memberCount: number; openTaskCount: number; isMember: boolean; updatedAt: string;
  /** 보는 사람이 별표(즐겨찾기)했다 — 회원마다 따로. */
  isFavorite: boolean;
};
/** 할 일 모듈(tasks.ts)의 결과. 실패하면 라우트가 그대로 apiError 로 옮길 상태·문구를 담는다. */
export type TaskResult<T = void> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 409 | 410; error: string };
/** 휴지통(삭제 표시된 할 일) 한 줄. 관리자가 내용을 볼 수 있게 내용·링크·마감도 싣는다. */
export type DeletedTaskView = {
  id: string; title: string; content: string; linkUrl: string | null; dueDate: string | null;
  author: UserRef; deletedAt: string; deletedBy: UserRef | null;
};
/** 수정 이력 한 건 = 그 시점의 내용. editor 는 그 내용을 만든(마지막으로 고친) 사람, createdAt 은 그 내용이 마지막으로 고쳐진 시각. */
export type RevisionView = {
  id: string; editor: UserRef; createdAt: string; title: string; content: string; linkUrl: string | null;
  dueDate: string | null; assignees: UserRef[]; checklist: { text: string; done: boolean }[];
  /** 그때 붙어 있던 라벨 중 지금도 있는 것. null = 라벨을 기록하기 전에 남은 이력(되돌려도 라벨은 그대로). */
  labels: LabelView[] | null;
};
