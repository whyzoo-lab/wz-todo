"use client";

import { useEffect, useState } from "react";
import { ArrowRightLeft } from "lucide-react";
import { stagesInOrder } from "@/lib/board-view";
import { apiFetch } from "@/lib/client-api";
import type { ProjectPayload, ProjectSummary, StageView } from "@/lib/types";

type Props = {
  projectId: string;
  /** 관리자는 모든 프로젝트에 들어갈 수 있으므로 전체 목록에서 고른다. */
  allProjects: boolean;
  busy: boolean;
  onSubmit(target: { projectId: string; projectTitle: string; stageId: string }): void;
};

/** 다른 프로젝트로 옮기기: 내가 들어갈 수 있는 프로젝트와 그 단계를 고른다. */
export function TaskTransfer({ projectId, allProjects, busy, onSubmit }: Props) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState("");
  const [targetId, setTargetId] = useState("");
  const [stages, setStages] = useState<{ projectId: string; list: StageView[] } | null>(null);
  const [stageId, setStageId] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    apiFetch(`/api/projects?scope=${allProjects ? "all" : "mine"}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const list = ((await response.json()) as ProjectSummary[]).filter((project) => project.id !== projectId);
        setProjects(list);
      })
      .catch(() => { if (!controller.signal.aborted) setError("프로젝트 목록을 불러오지 못했습니다."); });
    return () => controller.abort();
  }, [allProjects, projectId]);

  useEffect(() => {
    if (!targetId) return;
    const controller = new AbortController();
    apiFetch(`/api/projects/${targetId}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const list = stagesInOrder(((await response.json()) as ProjectPayload).stages);
        setStages({ projectId: targetId, list });
        setStageId(list[0]?.id ?? "");
      })
      .catch(() => { if (!controller.signal.aborted) setError("카드 목록을 불러오지 못했습니다."); });
    return () => controller.abort();
  }, [targetId]);

  const target = projects?.find((project) => project.id === targetId);
  const stageList = stages && stages.projectId === targetId ? stages.list : null;

  return (
    <div className="sheet-subview">
      <p className="panel-help">옮기면 대상 프로젝트의 멤버가 아닌 담당자는 빠지고, 체크리스트·댓글·이력은 함께 옮겨져요.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {projects === null && !error && <p className="panel-help">프로젝트 목록을 불러오는 중…</p>}
      {projects && projects.length === 0 && <p className="panel-help">옮길 수 있는 다른 프로젝트가 없어요.</p>}
      {projects && projects.length > 0 && (
        <div className="panel-form">
          <label>
            <span>프로젝트</span>
            <select value={targetId} onChange={(event) => { setError(""); setTargetId(event.target.value); }}>
              <option value="">프로젝트 고르기</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
            </select>
          </label>
          {targetId && (
            <label>
              <span>카드</span>
              <select value={stageId} onChange={(event) => setStageId(event.target.value)} disabled={!stageList}>
                {!stageList && <option value="">카드를 불러오는 중…</option>}
                {stageList?.map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
              </select>
            </label>
          )}
          <button
            type="button"
            className="primary-button compact panel-wide-button"
            disabled={busy || !target || !stageList || !stageId}
            onClick={() => target && onSubmit({ projectId: target.id, projectTitle: target.title, stageId })}
          >
            <ArrowRightLeft size={16} aria-hidden="true" /> {busy ? "옮기는 중…" : "이 프로젝트로 옮기기"}
          </button>
        </div>
      )}
    </div>
  );
}
