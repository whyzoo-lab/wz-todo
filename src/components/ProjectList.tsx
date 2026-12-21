"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { ChevronRight, FolderKanban, ListTodo, Plus, RefreshCw, Users, X } from "lucide-react";
import { FavoriteButton } from "@/components/FavoriteButton";
import { useToast } from "@/components/ToastProvider";
import { useLatestRequest } from "@/components/useLatestRequest";
import type { ProjectSummary, SessionUser } from "@/lib/types";
import { apiFetch, errorMessage, failedResponse, failureMessage, requestOrReport, sendJson } from "@/lib/client-api";
import { splitFavorites, withFavorite } from "@/lib/project-list";

type Scope = "mine" | "all";

/** 프로젝트 카드 하나(누르면 보드로). 별은 링크 밖의 단추라 카드 오른쪽 위에 겹쳐 둔다. */
function ProjectCard({ project, grouped, onFavorite }: { project: ProjectSummary; grouped: boolean; onFavorite(next: boolean): void }) {
  // 묶음 제목(h2) 아래에서는 h3, 묶음이 없으면 h2(쪽 제목 h1 바로 아래).
  const Heading = grouped ? "h3" : "h2";
  return (
    <div className="project-card-wrap" data-project-id={project.id}>
      <Link href={`/projects/${project.id}`} className="project-card">
        <span className="project-cover" data-board-bg={project.background} aria-hidden="true" />
        <div className="project-card-copy">
          <Heading>{project.title}</Heading>
          {project.description && <p>{project.description}</p>}
        </div>
        <div className="project-card-footer">
          <span><ListTodo size={15} aria-hidden="true" /> 남은 할 일 {project.openTaskCount}</span>
          <span><Users size={15} aria-hidden="true" /> 멤버 {project.memberCount}</span>
          {!project.isMember && <span className="not-member-badge">멤버 아님</span>}
          <ChevronRight className="project-card-arrow" size={18} aria-hidden="true" />
        </div>
      </Link>
      <FavoriteButton className="project-card-star" on={project.isFavorite} title={project.title} onToggle={onFavorite} />
    </div>
  );
}

