// 한국어 문구 도우미. next/headers 를 쓰지 않는다.

const HANGUL_FIRST = 0xac00; // 가
const HANGUL_LAST = 0xd7a3; // 힣
const FINALS_PER_SYLLABLE = 28; // 받침 자리 수(받침 없음 포함)

/** 목적격 조사: 마지막 글자에 받침이 있으면 "을", 없으면 "를". 마지막 글자가 한글 음절이 아니면 "를". */
export function objectParticle(word: string): "을" | "를" {
  const trimmed = word.trimEnd();
  const last = trimmed.charCodeAt(trimmed.length - 1); // 빈 문자열이면 NaN → 아래 비교에서 걸러진다
  if (!(last >= HANGUL_FIRST && last <= HANGUL_LAST)) return "를";
  return (last - HANGUL_FIRST) % FINALS_PER_SYLLABLE === 0 ? "를" : "을";
}
