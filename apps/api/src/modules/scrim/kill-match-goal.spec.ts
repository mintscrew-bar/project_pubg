import { findKillMatchGoalWinner, KILL_MATCH_POINT_RULE } from "@nexus/types";
import { KillMatchCollectorService } from "./kill-match-collector.service";

/** 판 하나 — 한 팀만 들어간 일반 매치 */
const game = (
  roundNumber: number,
  endedAt: string | null,
  team: string,
  points: number,
) => ({
  roundNumber,
  endedAt,
  results: [{ teamKey: team, teamName: team, points }],
});

describe("킬내기 목표 점수 선착", () => {
  it("목표가 없으면 승자를 고르지 않는다", () => {
    expect(
      findKillMatchGoalWinner([game(1, "2026-01-01T00:10:00Z", "A", 99)], null),
    ).toBeNull();
  });

  it("아무도 못 넘겼으면 null", () => {
    expect(
      findKillMatchGoalWinner(
        [
          game(1, "2026-01-01T00:10:00Z", "A", 12),
          game(2, "2026-01-01T00:20:00Z", "B", 29),
        ],
        30,
      ),
    ).toBeNull();
  });

  it("기록 순서가 아니라 판이 끝난 시각 순으로 먼저 넘긴 팀이 이긴다", () => {
    // A의 52분 판이 먼저 기록되고(1·2번), B의 50분 판이 뒤늦게 들어왔다(4번)
    const winner = findKillMatchGoalWinner(
      [
        game(1, "2026-01-01T00:20:00Z", "A", 20),
        game(2, "2026-01-01T00:52:00Z", "A", 12),
        game(3, "2026-01-01T00:25:00Z", "B", 18),
        game(4, "2026-01-01T00:50:00Z", "B", 13),
      ],
      30,
    );
    expect(winner).toMatchObject({ teamKey: "B", total: 31, roundNumber: 4 });
    expect(winner?.reachedAt?.toISOString()).toBe("2026-01-01T00:50:00.000Z");
  });

  it("넘겼다가 감점으로 내려온 뒤라도 처음 넘긴 순간이 승리다", () => {
    const winner = findKillMatchGoalWinner(
      [
        game(1, "2026-01-01T00:10:00Z", "A", 31),
        game(2, "2026-01-01T00:20:00Z", "A", -12),
        game(3, "2026-01-01T00:30:00Z", "B", 40),
      ],
      30,
    );
    expect(winner).toMatchObject({ teamKey: "A", roundNumber: 1 });
  });

  it("앞선 판의 감점 때문에 아직 못 넘긴 팀은 승자가 아니다", () => {
    // 최신 판(+25)만 보면 넘긴 것 같지만 그 앞 판이 −10 이다
    expect(
      findKillMatchGoalWinner(
        [
          game(1, "2026-01-01T00:10:00Z", "A", 12),
          game(3, "2026-01-01T00:40:00Z", "A", 25),
          game(2, "2026-01-01T00:25:00Z", "A", -10),
        ],
        30,
      ),
    ).toBeNull();
  });

  it("같은 판에서 함께 넘기면 총점이 높은 팀", () => {
    const winner = findKillMatchGoalWinner(
      [
        {
          roundNumber: 1,
          endedAt: "2026-01-01T00:30:00Z",
          results: [
            { teamKey: "A", teamName: "A", points: 31 },
            { teamKey: "B", teamName: "B", points: 35 },
          ],
        },
      ],
      30,
    );
    expect(winner?.teamKey).toBe("B");
  });
});

describe("수집기 — 판 종료 시각과 목표 달성 마감", () => {
  const startsAt = new Date("2026-09-08T01:00:00Z");
  const cutoffAt = new Date("2026-09-08T02:00:00Z");

  function fixture(targetScore: number | null, recorded: any[] = []) {
    const scrim: any = {
      id: "s",
      roomId: "room",
      status: "IN_PROGRESS",
      startsAt,
      cutoffAt,
      targetScore,
      updatedAt: startsAt,
      pointRule: KILL_MATCH_POINT_RULE,
      collectorState: {
        roster: ["a", "b", "c", "d"].map((playerId) => ({
          playerId,
          teamId: "team",
          teamName: "A",
          platform: "STEAM",
        })),
        cursor: 0,
        pending: [{ id: "match", platform: "STEAM" }],
        seen: [],
      },
    };
    const db: any = {
      scrim: {
        findFirst: jest.fn().mockResolvedValue(scrim),
        // 1) 단계 시작 2) 목표 확인 3) 다음 단계는 없음
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(scrim)
          .mockResolvedValueOnce({ ...scrim, rounds: recorded })
          .mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
      scrimRound: {
        findUnique: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _max: { roundNumber: 0 } }),
        create: jest.fn(),
      },
      scrimTeam: { findMany: jest.fn().mockResolvedValue([]) },
    };
    db.$transaction = (fn: any) => fn(db);
    const api: any = {
      isEnabled: true,
      getMatch: jest.fn().mockResolvedValue({
        matchId: "match",
        createdAt: "2026-09-08T01:10:00Z",
        durationSeconds: 1800,
        gameMode: "squad",
        teams: [
          {
            playerIds: ["a", "b", "c", "d"],
            placement: 5,
            kills: 10,
            deaths: 4,
            // 12분 만에 전멸 — 매치는 30분짜리
            survivedSeconds: 720,
          },
        ],
      }),
    };
    const redis: any = {
      acquireLock: jest.fn().mockResolvedValue("token"),
      extendLock: jest.fn().mockResolvedValue(true),
      releaseLock: jest.fn(),
    };
    const gateway: any = { broadcastScrimUpdate: jest.fn() };
    const service = new KillMatchCollectorService(
      db,
      redis,
      api,
      { get: () => undefined } as any,
      gateway,
    );
    return { service, db, gateway };
  }

  it("판이 끝난 시각은 서버가 찾은 시각이 아니라 팀이 버틴 시간으로 남긴다", async () => {
    const { service, db } = fixture(null);
    await service.tick();
    const data = db.scrimRound.create.mock.calls[0][0].data;
    expect(data.endedAt.toISOString()).toBe("2026-09-08T01:22:00.000Z");
  });

  it("목표를 넘긴 팀이 나오면 종료 시각을 그 순간으로 당기고 화면에 알린다", async () => {
    const { service, db, gateway } = fixture(30, [
      {
        roundNumber: 1,
        endedAt: new Date("2026-09-08T01:22:00Z"),
        results: [
          { teamId: "team", scrimTeamId: null, teamName: "A", points: 31 },
        ],
      },
    ]);
    await service.tick();
    expect(db.scrim.updateMany).toHaveBeenCalledWith({
      where: { id: "s", status: "IN_PROGRESS", cutoffAt },
      data: { cutoffAt: new Date("2026-09-08T01:22:00Z") },
    });
    expect(gateway.broadcastScrimUpdate).toHaveBeenCalledWith(
      "room",
      "goal-reached",
      { scrimId: "s" },
    );
  });

  it("목표를 못 넘겼으면 종료 시각을 건드리지 않는다", async () => {
    const { service, db, gateway } = fixture(30, [
      {
        roundNumber: 1,
        endedAt: new Date("2026-09-08T01:22:00Z"),
        results: [
          { teamId: "team", scrimTeamId: null, teamName: "A", points: 12 },
        ],
      },
    ]);
    await service.tick();
    expect(db.scrim.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { cutoffAt: expect.any(Date) } }),
    );
    expect(gateway.broadcastScrimUpdate).not.toHaveBeenCalledWith(
      "room",
      "goal-reached",
      expect.anything(),
    );
  });
});
