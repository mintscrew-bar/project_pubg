import {
  calculateDetailedMatchPoints,
  COOP_KILL_MATCH_POINT_RULE,
  defaultPointRuleForMode,
  findCoopTargetReach,
  isValidPointRule,
  isValidPubgRoomSize,
  killMatchPointRule,
  PUBG_SANHOK_MAP,
} from "@nexus/types";
import { KillMatchCollectorService } from "./kill-match-collector.service";

/**
 * 벽킬내기(협동 킬내기) — 2026-12-22 사용자 규칙.
 *
 * 킬 +1, 사망 −1(사람별 −2·−3), 치킨 사녹 +10·나머지 +12,
 * 개인 생존 10명 안에서 죽으면 감점 없음, 모든 스쿼드 합산으로 목표 달성.
 */
describe("벽킬내기 점수", () => {
  const rule = {
    ...COOP_KILL_MATCH_POINT_RULE,
    deathPointsByUser: { porin: -3, bing: -2 },
  };
  // 판 전체 100명 — 생존 시간이 0..99초 (99초 = 마지막 생존자)
  const lobby = Array.from({ length: 100 }, (_, i) => i);

  it("치킨은 사녹 +10, 다른 맵 +12", () => {
    const base = {
      placement: 1,
      kills: 0,
      players: [],
      everyoneSurvivedSec: lobby,
      rule,
    };
    expect(
      calculateDetailedMatchPoints({ ...base, mapName: PUBG_SANHOK_MAP })
        .points,
    ).toBe(10);
    expect(
      calculateDetailedMatchPoints({ ...base, mapName: "Baltic_Main" }).points,
    ).toBe(12);
  });

  it("사람마다 사망 감점이 다르다 — 뽀린걸 −3, 빙밍 −2, 나머지 −1", () => {
    const { points, penalizedDeaths } = calculateDetailedMatchPoints({
      placement: 30,
      kills: 5,
      mapName: "Baltic_Main",
      players: [
        { userId: "porin", died: true, survivedSec: 5 },
        { userId: "bing", died: true, survivedSec: 6 },
        { userId: "other", died: true, survivedSec: 7 },
        { userId: "alive", died: false, survivedSec: 99 },
      ],
      everyoneSurvivedSec: lobby,
      rule,
    });
    expect(points).toBe(5 - 3 - 2 - 1);
    expect(penalizedDeaths).toBe(3);
  });

  it("개인 생존 10명 안에서 죽으면 감점 없음 — 스쿼드 순위가 아니라 개인 기준", () => {
    const at = (sec: number) =>
      calculateDetailedMatchPoints({
        placement: 40, // 스쿼드 순위는 낮아도
        kills: 0,
        mapName: "Baltic_Main",
        players: [{ userId: "porin", died: true, survivedSec: sec }],
        everyoneSurvivedSec: lobby,
        rule,
      }).points;
    // 90초에 죽음 → 그때 살아 있던 사람 90~99 = 10명 → 면제
    expect(at(90)).toBe(0);
    // 89초에 죽음 → 11명 살아 있었음 → 감점
    expect(at(89)).toBe(-3);
  });

  it("벽킬내기를 고르면 기본 점수표가 벽킬내기 표", () => {
    expect(defaultPointRuleForMode("KILL_MATCH", "COOP")).toBe(
      COOP_KILL_MATCH_POINT_RULE,
    );
    expect(isValidPointRule(rule)).toBe(true);
    expect(
      isValidPointRule({ ...rule, deathPointsByUser: { x: "많이" } }),
    ).toBe(false);
  });

  it("벽킬내기만 한 스쿼드(4명) 방을 연다", () => {
    expect(isValidPubgRoomSize(4, "KILL_MATCH", "COOP")).toBe(true);
    expect(isValidPubgRoomSize(12, "KILL_MATCH", "COOP")).toBe(true);
    expect(isValidPubgRoomSize(4, "KILL_MATCH", "TARGET_OR_TIME")).toBe(false);
    expect(isValidPubgRoomSize(4, "KILL_MATCH")).toBe(false);
  });

  it("목표 달성은 모든 스쿼드 합산, 판이 끝난 시각 순으로 쌓는다", () => {
    const t = (m: number) => new Date(Date.UTC(2026, 11, 22, 10, m));
    const results = [
      { teamId: "A", points: 40, finishedAt: t(20) },
      { teamId: "B", points: 50, finishedAt: t(25) },
      { teamId: "C", points: 45, finishedAt: t(30) },
      // 수기 결과(끝난 시각 없음)는 판정에 안 들어간다
      { teamId: "A", points: 100, finishedAt: null },
    ];
    expect(findCoopTargetReach(results, 130)).toBe(t(30).getTime());
    expect(findCoopTargetReach(results, 136)).toBeNull();
  });
});

