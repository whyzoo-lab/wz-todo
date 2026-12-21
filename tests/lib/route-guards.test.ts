import { beforeEach, expect, test, vi } from "vitest";

// 관문은 next/headers(쿠키·요청 헤더)를 읽는다 — 테스트에서는 둘 다 흉내 낸다.
const state = { token: undefined as string | undefined, headers: new Headers() };
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "wztodo_session" && state.token ? { name, value: state.token } : undefined),
    set: () => {},
    delete: () => {},
  }),
  headers: async () => state.headers,
}));

const guards = await import("@/lib/route-guards");
const { signSessionToken } = await import("@/lib/session-token");
const { makeProject, makeUser, resetDb } = await import("../helpers/db");

beforeEach(async () => {
  await resetDb();
  state.token = undefined;
  state.headers = new Headers({ host: "todo.example.com" });
});

async function signIn() {
  const user = await makeUser();
  state.token = await signSessionToken({ id: user.id, sessionVersion: 0 });
  return user;
}

test("requireUser: 같은 출처·헤더 없는 요청은 통과, 다른 사이트에서 온 요청은 403", async () => {
  const user = await signIn();
  expect(await guards.requireUser()).toEqual(user);

  state.headers = new Headers({ host: "todo.example.com", origin: "https://todo.example.com", "sec-fetch-site": "same-origin" });
  expect(await guards.requireUser()).toEqual(user);

  for (const extra of <Record<string, string>[]>[
    { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    { origin: "https://other.example.com", "sec-fetch-site": "same-site" },
    { origin: "https://evil.example" },
  ]) {
    state.headers = new Headers({ host: "todo.example.com", ...extra });
    const blocked = await guards.requireUser();
    expect(blocked).toBeInstanceOf(Response);
    if (blocked instanceof Response) {
      expect(blocked.status).toBe(403);
      expect((await blocked.json()).error).toMatch(/다른 사이트/);
    }
  }

  // 다른 사이트의 링크로 연 GET(Origin 없음)은 막지 않는다 — 첨부 링크 등.
  state.headers = new Headers({ host: "todo.example.com", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" });
  expect(await guards.requireUser()).toEqual(user);
});

test("requireUser: 로그인하지 않았으면 401", async () => {
  const response = await guards.requireUser();
  expect(response).toBeInstanceOf(Response);
  if (response instanceof Response) expect(response.status).toBe(401);
});

test("주소의 id 에 NUL·제어 문자가 있거나 너무 길면 DB 오류(500)가 아니라 404", async () => {
  const user = await signIn();
  const { projectId } = await makeProject(user);
  const ok = await guards.requireProject(projectId);
  expect(ok).not.toBeInstanceOf(Response);

  const checks: [(id: string) => Promise<unknown>, string][] = [
    [guards.requireProject, "프로젝트를 찾을 수 없습니다."],
    [guards.requireTask, "할 일을 찾을 수 없습니다."],
    [guards.requireChecklistItem, "체크리스트 항목을 찾을 수 없습니다."],
    [guards.requireLabel, "라벨을 찾을 수 없습니다."],
    [guards.requireComment, "댓글을 찾을 수 없습니다."],
    [guards.requireMessage, "메시지를 찾을 수 없습니다."],
    [guards.requireInvitation, "초대를 찾을 수 없어요."],
  ];
  for (const [guard, message] of checks) {
    for (const id of ["a\u0000b", `${projectId}\u0000`, "x".repeat(201)]) {
      const response = await guard(id);
      expect(response).toBeInstanceOf(Response);
      if (response instanceof Response) {
        expect(response.status).toBe(404);
        expect((await response.json()).error).toBe(message);
      }
    }
  }
});
