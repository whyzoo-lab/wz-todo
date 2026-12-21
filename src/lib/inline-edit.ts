// 그 자리 편집(InlineText)의 결정 규칙. 브라우저와 테스트가 함께 쓰므로 서버 모듈을 import 하지 않는다.

export type InlineKeyAction = "save" | "cancel" | null;

/**
 * 입력칸에서 누른 키가 무엇을 뜻하는지: Enter = 저장, Esc = 취소.
 * 한글 조합 중의 Enter·Esc 는 조합을 끝낼 뿐이다 — 그때 저장하면 마지막 글자가 빠지거나 두 번 저장된다.
 */
export function inlineKeyAction(key: string, composing: boolean): InlineKeyAction {
  if (composing) return null;
  if (key === "Enter") return "save";
  if (key === "Escape") return "cancel";
  return null;
}

/** 저장할 값: 앞뒤 공백을 걷어 낸 새 값. 비었거나 원래 값과 같으면 null(저장하지 않고 원래 값을 둔다). */
export function inlineCommitValue(original: string, draft: string): string | null {
  const next = draft.trim();
  if (!next || next === original.trim()) return null;
  return next;
}
