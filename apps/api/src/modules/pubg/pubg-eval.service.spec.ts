import { PubgEvalService, survivalOrderOf } from "./pubg-eval.service";

const row = (playerId: string, died: boolean, survivedSec: number) => ({
  playerId,
  teamId: "t1",
  damage: 100,
  died,
  survivedSec,
});

describe("survivalOrderOf", () => {
  const team = [
    row("a", true, 100),
    row("b", true, 300),
    row("c", true, 600),
    row("d", false, 900),
  ];

  it("가장 먼저 죽으면 0, 끝까지 살면 1", () => {
    expect(survivalOrderOf(team[0], team)).toBe(0);
    expect(survivalOrderOf(team[3], team)).toBe(1);
  });

  it("나보다 먼저 죽은 팀원의 비율이다", () => {
    expect(survivalOrderOf(team[1], team)).toBeCloseTo(1 / 3);
    expect(survivalOrderOf(team[2], team)).toBeCloseTo(2 / 3);
  });

  it("혼자인 팀은 알 수 없다", () => {
    expect(survivalOrderOf(team[0], [team[0]])).toBeNull();
  });
});

describe("PubgEvalService.backfillRoundDetails", () => {
  it("비어 있는 칸만 채우고 점수·순위는 건드리지 않는다", async () => {
    const prisma = {
      scrimRound: {
        findMany: jest.fn().mockResolvedValue([
          { id: "r1", pubgMatchId: "m1", scrim: { pubgPlatform: "STEAM" } },
          { id: "r2", pubgMatchId: "gone", scrim: { pubgPlatform: null } },
        ]),
        update: jest.fn().mockReturnValue("round-update"),
      },
      scrimPlayerResult: {
        findMany: jest.fn().mockResolvedValue([
          { id: "p1", playerId: "account.a" },
          { id: "p2", playerId: "account.unknown" },
        ]),
        update: jest.fn().mockReturnValue("player-update"),
      },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const pubgApi = {
      getMatch: jest.fn().mockImplementation((_platform, matchId) =>
        matchId === "gone"
          ? null // 14일이 지나 PUBG 에 없는 판
          : {
              mapName: "Savage_Main",
              durationSec: 1500,
              participantCount: 64,
              teams: [
                {
                  players: [
                    {
                      playerId: "account.a",
                      headshotKills: 2,
                      longestKill: 120,
                      revives: 1,
                      heals: 3,
                      boosts: 4,
                      moveDistance: 3000,
                      killPlace: 5,
                      teamKills: 1,
                      deathType: "byzone",
                    },
                  ],
                },
              ],
            },
      ),
    };
    const service = new PubgEvalService(prisma as never, pubgApi as never);

    await expect(service.backfillRoundDetails()).resolves.toEqual({
      checked: 2,
      filled: 1,
      missing: 1,
    });
    expect(prisma.scrimRound.update).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: {
        mapName: "Savage_Main",
        durationSec: 1500,
        teamCount: 1,
        participantCount: 64,
      },
    });
    // 매치에 없는 계정의 줄은 손대지 않는다
    expect(prisma.scrimPlayerResult.update).toHaveBeenCalledTimes(1);
    const data = prisma.scrimPlayerResult.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ teamKills: 1, deathType: "byzone" });
    expect(data).not.toHaveProperty("kills");
    expect(data).not.toHaveProperty("damage");
  });
});
