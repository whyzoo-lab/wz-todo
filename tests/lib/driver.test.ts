import { afterEach, expect, test, vi } from "vitest";
import { all, transaction } from "@/lib/db";

afterEach(() => {
  vi.restoreAllMocks();
});

async function waitFor(check: () => boolean, timeoutMs = 5_000) {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error("기다리던 일이 일어나지 않았습니다.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// 풀에서 놀고 있는 연결이 끊기면(PostgreSQL 재시작·pg_terminate_backend) pg Pool 이 'error' 를 낸다.
// 처리기가 없으면 처리되지 않은 'error' 이벤트로 던져져 프로세스(여기서는 vitest)가 잡지 않은 예외를 본다.
test("놀고 있는 연결이 끊겨도 던지지 않고 로그만 남기며, 다음 쿼리는 새 연결로 돈다", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let txPid: number | null = null;
  let targetPid = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });

  // 트랜잭션이 연결 하나를 붙잡은 동안 바깥 쿼리는 다른 연결을 쓰고, 끝나면 그 연결은 풀에서 논다.
  const txDone = transaction(async () => {
    txPid = (await all<{ pid: number }>("SELECT pg_backend_pid() AS pid"))[0].pid;
    await gate;
    await all("SELECT pg_terminate_backend(?)", targetPid);
  });
  await waitFor(() => txPid !== null);
  targetPid = (await all<{ pid: number }>("SELECT pg_backend_pid() AS pid"))[0].pid;
  expect(targetPid).not.toBe(txPid);
  release();
  await txDone;

  await waitFor(() => errors.mock.calls.some((call) => String(call[0]).includes("[db]")));
  // 오류 객체에는 연결 설정(비밀번호 포함)이 딸려 있다 — 글자만 찍는다.
  const logged = errors.mock.calls.find((call) => String(call[0]).includes("[db]"))!;
  expect(logged.every((arg) => typeof arg === "string")).toBe(true);
  expect(logged.join(" ")).toContain("57P01");
  expect((await all<{ n: number }>("SELECT 1 AS n"))[0].n).toBe(1);
});