/** 프로젝트 카드 목록(폰 1열). 관리자는 내 프로젝트 / 전체를 오갈 수 있다. 별표한 프로젝트는 위 "즐겨찾기" 묶음으로 모인다. */
export function ProjectList({ user }: { user: SessionUser }) {
  const toast = useToast();
  const isAdmin = user.role === "admin";
  const [scope, setScope] = useState<Scope>("mine");
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const latestRequest = useLatestRequest();

  // 범위를 빨리 바꿔도 마지막 요청의 응답만 그린다(앞 요청은 끊는다).
  const load = useCallback(async (which: Scope) => {
    const signal = latestRequest();
    try {
      const response = await apiFetch(`/api/projects?scope=${which}`, { cache: "no-store", signal });
      if (!response.ok) throw await failedResponse(response, "프로젝트 목록을 불러오지 못했습니다.");
      const list = (await response.json()) as ProjectSummary[];
      if (signal.aborted) return;
      setProjects(list);
      setError("");
    } catch (reason) {
      if (!signal.aborted) setError(failureMessage(reason, "프로젝트 목록을 불러오지 못했습니다."));
    }
  }, [latestRequest]);

  useEffect(() => {
    // 첫 렌더 뒤에 불러온다(effect 안에서 바로 setState 하지 않도록 한 박자 미룬다).
    const timer = window.setTimeout(() => void load(scope), 0);
    return () => window.clearTimeout(timer);
  }, [load, scope]);

  /** 별 켜고 끄기: 화면을 먼저 바꾸고, 실패하면 되돌리고 토스트. */
  async function toggleFavorite(project: ProjectSummary, on: boolean) {
    setProjects((current) => current && withFavorite(current, project.id, on));
    // 카드가 다른 묶음으로 옮겨 가며 새로 그려진다 — 키보드로 눌렀으면 옮겨 간 별로 초점을 따라 보낸다.
    if (document.activeElement?.closest(".project-card-star")) {
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(`[data-project-id="${CSS.escape(project.id)}"] .project-card-star`)?.focus({ preventScroll: true });
      });
    }
    const response = await requestOrReport(
      () => sendJson(`/api/projects/${project.id}/favorite`, on ? "PUT" : "DELETE"),
      on ? "즐겨찾기에 넣지 못했습니다." : "즐겨찾기에서 빼지 못했습니다.",
      (message) => toast.show(message, "error"),
    );
    if (!response) setProjects((current) => current && withFavorite(current, project.id, !on));
  }

  const groups = projects ? splitFavorites(projects) : null;
  const grouped = Boolean(groups && groups.favorites.length > 0);
  const cards = (list: ProjectSummary[]) => (
    <div className="project-grid">
      {list.map((project) => (
        <ProjectCard key={project.id} project={project} grouped={grouped} onFavorite={(on) => void toggleFavorite(project, on)} />
      ))}
    </div>
  );

  function changeScope(next: Scope) {
    if (next === scope) return;
    setProjects(null);
    setScope(next);
  }

  function closeCreate() {
    setCreateOpen(false);
    setFormError("");
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFormError("");
    try {
      const response = await sendJson("/api/projects", "POST", { title, description: description.trim() || undefined });
      if (!response.ok) {
        setFormError(await errorMessage(response, "프로젝트를 만들지 못했습니다."));
        return;
      }
      toast.show(`‘${title.trim()}’ 프로젝트를 만들었어요.`, "success");
      setTitle("");
      setDescription("");
      setCreateOpen(false);
      await load(scope);
    } catch (reason) {
      setFormError(failureMessage(reason, "프로젝트를 만들지 못했습니다."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page-section">
      <div className="page-heading">
        <div>
          <h1>프로젝트</h1>
          <p>{scope === "all" ? "사이트의 모든 프로젝트예요." : "내가 멤버인 프로젝트예요."}</p>
        </div>
        <button type="button" className="primary-button compact" onClick={() => setCreateOpen(true)}><Plus size={18} /> 새 프로젝트</button>
      </div>

      {isAdmin && (
        <div className="segmented" role="group" aria-label="보기 범위">
          <button type="button" aria-pressed={scope === "mine"} onClick={() => changeScope("mine")}>내 프로젝트</button>
          <button type="button" aria-pressed={scope === "all"} onClick={() => changeScope("all")}>전체</button>
        </div>
      )}

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" aria-label="다시 불러오기" onClick={() => void load(scope)}><RefreshCw size={16} /></button>
        </div>
      )}

      {projects === null && !error ? (
        <div className="page-loading"><div className="spinner" /><p>프로젝트를 불러오는 중…</p></div>
      ) : projects && projects.length === 0 ? (
        <div className="dashboard-empty">
          <span><FolderKanban size={32} /></span>
          <h2>{scope === "all" ? "아직 프로젝트가 없어요" : "참여한 프로젝트가 없어요"}</h2>
          <p>새 프로젝트를 만들면 기본 카드(할 일 · 진행 중 · 완료)가 준비돼요.</p>
          <button type="button" className="primary-button compact" onClick={() => setCreateOpen(true)}><Plus size={18} /> 새 프로젝트</button>
        </div>
      ) : groups && grouped ? (
        <>
          <h2 className="section-title project-group-title">즐겨찾기 <span>{groups.favorites.length}</span></h2>
          {cards(groups.favorites)}
          {groups.others.length > 0 && (
            <>
              <h2 className="section-title project-group-title">다른 프로젝트 <span>{groups.others.length}</span></h2>
              {cards(groups.others)}
            </>
          )}
        </>
      ) : (
        groups && cards(groups.others)
      )}

      {createOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeCreate(); }}>
          <form className="modal-card" role="dialog" aria-modal="true" aria-labelledby="create-project-title" onSubmit={create}>
            <button type="button" className="modal-close" aria-label="새 프로젝트 창 닫기" onClick={closeCreate}><X size={18} /></button>
            <h2 id="create-project-title">새 프로젝트</h2>
            <p>만든 사람이 소유자가 돼요. 멤버는 프로젝트 안에서 초대할 수 있어요.</p>
            <label><span>이름</span><input value={title} onChange={(event) => setTitle(event.target.value)} minLength={2} maxLength={120} placeholder="예: 11월 행사 준비" required autoFocus /></label>
            <label><span>설명 (선택)</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} rows={3} placeholder="무엇을 하는 프로젝트인지 적어 주세요." /></label>
            {formError && <p className="form-error" role="alert">{formError}</p>}
            <button className="primary-button" disabled={busy}>{busy ? "만드는 중…" : "만들기"}<ChevronRight size={18} /></button>
          </form>
        </div>
      )}
    </section>
  );
}
