import { expect, test } from "vitest";
import { isCrossSiteRequest } from "@/lib/same-origin";

const base = { host: "todo.example.com", appOrigin: null };

test("같은 출처에서 온 POST 는 통과한다", () => {
  expect(isCrossSiteRequest({ ...base, method: "POST", origin: "https://todo.example.com", secFetchSite: "same-origin" })).toBe(false);
  // 기본 포트는 생략한 것과 같다.
  expect(isCrossSiteRequest({ ...base, host: "todo.example.com:443", method: "POST", origin: "https://todo.example.com", secFetchSite: null })).toBe(false);
  expect(isCrossSiteRequest({ host: "127.0.0.1:7410", method: "PATCH", origin: "http://127.0.0.1:7410", secFetchSite: "same-origin" })).toBe(false);
  // 대소문자는 보지 않는다.
  expect(isCrossSiteRequest({ ...base, host: "TODO.example.com", method: "post", origin: "https://todo.EXAMPLE.com", secFetchSite: "SAME-ORIGIN" })).toBe(false);
});

test("Sec-Fetch-Site 가 cross-site·same-site 면 막는다", () => {
  expect(isCrossSiteRequest({ ...base, method: "POST", origin: "https://evil.example", secFetchSite: "cross-site" })).toBe(true);
  expect(isCrossSiteRequest({ ...base, method: "POST", origin: "https://other.example.com", secFetchSite: "same-site" })).toBe(true);
  expect(isCrossSiteRequest({ ...base, method: "DELETE", origin: null, secFetchSite: "cross-site" })).toBe(true);
});

test("Sec-Fetch-Site 가 없으면 Origin 의 호스트를 요청 호스트와 견준다", () => {
  expect(isCrossSiteRequest({ ...base, method: "POST", origin: "https://evil.example", secFetchSite: null })).toBe(true);
  expect(isCrossSiteRequest({ ...base, method: "POST", origin: "http://todo.example.com:8080", secFetchSite: null })).toBe(true);
  expect(isCrossSiteRequest({ ...base, method: "POST", origin: "null", secFetchSite: null })).toBe(true);
  // same-origin 이라고 해도 Origin 이 다르면 막는다.
  expect(isCrossSiteRequest({ ...base, method: "POST", origin: "https://evil.example", secFetchSite: "same-origin" })).toBe(true);
});

test("APP_ORIGIN 에서 온 요청은 Host 가 달라도(프록시) 받는다", () => {
  expect(isCrossSiteRequest({ host: "127.0.0.1:7410", appOrigin: "https://todo.example.com", method: "POST", origin: "https://todo.example.com", secFetchSite: "same-origin" })).toBe(false);
  expect(isCrossSiteRequest({ host: "127.0.0.1:7410", appOrigin: "https://todo.example.com", method: "POST", origin: "https://evil.example", secFetchSite: null })).toBe(true);
});

test("헤더가 없는 옛 클라이언트·curl 과 안전한 메서드는 통과한다", () => {
  expect(isCrossSiteRequest({ ...base, method: "POST", origin: null, secFetchSite: null })).toBe(false);
  expect(isCrossSiteRequest({ ...base, method: "GET", origin: "https://evil.example", secFetchSite: "cross-site" })).toBe(false);
  expect(isCrossSiteRequest({ ...base, method: "HEAD", origin: null, secFetchSite: "cross-site" })).toBe(false);
});

test("메서드를 모르면(관문) Origin 이 없는 요청은 링크로 연 GET 으로 보고 통과시킨다", () => {
  expect(isCrossSiteRequest({ ...base, origin: null, secFetchSite: "cross-site" })).toBe(false);
  expect(isCrossSiteRequest({ ...base, origin: "https://other.example.com", secFetchSite: "same-site" })).toBe(true);
  expect(isCrossSiteRequest({ ...base, origin: "https://todo.example.com", secFetchSite: "same-origin" })).toBe(false);
});
