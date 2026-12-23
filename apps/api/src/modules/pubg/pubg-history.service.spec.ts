import { PubgHistoryService } from "./pubg-history.service";

/**
 * 배그 전적 — 벽킬내기(협동 킬내기)를 겨루기 킬내기와 섞지 않는지 본다.
 *
 * 벽킬내기는 스쿼드가 한편이라 팀이 하나뿐인 판이 흔하고, 그러면 순위가 늘 1이다.
 * 그걸 「승」으로 세면 목표에 실패한 판까지 킬내기 승수가 된다.
 */
describe("PubgHistoryService 벽킬내기", () => {
  const at = (minute: number) =>
    new Date(`2026-12-22T12:${String(minute).padStart(2, "0")}:00Z`);

  /** 방 하나 = 내 팀(team-<id>) 하나가 낀 스크림 하나 */
  const membership = (
    id: string,
    room: {
      pubgGameMode: string;
      killMatchWinRule: string;
      status: string;
      targetPoints: number | null;
    },
  ) => ({
    team: {
      id: `team-${id}`,
      name: `스쿼드 ${id}`,
      room: {
        id: `room-${id}`,
        name: `방 ${id}`,
        pubgPlatform: "STEAM",
        pubgGameMode: room.pubgGameMode,
        killMatchWinRule: room.killMatchWinRule,
        scrim: {
          id: `scrim-${id}`,
          updatedAt: at(30),
          status: room.status,
          targetPoints: room.targetPoints,
        },
      },
    },
  });

  const result = (
    teamId: string,
    points: number,
    finishedAt: Date | null = at(10),
  ) => ({ teamId, points, kills: Math.max(points, 0), deaths: 0, finishedAt });

  const build = (
    memberships: ReturnType<typeof membership>[],
    resultsByScrim: Record<string, ReturnType<typeof result>[]>,
  ) => {
    const prisma = {
      teamMember: { findMany: jest.fn().mockResolvedValue(memberships) },
      scrimTeamResult: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }) =>
            Promise.resolve(resultsByScrim[where.round.scrimId] ?? []),
          ),
      },
      scrimRound: { count: jest.fn().mockResolvedValue(2) },
    };
    return new PubgHistoryService(prisma as any);
  };

  it("목표를 채운 벽킬내기는 성공, 확정까지 못 채우면 실패로 준다", async () => {
    const service = build(
      [
        membership("ok", {
          pubgGameMode: "KILL_MATCH",
          killMatchWinRule: "COOP",
          status: "COMPLETED",
          targetPoints: 30,
        }),
        membership("ng", {
          pubgGameMode: "KILL_MATCH",
          killMatchWinRule: "COOP",
          status: "COMPLETED",
          targetPoints: 30,
        }),
      ],
      {
        // 두 스쿼드 합산 32점 → 목표 30 달성
        "scrim-ok": [
          result("team-ok", 20, at(10)),
          result("other", 12, at(20)),
        ],
        // 합산 12점 → 미달
        "scrim-ng": [result("team-ng", 12)],
      },
    );

    const { items, summary } = await service.getUserHistory("u1");
    const ok = items.find((item) => item.roomId === "room-ok")!;
    const ng = items.find((item) => item.roomId === "room-ng")!;

    expect(ok.killMatchWinRule).toBe("COOP");
    expect(ok.coopOutcome).toBe("SUCCESS");
    expect(ok.coopTotalPoints).toBe(32);
    expect(ok.coopTargetPoints).toBe(30);
    // 내 스쿼드 점수는 그대로 따로 준다
    expect(ok.totalPoints).toBe(20);

    expect(ng.coopOutcome).toBe("FAIL");
    expect(ng.coopTotalPoints).toBe(12);
    // 팀이 하나라 순위는 1이지만 승으로 세면 안 된다
    expect(ng.finalRank).toBe(1);

    expect(summary.killMatchWins).toBe(0);
    expect(summary.killMatchCount).toBe(0);
    expect(summary.coopKillMatchCount).toBe(2);
    expect(summary.coopKillMatchSuccesses).toBe(1);
    expect(summary.coopKillMatchFails).toBe(1);
  });

  it("진행 중인 벽킬내기는 아직 성공도 실패도 아니다", async () => {
    const service = build(
      [
        membership("live", {
          pubgGameMode: "KILL_MATCH",
          killMatchWinRule: "COOP",
          status: "IN_PROGRESS",
          targetPoints: 30,
        }),
      ],
      { "scrim-live": [result("team-live", 5)] },
    );

    const { items, summary } = await service.getUserHistory("u1");
    expect(items[0].coopOutcome).toBeNull();
    expect(summary.coopKillMatchCount).toBe(1);
    expect(summary.coopKillMatchSuccesses).toBe(0);
    expect(summary.coopKillMatchFails).toBe(0);
  });

  it("겨루기 킬내기는 예전처럼 1위를 승으로 센다", async () => {
    const service = build(
      [
        membership("vs", {
          pubgGameMode: "KILL_MATCH",
          killMatchWinRule: "TARGET_OR_TIME",
          status: "COMPLETED",
          targetPoints: 30,
        }),
      ],
      { "scrim-vs": [result("team-vs", 31), result("other", 10)] },
    );

    const { items, summary } = await service.getUserHistory("u1");
    expect(items[0].finalRank).toBe(1);
    expect(items[0].killMatchWinRule).toBe("TARGET_OR_TIME");
    // 협동 결과는 겨루기 판에 붙이지 않는다
    expect(items[0].coopOutcome).toBeUndefined();
    expect(summary.killMatchWins).toBe(1);
    expect(summary.killMatchCount).toBe(1);
    expect(summary.coopKillMatchCount).toBe(0);
  });
});
