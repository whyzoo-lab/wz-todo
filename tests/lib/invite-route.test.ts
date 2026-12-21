import { expect, test, vi } from "vitest";

// 초대 수락·가입 POST 는 세션을 만든다 — 로그인 라우트처럼 다른 사이트에서 보낸 요청을 막는다.
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
  headers: async () => new Headers(),
}));

const { POST } = await import("@/app/api/invite/[token]/route");

const post = (headers: Record<string, string>) =>
  POST(
    new Request("http://localhost/api/invite/some-token", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" }),
    { params: Promise.resolve({ token: "some-token" }) },
  );

test("초대 POST: 다른 사이트에서 보낸 요청은 토큰을 보기 전에 403", async () => {
  const response = await post({ origin: "https://evil.example", "sec-fetch-site": "cross-site" });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "CROSS_SITE" });
});
