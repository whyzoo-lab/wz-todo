import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
    globalSetup: ["tests/global-setup.ts"],
    setupFiles: ["tests/setup.ts"],
    // next build 가 .next/standalone/tests 에 옛 사본을 남긴다 — 그것까지 돌지 않도록 tests/ 만 본다.
    include: ["tests/**/*.test.ts"],
    exclude: ["node_modules/**", ".next/**"],
    // 모든 테스트 파일이 테스트용 PostgreSQL 한 곳을 같이 쓰므로 파일을 차례로 돌린다.
    fileParallelism: false,
    // 기본 제한(테스트 5초·훅 10초)은 PC 가 바쁘거나 Postgres 로 돌릴 때 모자란다. 시간이 넘은 테스트는 비동기 작업을 남긴 채
    // 다음 테스트로 넘어가고, 그 테스트의 resetDb 가 남은 작업의 행을 지워 FK 오류가 줄줄이 난다(느린 실행에서 한두 개가 아니라 수십 개가 실패).
    // 한가할 때는 이 한도에 닿지 않으므로 값이 커도 느려지지 않는다.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
