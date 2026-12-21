// 다른 사이트에서 온 상태 변경 요청을 가려낸다(CSRF 방어). 세션 쿠키는 sameSite: lax 라 다른 사이트의 POST 에는
// 실리지 않지만, 같은 사이트의 다른 하위 도메인(*.example.com)에서 온 요청과 로그인·로그아웃 CSRF(쿠키가 필요 없다)는 막지 못한다.
// next/headers 를 쓰지 않는 순수 함수다 — 헤더를 읽어 넘기는 것은 route-guards.ts 가 한다.

export type OriginCheckInput = {
  /** 요청 메서드. 모르면(route-guards 는 헤더만 본다) 비워 둔다. */
  method?: string | null;
  origin: string | null;
  secFetchSite: string | null;
  /** 요청의 Host 헤더(포트 포함). */
  host: string | null;
  /** 앱의 공개 주소(APP_ORIGIN). 프록시가 Host 를 바꿔도 이 주소에서 온 요청은 받는다. */
  appOrigin?: string | null;
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * 막아야 할 요청인가.
 * - GET·HEAD·OPTIONS 는 막지 않는다(다른 사이트의 링크로 연 첨부 등 — 상태를 바꾸지 않는다).
 * - 메서드를 모를 때 Origin 이 없으면 막지 않는다: 브라우저는 GET·HEAD 가 아닌 요청에는 늘 Origin 을 싣는다.
 * - `Sec-Fetch-Site` 가 cross-site·same-site 면 막는다(브라우저가 정하는 값이라 스크립트가 바꿀 수 없다).
 * - 그 밖에 Origin 이 있는데 그 호스트가 요청 호스트(또는 APP_ORIGIN)와 다르면 막는다. `Origin: null` 도 막는다.
 * - 두 헤더가 모두 없으면(옛 브라우저·curl) 막지 않는다.
 */
export function isCrossSiteRequest(input: OriginCheckInput): boolean {
  const method = input.method?.trim().toUpperCase();
  if (method && SAFE_METHODS.has(method)) return false;
  const origin = input.origin?.trim() || null;
  if (!method && !origin) return false;

  const site = input.secFetchSite?.trim().toLowerCase();
  if (site === "cross-site" || site === "same-site") return true;
  if (!origin) return false;

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return true; // "null"(샌드박스·불투명 출처) 등
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return true;
  const allowed = [hostWithScheme(originUrl.protocol, input.host), hostOf(input.appOrigin)].filter((host): host is string => !!host);
  // 비교할 호스트를 하나도 모르면 판단하지 않는다.
  if (allowed.length === 0) return false;
  return !allowed.includes(originUrl.host);
}

/** Host 헤더를 Origin 과 같은 모양(기본 포트 생략, 소문자)으로 맞춘다. */
function hostWithScheme(protocol: string, host: string | null | undefined): string | null {
  if (!host?.trim()) return null;
  try {
    return new URL(`${protocol}//${host.trim()}`).host;
  } catch {
    return null;
  }
}

function hostOf(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    return new URL(value.trim()).host;
  } catch {
    return null;
  }
}
