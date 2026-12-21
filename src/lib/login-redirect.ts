// 로그인 화면으로 보낼 때의 주소. 서버 페이지(세션 없음 → redirect)와 브라우저(요청이 401 → 이동)가 같이 쓴다.
// next/headers 를 쓰지 않는 순수 모듈이다.
import { nextPathAfterLogin } from "@/lib/client-api";

/** `/login?next=<path>` — 로그인 뒤 그 화면으로 돌아온다. 첫 화면·앱 밖 주소·로그인 화면 자신이면 그냥 `/login`. */
export function loginPath(path: string): string {
  const next = nextPathAfterLogin(path);
  return next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
}

/** 지금 화면(경로+쿼리+해시)에서 401 을 받았을 때 갈 곳. 로그인·초대 화면(로그인 없이 쓰는 곳)이면 null — 그 자리에 둔다. */
export function loginRedirectFor(current: string): string | null {
  if (/^\/(?:login|invite)(?:[/?#]|$)/.test(current)) return null;
  return loginPath(current);
}

let redirecting = false;
let heldUntil = 0;
/** 로그아웃 요청 동안 401 을 무시할 시간. 그보다 늦게 오는 401 은 다시 로그인한 뒤의 것일 수 있다. */
const LOGOUT_HOLD_MS = 5_000;

/**
 * 로그아웃하는 동안(서버가 세션을 끝낸 뒤 응답이 오기 전) 다른 요청이 받은 401 로 로그인 화면에 앞사람이 보던 화면을 next 로 남기지 않게 막는다.
 * ms 동안 막는다 — 로그아웃이 실패하면 0 으로 바로 푼다.
 */
export function holdLoginRedirect(ms: number = LOGOUT_HOLD_MS): void {
  heldUntil = ms > 0 ? Date.now() + ms : 0;
}
/** 옮기기 시작한 뒤 이만큼 지나도 화면이 그대로면(저장 안 한 변경 확인 창에서 "머물기") 다음 401 때 다시 옮긴다. */
const REDIRECT_RETRY_MS = 2_000;

/** 세션이 끝났다(401) — 지금 화면을 next 로 실어 로그인 화면으로 보낸다. 여러 요청이 함께 401 을 받아도 한 번만 옮긴다. */
export function redirectToLogin(): void {
  if (redirecting || typeof window === "undefined" || Date.now() < heldUntil) return;
  const target = loginRedirectFor(`${window.location.pathname}${window.location.search}${window.location.hash}`);
  if (!target) return;
  redirecting = true;
  window.setTimeout(() => { redirecting = false; }, REDIRECT_RETRY_MS);
  window.location.replace(target);
}
