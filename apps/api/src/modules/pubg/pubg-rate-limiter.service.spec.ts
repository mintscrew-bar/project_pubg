import { PubgRateLimiterService } from "./pubg-rate-limiter.service";

/**
 * 전역 예산은 호출 한 번에 토큰 하나만 써야 한다.
 *
 * 예전에는 창이 두 개짜리 스크립트에 같은 키를 두 번 넘겼고, 그 스크립트가
 * KEYS 둘을 각각 INCR 해서 카운터가 2씩 올랐다. 예산이 설정값의 절반이 되어
 * 닉네임 조회(샤드 두 곳 = 2콜) 두 번이면 한도에 닿았다.
 */
describe("PubgRateLimiterService", () => {
  /** INCR 를 실제로 세는 최소 Redis 대역 */
  const makeRedis = () => {
    const counters = new Map<string, number>();
    return {
      counters,
      consumeWindow: jest.fn(async (key: string, limit: number) => {
        const current = counters.get(key) ?? 0;
        if (current >= limit) return { allowed: false, retryAfterMs: 1000 };
        counters.set(key, current + 1);
        return { allowed: true, retryAfterMs: 0 };
      }),
      // 전역 예산만 쓰는 경로(`game`)에서는 불리면 안 된다 — 불리면 테스트가 잡는다.
      // 회원 등급은 「등급 키 + 전역 키」 두 개를 함께 올리므로 이 경로를 쓴다.
      // 실제 Lua 처럼 둘 다 여유가 있을 때만 둘 다 올린다.
      consumeDualWindow: jest.fn(
        async (
          keyShort: string,
          keyLong: string,
          limitShort: number,
          limitLong: number,
        ) => {
          const short = counters.get(keyShort) ?? 0;
          const long = counters.get(keyLong) ?? 0;
          if (short >= limitShort || long >= limitLong)
            return { allowed: false, retryAfterMs: 1000 };
          counters.set(keyShort, short + 1);
          counters.set(keyLong, long + 1);
          return { allowed: true, retryAfterMs: 0 };
        },
      ),
    };
  };

  const config = { get: jest.fn().mockReturnValue(undefined) };

  /**
   * 창은 시계에 맞춘다(에포크 ÷ 60초 = 창 번호). 시각을 고정해 키를 예측한다.
   * 12:00:10 — 창이 넘어가기까지 50초 남은 시점.
   */
  const NOW = new Date("2026-12-23T12:00:10Z").getTime();
  const WINDOW = Math.floor(NOW / 60_000);
  const GLOBAL_KEY = `pubg:global:minute:${WINDOW}`;
  const MEMBER_KEY = `pubg:global:minute:member:${WINDOW}`;
  const PASSIVE_KEY = `pubg:global:minute:passive:${WINDOW}`;

  let now: jest.SpyInstance<number, []>;
  beforeEach(() => {
    now = jest.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("호출 한 번에 토큰 하나만 쓴다", async () => {
    const redis = makeRedis();
    const service = new PubgRateLimiterService(config as any, redis as any);

    await service.tryConsume();

    expect(redis.counters.get(GLOBAL_KEY)).toBe(1);
    expect(redis.consumeDualWindow).not.toHaveBeenCalled();
  });

  it("기본 예산(9)을 다 쓸 때까지 통과시킨다", async () => {
    const redis = makeRedis();
    const service = new PubgRateLimiterService(config as any, redis as any);

    const results: boolean[] = [];
    for (let i = 0; i < 10; i++) {
      results.push((await service.tryConsume()).allowed);
    }

    // 9번 통과하고 10번째가 막힌다. 절반(4)에서 막히면 안 된다.
    expect(results.filter(Boolean)).toHaveLength(9);
    expect(results[9]).toBe(false);
  });

  it("예산이 비면 대기 상한을 넘겨 429 로 끊는다", async () => {
    const redis = makeRedis();
    redis.counters.set(GLOBAL_KEY, 9);
    const service = new PubgRateLimiterService(config as any, redis as any);

    await expect(service.acquireInteractive(0)).rejects.toMatchObject({
      status: 429,
    });
  });

  /**
   * 회원이 조회·동기화 버튼을 두드려도 진행 중인 킬내기의 전적 수집과
   * 킬내기 시작 사전 조회가 쓸 몫은 남아야 한다.
   */
  describe("등급별 몫", () => {
    it("회원 요청은 창당 4콜까지만 통과한다", async () => {
      const redis = makeRedis();
      const service = new PubgRateLimiterService(config as any, redis as any);

      const results: boolean[] = [];
      for (let i = 0; i < 6; i++) {
        results.push((await service.tryConsume("member")).allowed);
      }

      expect(results).toEqual([true, true, true, true, false, false]);
      // 막힌 요청은 전역 카운터도 올리지 않는다 — 올리면 수집기 몫이 헛되이 준다.
      expect(redis.counters.get(MEMBER_KEY)).toBe(4);
      expect(redis.counters.get(GLOBAL_KEY)).toBe(4);
    });

    it("회원 몫을 다 써도 수집기·킬내기 시작 조회는 남은 5콜을 쓴다", async () => {
      const redis = makeRedis();
      const service = new PubgRateLimiterService(config as any, redis as any);

      // 회원 한 명이 버튼을 계속 두드린다.
      for (let i = 0; i < 20; i++) await service.tryConsume("member");

      const game: boolean[] = [];
      for (let i = 0; i < 6; i++) {
        game.push((await service.tryConsume("game")).allowed);
      }
      // 9 - 4 = 5 콜이 남아 있다. 6번째는 전역 한도(9)에 막힌다.
      expect(game).toEqual([true, true, true, true, true, false]);
      expect(redis.counters.get(GLOBAL_KEY)).toBe(9);
    });

    it("회원 몫을 다 쓴 뒤에도 킬내기 시작 사전 조회(대화형·game)는 429 가 아니다", async () => {
      const redis = makeRedis();
      const service = new PubgRateLimiterService(config as any, redis as any);
      for (let i = 0; i < 20; i++) await service.tryConsume("member");

      await expect(
        service.acquireInteractive(0, "game"),
      ).resolves.toBeUndefined();
      // 같은 순간 회원 조회는 막힌다.
      await expect(
        service.acquireInteractive(0, "member"),
      ).rejects.toMatchObject({ status: 429 });
    });

    it("수집기가 먼저 전역 예산을 다 쓰면 회원 요청도 막힌다 (전체 9 는 넘지 않는다)", async () => {
      const redis = makeRedis();
      const service = new PubgRateLimiterService(config as any, redis as any);
      for (let i = 0; i < 9; i++) await service.tryConsume("game");

      expect((await service.tryConsume("member")).allowed).toBe(false);
      // 막힌 회원 요청이 회원 카운터만 올려 두면 다음 요청이 이유 없이 막힌다.
      expect(redis.counters.get(MEMBER_KEY)).toBeUndefined();
      expect(redis.counters.get(GLOBAL_KEY)).toBe(9);
    });

    it("뒤 갱신(passive)은 창당 1콜이고 회원 몫과 따로 센다", async () => {
      const redis = makeRedis();
      const service = new PubgRateLimiterService(config as any, redis as any);

      expect((await service.tryConsume("passive")).allowed).toBe(true);
      expect((await service.tryConsume("passive")).allowed).toBe(false);
      // 전적 화면을 훑어 passive 를 다 써도 회원 조회 4콜은 그대로다.
      for (let i = 0; i < 4; i++) {
        expect((await service.tryConsume("member")).allowed).toBe(true);
      }
      expect(redis.counters.get(PASSIVE_KEY)).toBe(1);
      // 회원 4 + 뒤 갱신 1 = 5 — 수집기 몫 4(LIST_CALLS_PER_TICK)가 남는다.
      expect(redis.counters.get(GLOBAL_KEY)).toBe(5);
    });

    it("창이 넘어가면 몫이 새로 열린다 — 전역 창과 회원 창이 같은 시각에 넘어간다", async () => {
      const redis = makeRedis();
      const service = new PubgRateLimiterService(config as any, redis as any);
      for (let i = 0; i < 4; i++) await service.tryConsume("member");
      expect((await service.tryConsume("member")).allowed).toBe(false);

      // 다음 창(12:01:00)
      now.mockReturnValue(NOW + 50_000);
      expect((await service.tryConsume("member")).allowed).toBe(true);
      // 새 창의 전역 카운터도 1 부터다. 창이 어긋나면 회원 8콜이 전역 창 하나에 몰린다.
      expect(redis.counters.get(`pubg:global:minute:${WINDOW + 1}`)).toBe(1);
      expect(
        redis.counters.get(`pubg:global:minute:member:${WINDOW + 1}`),
      ).toBe(1);
    });

    it("막혔을 때 기다릴 시간은 창이 끝나는 시각을 넘지 않는다", async () => {
      const redis = makeRedis();
      // 키 TTL 은 「첫 호출 + 60초」라 창 끝보다 길게 남을 수 있다.
      redis.consumeWindow.mockResolvedValue({
        allowed: false,
        retryAfterMs: 59_000,
      });
      const service = new PubgRateLimiterService(config as any, redis as any);

      // 12:00:10 → 창 끝까지 50초
      expect(await service.tryConsume()).toEqual({
        allowed: false,
        retryAfterMs: 50_000,
      });
    });

    it("회원 몫 설정이 전체 이상이어도 수집기 몫이 0 이 되지 않는다", async () => {
      const redis = makeRedis();
      const bigMember = {
        get: jest.fn((key: string) =>
          key === "PUBG_MEMBER_RATE_MAX" ? "50" : undefined,
        ),
      };
      const service = new PubgRateLimiterService(
        bigMember as any,
        redis as any,
      );

      const results: boolean[] = [];
      for (let i = 0; i < 10; i++) {
        results.push((await service.tryConsume("member")).allowed);
      }
      // 전체 9 중 최대 7 까지만 — 뒤 갱신 1 을 더해도 수집기 몫 1콜은 남는다.
      expect(results.filter(Boolean)).toHaveLength(7);
      expect((await service.tryConsume("passive")).allowed).toBe(true);
      expect((await service.tryConsume("game")).allowed).toBe(true);
    });
  });
});
