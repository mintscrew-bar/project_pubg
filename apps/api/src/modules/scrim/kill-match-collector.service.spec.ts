import {
  COLLECT_GRACE_AFTER_CUTOFF_MS,
  KillMatchCollectorService,
  INTERVAL_SLACK_MS,
  LIST_CALLS_PER_TICK,
  MAX_DETAILS_PER_ROOM,
  listCallsFor,
  POST_CUTOFF_INTERVAL_MS,
  TICK_MS,
} from "./kill-match-collector.service";
import { ScrimService } from "./scrim.service";
import {
  DEFAULT_PUBG_POINT_RULE,
  KILL_MATCH_POINT_RULE,
  sortScrimLeaderboard,
} from "@nexus/types";

describe("시간제 킬내기 자동 집계", () => {
  const startsAt = new Date("2026-09-08T01:00:00Z");
  const cutoffAt = new Date("2026-09-08T02:00:00Z");
  function fixture(createdAt: string, playerIds = ["a", "b", "c", "d"]) {
    const scrim = {
      id: "s",
      startsAt,
      cutoffAt,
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
        findMany: jest.fn().mockResolvedValue([scrim]),
        // 사이클은 방을 고른 뒤 단계(목록 → 상세)마다 다시 읽는다.
        findUnique: jest.fn().mockResolvedValue(scrim),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
      scrimRound: {
        findUnique: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _max: { roundNumber: 0 } }),
        create: jest.fn(),
        // 바꿀 수기 결과 — 기본은 없음
        findFirst: jest.fn().mockResolvedValue(null),
        delete: jest.fn(),
      },
    };
    db.$transaction = (fn: any) => fn(db);
    const api: any = {
      isEnabled: true,
      // 새로 찾은 판은 없다 — 이미 쌓인 "match" 하나만 읽는다
      getPlayersMatchIds: jest.fn().mockResolvedValue(new Map()),
      getMatch: jest.fn().mockResolvedValue({
        matchId: "match",
        createdAt,
        gameMode: "squad-fpp",
        teams: [{ playerIds, placement: 1, kills: 10, deaths: 2 }],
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
    return { service, db, api, scrim, redis };
  }
  it.each(["2026-09-08T01:00:00Z", "2026-09-08T01:59:59Z"])(
    "종료 후 조회해도 기간 안에 시작한 %s 경기는 포함",
    async (time) => {
      const { service, db } = fixture(time);
      await service.tick();
      expect(db.scrimRound.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            pubgMatchId: "match",
            results: {
              create: [
                expect.objectContaining({ kills: 10, deaths: 2, points: 12 }),
              ],
            },
          }),
        }),
      );
    },
  );
  it.each(["2026-09-08T00:59:59Z", "2026-09-08T02:00:00Z"])(
    "기간 밖 시작 %s 제외",
    async (time) => {
      const { service, db } = fixture(time);
      await service.tick();
      expect(db.scrimRound.create).not.toHaveBeenCalled();
    },
  );
  it("외부인이 낀 스쿼드의 킬은 집계하지 않는다", async () => {
    const { service, db } = fixture(startsAt.toISOString(), [
      "a",
      "b",
      "c",
      "outsider",
    ]);
    await service.tick();
    expect(db.scrimRound.create).not.toHaveBeenCalled();
  });
  describe("봇을 채운 시험 팀 (관리자 1인 테스트방)", () => {
    // 수집 명단엔 사람(a)만 남고 봇 셋은 빠져 있다
    function soloFixture(gameMode: string) {
      const f = fixture(startsAt.toISOString());
      f.scrim.collectorState.roster = [f.scrim.collectorState.roster[0]];
      f.api.getMatch.mockResolvedValue({
        matchId: "match",
        createdAt: startsAt.toISOString(),
        gameMode,
        teams: [
          {
            playerIds: ["a", "random1", "random2", "random3"],
            placement: 3,
            kills: 9,
            deaths: 4,
            players: [
              {
                playerId: "a",
                name: "관리자",
                kills: 2,
                died: true,
                survivedSec: 600,
              },
              {
                playerId: "random1",
                name: "모르는사람",
                kills: 7,
                died: true,
                survivedSec: 900,
              },
            ],
          },
        ],
      });
      return f;
    }
    it("사람 계정이 든 팀이면 모르는 팀원이 섞여도 우리 계정 기록만 집계한다", async () => {
      const { service, db } = soloFixture("squad-fpp");
      await service.tick();
      expect(db.scrimRound.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            results: {
              create: [expect.objectContaining({ kills: 2, deaths: 1 })],
            },
          }),
        }),
      );
    });
    it("혼자 솔로 판을 돌려도 집계한다", async () => {
      const { service, db } = soloFixture("solo");
      await service.tick();
      expect(db.scrimRound.create).toHaveBeenCalled();
    });
    it("정식 팀(네 명 모두 사람)은 솔로 판을 세지 않는다", async () => {
      const { service, db, api } = fixture(startsAt.toISOString());
      api.getMatch.mockResolvedValue({
        matchId: "match",
        createdAt: startsAt.toISOString(),
        gameMode: "solo",
        teams: [
          {
            playerIds: ["a", "b", "c", "d"],
            placement: 1,
            kills: 3,
            deaths: 0,
          },
        ],
      });
      await service.tick();
      expect(db.scrimRound.create).not.toHaveBeenCalled();
    });
  });
  it("진짜 기록이 들어오면 그 팀이 판 시작 뒤 적은 수기 결과를 지운다", async () => {
    const { service, db } = fixture(startsAt.toISOString());
    db.scrimRound.findFirst.mockResolvedValue({ id: "prov-1" });
    await service.tick();
    expect(db.scrimRound.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          resultSource: "PROVISIONAL",
          createdAt: { gte: startsAt },
          results: { some: { teamId: "team" } },
        }),
        orderBy: { createdAt: "asc" },
      }),
    );
    expect(db.scrimRound.delete).toHaveBeenCalledWith({
      where: { id: "prov-1" },
    });
  });
  it("다른 참가자 목록에서 같은 경기 발견 시 중복 생성하지 않는다", async () => {
    const { service, db } = fixture(startsAt.toISOString());
    db.scrimRound.findUnique.mockResolvedValue({ id: "existing" });
    await service.tick();
    expect(db.scrimRound.create).not.toHaveBeenCalled();
  });
  it("API 반영 지연은 재시도 대상으로 남긴다", async () => {
    const { service, db, api, scrim } = fixture(startsAt.toISOString());
    api.getMatch.mockResolvedValue(null);
    await service.tick();
    expect(db.scrimRound.create).not.toHaveBeenCalled();
    expect(scrim.collectorState.seen).toEqual([]);
    expect(scrim.collectorState.pending).toHaveLength(1);
  });
  it("락을 잃으면 결과를 기록하지 않는다", async () => {
    const { service, db, redis } = fixture(startsAt.toISOString());
    redis.extendLock.mockResolvedValue(false);
    await service.tick();
    expect(db.scrimRound.create).not.toHaveBeenCalled();
  });

  /**
   * 수집은 종료 시각 + 여유 시간까지만 돈다.
   *
   * 끝없이 돌면 참가자가 내전 뒤 다른 판을 돌릴 때마다 목록을 다시 읽어,
   * 호스트가 확정을 누르지 않는 한 PUBG 전역 예산을 무한정 먹는다.
   */
  it("종료 후 여유 시간이 지난 방은 조회 대상에서 뺀다", async () => {
    const now = new Date("2026-09-08T05:00:00Z");
    jest.useFakeTimers().setSystemTime(now);
    try {
      const { service, db } = fixture(startsAt.toISOString());
      await service.tick();

      const where = db.scrim.findMany.mock.calls[0][0].where;
      expect(where.cutoffAt.gt).toEqual(
        new Date(now.getTime() - COLLECT_GRACE_AFTER_CUTOFF_MS),
      );
      // 종료(02:00)에 여유를 더해도 05:00 시점엔 대상이 아니다.
      expect(cutoffAt.getTime()).toBeLessThan(where.cutoffAt.gt.getTime());
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * 종료 뒤에는 느린 주기로만 본다.
   *
   * 예산이 앱 전체 9 req/분인데 10초 주기는 최대 6 req/분이다. 경기가 끝난
   * 방에 그걸 계속 쓰면 사용자가 기다리는 닉네임 조회가 429 를 맞는다.
   */
  it("진행 중인 방은 매 tick 본다", async () => {
    const now = new Date("2026-09-08T01:30:00Z"); // 종료(02:00) 전
    jest.useFakeTimers().setSystemTime(now);
    try {
      const { service, db } = fixture(startsAt.toISOString());
      await service.tick();

      const or = db.scrim.findMany.mock.calls[0][0].where.OR;
      // 첫 갈래가 "아직 종료 전" — 주기 제한 없이 뽑힌다.
      expect(or[0]).toEqual({ cutoffAt: { gt: now } });
    } finally {
      jest.useRealTimers();
    }
  });

  it("종료된 방은 마지막 조회로부터 느린 주기가 지나야 본다", async () => {
    const now = new Date("2026-09-08T02:10:00Z"); // 종료 10분 뒤, 여유 시간 안
    jest.useFakeTimers().setSystemTime(now);
    try {
      const { service, db } = fixture(startsAt.toISOString());
      await service.tick();

      const or = db.scrim.findMany.mock.calls[0][0].where.OR;
      // 종료 뒤에는 `lastCollectedAt` 이 느린 주기보다 오래됐을 때만 뽑힌다.
      const throttled = or.find((clause: any) => clause.lastCollectedAt?.lt);
      expect(throttled.lastCollectedAt.lt.getTime()).toBe(
        now.getTime() - POST_CUTOFF_INTERVAL_MS + INTERVAL_SLACK_MS,
      );
      // 한 번도 조회 안 한 방은 기다리지 않는다.
      expect(or).toContainEqual({ lastCollectedAt: null });
    } finally {
      jest.useRealTimers();
    }
  });
});

/**
 * 한 사이클에 목록과 상세를 이어서 처리한다.
 *
 * 한 콜만 하면 새 판 하나가 점수에 오르는 데 두 사이클(6분)이 걸리고,
 * 판이 몰려 끝나면 한 판씩 차례를 기다린다.
 */
describe("사이클당 여러 콜", () => {
  /** 목록에 새 경기 두 건이 있는 상태 */
  function burstFixture() {
    const startsAt = new Date("2026-09-08T01:00:00Z");
    const scrim: any = {
      id: "s",
      startsAt,
      cutoffAt: new Date("2026-09-08T02:00:00Z"),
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
        pending: [],
        seen: [],
      },
    };
    const db: any = {
      scrim: {
        findMany: jest
          .fn()
          .mockImplementation(() =>
            Promise.resolve([
              { id: "s", collectorState: scrim.collectorState },
            ]),
          ),
        // 단계마다 다시 읽는다. 앞 단계가 쓴 상태를 그대로 물려준다.
        findUnique: jest.fn().mockImplementation(() => Promise.resolve(scrim)),
        updateMany: jest.fn().mockImplementation(({ data }: any) => {
          if (data.collectorState) scrim.collectorState = data.collectorState;
          return Promise.resolve({ count: 1 });
        }),
        update: jest.fn().mockImplementation(({ data }: any) => {
          if (data.collectorState) scrim.collectorState = data.collectorState;
          return Promise.resolve(scrim);
        }),
      },
      scrimRound: {
        findUnique: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _max: { roundNumber: 0 } }),
        create: jest.fn(),
        // 바꿀 수기 결과 — 기본은 없음
        findFirst: jest.fn().mockResolvedValue(null),
        delete: jest.fn(),
      },
    };
    db.$transaction = (fn: any) => fn(db);
    const api: any = {
      isEnabled: true,
      getPlayersMatchIds: jest
        .fn()
        .mockResolvedValue(new Map([["a", ["m1", "m2"]]])),
      getMatch: jest.fn().mockImplementation((_p: string, id: string) =>
        Promise.resolve({
          matchId: id,
          createdAt: "2026-09-08T01:30:00Z",
          gameMode: "squad-fpp",
          teams: [
            {
              playerIds: ["a", "b", "c", "d"],
              placement: 1,
              kills: 5,
              deaths: 1,
            },
          ],
        }),
      ),
    };
    const redis: any = {
      acquireLock: jest.fn().mockResolvedValue("token"),
      extendLock: jest.fn().mockResolvedValue(true),
      releaseLock: jest.fn(),
    };
    return {
      service: new KillMatchCollectorService(db, redis, api, {
        get: () => undefined,
      } as any),
      db,
      api,
      scrim,
    };
  }

  it("목록 한 번 + 상세 두 건을 한 사이클에 처리한다", async () => {
    const { service, db, api } = burstFixture();
    await service.tick();

    expect(api.getPlayersMatchIds).toHaveBeenCalledTimes(1);
    expect(api.getMatch).toHaveBeenCalledTimes(2);
    expect(db.scrimRound.create).toHaveBeenCalledTimes(2);
  });

  it("상세는 예산을 안 쓰므로 끝난 판이 여러 개여도 한 사이클에 다 읽는다", async () => {
    const { service, api, db } = burstFixture();
    api.getPlayersMatchIds.mockResolvedValue(
      new Map([["a", ["m1", "m2", "m3", "m4", "m5"]]]),
    );
    await service.tick();

    expect(api.getPlayersMatchIds).toHaveBeenCalledTimes(1);
    expect(api.getMatch).toHaveBeenCalledTimes(5);
    expect(db.scrimRound.create).toHaveBeenCalledTimes(5);
  });

  it("한 사이클에 읽는 상세는 상한까지만 — 나머지는 다음 사이클", async () => {
    const { service, api } = burstFixture();
    const many = Array.from(
      { length: MAX_DETAILS_PER_ROOM + 3 },
      (_, i) => `m${i}`,
    );
    api.getPlayersMatchIds.mockResolvedValue(new Map([["a", many]]));
    await service.tick();

    expect(api.getMatch).toHaveBeenCalledTimes(MAX_DETAILS_PER_ROOM);
  });

  it("상세가 늦는 판은 뒤로 돌리고 나머지 판을 이어서 읽는다", async () => {
    const { service, api, db } = burstFixture();
    const real = api.getMatch.getMockImplementation();
    api.getMatch.mockImplementation((p: string, id: string) =>
      id === "m1" ? Promise.resolve(null) : real(p, id),
    );
    await service.tick();

    // m1 은 한 번만 두드리고, m2 는 기록된다
    expect(api.getMatch).toHaveBeenCalledTimes(2);
    expect(db.scrimRound.create).toHaveBeenCalledTimes(1);
  });

  it("모든 팀 대표 계정을 한 번에 묶어 목록을 받는다", async () => {
    const { service, api, scrim } = burstFixture();
    // 팀 A(a~d) + 팀 B(e~h)
    scrim.collectorState.roster = [
      ...scrim.collectorState.roster,
      ...["e", "f", "g", "h"].map((playerId) => ({
        playerId,
        teamId: "teamB",
        teamName: "B",
        platform: "STEAM",
      })),
    ];
    await service.tick();

    expect(api.getPlayersMatchIds).toHaveBeenCalledTimes(1);
    expect(api.getPlayersMatchIds).toHaveBeenCalledWith("STEAM", ["a", "e"]);
  });

  it("같은 판이 두 팀 목록에 다 있어도 한 번만 읽는다", async () => {
    const { service, api } = burstFixture();
    api.getPlayersMatchIds.mockResolvedValue(
      new Map([
        ["a", ["m1"]],
        ["e", ["m1"]],
      ]),
    );
    await service.tick();
    expect(api.getMatch).toHaveBeenCalledTimes(1);
  });

  it("목록 조회가 실패해도 이미 쌓인 판은 읽는다", async () => {
    const { service, api, scrim } = burstFixture();
    scrim.collectorState.pending = [{ id: "m9", platform: "STEAM" }];
    api.getPlayersMatchIds.mockRejectedValue(new Error("429"));
    await service.tick();
    expect(api.getMatch).toHaveBeenCalledWith("STEAM", "m9");
  });
});

