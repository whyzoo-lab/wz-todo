// 브라우저 쪽 화면들이 API 를 부를 때 같이 쓰는 작은 도우미. 서버 모듈을 import 하지 않는다.

/** 실패 응답의 `{ error }` 문구(apiError 가 만든 한국어 문구). 없으면 fallback. */
export async function errorMessage(response: Response, fallback: string): Promise<string> {
  const data = (await response.json().catch(() => ({}))) as { error?: unknown };
  return typeof data.error === "string" && data.error ? data.error : fallback;
}

/** 실패 응답에서 만든 오류(문구는 서버가 준 한국어 문구). 이 타입의 문구만 화면에 그대로 보인다 — failureMessage. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

/** 실패 응답을 ApiError 로: `if (!response.ok) throw await failedResponse(response, "…하지 못했습니다.")`. */
export async function failedResponse(response: Response, fallback: string): Promise<ApiError> {
  return new ApiError(await errorMessage(response, fallback), response.status);
}

/** 시간 제한에 걸려 끊긴 요청의 오류인지. */
export function isTimeoutError(reason: unknown): boolean {
  return typeof reason === "object" && reason !== null && (reason as { name?: unknown }).name === "TimeoutError";
}

/**
 * catch 에서 화면에 보일 문구. ApiError 면 서버 문구, 시간 제한이면 "… 응답이 너무 늦어 요청을 그만두었습니다.",
 * 그 밖(연결 실패 — 브라우저의 영어 문구 "Failed to fetch"·"Load failed" 등)은 "… 서버에 연결하지 못했습니다.".
 */
export function failureMessage(reason: unknown, fallback: string): string {
  if (reason instanceof ApiError) return reason.message;
  if (isTimeoutError(reason)) return `${fallback} 응답이 너무 늦어 요청을 그만두었습니다.`;
  return `${fallback} 서버에 연결하지 못했습니다.`;
}

/** 브라우저 요청의 시간 제한. 응답이 없는 연결 하나가 저장 중 상태·요청 줄·보드 갱신을 붙잡지 않게 한다(SSE·파일 올리기는 쓰지 않는다). */
export const REQUEST_TIMEOUT_MS = 20_000;

/** ms 뒤에 TimeoutError 로 끊기는 signal. signal 을 주면 그것이 먼저 끊겨도 같이 끊긴다. */
export function timeoutSignal(ms: number, signal?: AbortSignal | null): AbortSignal {
  const controller = new AbortController();
  if (signal?.aborted) {
    controller.abort(signal.reason);
    return controller.signal;
  }
  const timer = setTimeout(() => controller.abort(new DOMException("요청 시간이 지났습니다.", "TimeoutError")), ms);
  signal?.addEventListener("abort", () => {
    clearTimeout(timer);
    controller.abort(signal.reason);
  }, { once: true });
  return controller.signal;
}

/** 시간 제한(기본 REQUEST_TIMEOUT_MS)을 둔 fetch. */
export function apiFetch(url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  return fetch(url, { ...init, signal: timeoutSignal(timeoutMs, init.signal) });
}

/**
 * JSON 본문을 보내는 요청(시간 제한 있음). body 가 없으면 본문 없이 보낸다.
 * timeoutMs: 서버가 오래 걸릴 수 있는 요청만 늘린다(예: 이메일 초대 — 서버가 메일 전송을 최대 15초 기다린다).
 */
export function sendJson(
  url: string,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  body?: unknown,
  options: { timeoutMs?: number } = {},
): Promise<Response> {
  return apiFetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, options.timeoutMs);
}

/**
 * 요청을 보내고, 성공하면 응답을, 실패하면 null 을 돌려준다. 실패 문구는 report 로 넘긴다(보통 오류 토스트):
 * 서버가 준 한국어 문구, 없으면 failMessage, 연결 자체가 안 되면 "`failMessage` 서버에 연결하지 못했습니다."(failureMessage).
 * onUnauthorized 를 주면 401(세션이 끝남)일 때 부른다 — 로그인한 화면이 로그인 화면으로 보낼 때 쓴다(로그인 폼 자신은 주지 않는다).
 */
