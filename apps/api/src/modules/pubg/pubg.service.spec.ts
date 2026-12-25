import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { PubgService, RANK_SYNC_FAILURE_RETRY_SEC } from "./pubg.service";
import type { PubgApiService, PubgPlayerLookup } from "./pubg-api.service";

/**
 * PUBG 계정 등록은 소유권을 인증할 수 없다는 전제 위에 서 있다.
 * 그래서 "먼저 등록한 사람"과 "조회로 확정된 계정 ID"가 유일한 방어선이다.
 */
describe("PubgService 계정 등록", () => {
  const lookupResult = (over: Partial<PubgPlayerLookup> = {}) =>
    ({
      playerId: "account.abc",
      playerName: "테스트닉",
      matchShard: "STEAM",
      recentMatchIds: ["m1", "m2"],
      ...over,
    }) as PubgPlayerLookup;

  const makePrisma = () => ({
    pubgAccount: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockImplementation(({ data }: any) => ({
        id: "acc-1",
        ...data,
      })),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    // 대소문자 무시 조회가 내전 결과에 찍힌 닉네임도 본다
    scrimPlayerResult: { findFirst: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn(),
  });

  /** 편성 점수 자동 산정은 별도 테스트에서 본다. 여기서는 호출되지 않는다. */
  const makeHistory = () => ({ getUserHistory: jest.fn() }) as any;

  /** 이 묶음의 테스트는 Redis 까지 가지 않는다(쿨다운은 아래 묶음에서 본다). */
  const makeRedis = () => ({}) as any;

  const makeApi = (lookup: PubgPlayerLookup | null) =>
    ({ lookupPlayer: jest.fn().mockResolvedValue(lookup) }) as unknown as
      PubgApiService | any;

  it("대소문자를 틀려도 사이트에 남은 표기로 다시 찾는다", async () => {
    const prisma = makePrisma();
    prisma.scrimPlayerResult.findFirst.mockResolvedValue({
      playerName: "Psycho_AWM",
    });
    const api = {
      lookupPlayer: jest
        .fn()
        .mockImplementation(async (name: string) =>
          name === "Psycho_AWM"
            ? lookupResult({ playerName: "Psycho_AWM" })
            : null,
        ),
    };
    const service = new PubgService(
      prisma as any,
      api as any,
      makeHistory(),
      makeRedis(),
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );

    const result = await service.lookupPlayer("psycho_awm");

    expect(api.lookupPlayer).toHaveBeenNthCalledWith(1, "psycho_awm");
    expect(api.lookupPlayer).toHaveBeenNthCalledWith(2, "Psycho_AWM");
    expect(result.found).toBe(true);
  });

  it("처음 보는 닉네임은 한 번만 조회하고 못 찾음으로 끝낸다", async () => {
    const prisma = makePrisma();
    const api = makeApi(null);
    const service = new PubgService(
      prisma as any,
      api,
      makeHistory(),
      makeRedis(),
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );

    const result = await service.lookupPlayer("nobody");

    expect(api.lookupPlayer).toHaveBeenCalledTimes(1);
    expect(result.found).toBe(false);
  });

  it("조회로 확정한 계정 ID·샤드를 저장한다 (샤드를 사용자에게 묻지 않는다)", async () => {
    const prisma = makePrisma();
    const api = makeApi(lookupResult());
    const service = new PubgService(
      prisma as any,
      api,
      makeHistory(),
      makeRedis(),
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );

    const created = await service.registerAccount("user-1", {
      playerName: "  테스트닉  ",
    });

    expect(api.lookupPlayer).toHaveBeenCalledWith("  테스트닉  ");
    expect(created.playerId).toBe("account.abc");
    expect(created.lastMatchShard).toBe("STEAM");
    // API 가 돌려준 표기를 따른다 — 사용자가 친 대소문자가 아니라.
    expect(created.playerName).toBe("테스트닉");
    // 첫 계정은 대표가 된다. 대표가 없으면 로비가 계정을 못 고른다.
    expect(created.isPrimary).toBe(true);
    // 소유권을 올릴 경로가 없다.
    expect(created.verificationStatus).toBe("UNVERIFIED");
  });

  it("매치가 없어 샤드를 못 정해도 등록은 된다", async () => {
    const prisma = makePrisma();
    const service = new PubgService(
      prisma as any,
      makeApi(lookupResult({ matchShard: null, recentMatchIds: [] })),
      makeHistory(),
      makeRedis(),
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );

    const created = await service.registerAccount("user-1", {
      playerName: "새계정",
    });

    expect(created.lastMatchShard).toBeNull();
    expect(created.lastMatchShardCheckedAt).toBeInstanceOf(Date);
  });

  it("조회로 못 찾은 닉네임은 등록하지 않는다", async () => {
    const service = new PubgService(
      makePrisma() as any,
      makeApi(null),
      makeHistory(),
      makeRedis(),
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );
    await expect(
      service.registerAccount("user-1", { playerName: "없는닉" }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("같은 계정을 다른 사용자가 가져갈 수 없다", async () => {
    const prisma = makePrisma();
    prisma.pubgAccount.findUnique.mockResolvedValue({ userId: "other" });
    const service = new PubgService(
      prisma as any,
      makeApi(lookupResult()),
      makeHistory(),
      makeRedis(),
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );

    await expect(
      service.registerAccount("user-1", { playerName: "테스트닉" }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.pubgAccount.create).not.toHaveBeenCalled();
  });

  it("두 번째 계정은 대표가 되지 않는다", async () => {
    const prisma = makePrisma();
    prisma.pubgAccount.count.mockResolvedValue(1);
    const service = new PubgService(
      prisma as any,
      makeApi(lookupResult()),
      makeHistory(),
      makeRedis(),
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );

    const created = await service.registerAccount("user-1", {
      playerName: "부계정",
    });
    expect(created.isPrimary).toBe(false);
  });

  it("남의 계정 점수는 못 고친다", async () => {
    const prisma = makePrisma();
    const service = new PubgService(
      prisma as any,
      makeApi(lookupResult()),
      makeHistory(),
      makeRedis(),
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );
    await expect(
      service.updateScore("user-1", "acc-x", {
        combatScore: 50,
        iglScore: 50,
        teamplayScore: 50,
        consistencyScore: 50,
        experienceScore: 50,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

/**
 * 공식 랭크 갱신은 누를 때마다 PUBG API 를 쓴다(시즌 통계 1 + 랭크 1).
 * 앱 전체 예산이 분당 9콜이라, 한 사람이 버튼을 두드리면 진행 중인 킬내기 방의
 * 전적 수집이 밀린다. 같은 계정은 10분에 한 번만 실제로 부른다.
 */
describe("PubgService 공식 랭크 갱신 쿨다운", () => {
  const NOW = new Date("2026-12-23T12:00:00Z").getTime();

  /** SET NX · GET · PTTL · SETEX · DEL 만 흉내 내는 최소 Redis 대역 */
  const makeRedis = () => {
    const store = new Map<string, { value: string; ttlMs: number }>();
    return {
      store,
      acquireLock: jest.fn(async (key: string, ttlMs: number) => {
        if (store.has(key)) return null;
        store.set(key, { value: "token", ttlMs });
        return "token";
      }),
      get: jest.fn(async (key: string) => store.get(key)?.value ?? null),
      pttl: jest.fn(async (key: string) => store.get(key)?.ttlMs ?? 0),
      set: jest.fn(async (key: string, value: string, ttlSec?: number) => {
        store.set(key, { value, ttlMs: (ttlSec ?? 0) * 1000 });
      }),
      del: jest.fn(async (key: string) => {
        store.delete(key);
      }),
    };
  };

  const build = (accountOver: Record<string, unknown> = {}) => {
    const account = {
      id: "acc-1",
      userId: "user-1",
      playerId: "account.abc",
      playerName: "테스트닉",
      lastMatchShard: "STEAM",
      pubgTier: "Gold 2",
      lastSyncedAt: null as Date | null,
      ...accountOver,
    };
    const prisma = {
      pubgAccount: {
        // findOwned(소유 확인)
        findFirst: jest.fn().mockResolvedValue(account),
        // refreshSeasonStats 가 계정을 다시 읽는다
        findUnique: jest.fn().mockResolvedValue(account),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({
          ...account,
          ...data,
        })),
      },
    };
    const api = {
      getSeasonStats: jest.fn().mockResolvedValue({ seasonId: "s1" }),
      getRankedStats: jest
        .fn()
        .mockResolvedValue({ tier: "Diamond", subTier: "3" }),
      lookupPlayer: jest.fn().mockResolvedValue(null),
    };
    const redis = makeRedis();
    const service = new PubgService(
      prisma as any,
      api as any,
      { getUserHistory: jest.fn() } as any,
      redis as any,
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );
    return { service, prisma, api, redis, account };
  };

  beforeEach(() => {
    jest.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("처음 누르면 PUBG 를 불러 랭크를 저장한다", async () => {
    const { service, api, prisma } = build();

    const updated = await service.refreshRankSnapshot("user-1", "acc-1");

    expect(api.getSeasonStats).toHaveBeenCalledTimes(1);
    expect(api.getRankedStats).toHaveBeenCalledTimes(1);
    expect(updated.pubgTier).toBe("Diamond 3");
    expect(prisma.pubgAccount.update).toHaveBeenCalled();
  });

  it("10분 안에 갱신한 계정은 PUBG 를 부르지 않고 저장된 값을 돌려준다", async () => {
    const { service, api, redis, account } = build({
      lastSyncedAt: new Date(NOW - 9 * 60 * 1000),
    });

    const result = await service.refreshRankSnapshot("user-1", "acc-1");

    // 오류가 아니라 저장된 스냅샷 그대로다 — 화면은 성공으로 받고 목록만 다시 읽는다.
    expect(result).toBe(account);
    expect(api.getSeasonStats).not.toHaveBeenCalled();
    expect(api.getRankedStats).not.toHaveBeenCalled();
    // DB 시각만으로 걸러지므로 Redis 도 건드리지 않는다.
    expect(redis.acquireLock).not.toHaveBeenCalled();
  });

  it("10분이 지났으면 다시 부른다", async () => {
    const { service, api } = build({
      lastSyncedAt: new Date(NOW - 10 * 60 * 1000 - 1),
    });

    await service.refreshRankSnapshot("user-1", "acc-1");

    expect(api.getRankedStats).toHaveBeenCalledTimes(1);
  });

  it("동시에 두 번 눌러도 PUBG 는 한 번만 부른다", async () => {
    // DB 의 lastSyncedAt 은 첫 요청이 끝나야 찍힌다. 그 사이의 두 번째 요청은
    // Redis 표시(SET NX)가 막는다.
    const { service, api } = build();

    await Promise.all([
      service.refreshRankSnapshot("user-1", "acc-1"),
      service.refreshRankSnapshot("user-1", "acc-1"),
    ]);

    expect(api.getRankedStats).toHaveBeenCalledTimes(1);
    expect(api.getSeasonStats).toHaveBeenCalledTimes(1);
  });

  it("실패한 뒤에는 짧은 간격 동안 429 로 알리고 PUBG 를 다시 부르지 않는다", async () => {
    const { service, api } = build();
    api.getRankedStats.mockRejectedValueOnce(new Error("PUBG 장애"));

    await expect(
      service.refreshRankSnapshot("user-1", "acc-1"),
    ).rejects.toThrow("PUBG 장애");

    // 바로 다시 누른다 — 방금 실패했다는 걸 숨기지 않는다(저장된 값을 조용히 주지 않는다).
    await expect(
      service.refreshRankSnapshot("user-1", "acc-1"),
    ).rejects.toMatchObject({
      status: 429,
      message: `조금 전 공식 랭크 갱신에 실패했어요. ${RANK_SYNC_FAILURE_RETRY_SEC}초 뒤에 다시 눌러 주세요.`,
    });
    expect(api.getRankedStats).toHaveBeenCalledTimes(1);
    expect(api.getSeasonStats).toHaveBeenCalledTimes(1);
  });

  it("플랫폼을 몰라 못 가져온 경우는 쿨다운을 남기지 않는다", async () => {
    // PUBG 를 부르지 않고 끝난 실패다. 쿨다운이 남으면 「한 판 치르고 다시」 안내 대신
    // 「조금 전 실패」가 떠서 무엇을 해야 하는지 가려진다.
    const recentlyChecked = {
      lastMatchShard: null,
      lastMatchShardCheckedAt: new Date(NOW - 60 * 1000),
    };
    const { service, redis } = build(recentlyChecked);

    for (let i = 0; i < 2; i++) {
      await expect(
        service.refreshRankSnapshot("user-1", "acc-1"),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(redis.store.size).toBe(0);
  });

  it("남의 계정은 쿨다운을 보기 전에 막힌다", async () => {
    const { service, prisma, redis } = build();
    prisma.pubgAccount.findFirst.mockResolvedValue(null);

    await expect(
      service.refreshRankSnapshot("user-2", "acc-1"),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(redis.acquireLock).not.toHaveBeenCalled();
  });
});

/**
 * 전적 화면이 뒤에서 채우는 시즌 통계. 계정마다 10분에 한 번만 시도하고,
 * 그 표시는 Redis 에 둔다(프로세스 메모리면 재시작·다중 인스턴스에서 샌다).
 */
describe("PubgService 시즌 통계 뒤 갱신", () => {
  const build = (lockResults: (string | null)[]) => {
    const account = {
      id: "acc-1",
      playerId: "account.abc",
      playerName: "테스트닉",
      pubgTier: null,
      lastMatchShard: "STEAM",
      seasonStats: null,
      seasonStatsSyncedAt: null,
    };
    const prisma = {
      pubgAccount: {
        findFirst: jest.fn().mockResolvedValue(account),
        findUnique: jest.fn().mockResolvedValue(account),
        update: jest.fn().mockResolvedValue(account),
      },
    };
    const api = { getSeasonStats: jest.fn().mockResolvedValue(undefined) };
    const acquireLock = jest.fn();
    for (const result of lockResults) acquireLock.mockResolvedValueOnce(result);
    const service = new PubgService(
      prisma as any,
      api as any,
      { getUserHistory: jest.fn() } as any,
      { acquireLock } as any,
      // 세부 평가는 별도 테스트에서 본다
      {
        evaluate: jest
          .fn()
          .mockResolvedValue({ score: null, games: 0, version: 4 }),
      } as any,
    );
    return { service, api, acquireLock };
  };

  /** 뒤로 넘긴 작업이 끝날 때까지 마이크로태스크를 비운다 */
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  it("묵은 계정은 뒤 갱신(background)으로 한 번만 부른다", async () => {
    // 첫 조회는 표시를 잡고, 두 번째 조회는 이미 잡혀 있어 건너뛴다.
    const { service, api, acquireLock } = build(["token", null]);

    await service.getSeasonStatsSnapshot("user-1");
    await flush();
    await service.getSeasonStatsSnapshot("user-1");
    await flush();

    expect(acquireLock).toHaveBeenCalledTimes(2);
    expect(acquireLock).toHaveBeenCalledWith(
      "pubg:season-stats:attempt:acc-1",
      10 * 60 * 1000,
    );
    expect(api.getSeasonStats).toHaveBeenCalledTimes(1);
    expect(api.getSeasonStats).toHaveBeenCalledWith("STEAM", "account.abc", {
      background: true,
    });
  });

  it("Redis 가 죽어도 전적 응답은 나간다", async () => {
    const { service, acquireLock, api } = build([]);
    acquireLock.mockRejectedValue(new Error("redis down"));

    await expect(
      service.getSeasonStatsSnapshot("user-1"),
    ).resolves.toMatchObject({ playerName: "테스트닉" });
    await flush();
    expect(api.getSeasonStats).not.toHaveBeenCalled();
  });
});
