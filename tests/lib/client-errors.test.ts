import { expect, test } from "vitest";
import { autoRecovery, CLIENT_ERROR_LIMITS, clientErrorReport, redactClientErrorReport } from "@/lib/client-errors";

test("clientErrorReport: 이름·메시지·스택을 담고, 경로의 쿼리·해시는 버리고, 한도로 자른다", () => {
  const error = new TypeError("x is undefined");
  const report = clientErrorReport(error, "\n    at TaskCard\n    at StageColumn", "/projects/p1?task=t1#top");
  expect(report.message).toBe("TypeError: x is undefined");
  expect(report.stack).toContain("x is undefined");
  expect(report.componentStack).toContain("TaskCard");
  expect(report.path).toBe("/projects/p1");

  const long = clientErrorReport(new Error("m".repeat(2000)), "c".repeat(9000), `/${"p".repeat(900)}`);
  expect(long.message.length).toBe(CLIENT_ERROR_LIMITS.message);
  expect(long.componentStack.length).toBe(CLIENT_ERROR_LIMITS.componentStack);
  expect(long.path.length).toBe(CLIENT_ERROR_LIMITS.path);
});

test("clientErrorReport: Error 가 아닌 값도 문자열로 담는다", () => {
  expect(clientErrorReport("boom", null, "/").message).toBe("Error: boom");
  expect(clientErrorReport("boom", null, "/").componentStack).toBe("");
});

test("autoRecovery: 30초 안에 세 번까지는 다시 그리고, 네 번째는 멈춘다. 오래된 기록은 잊는다", () => {
  let times: number[] = [];
  const decide = (now: number) => {
    const result = autoRecovery(times, now);
    times = result.times;
    return result.recover;
  };
  expect([decide(0), decide(1_000), decide(2_000)]).toEqual([true, true, true]);
  expect(decide(3_000)).toBe(false);
  // 30초가 지나면 앞의 기록은 빠진다.
  times = [];
  expect([decide(0), decide(10_000), decide(20_000), decide(31_000)]).toEqual([true, true, true, true]);
});

test("clientErrorReport: 초대 링크의 토큰은 경로·메시지·스택 어디서든 가린다", () => {
  const token = "Abc_123-xyzTOKENvalue0987654321abcdEFGH";
  const error = new Error(`fetch failed: https://todo.example.com/invite/${token}?x=1`);
  error.stack = `Error: boom
    at InviteAccept (https://todo.example.com/invite/${token}:10:5)`;
  const report = clientErrorReport(error, `
    at InviteAccept (/invite/${token})`, `/invite/${token}`);
  expect(report.path).toBe("/invite/[redacted]");
  expect(JSON.stringify(report)).not.toContain(token);
  expect(report.message).toContain("/invite/[redacted]?x=1");
  expect(report.stack).toContain("/invite/[redacted]:10:5");
  // 초대가 아닌 경로는 그대로 둔다.
  expect(clientErrorReport(error, null, "/projects/p1").path).toBe("/projects/p1");
});

test("redactClientErrorReport: 서버도 받은 보고를 한 번 더 가린다(이미 가린 것은 그대로)", () => {
  const raw = { message: "x /invite/secret-token", stack: "/invite/secret-token/y", componentStack: "", path: "/invite/secret-token" };
  const once = redactClientErrorReport(raw);
  expect(once).toEqual({ message: "x /invite/[redacted]", stack: "/invite/[redacted]/y", componentStack: "", path: "/invite/[redacted]" });
  expect(redactClientErrorReport(once)).toEqual(once);
});

test("URL 인코딩된 초대 경로(next=%2Finvite%2F…)의 토큰도 가린다", () => {
  const raw = { message: "login?next=%2Finvite%2Fsecret-token", stack: "next=%2finvite%2fsecret-token&x", componentStack: "", path: "/login" };
  const once = redactClientErrorReport(raw);
  expect(once.message).toBe("login?next=%2Finvite%2F[redacted]");
  expect(once.stack).toBe("next=%2finvite%2f[redacted]&x");
  expect(JSON.stringify(once)).not.toContain("secret-token");
  expect(redactClientErrorReport(once)).toEqual(once);
});
