import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { RedisService } from "../redis/redis.service";

/**
 * PUBG API 전역 레이트 리미터.
 *
 * 무료 키는 앱 전체 기준 10 req/분이다(상향 신청 가능). 닉네임 조회·매치 상세 등
 * 모든 PUBG 호출이 이 단일 예산을 공유해야 하므로 호출 경로는 반드시 여기를 거친다.
 *
 * 롤(`RiotRateLimiterService`)과 같은 구조지만 예산은 완전히 별개다.
 * 한쪽이 예산을 다 써도 다른 쪽 조회는 막히지 않아야 한다.
 *
 * ## 등급별 몫
 *
 * 버킷은 하나지만 누가 쓰느냐에 따라 가져갈 수 있는 양이 다르다
 * (`PubgBudgetTier`). 회원 한 명이 조회·동기화 버튼을 두드려 버킷을 비우면
 * 진행 중인 킬내기 방의 전적 수집과 킬내기 시작이 함께 멈추기 때문이다.
 *
 * | 등급      | 창당 상한(기본)   | 쓰는 곳                                   |
 * | --------- | ----------------- | ----------------------------------------- |
 * | `game`    | 전체(9)           | 수집기 · 킬내기 시작 사전 조회 · 스크림 수집 |
 * | `member`  | 4                 | 닉네임 조회 · 등록 · 공식 랭크 갱신        |
 * | `passive` | 1                 | 전적 화면이 뒤에서 채우는 시즌 통계        |
 *
 * `member` + `passive` 를 다 써도 9 중 4 는 `game` 몫으로 남는다 — 수집기의
 * 사이클당 상한(`LIST_CALLS_PER_TICK` = 4)과 같은 값이다.
 */

/**
 * 예산 등급.
 *
 * - `game`: 킬내기·스크림 진행에 필요한 조회. 전역 예산 전체를 쓸 수 있다.
 * - `member`: 회원이 직접 누른 조회. 전역 예산의 일부까지만 쓴다.
 * - `passive`: 회원이 화면을 열었을 때 뒤에서 딸려 나가는 갱신. 가장 작은 몫.
 */
export type PubgBudgetTier = "game" | "member" | "passive";

@Injectable()
export class PubgRateLimiterService {
  private readonly logger = new Logger(PubgRateLimiterService.name);

  private readonly max: number;
  private readonly windowSec: number;
  /** 회원 대화형 요청(`member`)이 한 창에서 쓸 수 있는 상한 */
  private readonly memberMax: number;
  /** 뒤에서 딸려 나가는 갱신(`passive`)이 한 창에서 쓸 수 있는 상한 */
  private readonly passiveMax: number;

  // 전역 버킷 키의 머리 — 모든 인스턴스/호출 경로가 공유한다.
  // 실제 키는 뒤에 창 번호가 붙는다(`windowKeys` 참고).
  private readonly key = "pubg:global:minute";

  constructor(
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
  ) {
    // 10/분에서 안전 마진 1을 뺀다. 윈도우 경계가 어긋나면 그대로 429가 난다.
    this.max = this.getPositiveIntConfig("PUBG_GLOBAL_RATE_MAX", 9);
    this.windowSec = this.getPositiveIntConfig(
      "PUBG_GLOBAL_RATE_WINDOW_SEC",
      60,
    );
    // 회원 몫은 전체보다 반드시 작아야 한다(같으면 몫을 나눈 의미가 없다).
    // 설정을 크게 잡아도 뒤 갱신 1 + 수집기 1 은 남도록 「전체 - 2」에서 자른다.
    // 전체가 2 이하면 나눌 수 없으니 그때만 1 로 둔다(이 경우 보장은 없다).
    this.memberMax = Math.min(
      this.getPositiveIntConfig("PUBG_MEMBER_RATE_MAX", 4),
      Math.max(1, this.max - 2),
    );
    // 뒤 갱신 몫도 회원 몫과 합쳐 전체를 다 차지하지 못하게 깎는다.
    this.passiveMax = Math.min(
      this.getPositiveIntConfig("PUBG_PASSIVE_RATE_MAX", 1),
      Math.max(1, this.max - this.memberMax - 1),
    );
    this.logger.log(
      `PUBG global rate limiter: ${this.max}/${this.windowSec}s ` +
        `(member ${this.memberMax}, passive ${this.passiveMax})`,
    );
  }

  private getPositiveIntConfig(key: string, fallback: number): number {
    const raw = this.configService.get<string>(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      this.logger.warn(`Invalid config ${key}=${raw}, fallback=${fallback}`);
      return fallback;
    }
    return Math.floor(parsed);
  }

