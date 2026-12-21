import { expect, test } from "vitest";
import { createLoadGate, nextReconnectDelay, RECONNECT_MAX_MS, RECONNECT_MIN_MS } from "@/lib/project-sync";

test("load gate: applies responses in order", () => {
  const gate = createLoadGate();
  const first = gate.begin();
  expect(gate.settle(first)).toBe("apply");
  const second = gate.begin();
  expect(gate.settle(second)).toBe("apply");
});

test("load gate: an older response that arrives after a newer one is dropped", () => {
  const gate = createLoadGate();
  const older = gate.begin();
  const newer = gate.begin();
  expect(gate.settle(newer)).toBe("apply");
  expect(gate.settle(older)).toBe("drop");
});

test("load gate: a GET that started before a mutation that has since succeeded is not applied — reload instead", () => {
  const gate = createLoadGate();
  const before = gate.begin(); // 체크하기 전에 시작한 불러오기(SSE 등)
  gate.committed(); // 체크 저장 성공
  expect(gate.settle(before)).toBe("reload");
  // 다시 불러온 것은 반영한다
  const after = gate.begin();
  expect(gate.settle(after)).toBe("apply");
});

test("load gate: a GET started after the mutation succeeded is applied", () => {
  const gate = createLoadGate();
  gate.committed();
  const after = gate.begin();
  expect(gate.settle(after)).toBe("apply");
});

test("load gate: a stale GET that is also older than an applied one is just dropped", () => {
  const gate = createLoadGate();
  const stale = gate.begin();
  gate.committed();
  const fresh = gate.begin();
  expect(gate.settle(fresh)).toBe("apply");
  expect(gate.settle(stale)).toBe("drop");
});

test("reconnect delay: 3s first, doubles, capped at 30s", () => {
  expect(nextReconnectDelay(null)).toBe(RECONNECT_MIN_MS);
  expect(RECONNECT_MIN_MS).toBe(3_000);
  expect(nextReconnectDelay(3_000)).toBe(6_000);
  expect(nextReconnectDelay(12_000)).toBe(24_000);
  expect(nextReconnectDelay(24_000)).toBe(RECONNECT_MAX_MS);
  expect(nextReconnectDelay(RECONNECT_MAX_MS)).toBe(30_000);
});
