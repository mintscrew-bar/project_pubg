import {
  NOTICE_EMBED_BODY_MAX,
  NOTICE_EMBED_MAX,
  absoluteUrl,
  appendImages,
  discordTextToNotice,
  noticeToDiscordSections,
  richTextToMarkdown,
  trailingImageBlock,
} from "./notice-discord-format";

describe("디스코드 글 → 사이트 공지", () => {
  it("첫 줄이 제목, 나머지가 본문이 된다", () => {
    expect(discordTextToNotice("## 점검 안내\n\n오늘 밤 10시", "공지")).toEqual(
      {
        title: "점검 안내",
        content: "오늘 밤 10시",
      },
    );
  });

  it("굵게 표시한 첫 줄도 제목으로 쓴다", () => {
    expect(discordTextToNotice("**게임 일정**\n토요일", "공지").title).toBe(
      "게임 일정",
    );
  });

  it("한 줄짜리는 본문에도 같은 글을 둔다", () => {
    expect(discordTextToNotice("오늘 게임 쉽니다", "공지")).toEqual({
      title: "오늘 게임 쉽니다",
      content: "오늘 게임 쉽니다",
    });
  });

  it("멘션과 전체 호출은 지운다", () => {
    const r = discordTextToNotice(
      "@everyone <@&123> 공지\n<@456> 확인",
      "공지",
    );
    expect(r.title).toBe("공지");
    expect(r.content).toBe("확인");
  });

  it("글이 없으면(그림만) 기본 제목을 쓴다", () => {
    expect(discordTextToNotice("  ", "공지 (1/1)")).toEqual({
      title: "공지 (1/1)",
      content: "",
    });
  });

  it("제목은 100자로 자른다", () => {
    expect(discordTextToNotice("가".repeat(150), "공지").title).toHaveLength(
      100,
    );
  });
});

describe("첨부 그림", () => {
  it("본문 뒤에 그림을 붙이고, 끝의 그림 줄만 다시 떼어낸다", () => {
    const content = appendImages("본문\n\n![가운데](/a.png)\n\n끝", [
      "/uploads/x.webp",
      "/uploads/y.webp",
    ]);
    expect(trailingImageBlock(content)).toBe(
      "![](/uploads/x.webp)\n\n![](/uploads/y.webp)",
    );
  });

  it("그림이 없으면 본문 그대로", () => {
    expect(appendImages("본문", [])).toBe("본문");
    expect(trailingImageBlock("본문")).toBe("");
  });
});

describe("사이트 공지 → 디스코드", () => {
  const app = "https://example.test";
  const url = `${app}/community/p1`;
  const more = `[전체 글 보기](${url})`;

  it("그림 자리에서 글을 끊어 글 + 그 아래 그림 토막으로 나눈다", () => {
    const r = noticeToDiscordSections(
      "첫 설명\n\n![a](/uploads/a.png)\n\n둘째 설명\n\n![b](https://x.test/b.png)\n\n맺음말",
      app,
      url,
    );
    expect(r).toEqual([
      {
        description: "첫 설명",
        imageUrl: "https://example.test/uploads/a.png",
      },
      { description: "둘째 설명", imageUrl: "https://x.test/b.png" },
      { description: "맺음말", imageUrl: null },
    ]);
  });

  it("그림이 없으면 토막 하나, 그림만 이어지면 글 없는 토막이 된다", () => {
    expect(noticeToDiscordSections("안내", app, url)).toEqual([
      { description: "안내", imageUrl: null },
    ]);
    expect(
      noticeToDiscordSections("안내\n![a](/a.png)\n![b](/b.png)", app, url),
    ).toEqual([
      { description: "안내", imageUrl: "https://example.test/a.png" },
      { description: "", imageUrl: "https://example.test/b.png" },
    ]);
  });

  it("편집기로 쓴 글은 JSON 문서 순서대로 글과 그림을 나눈다", () => {
    // 편집기 글은 본문에 글자만 남는다 — 머리글·목록·그림 자리는 contentJson 에만 있다
    const doc = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "1. 새 기능" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "굵게", marks: [{ type: "bold" }] },
            { type: "text", text: " 와 " },
            {
              type: "text",
              text: "링크",
              marks: [{ type: "link", attrs: { href: "https://x.test" } }],
            },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "하나" }],
                },
              ],
            },
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "둘" }] },
              ],
            },
          ],
        },
        { type: "image", attrs: { src: "/uploads/a.png", alt: "a" } },
        // 주소가 없는 그림은 건너뛴다
        { type: "image", attrs: { src: "" } },
        { type: "paragraph", content: [{ type: "text", text: "맺음말" }] },
      ],
    };
    expect(richTextToMarkdown(doc)).toBe(
      "## 1. 새 기능\n\n**굵게** 와 [링크](https://x.test)\n\n- 하나\n- 둘\n\n![](/uploads/a.png)\n\n맺음말",
    );
    expect(noticeToDiscordSections("글자만", app, url, doc)).toEqual([
      {
        description:
          "## 1. 새 기능\n\n**굵게** 와 [링크](https://x.test)\n\n- 하나\n- 둘",
        imageUrl: "https://example.test/uploads/a.png",
      },
      { description: "맺음말", imageUrl: null },
    ]);
    // 문서가 없거나 이상하면 본문을 그대로 쓴다
    expect(richTextToMarkdown(null)).toBe("");
    expect(noticeToDiscordSections("안내", app, url, "x")).toEqual([
      { description: "안내", imageUrl: null },
    ]);
  });

  it("긴 글은 잘라서 전체 글 링크를 붙인다 (임베드 글자 합 6000 안)", () => {
    const r = noticeToDiscordSections(
      `${"가".repeat(3000)}\n![a](/a.png)\n${"나".repeat(3000)}\n![b](/b.png)\n끝`,
      app,
      url,
    );
    const total = r.reduce((sum, s) => sum + s.description.length, 0);
    expect(total).toBeGreaterThan(NOTICE_EMBED_BODY_MAX);
    expect(total).toBeLessThan(4096);
    expect(r).toHaveLength(2);
    // 잘린 토막에는 그림을 붙이지 않는다
    expect(r[1].imageUrl).toBeNull();
    expect(r[1].description.endsWith(`…\n\n${more}`)).toBe(true);
  });

  it("토막이 임베드 수 상한을 넘으면 끊고 전체 글 링크를 붙인다", () => {
    const r = noticeToDiscordSections(
      Array.from({ length: 12 }, (_, n) => `글${n}\n![](/${n}.png)`).join("\n"),
      app,
      url,
    );
    expect(r).toHaveLength(NOTICE_EMBED_MAX);
    expect(r[NOTICE_EMBED_MAX - 1].description).toBe(`글9\n\n${more}`);
  });

  it("글도 그림도 없으면 링크만 남긴다", () => {
    expect(noticeToDiscordSections("  ", app, url)).toEqual([
      { description: more, imageUrl: null },
    ]);
  });

  it("절대 주소는 그대로 둔다", () => {
    expect(absoluteUrl("https://x.test/a.png", app)).toBe(
      "https://x.test/a.png",
    );
  });
});
