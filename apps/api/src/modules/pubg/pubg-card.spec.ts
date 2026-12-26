import { isProvisionalTier, summarizeCardStats } from "./pubg-card.service";

describe("등급 카드 숫자", () => {
  it("KDA 는 (킬+어시스트)÷데스, 평딜은 판당 평균", () => {
    expect(
      summarizeCardStats({
        games: 16,
        kills: 28,
        assists: 11,
        deaths: 16,
        damage: 3264,
      }),
    ).toEqual({ games: 16, kda: 2.44, averageDamage: 204 });
  });

  it("한 번도 안 죽었으면 킬+어시스트를 그대로 쓴다", () => {
    expect(
      summarizeCardStats({
        games: 2,
        kills: 5,
        assists: 1,
        deaths: 0,
        damage: 700,
      }).kda,
    ).toBe(6);
  });

  it("기록이 없으면 숫자를 비운다", () => {
    expect(
      summarizeCardStats({
        games: 0,
        kills: 0,
        assists: 0,
        deaths: 0,
        damage: 0,
      }),
    ).toEqual({ games: 0, kda: null, averageDamage: null });
  });
});

describe("임시 등급", () => {
  const base = { nexusTier: "8", nexusTierSource: "AUTO" };
  it("자동 산정이고 30판이 안 되면 임시", () => {
    expect(isProvisionalTier({ ...base, balanceSampleSize: 16 })).toBe(true);
    expect(isProvisionalTier({ ...base, balanceSampleSize: 30 })).toBe(false);
  });
  it("운영자가 정한 등급이나 산정 전은 임시가 아니다", () => {
    expect(
      isProvisionalTier({
        nexusTier: "6",
        nexusTierSource: "ADMIN",
        balanceSampleSize: 0,
      }),
    ).toBe(false);
    expect(
      isProvisionalTier({
        nexusTier: null,
        nexusTierSource: "NONE",
        balanceSampleSize: 0,
      }),
    ).toBe(false);
    expect(isProvisionalTier(null)).toBe(false);
  });
});