export async function requestOrReport(
  request: () => Promise<Response>,
  failMessage: string,
  report: (message: string) => void,
  options: { onUnauthorized?: () => void } = {},
): Promise<Response | null> {
  let response: Response;
  try {
    response = await request();
  } catch (reason) {
    report(failureMessage(reason, failMessage));
    return null;
  }
  if (response.ok) return response;
  if (response.status === 401) options.onUnauthorized?.();
  report(await errorMessage(response, failMessage));
  return null;
}

/**
 * 화면에서 쓰는 임시 id. crypto.randomUUID 는 보안 컨텍스트(HTTPS·localhost)에만 있다 — 개발 중 폰으로
 * http://<PC IP> 에 붙으면 없으므로 getRandomValues(없으면 Math.random)로 같은 꼴을 만든다.
 */
export function uid(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === "function") cryptoApi.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 한글 입력기가 글자를 조합하는 중인지 — 이때의 Enter 는 조합을 끝낼 뿐이니 저장·제출하지 않는다. */
export function isImeComposing(event: { nativeEvent: { isComposing?: boolean; keyCode?: number } }): boolean {
  return Boolean(event.nativeEvent.isComposing) || event.nativeEvent.keyCode === 229;
}

const INTERNAL_BASE = "http://internal.invalid";

/**
 * 앱 안의 경로면 그 경로(경로+쿼리+해시)를, 아니면 null. 다른 사이트로 보내는 열린 리다이렉트를 막는다:
 * `/` 로 시작해야 하고, 공백·제어 문자(브라우저는 탭·줄바꿈을 지워 `/<탭>/evil.com` 을 `//evil.com` 으로 읽는다)·
 * 역슬래시(`/\` 도 다른 사이트)·인코딩된 역슬래시(%5C)는 받지 않는다. 마지막으로 URL 로 풀어 출처가 그대로인지,
 * 정리된 경로가 `//`·`/\` 로 시작하지 않는지 보고, 정리된 경로를 돌려준다.
 */
export function internalPath(link: unknown): string | null {
  if (typeof link !== "string" || !link.startsWith("/")) return null;
  if (/[\s\\\u0000-\u001f\u007f]|%5c/i.test(link)) return null;
  let url: URL;
  try {
    url = new URL(link, INTERNAL_BASE);
  } catch {
    return null;
  }
  if (url.origin !== INTERNAL_BASE) return null;
  // 점 경로(`/..//evil.com`, `/%2e%2e//evil.com` …)는 정리되면서 `//evil.com` 이 될 수 있다 — 정리된 경로가 `//`·`/\` 로
  // 시작하면 받지 않는다. 돌려주는 값은 언제나 정리된 경로라 `//` 로 시작하는 값은 나올 수 없다.
  if (/^\/[/\\]/.test(url.pathname)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** 앱 안의 경로인지(internalPath 참고). 알림 링크는 서버가 이미 검사하지만, 화면에서 옮겨 가기 전에 한 번 더 본다. */
export function isInternalPath(link: string): boolean {
  return internalPath(link) !== null;
}

/**
 * 로그인 뒤 돌아갈 곳(`/login?next=…`). 앱 안의 경로 한 개만 받고(다른 사이트로 보내는 열린 리다이렉트 금지),
 * 로그인 화면 자신이나 너무 긴 값이면 첫 화면으로.
 */
export function nextPathAfterLogin(value: unknown): string {
  if (typeof value === "string" && value.length > 512) return "/";
  const path = internalPath(value);
  if (path === null) return "/";
  return /^\/login(?:[/?#]|$)/.test(path) ? "/" : path;
}

/**
 * 로그인 화면이 초대 링크에서 왔으면(`?next=/invite/<토큰>`) 그 초대 화면 경로. 그 로그인 화면에서는 일반 가입 신청 대신 여기로 돌려보낸다 —
 * 일반 가입은 승인 대기 계정을 만들어 그 초대를 막는다. 아니면 null.
 */
export function invitePathOf(next: string): string | null {
  return /^\/invite\/[A-Za-z0-9_-]+$/.test(next) ? next : null;
}
