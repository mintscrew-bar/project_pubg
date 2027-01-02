import {
  TIER_BOARD_BODY_MAX,
  TIER_BOARD_HEAD_TITLE,
  buildTierBoardSections,
  escapeDiscordText,
  tierBoardKeyOfTitle,
  type TierBoardEntry,
} from "./tier-board";

const entry = (
  name: string,
  tier: string | null,
  band: TierBoardEntry["band"] = null,
  provisional = false,
): TierBoardEntry => ({ name, tier, band, provisional });

describe("디스코드 #티어표 글", () => {
  const sections = buildTierBoardSections(
    [
      entry("Delta", "7", "하"),
      entry("Alpha_Kim", "7", "상"),
      entry("Charlie", "7", "중", true),
      entry("Echo", "8", "상"),
      entry("Golf", "10"),
      entry("India", null),
    ],
    "https://example.com/pubg/ranking",
  );

  it("안내 글 → 높은 티어 순 → 배린이 → 등급 산정 전 순서이고, 빈 티어는 없다", () => {
    expect(sections.map((s) => s.key)).toEqual([
      "head",
      "7",
      "8",
      "10",
      "none",
    ]);
    expect(sections[0].title).toBe(TIER_BOARD_HEAD_TITLE);
    expect(sections[0].body).toContain("https://example.com/pubg/ranking");
  });

  it("티어 글은 상·중·하로 묶고 사람이 없는 구간은 줄을 만들지 않는다", () => {
    expect(sections[1].title).toBe("7티어 · 3명");
    expect(sections[1].body).toBe(
      ["**상**  Alpha\\_Kim", "**중**  Charlie (임시)", "**하**  Delta"].join(
        "\n",
      ),
    );
    expect(sections[2].body).toBe("**상**  Echo");
  });

  it("배린이와 등급 산정 전은 구간 없이 이름만 적는다", () => {
    expect(sections[3]).toMatchObject({ title: "배린이 · 1명", body: "Golf" });
    expect(sections[4]).toMatchObject({
      title: "등급 산정 전 · 1명",
      body: "India",
    });
  });

  it("편성 점수는 어디에도 없다", () => {
    expect(JSON.stringify(sections)).not.toMatch(/점수/);
  });

  it("사람이 아주 많으면 한도 안에서 자르고 빠진 사람 수를 적는다", () => {
    const many = Array.from({ length: 600 }, (_, i) =>
      entry(`Player${String(i).padStart(4, "0")}`, "9", "중"),
    );
    const body = buildTierBoardSections(many, "u")[1].body;
    expect(body.length).toBeLessThanOrEqual(TIER_BOARD_BODY_MAX + 60);
    expect(body).toMatch(/외 \d+명은 사이트에서/);
  });

  it("제목으로 어느 글인지 알아본다", () => {
    for (const section of sections)
      expect(tierBoardKeyOfTitle(section.title)).toBe(section.key);
    expect(tierBoardKeyOfTitle("DROP.ing 서버 규칙")).toBeNull();
    expect(tierBoardKeyOfTitle(null)).toBeNull();
  });

  it("닉네임의 밑줄·별표가 디스코드 꾸밈으로 먹지 않게 한다", () => {
    expect(escapeDiscordText("SR_JDJ_89*")).toBe("SR\\_JDJ\\_89\\*");
  });
});
