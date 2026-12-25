import {
  MIN_ROUNDS_FOR_BALANCE,
  PUBG_BALANCE_VERSION,
  calculateAutoBalanceScore,
} from "@nexus/types";

describe("PUBG 편성 점수 자동 산정", () => {
  it("근거가 하나도 없으면 점수를 내지 않는다", () => {
    // "데이터 부족"과 "낮은 점수"는 다르다. 0점으로 떨어뜨리면 안 된다.
    const result = calculateAutoBalanceScore({});
    expect(result.score).toBeNull();
    expect(result.basis).toEqual([]);
  });

  it("공식 랭크만 있어도 점수가 나온다", () => {
    // 서브티어로 다음 티어(마스터 88)까지의 간격을 나눈다: 74 + 14 × 2/5 = 79.6 → 80
    const result = calculateAutoBalanceScore({ officialTier: "Diamond 3" });
    expect(result.score).toBe(80);
    // 같은 티어의 가장 낮은 서브티어는 바닥 점수, 서브티어가 없으면(마스터) 그대로
    expect(calculateAutoBalanceScore({ officialTier: "Diamond 5" }).score).toBe(
      74,
    );
    expect(calculateAutoBalanceScore({ officialTier: "Master" }).score).toBe(
      88,
    );
    expect(result.basis).toEqual(["OFFICIAL_RANK"]);
  });

  it("모르는 티어 문자열은 무시한다", () => {
    expect(
      calculateAutoBalanceScore({ officialTier: "Unranked" }).score,
    ).toBeNull();
  });

  it("표본이 적으면 내전 성적을 반영하지 않는다", () => {
    const result = calculateAutoBalanceScore({
      officialTier: "Gold",
      averageScrimRank: 1,
      averageTeamCount: 16,
      roundsPlayed: MIN_ROUNDS_FOR_BALANCE - 1,
      averagePlayerKills: 6,
      averagePlayerDamage: 700,
      averageSurvivedSec: 1500,
      playerRounds: MIN_ROUNDS_FOR_BALANCE - 1,
    });
    // 한두 판 잘한 사람이 최상위로 튀어 오르면 안 된다.
    expect(result.score).toBe(50);
    expect(result.basis).toEqual(["OFFICIAL_RANK"]);
    expect(result.lowSample).toBe(true);
  });

  it("표본이 충분하면 다섯 항목이 비중대로 들어간다", () => {
    const result = calculateAutoBalanceScore({
      officialTier: "Gold",
      averageScrimRank: 1,
      averageTeamCount: 16,
      roundsPlayed: MIN_ROUNDS_FOR_BALANCE,
      averagePlayerKills: 2,
      averagePlayerDamage: 250,
      averageSurvivedSec: 750,
      playerRounds: MIN_ROUNDS_FOR_BALANCE,
    });
    // 골드 50×.35 + 1위 100×.25 + 킬 50×.2 + 딜량 50×.15 + 생존 50×.05
    // = 17.5 + 25 + 10 + 7.5 + 2.5 = 62.5 → 63
    expect(result.score).toBe(63);
    expect(result.basis).toEqual([
      "OFFICIAL_RANK",
      "SCRIM_RANK",
      "PLAYER_KILLS",
      "PLAYER_DAMAGE",
      "PLAYER_SURVIVAL",
    ]);
    expect(result.lowSample).toBe(false);
  });

  it("킬내기·벽킬내기만 한 사람도 개인 기록으로 점수가 나온다", () => {
    // 공식 랭크도 배틀로얄 내전도 없다. 비중은 킬 50% · 딜량 37.5% · 생존 12.5%
    const result = calculateAutoBalanceScore({
      averagePlayerKills: 2.88,
      averagePlayerDamage: 393,
      averageSurvivedSec: 931,
      playerRounds: 16,
    });
    // 킬 72×.2 + 딜량 79×.15 + 생존 62×.05 = 29.35, ÷ .4 = 73.4 → 73
    expect(result.score).toBe(73);
    expect(result.basis).toEqual([
      "PLAYER_KILLS",
      "PLAYER_DAMAGE",
      "PLAYER_SURVIVAL",
    ]);
    expect(result.lowSample).toBe(false);
  });

  it("순위는 팀 수를 감안한다 — 4팀 중 2위와 16팀 중 2위는 다르다", () => {
    const small = calculateAutoBalanceScore({
      averageScrimRank: 2,
      averageTeamCount: 4,
      roundsPlayed: 10,
    });
    const large = calculateAutoBalanceScore({
      averageScrimRank: 2,
      averageTeamCount: 16,
      roundsPlayed: 10,
    });
    expect(large.score!).toBeGreaterThan(small.score!);
  });

  it("개인 기록은 기준선에서 멈춘다 — 한 판에 몰린 킬로 과대평가되지 않게", () => {
    const top = calculateAutoBalanceScore({
      averagePlayerKills: 4,
      averagePlayerDamage: 500,
      averageSurvivedSec: 1500,
      playerRounds: 10,
    });
    const extreme = calculateAutoBalanceScore({
      averagePlayerKills: 15,
      averagePlayerDamage: 2000,
      averageSurvivedSec: 1800,
      playerRounds: 10,
    });
    expect(top.score).toBe(100);
    expect(extreme.score).toBe(100);
  });

  it("점수는 0~100 을 벗어나지 않는다", () => {
    const result = calculateAutoBalanceScore({
      officialTier: "Grandmaster",
      averageScrimRank: 1,
      averageTeamCount: 25,
      roundsPlayed: 50,
      averagePlayerKills: 40,
      averagePlayerDamage: 9000,
      averageSurvivedSec: 9000,
      playerRounds: 50,
    });
    expect(result.score).toBeLessThanOrEqual(100);
    expect(result.score).toBeGreaterThanOrEqual(0);
  });

  it("산식 버전을 함께 돌려준다 — 바뀌면 저장된 점수를 다시 계산해야 한다", () => {
    expect(calculateAutoBalanceScore({ officialTier: "Gold" }).version).toBe(
      PUBG_BALANCE_VERSION,
    );
  });
});