describe("벽킬내기 자동 집계", () => {
  const startsAt = new Date("2026-12-22T10:00:00Z");
  function fixture() {
    const scrim: any = {
      id: "s",
      startsAt,
      cutoffAt: new Date("2026-12-22T12:00:00Z"),
      updatedAt: startsAt,
      targetPoints: 10,
      room: { killMatchWinRule: "COOP" },
      pointRule: {
        ...COOP_KILL_MATCH_POINT_RULE,
        deathPointsByUser: { u1: -3 },
      },
      collectorState: {
        roster: ["p1", "p2", "p3", "p4"].map((playerId, i) => ({
          playerId,
          teamId: "squad",
          teamName: "1스쿼드",
          platform: "STEAM",
          userId: `u${i + 1}`,
        })),
        cursor: 0,
        pending: [{ id: "m1", platform: "STEAM" }],
        seen: [],
      },
    };
    const db: any = {
      scrim: {
        findMany: jest.fn().mockResolvedValue([scrim]),
        findUnique: jest.fn().mockResolvedValue(scrim),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
      scrimRound: {
        findUnique: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _max: { roundNumber: 0 } }),
        create: jest.fn().mockResolvedValue({ id: "r1" }),
        findFirst: jest.fn().mockResolvedValue(null),
        delete: jest.fn(),
      },
      scrimPlayerResult: { createMany: jest.fn() },
      scrimTeamResult: {
        // 이 판 하나로 합계 11점 → 목표 10 달성
        findMany: jest.fn().mockResolvedValue([
          {
            teamId: "squad",
            points: 11,
            finishedAt: new Date("2026-12-22T10:30:00Z"),
          },
        ]),
      },
    };
    db.$transaction = (fn: any) => fn(db);
    // 다른 사람 16명 + 우리 4명. 우리 팀이 치킨(1위)
    const others = Array.from({ length: 16 }, (_, i) => ({
      playerId: `x${i}`,
      name: `x${i}`,
      kills: 0,
      assists: 0,
      knocks: 0,
      damage: 0,
      died: true,
      survivedSec: 100 + i,
    }));
    const ours = [
      // p1(u1, −3) 은 생존 11명일 때 사망 → 감점
      { playerId: "p1", died: true, survivedSec: 105, kills: 3 },
      // p2 는 10명 남았을 때 사망 → 면제
      { playerId: "p2", died: true, survivedSec: 112, kills: 2 },
      { playerId: "p3", died: false, survivedSec: 1500, kills: 1 },
      { playerId: "p4", died: false, survivedSec: 1500, kills: 0 },
    ].map((p) => ({
      ...p,
      name: p.playerId,
      assists: 0,
      knocks: 0,
      damage: 0,
    }));
    const api: any = {
      isEnabled: true,
      getPlayersMatchIds: jest.fn().mockResolvedValue(new Map()),
      getMatch: jest.fn().mockResolvedValue({
        matchId: "m1",
        createdAt: "2026-12-22T10:05:00Z",
        gameMode: "squad",
        mapName: PUBG_SANHOK_MAP,
        teams: [
          {
            playerIds: ["p1", "p2", "p3", "p4"],
            placement: 1,
            kills: 6,
            deaths: 2,
            players: ours,
          },
          {
            playerIds: others.map((p) => p.playerId),
            placement: 2,
            kills: 0,
            deaths: 16,
            players: others,
          },
        ],
      }),
    };
    const redis: any = {
      acquireLock: jest.fn().mockResolvedValue("token"),
      extendLock: jest.fn().mockResolvedValue(true),
      releaseLock: jest.fn(),
    };
    const service = new KillMatchCollectorService(db, redis, api, {
      get: () => undefined,
    } as any);
    return { service, db };
  }

  it("사람별 감점·탑텐 면제·사녹 치킨으로 팀 점수를 매긴다", async () => {
    const { service, db } = fixture();
    await service.tick();
    // 사녹 치킨 10 + 킬 6 − 뽀린걸(u1) 3 = 13 (p2 는 탑텐 면제)
    expect(db.scrimRound.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          results: {
            create: [expect.objectContaining({ kills: 6, points: 13 })],
          },
        }),
      }),
    );
    const players = db.scrimPlayerResult.createMany.mock.calls[0][0].data;
    expect(players.find((p: any) => p.playerId === "p1").deathExempt).toBe(
      false,
    );
    expect(players.find((p: any) => p.playerId === "p2").deathExempt).toBe(
      true,
    );
  });

  it("합산 목표에 닿으면 그 시각으로 마감을 당긴다", async () => {
    const { service, db } = fixture();
    await service.tick();
    expect(db.scrim.update).toHaveBeenCalledWith({
      where: { id: "s" },
      data: { cutoffAt: new Date("2026-12-22T10:30:00Z") },
    });
  });
});

