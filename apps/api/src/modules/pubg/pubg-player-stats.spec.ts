import { pointBreakdown, summarizePlayerRows } from "./pubg-history.service";

/** 판 기록 한 줄 — 안 적은 값은 평범한 판으로 채운다 */
const row = (over: Partial<Parameters<typeof summarizePlayerRows>[0][0]>) => ({
  mode: "COOP" as const,
  placement: 5,
  kills: 0,
  assists: 0,
  knocks: 0,
  damage: 0,
  died: true,
  survivedSec: 600,
  headshotKills: null,
  longestKill: null,
  revives: null,
  moveDistance: null,
  ...over,
});

describe("summarizePlayerRows", () => {
  it("판이 없으면 비율·평균을 0이 아니라 null 로 둔다", () => {
    const stats = summarizePlayerRows([]);
    expect(stats.games).toBe(0);
    expect(stats.kd).toBeNull();
    expect(stats.averageDamage).toBeNull();
    expect(stats.headshotRate).toBeNull();
  });

  it("K/D 는 킬 ÷ 사망, KDA 는 (킬+어시) ÷ 사망이다", () => {
    const stats = summarizePlayerRows([
      row({ kills: 6, assists: 2, died: true }),
      row({ kills: 2, assists: 1, died: true }),
      row({ kills: 1, assists: 0, died: false, placement: 1 }),
    ]);
    expect(stats.kills).toBe(9);
    expect(stats.deaths).toBe(2);
    expect(stats.kd).toBe(4.5);
    expect(stats.kda).toBe(6);
    expect(stats.wins).toBe(1);
    expect(stats.top10).toBe(3);
    expect(stats.mostKills).toBe(6);
  });

  it("한 번도 안 죽었으면 0으로 나누지 않고 킬 수를 그대로 쓴다", () => {
    const stats = summarizePlayerRows([row({ kills: 4, died: false })]);
    expect(stats.kd).toBe(4);
  });

  it("세부 스탯은 저장된 판만으로 낸다 — 옛 판을 0으로 치지 않는다", () => {
    const stats = summarizePlayerRows([
      row({ kills: 4 }), // 세부 스탯을 저장하기 전 판
      row({
        kills: 4,
        headshotKills: 1,
        longestKill: 187.4,
        revives: 2,
        moveDistance: 5800,
      }),
    ]);
    // 헤드샷 1 / 세부 스탯이 있는 판의 킬 4 = 25% (전체 킬 8로 나누면 13%가 된다)
    expect(stats.headshotRate).toBe(25);
    expect(stats.longestKill).toBe(187);
    expect(stats.averageRevives).toBe(2);
    expect(stats.averageMoveDistance).toBe(5800);
  });

  it("순위를 모르는 판은 평균 순위와 Top 10 에서 뺀다", () => {
    const stats = summarizePlayerRows([
      row({ placement: 2 }),
      row({ placement: null }),
    ]);
    expect(stats.averageRank).toBe(2);
    expect(stats.top10).toBe(1);
  });
});

describe("pointBreakdown", () => {
  const rule = {
    killPoints: 1,
    placementPoints: [10],
    chickenPointsByMap: { Savage_Main: 5 },
  };

  it("킬·치킨·사망 감점으로 나눈다", () => {
    expect(
      pointBreakdown({
        points: 9,
        kills: 13,
        placement: 2,
        mapName: "Baltic_Main",
        rule,
      }),
    ).toEqual({ kill: 13, placement: 0, death: -4 });
  });

  it("치킨 점수는 맵별 값을 먼저 쓴다", () => {
    expect(
      pointBreakdown({
        points: 12,
        kills: 8,
        placement: 1,
        mapName: "Savage_Main",
        rule,
      }),
    ).toEqual({ kill: 8, placement: 5, death: -1 });
    expect(
      pointBreakdown({
        points: 18,
        kills: 8,
        placement: 1,
        mapName: "Baltic_Main",
        rule,
      }).placement,
    ).toBe(10);
  });
});
