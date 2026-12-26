import { canSeePubgScore, pubgTierBand, pubgTierBandLabel } from "@nexus/types";

describe("pubgTierBand — 등급 안 상·중·하", () => {
  it("그 등급의 점수 폭을 셋으로 나눈다", () => {
    // 7티어는 40~50점
    expect(pubgTierBand("7", 40)).toBe("하");
    expect(pubgTierBand("7", 43)).toBe("하");
    expect(pubgTierBand("7", 44)).toBe("중");
    expect(pubgTierBand("7", 46)).toBe("중");
    expect(pubgTierBand("7", 47)).toBe("상");
    expect(pubgTierBand("7", 49)).toBe("상");
  });

  it("1티어는 92~100점을 나눈다", () => {
    expect(pubgTierBand("1", 92)).toBe("하");
    expect(pubgTierBand("1", 96)).toBe("중");
    expect(pubgTierBand("1", 99)).toBe("상");
  });

  it("등급이 버티는 동안 폭을 벗어난 점수는 가까운 끝으로 붙인다", () => {
    expect(pubgTierBand("7", 39)).toBe("하");
    expect(pubgTierBand("7", 51)).toBe("상");
  });

  it("등급이 없으면 구간도 없고, 배린이는 나누지 않는다", () => {
    expect(pubgTierBand(null, 50)).toBeNull();
    expect(pubgTierBand("10", 18)).toBeNull();
  });

  it("점수 없이 등급만 있으면 가운데로 둔다", () => {
    expect(pubgTierBand("6", null)).toBe("중");
  });

  it("화면 표기", () => {
    expect(pubgTierBandLabel("8", "상")).toBe("8티어 상");
    expect(pubgTierBandLabel("10", null)).toBe("배린이");
    expect(pubgTierBandLabel(null, null)).toBe("등급 산정 전");
  });

  it("편성 점수는 관리자와 부운영자만 본다", () => {
    expect(canSeePubgScore("ADMIN")).toBe(true);
    expect(canSeePubgScore("MODERATOR")).toBe(true);
    expect(canSeePubgScore("USER")).toBe(false);
    expect(canSeePubgScore(undefined)).toBe(false);
  });
});
