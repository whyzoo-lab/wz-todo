"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Archive, Check, History, Palette, Plus, Save, Settings2, Trash2, UserMinus, Users, X } from "lucide-react";
import { ActivitySection } from "@/components/ActivitySection";
import { DeletedTasks } from "@/components/DeletedTasks";
import { InviteSection } from "@/components/ProjectInvites";
import { useDialog } from "@/components/DialogProvider";
import { useToast } from "@/components/ToastProvider";
import { useEscape } from "@/components/useEscape";
import { BOARD_BACKGROUNDS } from "@/lib/backgrounds";
import { stagesInOrder } from "@/lib/board-view";
import { isImeComposing, requestOrReport, sendJson } from "@/lib/client-api";
import { formatSeoulDateTime } from "@/lib/dates";
import type { MemberView, ProjectPayload, StageView, UserRef } from "@/lib/types";

const STAGE_COLORS = ["#64748b", "#2f6df0", "#0e7490", "#1f845a", "#5b7f24", "#b08900", "#c2670a", "#c9372c", "#b3487f", "#6e5dc6"];

type Props = {
  data: ProjectPayload; onClose(): void; onChanged(): void;
  /** 보드 다시 불러오기를 멈춘다(돌려받은 함수로 푼다) — 곧 이 프로젝트를 떠날 때 실시간 갱신이 404 오류 화면을 띄우지 않게. */
  hold(): () => void;
  /** 활동 기록에서 할 일을 누르면 패널을 닫고 그 할 일을 연다. */
  onOpenTask(taskId: string): void;
};

/**
 * 요청을 보내고 실패하면 한국어 토스트. 성공하면 onChanged 로 다시 불러온다(reload: false 면 부르지 않는다 —
 * 프로젝트를 지우거나 스스로 나가 곧 목록으로 떠날 때 404 오류 화면이 번쩍이지 않게). 성공 여부를 돌려준다.
 */
function useRequest(onChanged: () => void) {
  const toast = useToast();
  return async (request: () => Promise<Response>, failMessage: string, successMessage?: string, options: { reload?: boolean } = {}) => {
    const response = await requestOrReport(request, failMessage, (message) => toast.show(message, "error"));
    if (!response) return false;
    if (successMessage) toast.show(successMessage, "success");
    if (options.reload !== false) onChanged();
    return true;
  };
}

/**
 * 프로젝트 패널: 멤버(소유자·관리자는 초대·제외), 프로젝트 설정(이름·설명·배경), 단계(추가·이름·색·완료 단계·삭제),
 * 활동 기록, 스냅숏(저장·복원), 삭제된 할 일(관리자 — DeletedTasks). 폰에서는 화면 전체, 데스크톱에서는 오른쪽 패널.
 */
export function MembersPanel({ data, onClose, onChanged, hold, onOpenTask }: Props) {
  const { viewer } = data;

  // 확인 창(멤버 제외·카드 삭제·스냅숏 등)이 떠 있을 때의 Esc 는 그 창만 닫는다.
  useEscape(onClose);

  return (
    <div className="side-panel-backdrop board-panel-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="side-panel board-panel" role="dialog" aria-modal="true" aria-labelledby="board-panel-title">
        <header>
          <h2 id="board-panel-title">프로젝트 정보</h2>
          <button type="button" aria-label="닫기" onClick={onClose}><X size={18} /></button>
        </header>
        <MembersSection data={data} onChanged={onChanged} hold={hold} />
        {viewer.canManage && <InviteSection data={data} onChanged={onChanged} />}
        {viewer.canManage && <ProjectSettingsSection data={data} onChanged={onChanged} hold={hold} />}
        <StagesSection data={data} onChanged={onChanged} />
        <ActivitySection projectId={data.project.id} onOpenTask={onOpenTask} />
        {viewer.canManage && <SnapshotsSection data={data} onChanged={onChanged} />}
        {viewer.isSiteAdmin && <DeletedTasksSection projectId={data.project.id} onRestored={onChanged} />}
      </aside>
    </div>
  );
}

