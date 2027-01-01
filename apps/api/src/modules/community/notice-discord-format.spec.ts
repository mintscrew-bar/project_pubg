import {
  NOTICE_EMBED_BODY_MAX,
  absoluteUrl,
  appendImages,
  discordTextToNotice,
  noticeToDiscordBody,
  richTextImageUrls,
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

  it("그림 문법은 빼고 첫 그림을 대표 그림으로 쓴다", () => {
    const r = noticeToDiscordBody("안내\n\n![a](/uploads/a.png)", app, url);
    expect(r.description).toBe("안내");
    expect(r.imageUrl).toBe("https://example.test/uploads/a.png");
  });

  it("그림 4장까지는 모두 붙이고, 넘으면 전체 글 링크를 붙인다", () => {
    const two = noticeToDiscordBody(
      "안내\n![a](https://x.test/a.png)\n![b](https://x.test/b.png)",
      app,
      url,
    );
    expect(two.description).toBe("안내");
    expect(two.imageUrl).toBe("https://x.test/a.png");
    expect(two.imageUrls).toEqual([
      "https://x.test/a.png",
      "https://x.test/b.png",
    ]);

    const five = noticeToDiscordBody(
      [1, 2, 3, 4, 5].map((n) => `![](https://x.test/${n}.png)`).join("\n"),
      app,
      url,
    );
    expect(five.imageUrls).toHaveLength(4);
    expect(five.description).toContain(`[전체 글 보기](${url})`);
  });

  it("편집기로 쓴 글은 JSON 문서에서 그림을 찾는다", () => {
    // 편집기 글은 본문에 글자만 남는다 — 그림은 contentJson 에만 있다
    const doc = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "안내" }] },
        { type: "image", attrs: { src: "/uploads/a.png", alt: "a" } },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                { type: "image", attrs: { src: "https://x.test/b.png" } },
              ],
            },
          ],
        },
        // 주소가 없는 그림은 건너뛴다
        { type: "image", attrs: { src: "" } },
      ],
    };
    expect(richTextImageUrls(doc)).toEqual([
      "/uploads/a.png",
      "https://x.test/b.png",
    ]);
    const r = noticeToDiscordBody("안내", app, url, doc);
    expect(r.description).toBe("안내");
    expect(r.imageUrls).toEqual([
      "https://example.test/uploads/a.png",
      "https://x.test/b.png",
    ]);
    // 문서가 없거나 이상해도 터지지 않는다
    expect(richTextImageUrls(null)).toEqual([]);
    expect(noticeToDiscordBody("안내", app, url, "x").imageUrls).toEqual([]);
  });

  it("긴 글은 잘라서 전체 글 링크를 붙인다 (임베드 상한 4096 안)", () => {
    const r = noticeToDiscordBody("가".repeat(6000), app, url);
    expect(r.description.length).toBeLessThan(4096);
    expect(r.description.length).toBeGreaterThan(NOTICE_EMBED_BODY_MAX);
    expect(r.description.endsWith(`[전체 글 보기](${url})`)).toBe(true);
  });

  it("그림만 있는 글은 링크만 남긴다", () => {
    expect(noticeToDiscordBody("![a](/a.png)", app, url).description).toBe(
      `[전체 글 보기](${url})`,
    );
  });

  it("절대 주소는 그대로 둔다", () => {
    expect(absoluteUrl("https://x.test/a.png", app)).toBe(
      "https://x.test/a.png",
    );
  });
});