describe("여러 방을 한 사이클에", () => {
  function roomsFixture(teamCounts: number[]) {
    const startsAt = new Date("2026-09-08T01:00:00Z");
    const scrims = teamCounts.map((teams, i) => ({
      id: `s${i}`,
      startsAt,
      cutoffAt: new Date("2026-09-08T02:00:00Z"),
      updatedAt: startsAt,
      pointRule: KILL_MATCH_POINT_RULE,
      collectorState: {
        roster: Array.from({ length: teams }, (_, t) => ({
          playerId: `p${i}-${t}`,
          teamId: `t${i}-${t}`,
          teamName: `T${t}`,
          platform: "STEAM",
        })),
        cursor: 0,
        pending: [],
        seen: [],
      },
    }));
    const db: any = {
      scrim: {
        findMany: jest.fn().mockResolvedValue(scrims),
        findUnique: jest
          .fn()
          .mockImplementation(({ where }: any) =>
            Promise.resolve(scrims.find((s) => s.id === where.id)),
          ),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const api: any = {
      isEnabled: true,
      getPlayersMatchIds: jest.fn().mockResolvedValue(new Map()),
      getMatch: jest.fn(),
    };
    const redis: any = {
      acquireLock: jest.fn().mockResolvedValue("token"),
      extendLock: jest.fn().mockResolvedValue(true),
      releaseLock: jest.fn(),
    };
    const service = new KillMatchCollectorService(db, redis, api, {
      get: () => undefined,
    } as any);
    return { service, db, api };
  }

  it("방 여러 개를 매분 모두 본다", async () => {
    const { service, db, api } = roomsFixture([4, 3, 2]);
    await service.tick();
    expect(db.scrim.findMany.mock.calls[0][0].take).toBe(LIST_CALLS_PER_TICK);
    expect(api.getPlayersMatchIds).toHaveBeenCalledTimes(3);
  });

  it("목록 예산을 넘는 방은 다음 사이클로 미룬다", async () => {
    // 4팀 방 1콜 + 25팀 방 3콜 = 예산 4. 세 번째 방은 다음 사이클로.
    // (10명씩 끊는 건 `getPlayersMatchIds` 안이라 목에서는 방마다 한 번으로 보인다)
    const { service, api } = roomsFixture([4, 25, 4]);
    await service.tick();
    const rooms = api.getPlayersMatchIds.mock.calls.map(
      (call: any[]) => call[1][0].split("-")[0],
    );
    expect(rooms).toEqual(["p0", "p1"]);
  });

  it("첫 방은 아무리 커도 본다 — 안 그러면 영영 차례가 안 온다", async () => {
    const { service, api } = roomsFixture([50, 4]);
    await service.tick();
    expect(api.getPlayersMatchIds).toHaveBeenCalledTimes(1);
    expect(api.getPlayersMatchIds.mock.calls[0][1]).toHaveLength(50);
  });
});

describe("수집 주기와 전역 예산", () => {
  /** `PubgRateLimiterService` 의 기본값(PUBG_GLOBAL_RATE_MAX) */
  const BUDGET_PER_MIN = 9;

  it("팀 10개까지는 방 하나가 1분에 목록 1콜만 쓴다", () => {
    const roster = (teams: number) =>
      Array.from({ length: teams * 4 }, (_, i) => ({
        teamId: `t${Math.floor(i / 4)}`,
        platform: "STEAM",
      }));
    expect(listCallsFor(roster(4))).toBe(1);
    expect(listCallsFor(roster(10))).toBe(1);
    expect(listCallsFor(roster(11))).toBe(2);
    expect(listCallsFor(roster(25))).toBe(3);
  });

  it("방이 아무리 많아도 사용자 조회에 예산 절반 넘게 남긴다", () => {
    // 상세(/matches)는 PUBG 한도에 안 잡힌다. 예산은 목록 콜 상한만 쓴다
    expect(LIST_CALLS_PER_TICK / BUDGET_PER_MIN).toBeLessThan(1 / 2);
  });

  it("종료 뒤에도 진행 중과 같은 1분으로 본다 — 마지막 판이 우승을 가른다", () => {
    // 사용자 결정 2026-12-21
    expect(POST_CUTOFF_INTERVAL_MS).toBe(TICK_MS);
    // 오차가 없으면 59초 만에 돌아온 사이클이 걸러져 2분에 한 번이 된다
    expect(INTERVAL_SLACK_MS).toBeGreaterThan(0);
    expect(INTERVAL_SLACK_MS).toBeLessThan(TICK_MS / 2);
  });

  it("여유 시간은 마지막 한 판이 들어올 만큼 길다", () => {
    // 종료 직전에 시작한 판이 끝까지 가면 30분, PUBG 공개 API 반영이
    // 15분 더 걸린다(2026-12-21 실측). 목록·상세 사이클이 더 든다.
    const lastMatchVisibleMs = 45 * 60_000 + 2 * POST_CUTOFF_INTERVAL_MS;
    expect(COLLECT_GRACE_AFTER_CUTOFF_MS).toBeGreaterThanOrEqual(
      lastMatchVisibleMs,
    );
  });
});

describe("킬내기 확정과 자동 수집", () => {
  const cutoffAt = new Date("2026-09-08T02:00:00Z");

  /** 수집할 게 남은 채로 종료된 킬내기 */
  const db = (now: Date) => {
    jest.useFakeTimers().setSystemTime(now);
    return {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          hostId: "host",
          teams: [],
          scrim: {
            id: "s",
            status: "IN_PROGRESS",
            totalRounds: 2,
            cutoffAt,
            collectorState: { pending: [{ id: "m", platform: "STEAM" }] },
          },
        }),
        update: jest.fn(),
      },
      scrimRound: {
        count: jest.fn().mockResolvedValue(2),
        deleteMany: jest.fn(),
      },
      // 확정이 통과했을 때 이어지는 호출들 — 여기서 막히면 안 된다.
      scrim: {
        update: jest.fn(),
        findUnique: jest.fn().mockResolvedValue({
          id: "s",
          status: "COMPLETED",
          cutoffAt,
          rounds: [],
          pointRule: KILL_MATCH_POINT_RULE,
        }),
      },
      team: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(),
    } as any;
  };

  afterEach(() => jest.useRealTimers());

  it("수집이 도는 동안에는 확정을 미룬다", async () => {
    // 종료 10분 뒤 — 아직 여유 시간 안이다. 마지막 판이 들어오는 중일 수 있다.
    const prisma = db(new Date("2026-09-08T02:10:00Z"));
    await expect(
      new ScrimService(prisma).completeScrim("host", "room"),
    ).rejects.toThrow("수집 중인 경기 기록이 있습니다");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("읽다 만 판이 없어도 최종 집계 시각 전에는 방장이 확정하지 못한다", async () => {
    const prisma = db(new Date("2026-09-08T02:10:00Z"));
    prisma.room.findUnique.mockResolvedValue({
      hostId: "host",
      teams: [],
      scrim: {
        id: "s",
        roomId: "room",
        status: "IN_PROGRESS",
        cutoffAt,
        collectorState: { pending: [] },
      },
    });
    await expect(
      new ScrimService(prisma).completeScrim("host", "room"),
    ).rejects.toThrow("최종 집계 중");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  /**
   * 여유 시간이 지나면 수집기는 이 방을 더 보지 않으므로 `pending` 이 영영
   * 줄지 않는다. 수집 상태만 보고 막으면 방을 확정할 방법이 없어진다.
   */
  it("수집이 끝난 뒤에는 남은 pending 이 확정을 막지 않는다", async () => {
    const prisma = db(new Date("2026-09-08T03:00:00Z"));
    await new ScrimService(prisma).completeScrim("host", "room");
    expect(prisma.$transaction).toHaveBeenCalled();
  });
});

describe("100명 25팀 3판 누적", () => {
  it("25팀 중 한 팀이라도 빠진 경기 결과를 저장하지 않는다", async () => {
    const teams = Array.from({ length: 25 }, (_, i) => ({
      id: `t${i}`,
      name: `팀${i}`,
    }));
    const db: any = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          hostId: "host",
          teams,
          scrim: { id: "s", status: "IN_PROGRESS", totalRounds: 3 },
        }),
      },
      scrimRound: { findUnique: jest.fn().mockResolvedValue({ id: "round" }) },
      $transaction: jest.fn(),
    };
    await expect(
      new ScrimService(db).submitRoundResult("host", "room", 1, {
        results: teams.slice(0, 24).map((team, i) => ({
          teamId: team.id,
          placement: i + 1,
          kills: 0,
          deaths: 4,
        })),
      }),
    ).rejects.toThrow("매 경기 모든 팀");
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it("세 판 중 두 판만 완료됐으면 대회를 확정하지 않는다", async () => {
    const db: any = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          hostId: "host",
          teams: [],
          scrim: { id: "s", status: "IN_PROGRESS", totalRounds: 3 },
        }),
      },
      scrimRound: { count: jest.fn().mockResolvedValue(2) },
      $transaction: jest.fn(),
    };
    await expect(
      new ScrimService(db).completeScrim("host", "room"),
    ).rejects.toThrow("모든 경기");
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it("탈락 없이 25팀 모두 세 경기의 킬·데스·순위를 누적한다", () => {
    const teams = Array.from({ length: 25 }, (_, i) => ({
      id: `t${i}`,
      name: `팀${i}`,
    }));
    const rounds = Array.from({ length: 3 }, (_, i) => ({
      roundNumber: i + 1,
      results: teams.map((team, j) => ({
        teamId: team.id,
        teamName: team.name,
        placement: j + 1,
        kills: 2,
        deaths: 4,
        points: 2 + (DEFAULT_PUBG_POINT_RULE.placementPoints[j] ?? 0),
        damage: 100,
      })),
    }));
    const rows = (new ScrimService({} as any) as any).buildLeaderboard(
      { rounds, pointRule: DEFAULT_PUBG_POINT_RULE },
      teams,
    );
    expect(rows).toHaveLength(25);
    expect(rows[0]).toMatchObject({
      totalPoints: 36,
      totalKills: 6,
      totalDeaths: 12,
      wins: 3,
      roundPoints: [12, 12, 12],
    });
    expect(rows[24].roundPoints).toEqual([2, 2, 2]);
  });
  it("대회 동점은 총킬보다 누적 순위 점수를 먼저 비교한다", () => {
    const a: any = {
      teamName: "A",
      totalPoints: 20,
      totalKills: 15,
      totalPlacementPoints: 5,
      roundPoints: [20],
    };
    const b: any = {
      teamName: "B",
      totalPoints: 20,
      totalKills: 10,
      totalPlacementPoints: 10,
      roundPoints: [20],
    };
    expect(sortScrimLeaderboard([a, b])[0].teamName).toBe("B");
  });
});
