// 화면(브라우저)에서 난 렌더 오류를 서버 로그로 보내고, 보드를 저절로 다시 그릴지 정하는 순수 도우미. 서버 모듈을 import 하지 않는다.

export const CLIENT_ERROR_LIMITS = { message: 500, stack: 4000, componentStack: 4000, path: 300 } as const;

export type ClientErrorReport = { message: string; stack: string; componentStack: string; path: string };

/**
 * 초대 링크(`/invite/<토큰>`)의 토큰을 가린다 — 토큰은 로그에 남기지 않는다. 이미 가린 것은 그대로다.
 * 로그인 화면의 `next=%2Finvite%2F<토큰>` 처럼 인코딩된 구분자도 잡는다.
 */
const redactInviteToken = (text: string) => text.replace(/(\/|%2F)invite(\/|%2F)[A-Za-z0-9_-]+/gi, "$1invite$2[redacted]");

// 자르기 전에 가린다 — 잘린 토큰 앞부분도 남기지 않게.
const cut = (value: unknown, max: number) => redactInviteToken(typeof value === "string" ? value : "").slice(0, max);

/** 보낼 오류 보고. 길이는 서버가 받는 한도로 자른다. 경로는 주소의 path 만(쿼리·해시는 빼서 할 일 id 정도만 남긴다). 초대 토큰은 가린다. */
export function clientErrorReport(error: unknown, componentStack: string | null | undefined, path: string): ClientErrorReport {
  const err = error instanceof Error ? error : new Error(String(error));
  return {
    message: cut(`${err.name}: ${err.message}`, CLIENT_ERROR_LIMITS.message),
    stack: cut(err.stack, CLIENT_ERROR_LIMITS.stack),
    componentStack: cut(componentStack, CLIENT_ERROR_LIMITS.componentStack),
    path: cut(path.split(/[?#]/)[0], CLIENT_ERROR_LIMITS.path),
  };
}

/** 서버가 받은 보고를 로그에 남기기 전에 한 번 더 가린다(옛 화면이나 직접 보낸 보고도 토큰을 남기지 않게). */
export function redactClientErrorReport(report: ClientErrorReport): ClientErrorReport {
  return {
    message: redactInviteToken(report.message),
    stack: redactInviteToken(report.stack),
    componentStack: redactInviteToken(report.componentStack),
    path: redactInviteToken(report.path),
  };
}

/**
 * 오류가 난 보드를 저절로 다시 그릴지. 최근 windowMs 안에 limit 번 넘게 났으면 멈추고 안내 화면을 보인다(같은 오류가 되풀이되며 깜빡이지 않게).
 * 돌려준 times 를 다음 판단에 넘긴다.
 */
export function autoRecovery(times: number[], now: number, limit = 3, windowMs = 30_000): { recover: boolean; times: number[] } {
  const recent = [...times.filter((at) => now - at < windowMs), now];
  return { recover: recent.length <= limit, times: recent };
}

/** 오류 보고를 보낸다(실패해도 조용히 넘어간다 — 보고가 화면을 더 망가뜨리지 않게). */
export function sendClientError(report: ClientErrorReport): void {
  try {
    void fetch("/api/client-errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // 보내지 못해도 그만이다.
  }
}
