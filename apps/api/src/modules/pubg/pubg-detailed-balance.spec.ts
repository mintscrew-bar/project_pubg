import {
  PUBG_EVAL_FULL_CONFIDENCE_GAMES,
  PUBG_EVAL_PRIOR_SCORE,
  calculateDetailedBalanceScore,
  type PubgEvalGame,
} from "@nexus/types";

/** 판 하나 — 안 적은 값은 평범한 판으로 채운다 */
const game = (over: Partial<PubgEvalGame> = {}): PubgEvalGame => ({
  kills: 2,
  assists: 1,
  knocks: 2,
  damage: 250,
  died: true,
  survivedSec: 900,
  headshotKills: 0,
  revives: 0,
  killPlace: 20,
  participants: 64,
  teamDamage: 1000,
  survivalOrder: 0.5,
  teamPlacement: 8,
  teamCount: 16,
  teamKills: 0,
  deathType: "byplayer",
  ...over,
});
const many = (count: number, over: Partial<PubgEvalGame> = {}) =>
  Array.from({ length: count }, () => game(over));

describe("PUBG 세부 평가 점수", () => {
  it("근거가 하나도 없으면 점수를 내지 않는다", () => {
    const result = calculateDetailedBalanceScore({ games: [] });
    expect(result.score).toBeNull();
    expect(result.provisional).toBe(false);
  });

  it("판이 6판 미만이면 내전 기록을 쓰지 않는다", () => {
    const result = calculateDetailedBalanceScore({
      officialTier: "Gold",
      games: many(5, { kills: 8, damage: 1000 }),
    });
    // 공식 랭크(골드 50)만 남고, 판수 보정도 하지 않는다
    expect(result.score).toBe(50);
    expect(result.groups.COMBAT).toBeNull();
    expect(result.provisional).toBe(false);
  });

  it("판수가 적으면 기준점 쪽으로 당기고 임시로 표시한다", () => {
    const top = { kills: 8, damage: 1000, knocks: 8, killPlace: 1 };
    const few = calculateDetailedBalanceScore({ games: many(10, top) });
    const full = calculateDetailedBalanceScore({
      games: many(PUBG_EVAL_FULL_CONFIDENCE_GAMES, top),
    });
    expect(few.autoScore).toBe(full.autoScore);
    expect(few.provisional).toBe(true);
    expect(full.provisional).toBe(false);
    expect(full.score).toBe(full.autoScore);
    // 10판이면 기준점에서 실제 점수까지의 1/3 만 간다
    expect(few.score).toBeCloseTo(
      PUBG_EVAL_PRIOR_SCORE + (few.autoScore! - PUBG_EVAL_PRIOR_SCORE) / 3,
      1,
    );
  });

  it("한 판에 몰린 기록은 판당 상한에서 잘린다", () => {
    const steady = calculateDetailedBalanceScore({
      games: many(30, { kills: 2 }),
    });
    // 29판은 0킬, 한 판만 60킬 — 평균은 2킬이지만 상한(8) 때문에 0.27킬로 센다
    const spike = calculateDetailedBalanceScore({
      games: [game({ kills: 60 }), ...many(29, { kills: 0 })],
    });
    expect(steady.items.kills!.value).toBe(2);
    expect(spike.items.kills!.value).toBeCloseTo(8 / 30);
  });

  it("세부 스탯이 없는 판만 있으면 그 항목을 빼고 계산한다", () => {
    const result = calculateDetailedBalanceScore({
      games: many(30, {
        headshotKills: null,
        revives: null,
        killPlace: null,
        participants: null,
      }),
    });
    expect(result.items.headshotRate).toBeNull();
    expect(result.items.revives).toBeNull();
    expect(result.items.killRank).toBeNull();
    // 0점으로 치지 않으므로 교전 묶음은 남은 세 항목만으로 나온다:
    // 킬 2/6.5 = 31 × .3, 딜량 250/750 = 33 × .3, 기절 2/6.5 = 31 × .15 → ÷ .75 = 31.8
    expect(result.groups.COMBAT).toBe(31.8);
  });

  it("지원 역할은 팀 기여에서 드러난다", () => {
    const fragger = calculateDetailedBalanceScore({
      games: many(30, { assists: 0, revives: 0 }),
    });
    const support = calculateDetailedBalanceScore({
      games: many(30, { assists: 2, revives: 1 }),
    });
    expect(support.groups.TEAMPLAY!).toBeGreaterThan(fragger.groups.TEAMPLAY!);
    expect(support.groups.COMBAT).toBe(fragger.groups.COMBAT);
  });

  it("최근 50판만 본다", () => {
    const result = calculateDetailedBalanceScore({
      games: [...many(50, { kills: 4 }), ...many(100, { kills: 0 })],
    });
    expect(result.games).toBe(50);
    expect(result.items.kills!.value).toBe(4);
  });

  it("판수가 적어도 낮은 점수는 올려 주지 않는다", () => {
    const weak = { kills: 0, damage: 20, knocks: 0, assists: 0 };
    const result = calculateDetailedBalanceScore({ games: many(10, weak) });
    expect(result.autoScore!).toBeLessThan(PUBG_EVAL_PRIOR_SCORE);
    expect(result.score).toBe(result.autoScore);
  });

  it("공식 랭크가 없으면 팀 순위 비중을 줄인다", () => {
    // 팀 순위만 1위(100점)이고 나머지는 바닥인 사람 — 팀 덕으로 올라가면 안 된다
    const carried = {
      kills: 0,
      damage: 0,
      knocks: 0,
      assists: 0,
      survivedSec: 0,
      survivalOrder: 0,
      teamDamage: 1000,
      teamPlacement: 1,
    };
    const result = calculateDetailedBalanceScore({ games: many(30, carried) });
    // 결과 100 × .05 ÷ (.4 + .2 + .15 + .05) = 6.25 → 6.2 (비중 25%였다면 25)
    expect(result.groups.RESULT).toBe(100);
    expect(result.score).toBe(6.2);
  });

  it("팀킬·자기장 사망·자살은 판당 횟수만큼 감점한다", () => {
    const clean = calculateDetailedBalanceScore({ games: many(30) });
    const dirty = calculateDetailedBalanceScore({
      games: [
        game({ teamKills: 2 }),
        game({ deathType: "byzone" }),
        game({ deathType: "byzone" }),
        game({ deathType: "suicide" }),
        ...many(26),
      ],
    });
    // 팀킬 2/30×50 = 3.3, 자기장 2/30×15 = 1, 자살 1/30×30 = 1 → 5.3점
    expect(dirty.penalty.items.teamKills).toEqual({ count: 2, points: 3.3 });
    expect(dirty.penalty.total).toBe(5.3);
    expect(dirty.score).toBeCloseTo(clean.score! - 5.3, 1);
    expect(clean.penalty.total).toBe(0);
  });

  it("감점 합계는 상한을 넘지 않는다", () => {
    const result = calculateDetailedBalanceScore({
      games: many(30, { teamKills: 3 }),
    });
    expect(result.penalty.total).toBe(15);
  });

  it("운영자 보정은 묶음 점수에 더하고, 태도는 최종 점수에 더한다", () => {
    const base = calculateDetailedBalanceScore({ games: many(30) });
    const adjusted = calculateDetailedBalanceScore({
      games: many(30),
      adjustments: { COMBAT: -20, MANNER: -10 },
    });
    expect(adjusted.autoGroups.COMBAT).toBe(base.autoGroups.COMBAT);
    expect(adjusted.groups.COMBAT).toBe(base.groups.COMBAT! - 20);
    expect(adjusted.autoScore).toBe(base.autoScore);
    // 교전 −20 × 비중 .4 ÷ 전체 비중 .8 = −10, 그리고 태도 −10
    // 단계마다 소수 첫째 자리로 반올림해서 0.1 까지는 어긋날 수 있다
    expect(Math.abs(adjusted.score! - (base.score! - 10 - 10))).toBeLessThan(
      0.15,
    );
  });

  it("보정 값은 ±30 으로 자르고 0은 버린다", () => {
    const result = calculateDetailedBalanceScore({
      games: many(30),
      adjustments: { COMBAT: 99, TEAMPLAY: 0, MANNER: -99 },
    });
    expect(result.adjustments).toEqual({ COMBAT: 30, MANNER: -30 });
  });

  it("교전 기록이 거의 없으면 다른 항목이 좋아도 배린이로 판정한다", () => {
    // 오래 살고 팀은 늘 1위지만 킬·딜량이 거의 없다
    const passenger = {
      kills: 0,
      damage: 40,
      knocks: 0,
      assists: 2,
      revives: 2,
      survivedSec: 1800,
      survivalOrder: 1,
      teamPlacement: 1,
      died: false,
    };
    const result = calculateDetailedBalanceScore({
      games: many(30, passenger),
    });
    expect(result.newbie).toBe(true);
    expect(result.autoScore!).toBeGreaterThan(20);
    expect(result.score).toBe(19.9);
    // 킬이든 딜량이든 한쪽이라도 기준을 넘으면 판정하지 않는다
    expect(
      calculateDetailedBalanceScore({
        games: many(30, { ...passenger, damage: 100 }),
      }).newbie,
    ).toBe(false);
  });

  it("점수는 소수 첫째 자리까지 낸다", () => {
    const result = calculateDetailedBalanceScore({
      games: many(30, { kills: 3, damage: 333 }),
    });
    expect(result.score).toBe(Math.round(result.score! * 10) / 10);
    expect(Number.isInteger(result.score! * 10)).toBe(true);
  });
});
