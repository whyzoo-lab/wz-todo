import { expect, test } from "vitest";
import { activeMentionQuery, applyMention, findMentions, splitMentions } from "@/lib/mentions";

const members = [{ id: "a", name: "민수" }, { id: "b", name: "민수정" }, { id: "c", name: "김(인턴)" }, { id: "d", name: "C++ 팀" }];

test("findMentions: 긴 이름 먼저", () => {
  expect(findMentions("@민수정 봐 주세요", members)).toEqual(["b"]);
  expect(findMentions("@민수 봐 주세요", members)).toEqual(["a"]);
});

test("findMentions: 뒤에 글자가 붙어도 된다", () => {
  expect(findMentions("@민수님 확인", members)).toEqual(["a"]);
});

test("findMentions: @ 앞은 글 시작이나 공백류만", () => {
  expect(findMentions("mail@민수", members)).toEqual([]);
  expect(findMentions("첫 줄\n@민수", members)).toEqual(["a"]);
});

test("findMentions: 동명이인은 둘 다, 같은 사람은 한 번", () => {
  expect(findMentions("@영희 @영희", [{ id: "x", name: "영희" }, { id: "y", name: "영희" }])).toEqual(["x", "y"]);
});

test("findMentions: 정규식 글자가 든 이름", () => {
  expect(findMentions("@김(인턴) @C++ 팀", members)).toEqual(["c", "d"]);
});

test("splitMentions: 조각을 이으면 원문", () => {
  const parts = splitMentions("안녕 @민수님 끝", members);
  expect(parts).toEqual([{ text: "안녕 ", mention: false }, { text: "@민수", mention: true }, { text: "님 끝", mention: false }]);
  expect(parts.map((part) => part.text).join("")).toBe("안녕 @민수님 끝");
});

test("splitMentions: 멘션이 없으면 한 조각, 빈 글이면 없음", () => {
  expect(splitMentions("그냥 글", members)).toEqual([{ text: "그냥 글", mention: false }]);
  expect(splitMentions("", members)).toEqual([]);
});

test("activeMentionQuery: 커서 앞 @ 뒤 글자", () => {
  expect(activeMentionQuery("안녕 @민", 5)).toEqual({ start: 3, query: "민" });
  expect(activeMentionQuery("@", 1)).toEqual({ start: 0, query: "" });
  expect(activeMentionQuery("a@b", 3)).toBeNull();
  expect(activeMentionQuery("@민수 끝", 5)).toBeNull(); // 공백 뒤로는 쿼리가 아니다
});

test("activeMentionQuery: 커서가 @ 앞이면 없음", () => {
  expect(activeMentionQuery("안녕 @민", 2)).toBeNull();
});

test("applyMention: 고른 이름과 띄어쓰기를 넣고 커서를 그 뒤로", () => {
  expect(applyMention("안녕 @민 끝", 3, 5, "민수")).toEqual({ text: "안녕 @민수  끝", caret: 7 });
});