function MembersSection({ data, onChanged, hold }: { data: ProjectPayload; onChanged(): void; hold(): () => void }) {
  const router = useRouter();
  const dialog = useDialog();
  const request = useRequest(onChanged);
  const { viewer, members } = data;
  const [busyId, setBusyId] = useState("");

  async function remove(person: UserRef) {
    const self = person.id === viewer.userId;
    const ok = await dialog.confirm({
      title: self ? "이 프로젝트에서 나갈까요?" : `${person.name} 님을 제외할까요?`,
      message: "맡고 있던 할 일의 담당에서도 빠져요.",
      confirmLabel: self ? "나가기" : "제외",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(person.id);
    const release = self ? hold() : () => undefined;
    const done = await request(
      () => sendJson(`/api/projects/${data.project.id}/members/${person.id}`, "DELETE"),
      "멤버를 제외하지 못했습니다.",
      self ? "프로젝트에서 나왔어요." : `${person.name} 님을 제외했어요.`,
      // 스스로 나가면 이 프로젝트를 더 볼 수 없다 — 다시 불러오지 않고(404 오류 화면) 목록으로 간다.
      { reload: !self },
    );
    if (done && self) {
      router.push("/projects");
      return;
    }
    release();
    setBusyId("");
  }

  // 마지막 소유자는 뺄 수 없다(서버도 막는다) — 단추를 보이지 않는다. 스스로가 마지막 소유자일 때도 같다.
  const ownerCount = members.filter((member) => member.role === "owner").length;
  const removable = (member: MemberView) => viewer.canManage && !(member.role === "owner" && ownerCount <= 1);

  return (
    <section className="panel-section" aria-labelledby="panel-members">
      <h3 id="panel-members"><Users size={16} aria-hidden="true" /> 멤버 <span className="panel-count">{members.length}</span></h3>
      <ul className="panel-members">
        {members.map((member) => (
          <li key={member.id}>
            <div className="panel-member-copy">
              <b>{member.name}{member.id === viewer.userId && <span className="panel-me">나</span>}</b>
              <small>{member.email}</small>
            </div>
            {member.role === "owner" && <span className="role-badge">소유자</span>}
            {removable(member) && (
              <button type="button" className="icon-button" aria-label={member.id === viewer.userId ? "이 프로젝트에서 나가기" : `${member.name} 제외`} disabled={busyId === member.id} onClick={() => void remove(member)}>
                <UserMinus size={17} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ProjectSettingsSection({ data, onChanged, hold }: { data: ProjectPayload; onChanged(): void; hold(): () => void }) {
  const router = useRouter();
  const dialog = useDialog();
  const request = useRequest(onChanged);
  const [title, setTitle] = useState(data.project.title);
  const [description, setDescription] = useState(data.project.description);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    await request(() => sendJson(`/api/projects/${data.project.id}`, "PATCH", { title, description }), "프로젝트 설정을 저장하지 못했습니다.", "프로젝트 설정을 저장했어요.");
    setBusy(false);
  }

  async function changeBackground(background: string) {
    if (background === data.project.background) return;
    await request(() => sendJson(`/api/projects/${data.project.id}`, "PATCH", { background }), "배경을 바꾸지 못했습니다.");
  }

  async function removeProject() {
    const ok = await dialog.confirm({
      title: `‘${data.project.title}’ 프로젝트를 지울까요?`,
      message: "카드·할 일·댓글·첨부 파일이 모두 사라지고 되돌릴 수 없어요.",
      confirmLabel: "프로젝트 삭제",
      tone: "danger",
    });
    if (!ok) return;
    const release = hold();
    const done = await request(() => sendJson(`/api/projects/${data.project.id}`, "DELETE"), "프로젝트를 지우지 못했습니다.", "프로젝트를 지웠어요.", { reload: false });
    if (done) router.push("/projects");
    else release();
  }

  return (
    <section className="panel-section" aria-labelledby="panel-settings">
      <h3 id="panel-settings"><Settings2 size={16} aria-hidden="true" /> 프로젝트 설정</h3>
      <form className="panel-form" onSubmit={save}>
        <label><span>이름</span><input value={title} onChange={(event) => setTitle(event.target.value)} minLength={2} maxLength={120} required /></label>
        <label><span>설명</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} rows={3} /></label>
        <button className="primary-button compact" disabled={busy}><Save size={16} aria-hidden="true" /> {busy ? "저장 중…" : "저장"}</button>
      </form>
      <div className="panel-field">
        <span>배경</span>
        <div className="bg-picker">
          {BOARD_BACKGROUNDS.map((item) => {
            const selected = data.project.background === item.value;
            return (
              <button type="button" key={item.value} className={`bg-swatch${selected ? " selected" : ""}`} data-board-bg={item.value} aria-label={`배경 ${item.label}`} aria-pressed={selected} title={item.label} onClick={() => void changeBackground(item.value)}>
                <i />{selected && <Check size={16} />}
              </button>
            );
          })}
        </div>
      </div>
      <button type="button" className="secondary-button danger-outline panel-wide-button" onClick={() => void removeProject()}><Trash2 size={16} aria-hidden="true" /> 프로젝트 삭제</button>
    </section>
  );
}

function StageRow({ stage, projectStageCount, onChanged }: { stage: StageView; projectStageCount: number; onChanged(): void }) {
  const dialog = useDialog();
  const request = useRequest(onChanged);
  const [name, setName] = useState(stage.name);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const patch = (body: Record<string, unknown>, fail: string) => request(() => sendJson(`/api/stages/${stage.id}`, "PATCH", body), fail);

  async function rename() {
    const next = name.trim();
    if (!next || next === stage.name) { setName(stage.name); return; }
    if (!(await patch({ name: next }, "카드 이름을 바꾸지 못했습니다."))) setName(stage.name);
  }

  async function remove() {
    const ok = await dialog.confirm({ title: `‘${stage.name}’ 카드를 지울까요?`, message: "할 일이 남아 있는 카드는 지울 수 없어요.", confirmLabel: "카드 삭제", tone: "danger" });
    if (ok) await request(() => sendJson(`/api/stages/${stage.id}`, "DELETE"), "카드를 지우지 못했습니다.", `‘${stage.name}’ 카드를 지웠어요.`);
  }

  return (
    <li className="panel-stage">
      <div className="panel-stage-line">
        <button type="button" className="stage-color-button" aria-label={`${stage.name} 카드 색 바꾸기`} aria-expanded={paletteOpen} onClick={() => setPaletteOpen((open) => !open)}>
          <span style={{ background: stage.color }} />
        </button>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => void rename()}
          onKeyDown={(event) => { if (event.key === "Enter" && !isImeComposing(event)) (event.target as HTMLInputElement).blur(); }}
          maxLength={40}
          aria-label="카드 이름"
        />
        <button type="button" className="icon-button" aria-label={`${stage.name} 카드 삭제`} disabled={projectStageCount <= 1} onClick={() => void remove()}><Trash2 size={17} /></button>
      </div>
      {paletteOpen && (
        <div className="stage-palette" role="group" aria-label="카드 색">
          <Palette size={15} aria-hidden="true" />
          {STAGE_COLORS.map((color) => (
            <button type="button" key={color} aria-label={`색 ${color}`} aria-pressed={stage.color.toLowerCase() === color} onClick={() => { setPaletteOpen(false); void patch({ color }, "카드 색을 바꾸지 못했습니다."); }}>
              <span style={{ background: color }}>{stage.color.toLowerCase() === color && <Check size={13} />}</span>
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

function StagesSection({ data, onChanged }: { data: ProjectPayload; onChanged(): void }) {
  const request = useRequest(onChanged);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const stages = stagesInOrder(data.stages);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = name.trim();
    if (!text) return;
    setBusy(true);
    if (await request(() => sendJson(`/api/projects/${data.project.id}/stages`, "POST", { name: text }), "카드를 추가하지 못했습니다.", `‘${text}’ 카드를 추가했어요.`)) setName("");
    setBusy(false);
  }

  return (
    <section className="panel-section" aria-labelledby="panel-stages">
      <h3 id="panel-stages"><Palette size={16} aria-hidden="true" /> 카드</h3>
      <ul className="panel-stages">
        {stages.map((stage) => <StageRow key={`${stage.id}:${stage.name}`} stage={stage} projectStageCount={stages.length} onChanged={onChanged} />)}
      </ul>
      <form className="panel-inline-form" onSubmit={add}>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="새 카드 이름" aria-label="새 카드 이름" maxLength={40} />
        <button className="primary-button compact" disabled={busy || !name.trim()}><Plus size={16} aria-hidden="true" /> 추가</button>
      </form>
      <p className="panel-help">새 카드는 맨 오른쪽에 생겨요. 데스크톱에서는 카드 머리를 끌어 자리를 바꿀 수 있어요.</p>
    </section>
  );
}

function SnapshotsSection({ data, onChanged }: { data: ProjectPayload; onChanged(): void }) {
  const dialog = useDialog();
  const request = useRequest(onChanged);

  async function save() {
    const label = await dialog.prompt({ title: "지금 상태를 스냅숏으로 저장", label: "이름", placeholder: "예: 1차 마감 전", maxLength: 100, confirmLabel: "저장" });
    if (label) await request(() => sendJson(`/api/projects/${data.project.id}/snapshots`, "POST", { action: "save", label }), "스냅숏을 저장하지 못했습니다.", "스냅숏을 저장했어요.");
  }

  async function restore(snapshot: ProjectPayload["snapshots"][number]) {
    const ok = await dialog.confirm({
      title: `‘${snapshot.label}’ 시점으로 되돌릴까요?`,
      message: "카드와 할 일이 그 시점으로 바뀌어요. 지금 상태가 필요하면 먼저 ‘지금 상태 저장’을 눌러 두세요.",
      confirmLabel: "되돌리기",
    });
    if (ok) await request(() => sendJson(`/api/projects/${data.project.id}/snapshots`, "POST", { action: "restore", snapshotId: snapshot.id }), "스냅숏으로 되돌리지 못했습니다.", "스냅숏 시점으로 되돌렸어요.");
  }

  return (
    <section className="panel-section" aria-labelledby="panel-snapshots">
      <h3 id="panel-snapshots"><History size={16} aria-hidden="true" /> 스냅숏</h3>
      <button type="button" className="secondary-button panel-wide-button" onClick={() => void save()}><Save size={16} aria-hidden="true" /> 지금 상태 저장</button>
      {data.snapshots.length === 0 ? (
        <p className="panel-help">아직 저장된 스냅숏이 없어요. 내용이 바뀌면 10분에 한 번씩 자동으로 저장돼요.</p>
      ) : (
        <ul className="panel-snapshots">
          {data.snapshots.map((snapshot) => (
            <li key={snapshot.id}>
              <div className="panel-member-copy">
                <b>{snapshot.label}</b>
                <small>{snapshot.kind === "final" ? "직접 저장" : "자동"} · {formatSeoulDateTime(snapshot.createdAt)}</small>
              </div>
              <button type="button" className="secondary-button compact-button" onClick={() => void restore(snapshot)}>되돌리기</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 관리자: 삭제된 할 일. 패널을 열 때마다 불러오지 않도록 "보기"를 눌러야 목록을 불러온다. */
function DeletedTasksSection({ projectId, onRestored }: { projectId: string; onRestored(): void }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="panel-section" aria-labelledby="panel-deleted">
      <h3 id="panel-deleted"><Archive size={16} aria-hidden="true" /> 삭제된 할 일</h3>
      {open ? (
        <DeletedTasks projectId={projectId} onRestored={onRestored} />
      ) : (
        <>
          <p className="panel-help">지운 할 일은 30일 뒤 자동으로 지워져요. 그 전에는 여기서 되살릴 수 있어요.</p>
          <button type="button" className="secondary-button panel-wide-button" onClick={() => setOpen(true)}>삭제된 할 일 보기</button>
        </>
      )}
    </section>
  );
}
