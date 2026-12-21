import { expect, test, vi } from "vitest";
import { holdLoginRedirect, loginPath, loginRedirectFor, redirectToLogin } from "@/lib/login-redirect";

test("loginPath: /login?next=<that page>, the home page needs no next", () => {
  expect(loginPath("/me")).toBe("/login?next=%2Fme");
  expect(loginPath("/admin/users")).toBe("/login?next=%2Fadmin%2Fusers");
  expect(loginPath("/projects/1?task=2")).toBe(`/login?next=${encodeURIComponent("/projects/1?task=2")}`);
  expect(loginPath("/")).toBe("/login");
  // 앱 밖의 주소·로그인 화면 자신은 next 로 싣지 않는다.
  expect(loginPath("//evil.com")).toBe("/login");
  expect(loginPath("/login?next=/me")).toBe("/login");
});

test("loginRedirectFor: where a 401 in the browser goes — nothing on the login and invite pages (no loops, public pages)", () => {
  expect(loginRedirectFor("/projects/1?task=2")).toBe(`/login?next=${encodeURIComponent("/projects/1?task=2")}`);
  expect(loginRedirectFor("/notifications")).toBe("/login?next=%2Fnotifications");
  expect(loginRedirectFor("/login")).toBeNull();
  expect(loginRedirectFor("/login?next=/me")).toBeNull();
  expect(loginRedirectFor("/invite/abc")).toBeNull();
});

test("redirectToLogin: one move for many 401s, and again later if the page stayed (the user chose to stay on an unsaved-changes prompt)", () => {
  vi.useFakeTimers();
  const replace = vi.fn();
  vi.stubGlobal("window", {
    location: { pathname: "/projects/1", search: "?task=2", hash: "", replace },
    setTimeout: globalThis.setTimeout,
  });
  try {
    redirectToLogin();
    redirectToLogin();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(`/login?next=${encodeURIComponent("/projects/1?task=2")}`);
    vi.advanceTimersByTime(5_000);
    redirectToLogin();
    expect(replace).toHaveBeenCalledTimes(2);
    // 모듈의 "옮기는 중" 표시를 풀어 다음 테스트에 남기지 않는다.
    vi.advanceTimersByTime(5_000);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test("holdLoginRedirect: 로그아웃하는 동안 도착한 401 은 지금 화면을 next 로 남기지 않는다(잠시 뒤나 풀면 다시 옮긴다)", () => {
  vi.useFakeTimers();
  const replace = vi.fn();
  vi.stubGlobal("window", {
    location: { pathname: "/projects/1", search: "", hash: "", replace },
    setTimeout: globalThis.setTimeout,
  });
  try {
    holdLoginRedirect();
    redirectToLogin();
    expect(replace).not.toHaveBeenCalled();
    // 로그아웃이 실패하면 바로 푼다.
    holdLoginRedirect(0);
    redirectToLogin();
    expect(replace).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    // 풀지 않아도 잠시 뒤에는 저절로 풀린다(다시 로그인한 뒤의 401 은 옮겨야 한다).
    holdLoginRedirect();
    vi.advanceTimersByTime(10_000);
    redirectToLogin();
    expect(replace).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
