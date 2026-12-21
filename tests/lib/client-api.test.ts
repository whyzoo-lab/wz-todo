import { expect, test } from "vitest";
import {
  ApiError, apiFetch, failedResponse, failureMessage, invitePathOf, isImeComposing, isInternalPath, isTimeoutError,
  nextPathAfterLogin, REQUEST_TIMEOUT_MS, requestOrReport, sendJson, timeoutSignal, uid,
} from "@/lib/client-api";

test("requestOrReport: returns the response when ok and reports nothing", async () => {
  const reports: string[] = [];
  const response = await requestOrReport(async () => new Response("{}", { status: 200 }), "저장하지 못했습니다.", (m) => reports.push(m));
  expect(response?.status).toBe(200);
  expect(reports).toEqual([]);
});

test("requestOrReport: reports the server's Korean error message, else the fallback", async () => {
  const reports: string[] = [];
  const failed = await requestOrReport(
    async () => Response.json({ error: "제목을 입력해 주세요." }, { status: 400 }), "저장하지 못했습니다.", (m) => reports.push(m),
  );
  expect(failed).toBeNull();
  await requestOrReport(async () => new Response("oops", { status: 500 }), "저장하지 못했습니다.", (m) => reports.push(m));
  expect(reports).toEqual(["제목을 입력해 주세요.", "저장하지 못했습니다."]);
});

test("requestOrReport: a network failure reports the connection message", async () => {
  const reports: string[] = [];
  const result = await requestOrReport(async () => { throw new TypeError("Failed to fetch"); }, "댓글을 남기지 못했습니다.", (m) => reports.push(m));
  expect(result).toBeNull();
  expect(reports).toEqual(["댓글을 남기지 못했습니다. 서버에 연결하지 못했습니다."]);
});

test("isImeComposing: true while a Korean IME composition is active (isComposing or keyCode 229)", () => {
  expect(isImeComposing({ nativeEvent: { isComposing: true, keyCode: 13 } })).toBe(true);
  expect(isImeComposing({ nativeEvent: { isComposing: false, keyCode: 229 } })).toBe(true);
  expect(isImeComposing({ nativeEvent: { isComposing: false, keyCode: 13 } })).toBe(false);
});

test("isInternalPath: only app-internal paths (starts with / but not // or /\\)", () => {
  expect(isInternalPath("/projects/1?task=2")).toBe(true);
  expect(isInternalPath("/me")).toBe(true);
  expect(isInternalPath("//evil.com")).toBe(false);
  expect(isInternalPath("/\\evil.com")).toBe(false);
  expect(isInternalPath("https://evil.com")).toBe(false);
  expect(isInternalPath("javascript:alert(1)")).toBe(false);
  expect(isInternalPath("")).toBe(false);
});

test("nextPathAfterLogin: only a single internal path string, else the home page", () => {
  expect(nextPathAfterLogin("/invite/abc_DEF-123")).toBe("/invite/abc_DEF-123");
  expect(nextPathAfterLogin("/projects/1?task=2")).toBe("/projects/1?task=2");
  expect(nextPathAfterLogin(undefined)).toBe("/");
  expect(nextPathAfterLogin(["/me", "/projects"])).toBe("/");
  expect(nextPathAfterLogin("//evil.com")).toBe("/");
  expect(nextPathAfterLogin("/\\evil.com")).toBe("/");
  expect(nextPathAfterLogin("https://evil.com")).toBe("/");
  expect(nextPathAfterLogin("/login")).toBe("/");
  expect(nextPathAfterLogin(`/${"a".repeat(600)}`)).toBe("/");
});

