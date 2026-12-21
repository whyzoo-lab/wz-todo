import { randomUUID } from "node:crypto";
import { beforeEach, expect, test, vi } from "vitest";

// 로그인 라우트는 세션 쿠키(next/headers)를 쓴다 — 테스트에서는 쿠키 저장소만 흉내 낸다.
const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => { cookieJar.set(name, value); },
    delete: (name: string) => { cookieJar.delete(name); },
  }),
  headers: async () => new Headers(),
}));

const { POST } = await import("@/app/api/auth/login/route");
const { POST: signup } = await import("@/app/api/auth/signup/route");
const { POST: logout } = await import("@/app/api/auth/logout/route");
const { makeUser, resetDb } = await import("../helpers/db");

beforeEach(async () => {
  await resetDb();
  cookieJar.clear();
});

// 테스트마다 다른 IP 를 써서 프로세스 메모리의 제한 버킷이 서로 섞이지 않게 한다.
const newIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}-${randomUUID().slice(0, 4)}`;

function login(email: string, password: string, ip: string, headers: Record<string, string> = {}) {
  return POST(new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip, ...headers },
    body: JSON.stringify({ email, password }),
  }));
}

test("틀린 비밀번호 10번이면 그 (이메일, IP) 는 막히지만, 다른 IP 의 주인은 맞는 비밀번호로 들어간다", async () => {
  const user = await makeUser({ email: `owner-${randomUUID().slice(0, 6)}@example.com` });
  const attacker = newIp();
  for (let i = 0; i < 10; i += 1) expect((await login(user.email, "wrong-password", attacker)).status).toBe(401);
  expect((await login(user.email, "wrong-password", attacker)).status).toBe(429);
  expect((await login(user.email, "test-password-1", attacker)).status).toBe(429);

  const owner = await login(user.email, "test-password-1", newIp());
  expect(owner.status).toBe(200);
  expect(cookieJar.size).toBe(1);
});

test("맞는 비밀번호는 계정 제한에 세지 않고, 성공하면 그 (이메일, IP) 의 실패 기록을 비운다", async () => {
  const user = await makeUser();
  const ip = newIp();
  // 맞는 비밀번호는 (이메일, IP) 한도(10)를 넘겨도 막히지 않는다. IP 한도(30)는 모든 시도를 세므로 합계는 그 안에서.
  for (let i = 0; i < 11; i += 1) expect((await login(user.email, "test-password-1", newIp())).status).toBe(200);
  for (let i = 0; i < 4; i += 1) expect((await login(user.email, "test-password-1", ip)).status).toBe(200);

  for (let i = 0; i < 9; i += 1) expect((await login(user.email, "wrong-password", ip)).status).toBe(401);
  expect((await login(user.email, "test-password-1", ip)).status).toBe(200);
  // 성공으로 비워졌으므로 다시 9번 틀려도 아직 막히지 않는다.
  for (let i = 0; i < 9; i += 1) expect((await login(user.email, "wrong-password", ip)).status).toBe(401);
  expect((await login(user.email, "test-password-1", ip)).status).toBe(200);
});

for (const mode of ["memory", "shared"] as const) {
  test(`동시에 보낸 틀린 비밀번호도 (이메일, IP) 한도 10을 넘겨 확인하지 않는다(${mode})`, async () => {
    if (mode === "shared") process.env.SERVERLESS = "1";
    try {
      const user = await makeUser();
      const ip = newIp();
      const statuses = (await Promise.all(Array.from({ length: 20 }, () => login(user.email, "wrong-password", ip)))).map((r) => r.status);
      expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(10);
      expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(10);
      expect(statuses.every((s) => s === 401 || s === 429)).toBe(true);
    } finally {
      delete process.env.SERVERLESS;
    }
  });
}

test("동시에 여러 IP 에서 보내도 계정 한도 50을 넘겨 확인하지 않는다", async () => {
  const user = await makeUser();
  const requests = Array.from({ length: 10 }, () => newIp()).flatMap((ip) => Array.from({ length: 8 }, () => login(user.email, "wrong-password", ip)));
  const statuses = (await Promise.all(requests)).map((r) => r.status);
  expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(50);
});

test("성공한 로그인은 계정 한도의 자리를 돌려준다", async () => {
  const user = await makeUser();
  // 맞는 비밀번호 60번(여러 IP)은 계정 한도 50에 세지 않는다 — 자리를 잡았다가 돌려준다.
  for (let i = 0; i < 60; i += 1) expect((await login(user.email, "test-password-1", newIp())).status).toBe(200);
  for (let i = 0; i < 10; i += 1) expect((await login(user.email, "wrong-password", newIp())).status).toBe(401);
});

test("여러 IP 에서 한 계정에 50번 틀리면 그 계정은 어느 IP 에서든 잠시 막힌다", async () => {
  const user = await makeUser();
  for (let n = 0; n < 5; n += 1) {
    const ip = newIp();
    for (let i = 0; i < 10; i += 1) expect((await login(user.email, "wrong-password", ip)).status).toBe(401);
  }
  expect((await login(user.email, "test-password-1", newIp())).status).toBe(429);
});

test("IP 하나에서는 10분에 30번까지(성공·실패 모두) 시도할 수 있다", async () => {
  const ip = newIp();
  for (let i = 0; i < 30; i += 1) expect((await login(`nobody-${i}@example.com`, "wrong-password", ip)).status).toBe(401);
  expect((await login("nobody-x@example.com", "wrong-password", ip)).status).toBe(429);
});

test("승인 대기·비활성 계정은 실패로 세지 않는다(비밀번호는 맞았다)", async () => {
  const pending = await makeUser({ status: "pending" });
  const ip = newIp();
  for (let i = 0; i < 12; i += 1) expect((await login(pending.email, "test-password-1", ip)).status).toBe(403);
});

test("다른 사이트에서 보낸 로그인 요청은 403", async () => {
  const user = await makeUser();
  const crossSite = await login(user.email, "test-password-1", newIp(), { origin: "https://evil.example", "sec-fetch-site": "cross-site" });
  expect(crossSite.status).toBe(403);
  expect((await crossSite.json()).error).toMatch(/다른 사이트/);
  expect(cookieJar.size).toBe(0);
  // 같은 출처에서 온 요청은 그대로 된다.
  const sameOrigin = await login(user.email, "test-password-1", newIp(), { origin: "http://localhost", "sec-fetch-site": "same-origin" });
  expect(sameOrigin.status).toBe(200);
});

test("깨진 본문·형식이 틀린 이메일은 한국어 문구로 400", async () => {
  const response = await POST(new Request("http://localhost/api/auth/login", {
    method: "POST", headers: { "x-forwarded-for": newIp() }, body: "{not json",
  }));
  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe("이메일과 비밀번호를 확인해 주세요.");
  expect((await login("not-an-email", "x", newIp())).status).toBe(400);
});

function signupRequest(body: unknown, ip: string, headers: Record<string, string> = {}) {
  return signup(new Request("http://localhost/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

test("가입: 잘못된 값에는 zod 기본 영어 문구가 아니라 한국어 문구", async () => {
  const cases: unknown[] = [
    "{broken", null, { email: "a@company", name: "김", password: "secret-pass-1" }, { email: "a@b.co", name: "   ", password: "secret-pass-1" },
    { email: "a@b.co", name: "김", password: "short" }, { email: "a@b.co", name: "김", password: "가".repeat(25) }, { email: 3, name: [], password: {} },
  ];
  for (const body of cases) {
    const response = await signupRequest(body, newIp());
    expect(response.status, JSON.stringify(body)).toBe(400);
    expect((await response.json()).error, JSON.stringify(body)).toMatch(/[가-힣]/);
  }
  expect((await signupRequest({ email: " New@Example.com ", name: " 새회원 ", password: "secret-pass-1" }, newIp())).status).toBe(201);
});

test("가입·로그아웃도 다른 사이트에서 보낸 요청은 403", async () => {
  const cross = { origin: "https://evil.example", "sec-fetch-site": "cross-site" };
  expect((await signupRequest({ email: "x@example.com", name: "김", password: "secret-pass-1" }, newIp(), cross)).status).toBe(403);

  cookieJar.set("wztodo_session", "token");
  const blocked = await logout(new Request("http://localhost/api/auth/logout", { method: "POST", headers: cross }));
  expect(blocked.status).toBe(403);
  expect(cookieJar.has("wztodo_session")).toBe(true);
  const allowed = await logout(new Request("http://localhost/api/auth/logout", { method: "POST", headers: { origin: "http://localhost", "sec-fetch-site": "same-origin" } }));
  expect(allowed.status).toBe(200);
  expect(cookieJar.has("wztodo_session")).toBe(false);
});
