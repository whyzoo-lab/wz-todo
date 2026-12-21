// 보드의 열린 할 일(시트)과 주소의 `?task=` 를 맞추는 순수 판단(useTaskRoute 가 쓴다). 서버 모듈을 import 하지 않는다.

/**
 * 같은 보드에서 주소로 다른 할 일이 들어왔을 때(알림 링크 등 — router.push 라 popstate 가 없다) 할 일.
 * - none: 이미 그 시트다. open: 바로 연다(고치던 것이 없다).
 * - ask: 저장하지 않은 변경이 있다 — 먼저 묻는다. wait: 저장 중이다 — 끝나면 다시 본다.
 * - ignore: 이미 확인 창이 떠 있다 — 링크는 버리고 주소를 지금 시트로 되돌린다.
 * ask·wait·ignore 동안 주소는 지금 시트로 되돌려 둔다(주소와 시트가 어긋나지 않게).
 */
export type LinkedTaskStep = "none" | "open" | "ask" | "wait" | "ignore";

export function linkedTaskStep(s: {
  target: string | null; current: string | null; dirty: boolean; saving: boolean; asking: boolean;
}): LinkedTaskStep {
  if (s.target === s.current) return "none";
  if (!s.current || (!s.dirty && !s.saving)) return "open";
  if (s.saving) return "wait";
  return s.asking ? "ignore" : "ask";
}
