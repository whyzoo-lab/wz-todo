// Node.js 런타임에서만 불린다(instrumentation.ts 가 NEXT_RUNTIME 을 확인하고 가져온다). 운영 설정을 점검하고, 삭제 표시된 지 30일이 지난 할 일과
// 오래된 알림(읽은 지 90일·만든 지 180일)을 기동 때 한 번, 이후 6시간마다 지우고, 마감 알림 슬롯이 돌 때인지 기동 때 한 번, 이후 5분마다 본다.

const PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DUE_REMINDER_TICK_MS = 5 * 60 * 1000;

export async function registerNode() {
  // `next build` 중에는 서버가 뜨는 것이 아니므로 시작하지 않는다.
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  // 운영에서 비밀 키가 비어 있으면 서버를 끝낸다. 던지기만 하면 프로세스는 살아서 모든 요청에 500 을 주므로,
  // 컨테이너가 재시작을 되풀이하며 로그에 이유를 남기도록 종료 코드로 끝낸다.
  const { assertProductionConfig, isServerless } = await import("@/lib/runtime");
  try {
    assertProductionConfig();
  } catch (error) {
    console.error(`[wz-todo] ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
  // 서버리스는 프로세스가 오래 살지 않아 타이머가 의미 없다.
  if (isServerless()) return;

  // 개발 중 모듈이 다시 로드돼도 타이머가 겹쳐 쌓이지 않게 한다.
  const globalWithTimer = globalThis as typeof globalThis & { __wzTodoPurgeTimer?: NodeJS.Timeout; __wzTodoDueTimer?: NodeJS.Timeout };
  if (globalWithTimer.__wzTodoPurgeTimer) return;

  const { purgeDeletedTasks } = await import("@/lib/tasks");
  const { purgeOldNotifications } = await import("@/lib/notify");
  const purge = async () => {
    try {
      const count = await purgeDeletedTasks(new Date());
      if (count > 0) console.log(`[wz-todo] 삭제 후 30일이 지난 할 일 ${count}개를 정리했습니다.`);
    } catch (error) {
      console.error("[wz-todo] 삭제된 할 일 정리 실패:", error);
    }
    // 할 일 정리가 실패해도 알림 정리는 따로 돈다.
    try {
      const count = await purgeOldNotifications(new Date());
      if (count > 0) console.log(`[wz-todo] 오래된 알림 ${count}개를 정리했습니다.`);
    } catch (error) {
      console.error("[wz-todo] 오래된 알림 정리 실패:", error);
    }
  };
  // 시작을 붙잡지 않는다: 첫 정리는 기동과 따로 돈다.
  void purge();
  globalWithTimer.__wzTodoPurgeTimer = setInterval(purge, PURGE_INTERVAL_MS);
  globalWithTimer.__wzTodoPurgeTimer.unref();

  const { runDueReminders } = await import("@/lib/due-reminders");
  const remind = async () => {
    try {
      const count = await runDueReminders(new Date());
      if (count > 0) console.log(`[wz-todo] 마감 알림 ${count}통을 보냈습니다.`);
    } catch (error) {
      console.error("[wz-todo] 마감 알림 실패:", error);
    }
  };
  void remind();
  globalWithTimer.__wzTodoDueTimer = setInterval(remind, DUE_REMINDER_TICK_MS);
  globalWithTimer.__wzTodoDueTimer.unref();
}
