import type { ProjectSummary } from "@/lib/types";

// 프로젝트 목록 화면(ProjectList)의 순수 로직. 서버 모듈을 import 하지 않는다.

/** 최근에 바뀐 순, 같으면 이름·id 순(서버 listProjects 와 같은 순서). */
function byRecent(a: ProjectSummary, b: ProjectSummary): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
  if (a.title !== b.title) return a.title < b.title ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 위의 "즐겨찾기" 묶음과 나머지. 별을 막 켜고 끈 것도 제자리(최근 순)로 간다. */
export function splitFavorites(projects: ProjectSummary[]): { favorites: ProjectSummary[]; others: ProjectSummary[] } {
  const sorted = [...projects].sort(byRecent);
  return { favorites: sorted.filter((project) => project.isFavorite), others: sorted.filter((project) => !project.isFavorite) };
}

/** 그 프로젝트의 별만 바꾼 새 목록(낙관적 반영 — 실패하면 반대로 한 번 더 부른다). */
export function withFavorite(projects: ProjectSummary[], projectId: string, on: boolean): ProjectSummary[] {
  return projects.map((project) => (project.id === projectId ? { ...project, isFavorite: on } : project));
}
