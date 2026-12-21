import { expect, test } from "vitest";
import { splitFavorites, withFavorite } from "@/lib/project-list";
import type { ProjectSummary } from "@/lib/types";

function project(id: string, updatedAt: string, isFavorite = false, title = `프로젝트 ${id}`): ProjectSummary {
  return { id, title, description: "", background: "default", memberCount: 1, openTaskCount: 0, isMember: true, updatedAt, isFavorite };
}

test("splitFavorites: 즐겨찾기 묶음과 나머지, 각각 최근 순(같으면 이름·id)", () => {
  const list = [
    project("a", "2026-10-01T00:00:00.000Z"),
    project("b", "2026-10-03T00:00:00.000Z", true),
    project("c", "2026-10-02T00:00:00.000Z", true),
    project("d", "2026-10-04T00:00:00.000Z"),
    project("e", "2026-10-04T00:00:00.000Z", false, "가나다"),
  ];
  const { favorites, others } = splitFavorites(list);
  expect(favorites.map((p) => p.id)).toEqual(["b", "c"]);
  expect(others.map((p) => p.id)).toEqual(["e", "d", "a"]);
});

test("withFavorite: 그 프로젝트만 켜고 끄며, 원래 배열을 바꾸지 않는다", () => {
  const list = [project("a", "2026-10-01T00:00:00.000Z"), project("b", "2026-10-02T00:00:00.000Z")];
  const next = withFavorite(list, "a", true);
  expect(next.map((p) => p.isFavorite)).toEqual([true, false]);
  expect(list[0].isFavorite).toBe(false);
  // 켠 것은 즐겨찾기 묶음으로 옮겨 간다.
  expect(splitFavorites(next).favorites.map((p) => p.id)).toEqual(["a"]);
  expect(withFavorite(next, "a", false).map((p) => p.isFavorite)).toEqual([false, false]);
});
