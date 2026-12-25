import { stabilizePubgTier } from "@nexus/types";

const tier = (previousTier: string | null, score: number | null) =>
  stabilizePubgTier({ previousTier, score });

describe("등급 변화 제한", () => {
  it("처음 정해지는 등급은 점수 그대로 낸다", () => {
    expect(tier(null, 44.6)).toBe("7");
    expect(tier(null, 17.8)).toBe("10");
    expect(tier(null, null)).toBeNull();
  });

  it("경계를 살짝 넘은 정도로는 바뀌지 않는다", () => {
    // 7티어 기준은 40점. 8티어인 사람이 40.5점이 돼도 그대로 8티어
    expect(tier("8", 40.5)).toBe("8");
    expect(tier("8", 41.9)).toBe("8");
    // 7티어인 사람이 39.1점이 돼도 그대로 7티어
    expect(tier("7", 39.1)).toBe("7");
    expect(tier("7", 38)).toBe("7");
  });

  it("경계를 2점 넘게 지나면 바뀐다", () => {
    expect(tier("8", 42)).toBe("7");
    expect(tier("7", 37.9)).toBe("8");
  });

  it("한 번에 한 단계만 움직인다", () => {
    expect(tier("8", 75)).toBe("7");
    expect(tier("3", 10)).toBe("4");
  });

  it("배린이와 9티어 사이도 같은 규칙이다", () => {
    // 9티어 기준은 20점
    expect(tier("10", 21)).toBe("10");
    expect(tier("10", 22)).toBe("9");
    expect(tier("9", 18.5)).toBe("9");
    expect(tier("9", 17.9)).toBe("10");
    // 배린이 아래는 없다
    expect(tier("10", 0)).toBe("10");
  });

  it("점수가 없어지면 등급도 없다", () => {
    expect(tier("7", null)).toBeNull();
  });
});