  /**
   * 지금 창의 키들.
   *
   * 창을 **시계에 맞춘다**(에포크를 창 길이로 나눈 몫이 창 번호). 예전에는 첫
   * 호출 시각부터 60초였는데, 그러면 전역 창과 등급별 창이 서로 다른 시각에
   * 열려 「회원 창 끝에 4콜 + 다음 회원 창 머리에 4콜」이 전역 창 하나에 몰릴 수
   * 있다(8콜 → 수집기 몫 1). 같은 창 번호를 쓰면 한 창 안에서 회원 ≤ 4, 전체 ≤ 9
   * 가 정확히 지켜진다.
   *
   * 지난 창의 키는 다시 읽히지 않고 TTL(창 길이)로 알아서 사라진다.
   */
  private windowKeys(now: number) {
    const windowMs = this.windowSec * 1000;
    const index = Math.floor(now / windowMs);
    return {
      global: `${this.key}:${index}`,
      member: `${this.key}:member:${index}`,
      passive: `${this.key}:passive:${index}`,
      /** 이 창이 끝나기까지 남은 시간 */
      msUntilNext: (index + 1) * windowMs - now,
    };
  }

  /**
   * 전역 예산에서 토큰 1개를 원자적으로 소비 시도(대기 없음).
   *
   * `game` 은 전역 카운터만 본다. `member`·`passive` 는 **자기 등급 카운터와
   * 전역 카운터를 둘 다** 통과해야 하고, 둘 중 하나라도 찼으면 어느 쪽도
   * 올리지 않는다(Lua 한 스크립트라 프로세스가 여럿이어도 원자적이다).
   */
  async tryConsume(
    tier: PubgBudgetTier = "game",
  ): Promise<{ allowed: boolean; retryAfterMs: number }> {
    const keys = this.windowKeys(Date.now());

    let result: { allowed: boolean; retryAfterMs: number };
    if (tier === "game") {
      // 창이 하나짜리 스크립트를 쓴다. 예전에는 `consumeDualWindow` 에 같은 키를
      // 두 번 넘겼는데, 그 스크립트가 KEYS 둘을 각각 INCR 해서 호출 한 번에
      // 카운터가 2씩 올랐다 — 실제 예산이 절반(9→4)이 됐다.
      // 닉네임 조회는 샤드 두 곳을 훑어 한 번에 2콜이라, 못 찾는 닉네임을
      // 두 번만 넣어도 한도에 닿았다.
      result = await this.redis.consumeWindow(
        keys.global,
        this.max,
        this.windowSec,
      );
    } else {
      // 여기서는 두 키가 **서로 다르다**(등급 키 + 전역 키). 위 주석의 사고는
      // 같은 키를 두 번 넘겨서 난 것이고, 다른 키면 각각 1씩 오르는 게 맞다.
      result = await this.redis.consumeDualWindow(
        tier === "member" ? keys.member : keys.passive,
        keys.global,
        tier === "member" ? this.memberMax : this.passiveMax,
        this.max,
        this.windowSec,
        this.windowSec,
      );
    }
    if (result.allowed) return result;

    // 키의 TTL 은 「첫 호출 + 창 길이」라 창이 끝나는 시각보다 늦을 수 있다.
    // 실제로 다음 토큰이 나오는 건 창이 넘어갈 때이므로 그쪽에 맞춘다.
    return {
      allowed: false,
      retryAfterMs: Math.min(
        result.retryAfterMs || keys.msUntilNext,
        keys.msUntilNext,
      ),
    };
  }

  /**
   * 사용자가 기다리는 조회용 — maxWaitMs 안에 예산을 못 얻으면 429.
   *
   * 10/분은 롤(100/2분)보다 훨씬 빠듯해서, 예산이 비면 최대 6초를 기다려야
   * 다음 토큰이 나온다. 그 앞에서 사용자를 붙잡아 두지 않는다.
   *
   * 「기다리는 방식」과 「몫(등급)」은 별개다. 킬내기 시작 사전 조회는 방장이
   * 기다리므로 이 메서드를 쓰지만 등급은 `game` 이다.
   */
  async acquireInteractive(
    maxWaitMs = 2000,
    tier: PubgBudgetTier = "game",
  ): Promise<void> {
    const deadline = Date.now() + maxWaitMs;
    for (;;) {
      const { allowed, retryAfterMs } = await this.tryConsume(tier);
      if (allowed) return;

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new HttpException(
          "PUBG API 조회가 잠시 밀려 있습니다. 잠시 후 다시 시도해주세요.",
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      await this.sleep(Math.min(retryAfterMs || 200, remaining, 300));
    }
  }

  /** 백그라운드 수집용 — 예산이 생길 때까지 대기하되 상한을 둔다. */
  async acquireWaiting(
    maxWaitMs = 90_000,
    tier: PubgBudgetTier = "game",
  ): Promise<boolean> {
    const deadline = Date.now() + maxWaitMs;
    for (;;) {
      const { allowed, retryAfterMs } = await this.tryConsume(tier);
      if (allowed) return true;

      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await this.sleep(Math.min(retryAfterMs || 500, remaining, 2000));
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  }
}
