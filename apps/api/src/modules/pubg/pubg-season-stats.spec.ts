import { formatPubgSurvival, pubgSeasonAverages } from "@nexus/types";
import { PubgApiService } from "./pubg-api.service";

/**
 * 공식 시즌 지표 — 평균 딜량 · KDA · 평균 생존 시간.
 *
 * 서버는 시즌 **합계**를 저장하고 평균은 화면에서 낸다. 합계를 잘못 더하거나
 * 판 수 없이 평균을 내면 호버 프로필·프로필·전적 세 곳이 한꺼번에 틀린다.
 */
describe("배그 시즌 지표", () => {
  const stats = {
    seasonId: "s1",
    rounds: 57,
    wins: 7,
    top10s: 32,
    kills: 71,
    assists: 32,
    knocks: 73,
    headshotKills: 16,
    damage: 14135,
    timeSurvived: 44565,
    longestKill: 176.4,
    mostKills: 8,
  };

  it("합계에서 평균을 낸다", () => {
    const avg = pubgSeasonAverages(stats)!;
    expect(avg.avgDamage).toBe(248); // 14135 / 57
    // 사망 수가 없어 치킨이 아닌 판(50)을 사망으로 센다: (71 + 32) / 50
    expect(avg.kda).toBe(2.06);
    expect(avg.avgSurvivalSec).toBe(782); // 44565 / 57
    expect(avg.winRate).toBe(12.3);
    expect(avg.top10Rate).toBe(56.1);
    expect(avg.headshotRate).toBe(22.5);
  });

  it("판 수가 없으면 평균을 내지 않는다 — 0 은 '못한다'로 읽힌다", () => {
    expect(pubgSeasonAverages({ ...stats, rounds: 0 })).toBeNull();
    expect(pubgSeasonAverages(null)).toBeNull();
  });

  it("전부 치킨이어도 0 으로 나누지 않는다", () => {
    const avg = pubgSeasonAverages({ ...stats, rounds: 2, wins: 2 })!;
    expect(Number.isFinite(avg.kda)).toBe(true);
  });

  it("생존 시간을 분·초로 적는다", () => {
    expect(formatPubgSurvival(782)).toBe("13분 02초");
    expect(formatPubgSurvival(45)).toBe("45초");
  });

  describe("getSeasonStats", () => {
    const build = (body: unknown) => {
      const service = new PubgApiService(
        { get: () => "key" } as any,
        { get: jest.fn().mockResolvedValue("season-1"), set: jest.fn() } as any,
        {
          acquireInteractive: jest.fn(),
          acquireWaiting: jest.fn().mockResolvedValue(true),
        } as any,
      );
      (service as any).request = jest.fn().mockResolvedValue(body);
      return service;
    };

    it("모드를 모두 더하고, 최댓값 칸은 더하지 않는다", async () => {
      const service = build({
        data: {
          attributes: {
            gameModeStats: {
              squad: {
                roundsPlayed: 10,
                kills: 20,
                assists: 5,
                damageDealt: 3000.26,
                timeSurvived: 9000.4,
                wins: 1,
                top10s: 4,
                dBNOs: 18,
                headshotKills: 6,
                longestKill: 150.12,
                roundMostKills: 7,
              },
              "squad-fpp": {
                roundsPlayed: 5,
                kills: 4,
                assists: 1,
                damageDealt: 500,
                timeSurvived: 3000,
                wins: 0,
                top10s: 1,
                dBNOs: 3,
                headshotKills: 1,
                longestKill: 300,
                roundMostKills: 2,
              },
              solo: undefined,
            },
          },
        },
      });

      const result = await service.getSeasonStats("STEAM" as any, "account.x");

      expect(result).toMatchObject({
        seasonId: "season-1",
        rounds: 15,
        kills: 24,
        assists: 6,
        damage: 3500.3,
        timeSurvived: 12000,
        wins: 1,
        top10s: 5,
        knocks: 21,
        headshotKills: 7,
        longestKill: 300,
        mostKills: 7,
      });
    });

    it("응답을 못 받으면 undefined — 저장된 값을 빈 값으로 덮지 않게 한다", async () => {
      expect(
        await build(null).getSeasonStats("STEAM" as any, "account.x"),
      ).toBeUndefined();
    });
  });
});