test("isInternalPath / nextPathAfterLogin: control characters, whitespace and backslashes never pass (browsers strip tab/CR/LF)", () => {
  const sneaky = ["/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "/\t\\evil", "/%5Cevil", "/%5cevil", "/ /evil.com", "/\u0000/x", "/\u007f/x"];
  for (const value of sneaky) {
    expect(isInternalPath(value)).toBe(false);
    expect(nextPathAfterLogin(value)).toBe("/");
  }
  // 주소창에서 디코드된 ?next= 값들
  for (const encoded of ["/%09/evil.com", "/%0A/evil.com", "/%0D/evil.com"]) {
    expect(nextPathAfterLogin(decodeURIComponent(encoded))).toBe("/");
  }
  // 정상 경로는 경로+쿼리+해시 그대로
  expect(nextPathAfterLogin("/projects/a-1?task=b%20c#x")).toBe("/projects/a-1?task=b%20c#x");
  expect(isInternalPath("/projects/1?task=abc-123")).toBe(true);
});

test("internalPath: dot segments that normalize into //host never pass", () => {
  for (const value of ["/..//evil.com", "/.//evil.com", "/%2e%2e//evil.com", "/%2e//evil.com", "/a/..//evil.com", "/%2E%2E//evil.com"]) {
    expect(isInternalPath(value)).toBe(false);
    expect(nextPathAfterLogin(value)).toBe("/");
  }
  // 그냥 점 경로는 앱 안 경로로 정리된다(// 로 시작하지 않는다).
  expect(nextPathAfterLogin("/a/../projects/1")).toBe("/projects/1");
});

test("invitePathOf: the invite page a login came from (to send signup back there), else null", () => {
  expect(invitePathOf("/invite/abc_DEF-123")).toBe("/invite/abc_DEF-123");
  expect(invitePathOf("/projects/1")).toBeNull();
  expect(invitePathOf("/")).toBeNull();
  expect(invitePathOf("/invite/")).toBeNull();
  expect(invitePathOf("/invite/abc/../../admin")).toBeNull();
  expect(invitePathOf("/invite/abc?x=1")).toBeNull();
  expect(invitePathOf("/invitex/abc")).toBeNull();
});

test("requestOrReport: a timed-out request reports the timeout message, not the browser's English text", async () => {
  const reports: string[] = [];
  const result = await requestOrReport(
    async () => { throw new DOMException("signal timed out", "TimeoutError"); }, "저장하지 못했습니다.", (m) => reports.push(m),
  );
  expect(result).toBeNull();
  expect(reports).toEqual(["저장하지 못했습니다. 응답이 너무 늦어 요청을 그만두었습니다."]);
});

test("requestOrReport: onUnauthorized runs on 401 only", async () => {
  let calls = 0;
  const onUnauthorized = () => { calls += 1; };
  await requestOrReport(async () => Response.json({ error: "로그인이 필요합니다." }, { status: 401 }), "x", () => undefined, { onUnauthorized });
  await requestOrReport(async () => Response.json({ error: "없음" }, { status: 404 }), "x", () => undefined, { onUnauthorized });
  expect(calls).toBe(1);
});

test("failureMessage: server text from ApiError, Korean text for network failures and timeouts", async () => {
  const apiError = await failedResponse(Response.json({ error: "권한이 없습니다." }, { status: 403 }), "불러오지 못했습니다.");
  expect(apiError).toBeInstanceOf(ApiError);
  expect(apiError.status).toBe(403);
  expect(failureMessage(apiError, "불러오지 못했습니다.")).toBe("권한이 없습니다.");
  expect(failureMessage(await failedResponse(new Response("x", { status: 500 }), "불러오지 못했습니다."), "불러오지 못했습니다."))
    .toBe("불러오지 못했습니다.");
  expect(failureMessage(new TypeError("Failed to fetch"), "불러오지 못했습니다.")).toBe("불러오지 못했습니다. 서버에 연결하지 못했습니다.");
  expect(failureMessage(new TypeError("Load failed"), "불러오지 못했습니다.")).not.toMatch(/[A-Za-z]/);
  expect(failureMessage(new DOMException("signal timed out", "TimeoutError"), "불러오지 못했습니다."))
    .toBe("불러오지 못했습니다. 응답이 너무 늦어 요청을 그만두었습니다.");
  expect(failureMessage("이상한 값", "불러오지 못했습니다.")).toBe("불러오지 못했습니다. 서버에 연결하지 못했습니다.");
});

test("timeoutSignal: aborts with a TimeoutError after the limit, and follows an outer signal", async () => {
  const timed = timeoutSignal(10);
  expect(timed.aborted).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(timed.aborted).toBe(true);
  expect(isTimeoutError(timed.reason)).toBe(true);

  const outer = new AbortController();
  const both = timeoutSignal(10_000, outer.signal);
  outer.abort();
  expect(both.aborted).toBe(true);
  expect(isTimeoutError(both.reason)).toBe(false);

  const already = new AbortController();
  already.abort();
  expect(timeoutSignal(10_000, already.signal).aborted).toBe(true);
});

test("apiFetch / sendJson: pass a signal that times out (SSE and uploads do not use them)", async () => {
  const original = globalThis.fetch;
  const seen: RequestInit[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => { seen.push(init ?? {}); return new Response("{}"); }) as typeof fetch;
  try {
    await apiFetch("/api/x", { cache: "no-store" });
    await sendJson("/api/y", "PATCH", { a: 1 });
  } finally {
    globalThis.fetch = original;
  }
  expect(seen).toHaveLength(2);
  for (const init of seen) expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(seen[0].cache).toBe("no-store");
  expect(seen[1].method).toBe("PATCH");
  expect(REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
});

test("sendJson: timeoutMs overrides the default limit (slow requests such as invitation mail)", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  })) as typeof fetch;
  try {
    const started = Date.now();
    const reason = await Promise.race([
      sendJson("/api/slow", "POST", { a: 1 }, { timeoutMs: 10 }).catch((error: unknown) => error),
      new Promise((resolve) => setTimeout(() => resolve("still waiting"), 1_000)),
    ]);
    expect(isTimeoutError(reason)).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
  } finally {
    globalThis.fetch = original;
  }
});

test("uid: a unique id even without crypto.randomUUID (plain-HTTP LAN dev pages)", () => {
  const ids = new Set(Array.from({ length: 200 }, () => uid()));
  expect(ids.size).toBe(200);
  const original = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
  Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true });
  try {
    const fallback = new Set(Array.from({ length: 200 }, () => uid()));
    expect(fallback.size).toBe(200);
    for (const id of fallback) expect(id).toMatch(/^[0-9a-f-]{16,}$/);
  } finally {
    if (original) Object.defineProperty(globalThis.crypto, "randomUUID", original);
    else delete (globalThis.crypto as { randomUUID?: unknown }).randomUUID;
  }
});
