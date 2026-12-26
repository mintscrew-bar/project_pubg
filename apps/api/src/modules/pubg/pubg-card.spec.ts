import { buildPubgAbilities, normalizePubgAbilityRating } from "@nexus/types";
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

describe("6각형 능력치", () => {
  const values = {
    kills: 27,
    damage: 27,
    survival: 56,
    ops: 60,
    comms: 70,
    teamplay: 33,
  };

  it("바깥 끝을 가장 높은 항목보다 한 칸 넉넉히 잡는다", () => {
    // 최고 70 → 바깥 끝 80
    const result = buildPubgAbilities(values, true)!;
    expect(result.map((item) => item.label)).toEqual([
      "평균 킬",
      "평균 딜",
      "생존",
      "운영",
      "소통",
      "팀 기여",
    ]);
    expect(result.find((item) => item.key === "comms")).toMatchObject({
      ratio: 0.88,
      value: 70,
    });
    expect(result.find((item) => item.key === "kills")?.ratio).toBe(0.34);
  });

  it("일반 사용자에게는 숫자를 싣지 않는다", () => {
    const result = buildPubgAbilities(values, false)!;
    expect(result.every((item) => !("value" in item))).toBe(true);
    expect(result[0].ratio).toBe(0.34);
  });

  it("운영·소통을 안 넣은 사람은 그 두 항목만 비운다", () => {
    const result = buildPubgAbilities(
      { ...values, ops: null, comms: null },
      true,
    )!;
    expect(result.find((item) => item.key === "ops")).toMatchObject({
      ratio: null,
      value: null,
    });
    // 최고 56 → 바깥 끝 70
    expect(result.find((item) => item.key === "survival")?.ratio).toBe(0.8);
  });

  it("값이 하나도 없으면 그리지 않는다", () => {
    expect(
      buildPubgAbilities(
        {
          kills: null,
          damage: null,
          survival: null,
          ops: null,
          comms: null,
          teamplay: null,
        },
        true,
      ),
    ).toBeNull();
  });

  it("운영자가 넣는 값은 0~100 정수로 다듬는다", () => {
    expect(normalizePubgAbilityRating(72.6)).toBe(73);
    expect(normalizePubgAbilityRating(140)).toBe(100);
    expect(normalizePubgAbilityRating(-5)).toBe(0);
    expect(normalizePubgAbilityRating("")).toBeNull();
    expect(normalizePubgAbilityRating(null)).toBeNull();
  });
});
