// 댓글 멘션: 저장하지 않고 글에서 읽는다(`@이름`). 서버(알림)와 화면(강조·입력 목록)이 함께 쓰는 순수 함수만 둔다.
// 이름에 어떤 글자가 들어 있어도 되도록 정규식을 만들지 않고 글을 앞에서 훑는다.

export type MentionMember = { id: string; name: string };
type Match = { start: number; end: number; ids: string[] };

/** index 의 @ 앞이 글 시작이거나 공백류인가(이메일 `a@b` 는 멘션이 아니다). */
const opensMention = (text: string, index: number) => index === 0 || /\s/.test(text[index - 1]);

/** 글 안의 멘션을 앞에서부터. 이름은 긴 것부터 맞추고(`@민수정` 이 `@민수` 로 잡히지 않게), 뒤에 글자가 붙어도 된다(`@민수님`). 같은 이름이면 모두. */
function matchMentions(text: string, members: MentionMember[]): Match[] {
  const named = members.filter((member) => member.name.length > 0);
  const longestFirst = [...named].sort((x, y) => y.name.length - x.name.length);
  const matches: Match[] = [];
  let index = text.indexOf("@");
  while (index !== -1) {
    const found = opensMention(text, index) ? longestFirst.find((member) => text.startsWith(member.name, index + 1)) : undefined;
    if (found) {
      const end = index + 1 + found.name.length;
      matches.push({ start: index, end, ids: named.filter((member) => member.name === found.name).map((member) => member.id) });
      index = text.indexOf("@", end);
    } else {
      index = text.indexOf("@", index + 1);
    }
  }
  return matches;
}

/** 글에서 불린 멤버 id(한 사람은 한 번, 나온 순서). */
export function findMentions(text: string, members: MentionMember[]): string[] {
  return [...new Set(matchMentions(text, members).flatMap((match) => match.ids))];
}

/** 화면 강조용 조각. 이으면 원문이다. */
export function splitMentions(text: string, members: MentionMember[]): { text: string; mention: boolean }[] {
  const parts: { text: string; mention: boolean }[] = [];
  let cursor = 0;
  for (const { start, end } of matchMentions(text, members)) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), mention: false });
    parts.push({ text: text.slice(start, end), mention: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), mention: false });
  return parts;
}

/** 입력칸의 커서 앞에서 쓰고 있는 멘션(`@` 자리와 그 뒤 글자). 공백을 넘으면 쓰는 중이 아니다. */
export function activeMentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("@");
  if (start === -1 || !opensMention(before, start)) return null;
  const query = before.slice(start + 1);
  return /\s/.test(query) ? null : { start, query };
}

/** start(@ 자리)부터 caret 까지를 고른 이름으로 바꾸고 띄어쓰기를 더한다. 커서는 그 뒤로. */
export function applyMention(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const inserted = `@${name} `;
  return { text: text.slice(0, start) + inserted + text.slice(caret), caret: start + inserted.length };
}