/** 방에서 고른 킬·치킨 점수로 점수표 만들기 — 2026-12-22 사용자 요청 */
describe("킬내기 점수표 (방 설정)", () => {
  it("비워 두면 승부 방식 기본값을 쓴다", () => {
    expect(killMatchPointRule("COOP")).toEqual(COOP_KILL_MATCH_POINT_RULE);
    expect(killMatchPointRule("TARGET_OR_TIME")).toEqual({
      placementPoints: [8],
      killPoints: 1,
      deathPoints: -3,
      chickenPointsByMap: { [PUBG_SANHOK_MAP]: 5 },
    });
  });

  it("고른 킬·치킨·사녹 치킨 점수가 들어간다", () => {
    const rule = killMatchPointRule("COOP", {
      killPoints: 2,
      chickenPoints: 15,
      sanhokChickenPoints: 9,
    });
    expect(rule.killPoints).toBe(2);
    expect(rule.placementPoints).toEqual([15]);
    expect(rule.chickenPointsByMap).toEqual({ [PUBG_SANHOK_MAP]: 9 });
    expect(rule.top10SurvivorNoDeathPenalty).toBe(true);
    expect(isValidPointRule(rule)).toBe(true);
  });

  it("사녹 치킨이 나머지와 같으면 맵별 표를 붙이지 않는다", () => {
    const rule = killMatchPointRule("TIME", {
      chickenPoints: 6,
      sanhokChickenPoints: 6,
    });
    expect(rule.chickenPointsByMap).toBeUndefined();
    expect(rule.placementPoints).toEqual([6]);
  });
});

describe("벽킬내기 탑텐 면제 설정", () => {
  it("방에서 끄지 않으면 켜져 있다", () => {
    expect(killMatchPointRule("COOP").top10SurvivorNoDeathPenalty).toBe(true);
    expect(
      killMatchPointRule("COOP", { top10Exempt: null })
        .top10SurvivorNoDeathPenalty,
    ).toBe(true);
  });

  it("방에서 끄면 탑텐 안에서 죽어도 감점한다", () => {
    const rule = killMatchPointRule("COOP", { top10Exempt: false });
    expect(rule.top10SurvivorNoDeathPenalty).toBeUndefined();
    // 2등으로 끝난 판 — 마지막 한 명은 3명 남았을 때 죽었다
    const lobby = Array.from({ length: 100 }, (_, i) => i);
    const { points, penalizedDeaths } = calculateDetailedMatchPoints({
      placement: 2,
      kills: 16,
      mapName: "Baltic_Main",
      players: [
        { userId: "a", died: true, survivedSec: 10 },
        { userId: "b", died: true, survivedSec: 20 },
        { userId: "c", died: true, survivedSec: 30 },
        { userId: "d", died: true, survivedSec: 97 },
      ],
      everyoneSurvivedSec: lobby,
      rule,
    });
    expect(penalizedDeaths).toBe(4);
    expect(points).toBe(16 - 4);
  });
});
