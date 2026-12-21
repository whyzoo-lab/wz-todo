import { describe, expect, it } from "vitest";
import { renderMarkdown } from "@/lib/markdown";

describe("renderMarkdown 링크", () => {
  it("주소 안의 * 는 기울임·굵게 태그로 바뀌지 않는다", () => {
    const html = renderMarkdown("[문서](https://example.com/a*b*c)");
    expect(html).toContain('href="https://example.com/a*b*c"');
    expect(html).not.toContain("<em>");
  });

  it("주소 안의 ** 도 그대로 둔다", () => {
    const html = renderMarkdown("[문서](https://example.com/a**b**c)");
    expect(html).toContain('href="https://example.com/a**b**c"');
    expect(html).not.toContain("<strong>");
  });

  it("주소 안의 ` 는 코드 태그로 바뀌지 않는다", () => {
    const html = renderMarkdown("[문서](https://example.com/x`y`)");
    expect(html).toContain('href="https://example.com/x`y`"');
    expect(html).not.toContain("<code>");
  });

  it("주소의 * 하나가 뒤쪽 기울임과 짝을 맞추지 않는다", () => {
    const html = renderMarkdown("[검색](https://g.com/q?a*) 그리고 *중요*");
    expect(html).toContain('href="https://g.com/q?a*"');
    expect(html).toContain("<em>중요</em>");
    expect(html).toMatch(/<a [^>]*>검색<\/a> 그리고 <em>중요<\/em>/);
  });

  it("링크 글자와 링크 밖의 서식은 그대로 적용한다", () => {
    const html = renderMarkdown("**굵게** [*기울임* 글](https://example.com) `코드`");
    expect(html).toContain("<strong>굵게</strong>");
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noreferrer"><em>기울임</em> 글</a>');
    expect(html).toContain("<code>코드</code>");
  });

  it("http/https 가 아닌 주소는 링크로 만들지 않는다", () => {
    expect(renderMarkdown("[x](javascript:alert(1))")).not.toContain("<a ");
  });
});
