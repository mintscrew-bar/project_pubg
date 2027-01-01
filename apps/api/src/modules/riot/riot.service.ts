import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../prisma/prisma.service";
import { BalanceScoreService } from "../common/balance-score.service";
import { RedisService } from "../redis/redis.service";
import { DiscordBotService } from "../discord/discord-bot.service";
import { Role } from "@nexus/database";
import axios from "axios";
import {
  getPeakTierUpdate,
  isApexTier,
  isHigherTier,
  RANKED_DIVISIONS,
  RANKED_TIERS,
  toStoredPeakTier,
} from "./riot-rank.util";
import { RiotRateLimiterService } from "./riot-rate-limiter.service";
import { applyAutoMvpAce } from "../match/auto-mvp.util";
import { SingleFlight } from "@/common/utils/single-flight";
import { normalizeRiotId } from "./riot-id.util";

// 티어별 포인트 (팀 밸런싱, 경매 선수 가치 산정에 사용)
export const TIER_POINTS: Record<string, number> = {
  CHALLENGER: 2800,
  GRANDMASTER: 2600,
  MASTER: 2400,
  DIAMOND: 2000,
  EMERALD: 1600,
  PLATINUM: 1200,
  GOLD: 800,
  SILVER: 400,
  BRONZE: 200,
  IRON: 100,
  UNRANKED: 0,
};

// 디비전별 포인트 (세부 티어 차이 계산에 사용)
export const DIVISION_POINTS: Record<string, number> = {
  I: 75,
  II: 50,
  III: 25,
  IV: 0,
};

// 플레이어의 총 포인트 계산 (팀 밸런싱용)
export function calculatePlayerPoints(tier: string, division: string): number {
  return (TIER_POINTS[tier] || 0) + (DIVISION_POINTS[division] || 0);
}

export interface RegisterRiotAccountDto {
  gameName: string;
  tagLine: string;
  peakTier?: string;
  peakRank?: string;
  peakLp?: number;
  mainRole: Role;
  subRole: Role;
  championsByRole: {
    [key in Role]?: string[]; // Champion IDs
  };
  roleTiers?: Record<string, { tier?: string; rank?: string; lp?: number }>;
}

type RiotLeagueEntryDto = {
  puuid?: string;
  summonerId: string;
};

type RiotLeagueListDto = {
  entries: RiotLeagueEntryDto[];
};

export type HighTierSoloQueuePuuidResult = {
  puuids: string[];
  challengerCount: number;
  grandmasterCount: number;
  missingPuuidCount: number;
};

@Injectable()
export class RiotService {
  private readonly logger = new Logger(RiotService.name);
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly asiaUrl = "https://asia.api.riotgames.com";
  /**
   * 같은 소환사를 여러 명이 동시에 검색할 때 중복 호출을 막는다.
   * 한 번 조회에 account-v1 + summoner-v4 + league-v4 로 3콜이 나가므로,
   * 캐시가 비어 있는 첫 순간의 중복이 전역 예산(100/2분)을 가장 크게 태운다.
   */
  private readonly summonerFlight = new SingleFlight();

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly discordBotService: DiscordBotService,
    private readonly rateLimiter: RiotRateLimiterService,
    private readonly balanceScores: BalanceScoreService,
  ) {
    // Try both ConfigService and process.env
    this.apiKey =
      this.configService.get("RIOT_API_KEY") || process.env.RIOT_API_KEY || "";
    const region =
      this.configService.get("RIOT_REGION") || process.env.RIOT_REGION || "kr";
    this.baseUrl = `https://${region}.api.riotgames.com`;

    this.logger.log(`RiotService initialized (region: ${region})`);
  }

  private async upsertKnownPuuid(
    puuid: string,
    options?: {
      gameName?: string;
      tagLine?: string;
      priority?: number;
      isNexusUser?: boolean;
    },
  ): Promise<void> {
    const existing = await this.prisma.knownPuuid.findUnique({
      where: { puuid },
    });

    const nextPriority = Math.max(
      existing?.priority ?? 0,
      options?.priority ?? 0,
    );

    await this.prisma.knownPuuid.upsert({
      where: { puuid },
      create: {
        puuid,
        gameName: options?.gameName,
        tagLine: options?.tagLine,
        priority: nextPriority,
        isNexusUser: options?.isNexusUser ?? false,
      },
      update: {
        gameName: options?.gameName ?? existing?.gameName ?? undefined,
        tagLine: options?.tagLine ?? existing?.tagLine ?? undefined,
        priority: nextPriority,
        isNexusUser: options?.isNexusUser ?? existing?.isNexusUser ?? false,
      },
    });
  }

  private async enqueueStatsRecompute(
    userId: string,
    reason: string,
  ): Promise<void> {
    await this.prisma.statsRecomputeQueue.upsert({
      where: { userId },
      create: {
        userId,
        reason,
        queuedAt: new Date(),
      },
      update: {
        reason,
        queuedAt: new Date(),
      },
    });
  }

  /**
   * 주인 없는 내전 참가 기록을 이 유저에게 잇는다.
   *
   * 내전 전적은 로스터 과반수만 맞으면 저장되고, 나머지(부계정·대타로 뛴 사람)는
   * userId 없이 puuid·Riot ID 스냅샷으로 남는다. 그 Riot 계정이 나중에 등록되면
   * 여기서 userId 를 채워 본인 전적에 잡히게 한다.
   * 외부 랭크 인제스트 행(isInternal=false)은 건드리지 않는다.
   */
  async linkUnclaimedMatchParticipants(
    userId: string,
    puuid: string,
  ): Promise<number> {
    const where = { puuid, userId: null, match: { isInternal: true } };
    // 연결 전에 어느 경기인지 잡아 둔다 — 그 경기들의 MVP·ACE 를 다시 매긴다.
    // 미연동이라 비워 둔 MVP 자리가 이 사람이었다면 이제 채워진다.
    const claimed = await this.prisma.matchParticipant.findMany({
      where,
      select: { matchId: true },
    });
    const { count } = await this.prisma.matchParticipant.updateMany({
      where,
      data: { userId },
    });
    for (const matchId of new Set(claimed.map((row) => row.matchId))) {
      await applyAutoMvpAce(this.prisma, matchId);
    }
    if (count > 0) {
      this.logger.log(
        `주인 없는 게임 기록 ${count}건을 연결 userId=${userId} puuid=${puuid}`,
      );
      await this.enqueueStatsRecompute(userId, "custom-match-claimed");
    }
    return count;
  }

  private normalizeManualPeakTier(
    peakTier?: string,
    peakRank?: string,
  ): { peakTier: string; peakRank: string } | null {
    if (!peakTier) {
      if (peakRank) {
        throw new BadRequestException(
          "최고 티어를 선택한 뒤 디비전을 입력해주세요.",
        );
      }
      return null;
    }

    const tier = peakTier.trim().toUpperCase();
    if (!RANKED_TIERS.includes(tier as (typeof RANKED_TIERS)[number])) {
      throw new BadRequestException("유효한 최고 티어를 선택해주세요.");
    }

    if (isApexTier(tier)) {
      return toStoredPeakTier(tier, "");
    }

    const rank = (peakRank || "").trim().toUpperCase();
    if (!RANKED_DIVISIONS.includes(rank as (typeof RANKED_DIVISIONS)[number])) {
      throw new BadRequestException("최고 티어의 디비전을 선택해주세요.");
    }

    return toStoredPeakTier(tier, rank);
  }

  private normalizeRoleTiers(
    roleTiers?: Record<string, { tier?: string; rank?: string; lp?: number }>,
  ): Array<{ role: Role; tier: string; rank: string; lp: number }> | null {
    if (roleTiers === undefined) return null;

    const validRoles = new Set(Object.values(Role));
    const normalized: Array<{
      role: Role;
      tier: string;
      rank: string;
      lp: number;
    }> = [];

    for (const [roleKey, value] of Object.entries(roleTiers)) {
      if (!validRoles.has(roleKey as Role)) {
        throw new BadRequestException("유효한 라인을 선택해주세요.");
      }
      if (!value || typeof value !== "object") {
        throw new BadRequestException("라인별 티어 형식이 올바르지 않습니다.");
      }

      const tier = (value.tier || "").trim().toUpperCase();
      if (!tier) continue;
      if (!RANKED_TIERS.includes(tier as (typeof RANKED_TIERS)[number])) {
        throw new BadRequestException(
          `${roleKey} 라인의 티어가 올바르지 않습니다.`,
        );
      }

      const apex = isApexTier(tier);
      const rank = apex ? "" : (value.rank || "").trim().toUpperCase();
      if (
        !apex &&
        !RANKED_DIVISIONS.includes(rank as (typeof RANKED_DIVISIONS)[number])
      ) {
        throw new BadRequestException(
          `${roleKey} 라인의 디비전을 선택해주세요.`,
        );
      }

      const lp = apex ? (value.lp ?? 0) : 0;
      if (!Number.isInteger(lp) || lp < 0 || lp > 9999) {
        throw new BadRequestException(
          `${roleKey} 라인의 LP가 올바르지 않습니다.`,
        );
      }
      normalized.push({ role: roleKey as Role, tier, rank, lp });
    }

    return normalized;
  }

  private async replaceRoleTiers(
    riotAccountId: string,
    roleTiers: Array<{ role: Role; tier: string; rank: string; lp: number }>,
  ) {
    await this.prisma.$transaction([
      this.prisma.riotAccountRoleTier.deleteMany({ where: { riotAccountId } }),
      ...roleTiers.map((roleTier) =>
        this.prisma.riotAccountRoleTier.create({
          data: { riotAccountId, ...roleTier },
        }),
      ),
    ]);
  }

  private async request<T>(url: string): Promise<T> {
    // 전역 예산(퍼스널 키 100/2분·20/1초)을 모든 Riot 호출이 공유한다.
    // 인터랙티브 조회이므로 짧게만 대기하고, 예산이 없으면 429를 던진다.
    await this.rateLimiter.acquireInteractive();

    try {
      const response = await axios.get<T>(url, {
        headers: { "X-Riot-Token": this.apiKey },
        timeout: 5000,
      });
      this.logger.debug(`Riot API ${response.status} ${url}`);
      return response.data;
    } catch (error: any) {
      this.logger.warn("Riot API Error", {
        status: error.response?.status,
        statusText: error.response?.statusText,
        url,
      });
      if (error.response?.status === 404) {
        throw new NotFoundException("Summoner not found");
      }
      if (error.response?.status === 401 || error.response?.status === 403) {
        throw new ForbiddenException("Riot API key is invalid or expired");
      }
      if (error.response?.status === 429) {
        throw new HttpException(
          "Rate limit exceeded",
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw new BadRequestException(
        error.response?.data?.status?.message || "Riot API error",
      );
    }
  }

  // ========================================
  // Account Lookup
  // ========================================

  async getSummonerByRiotId(rawGameName: string, rawTagLine: string) {
    // 롤 클라이언트·디스코드에서 복사한 Riot ID 에 붙는 보이지 않는 문자·공백·# 를 걷어 낸다.
    // (안 걷으면 라이엇이 다른 이름으로 보고 "소환사를 찾을 수 없음"이 난다)
    const { gameName, tagLine } = normalizeRiotId(rawGameName, rawTagLine);
    // Redis 캐시 확인 (2분 TTL — 동일 소환사 중복 API 호출 방지)
    const cacheKey = `riot:summoner:${gameName.toLowerCase()}:${tagLine.toLowerCase()}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }

    // 캐시는 "이미 끝난 요청"만 막는다. 캐시가 비는 첫 순간에 몰린 동시 검색은
    // 여기서 한 줄로 합쳐, 뒤따라온 요청은 앞선 조회 결과를 그대로 받는다.
    return this.summonerFlight.run(cacheKey, () =>
      this.fetchSummonerByRiotId(gameName, tagLine, cacheKey),
    );
  }

  private async fetchSummonerByRiotId(
    gameName: string,
    tagLine: string,
    cacheKey: string,
  ) {
    const url = `${this.asiaUrl}/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;

    let account;
    try {
      account = await this.request<{
        puuid: string;
        gameName: string;
        tagLine: string;
      }>(url);
    } catch (error: any) {
      // account-v1은 존재하지 않는 계정에 404 대신 400을 반환하는 케이스가 있음
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException
      ) {
        throw new NotFoundException(
          `라이엇 ID "${gameName}#${tagLine}"을(를) 찾을 수 없습니다. 이름과 # 뒤 태그를 다시 확인해주세요.`,
        );
      }
      this.logger.warn("getSummonerByRiotId failed", { gameName, tagLine });
      throw error;
    }

    let summoner;
    try {
      summoner = await this.request<{
        id: string; // Encrypted summoner ID
        accountId: string;
        puuid: string;
        profileIconId: number;
        revisionDate: number;
        summonerLevel: number;
      }>(`${this.baseUrl}/lol/summoner/v4/summoners/by-puuid/${account.puuid}`);
    } catch (error: any) {
      // 라이엇 계정은 있는데 한국 서버 롤 소환사가 없는 경우(다른 서버·롤 미플레이 계정)
      if (error instanceof NotFoundException) {
        throw new NotFoundException(
          `라이엇 계정 "${account.gameName}#${account.tagLine}"은(는) 있지만 한국 서버 리그 오브 레전드 기록이 없습니다.`,
        );
      }
      throw error;
    }

    // Fetch ranked info using PUUID (new Riot API)
    const rankedInfo = await this.getRankedInfoByPuuid(account.puuid);

    const result = {
      ...account,
      summonerId: summoner.id,
      profileIconId: summoner.profileIconId,
      summonerLevel: summoner.summonerLevel,
      tier: rankedInfo.tier !== "UNRANKED" ? rankedInfo.tier : undefined,
      rank: rankedInfo.tier !== "UNRANKED" ? rankedInfo.rank : undefined,
      leaguePoints: rankedInfo.lp,
      wins: rankedInfo.wins,
      losses: rankedInfo.losses,
      // 자유랭크 시즌 정보 (UNRANKED 면 tier="UNRANKED")
      flex: rankedInfo.flex,
    };

    // 캐시 저장 (2분)
    await this.redis.set(cacheKey, JSON.stringify(result), 120);

    return result;
  }

  async getRankedInfoByPuuid(puuid: string) {
    const leagues = await this.request<
      Array<{
        queueType: string;
        tier: string;
        rank: string;
        leaguePoints: number;
        wins: number;
        losses: number;
      }>
    >(`${this.baseUrl}/lol/league/v4/entries/by-puuid/${puuid}`);

    const pick = (queueType: string) => {
      const entry = leagues.find((l) => l.queueType === queueType);
      if (!entry) {
        return { tier: "UNRANKED", rank: "", lp: 0, wins: 0, losses: 0 };
      }
      return {
        tier: entry.tier,
        rank: entry.rank,
        lp: entry.leaguePoints,
        wins: entry.wins,
        losses: entry.losses,
      };
    };

    const solo = pick("RANKED_SOLO_5x5");
    const flex = pick("RANKED_FLEX_SR");

    // 솔로 필드는 평면으로 유지(기존 호출처 호환), 자유랭크는 flex로 추가 반환
    return { ...solo, flex };
  }

  // ========================================
  // Champion Mastery (champion-mastery-v4)
  // ========================================

  // puuid의 전체 챔피언 숙련도 조회 (platform 라우팅 = kr). 전역 레이트 캡 적용.
  async getChampionMasteryByPuuid(puuid: string): Promise<
    Array<{
      championId: number;
      championLevel: number;
      championPoints: number;
      lastPlayTime: number;
    }>
  > {
    return this.request<
      Array<{
        championId: number;
        championLevel: number;
        championPoints: number;
        lastPlayTime: number;
      }>
    >(
      `${this.baseUrl}/lol/champion-mastery/v4/champion-masteries/by-puuid/${puuid}`,
    );
  }

  // 등록 계정의 숙련도를 최신화 (전체 교체). Riot 호출 실패는 등록/동기화를 막지 않도록 흡수.
  async syncChampionMastery(
    riotAccountId: string,
    puuid: string,
  ): Promise<void> {
    let masteries;
    try {
      masteries = await this.getChampionMasteryByPuuid(puuid);
    } catch (error) {
      this.logger.warn(`숙련도 동기화 실패 (${puuid}): ${error}`);
      return;
    }

    const rows = masteries.map((m) => ({
      riotAccountId,
      championId: m.championId,
      championPoints: m.championPoints ?? 0,
      championLevel: m.championLevel ?? 0,
      lastPlayTime: m.lastPlayTime ? new Date(m.lastPlayTime) : null,
    }));

    // 전체 교체: 기존 행 삭제 후 일괄 삽입 (멱등)
    await this.prisma.$transaction([
      this.prisma.championMastery.deleteMany({ where: { riotAccountId } }),
      ...(rows.length > 0
        ? [this.prisma.championMastery.createMany({ data: rows })]
        : []),
    ]);
  }

  // 소환사 숙련도 조회 — 등록 계정이면 DB, 아니면 라이브 조회 후 Redis 캐시(1시간).
  // championId 기준 내림차순(포인트) 정렬해 반환.
  async getChampionMasteryForSummoner(
    gameName: string,
    tagLine: string,
  ): Promise<
    Array<{ championId: number; championPoints: number; championLevel: number }>
  > {
    const summoner = await this.getSummonerByRiotId(gameName, tagLine);
    const puuid: string = summoner.puuid;

    const account = await this.prisma.riotAccount.findUnique({
      where: { puuid },
      select: { id: true },
    });

    if (account) {
      const rows = await this.prisma.championMastery.findMany({
        where: { riotAccountId: account.id },
        orderBy: { championPoints: "desc" },
        select: { championId: true, championPoints: true, championLevel: true },
      });
      if (rows.length > 0) return rows;
    }

    // 미등록 계정(또는 아직 동기화 안 된 경우) — 라이브 조회 + 캐시
    const cacheKey = `riot:mastery:${puuid}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) return JSON.parse(cached);

    const masteries = await this.getChampionMasteryByPuuid(puuid);
    const result = masteries
      .map((m) => ({
        championId: m.championId,
        championPoints: m.championPoints ?? 0,
        championLevel: m.championLevel ?? 0,
      }))
      .sort((a, b) => b.championPoints - a.championPoints);

    await this.redis.set(cacheKey, JSON.stringify(result), 3600);
    return result;
  }

  async getRankedInfo(summonerId: string) {
    const leagues = await this.request<
      Array<{
        queueType: string;
        tier: string;
        rank: string;
        leaguePoints: number;
        wins: number;
        losses: number;
      }>
    >(`${this.baseUrl}/lol/league/v4/entries/by-summoner/${summonerId}`);

    const soloQueue = leagues.find((l) => l.queueType === "RANKED_SOLO_5x5");

    if (!soloQueue) {
      return {
        tier: "UNRANKED",
        rank: "",
        lp: 0,
        wins: 0,
        losses: 0,
      };
    }

    return {
      tier: soloQueue.tier,
      rank: soloQueue.rank,
      lp: soloQueue.leaguePoints,
      wins: soloQueue.wins,
      losses: soloQueue.losses,
    };
  }

  async getHighTierSoloQueuePuuids(): Promise<HighTierSoloQueuePuuidResult> {
    const queue = "RANKED_SOLO_5x5";
    const [challenger, grandmaster] = await Promise.all([
      this.request<RiotLeagueListDto>(
        `${this.baseUrl}/lol/league/v4/challengerleagues/by-queue/${queue}`,
      ),
      this.request<RiotLeagueListDto>(
        `${this.baseUrl}/lol/league/v4/grandmasterleagues/by-queue/${queue}`,
      ),
    ]);

    const entries = [...challenger.entries, ...grandmaster.entries];
    const puuids = entries
      .map((entry) => entry.puuid)
      .filter((puuid): puuid is string => Boolean(puuid));
    const missingPuuidCount = entries.length - puuids.length;

    if (missingPuuidCount > 0) {
      this.logger.warn(
        `High-tier league entries without puuid: ${missingPuuidCount}`,
      );
    }

    return {
      puuids,
      challengerCount: challenger.entries.length,
      grandmasterCount: grandmaster.entries.length,
      missingPuuidCount,
    };
  }

  // ========================================
  // Account Verification (Icon Method)
  // ========================================

  async startVerification(
    userId: string,
    rawGameName: string,
    rawTagLine: string,
  ) {
    // 캐시 키가 조회와 같아지도록 같은 규칙으로 정리한다
    const { gameName, tagLine } = normalizeRiotId(rawGameName, rawTagLine);
    // 인증 시작 시 소환사 캐시를 삭제해 항상 최신 profileIconId를 가져옴
    // (이전 인증 실패 후 재시도 시 캐시된 구 아이콘 ID가 반환되는 문제 방지)
    const cacheKey = `riot:summoner:${gameName.toLowerCase()}:${tagLine.toLowerCase()}`;
    await this.redis.del(cacheKey);

    const summoner = await this.getSummonerByRiotId(gameName, tagLine);

    // 기본 프로필 아이콘 범위(1-28)에서 현재 아이콘과 다른 ID를 선택
    // 현재 아이콘과 동일하면 사용자가 아이콘을 변경하지 않아도 인증이 통과되는 취약점 방지
    let verificationIconId: number;
    let attempts = 0;
    do {
      verificationIconId = Math.floor(Math.random() * 28) + 1;
      attempts++;
    } while (verificationIconId === summoner.profileIconId && attempts < 10);

    // 10회 시도에도 다른 아이콘을 찾지 못한 경우(실질적으로 불가능) 고정값 사용
    if (verificationIconId === summoner.profileIconId) {
      verificationIconId = summoner.profileIconId === 1 ? 2 : 1;
    }

    // Store verification data in Redis (expires in 10 minutes)
    await this.redis.set(
      `verify:${userId}`,
      JSON.stringify({
        puuid: summoner.puuid,
        summonerId: summoner.summonerId,
        gameName: summoner.gameName,
        tagLine: summoner.tagLine,
        currentIconId: summoner.profileIconId,
        requiredIconId: verificationIconId,
      }),
      600, // 10 minutes
    );

    return {
      gameName: summoner.gameName,
      tagLine: summoner.tagLine,
      currentIconId: summoner.profileIconId,
      requiredIconId: verificationIconId,
      expiresIn: 600,
    };
  }

  async checkVerification(userId: string) {
    const verificationData = await this.redis.get(`verify:${userId}`);

    if (!verificationData) {
      throw new BadRequestException("Verification expired or not found");
    }

    const data = JSON.parse(verificationData);

    // Check current profile icon
    const summoner = await this.request<{ profileIconId: number }>(
      `${this.baseUrl}/lol/summoner/v4/summoners/by-puuid/${data.puuid}`,
    );

    if (summoner.profileIconId !== data.requiredIconId) {
      return {
        verified: false,
        expected: data.requiredIconId,
        current: summoner.profileIconId,
      };
    }

    return {
      verified: true,
      expected: data.requiredIconId,
      current: summoner.profileIconId,
    };
  }

  // ========================================
  // Account Registration
  // ========================================

  async registerRiotAccount(userId: string, dto: RegisterRiotAccountDto) {
    const manualPeak = this.normalizeManualPeakTier(dto.peakTier, dto.peakRank);
    const roleTiers = this.normalizeRoleTiers(dto.roleTiers);

    // 아이콘 변경 인증 단계를 제거하고 닉네임/태그로 직접 puuid 조회 후 등록.
    // 라이엇은 외부 OAuth 가 없어 100% 본인 확인이 불가하지만, puuid 유니크 제약으로
    // 이중 등록(다른 유저가 이미 연동한 계정)은 막힘.
    const summoner = await this.getSummonerByRiotId(dto.gameName, dto.tagLine);

    // getSummonerByRiotId 는 UNRANKED 일 때 tier/rank 를 undefined 로 반환하므로 보정.
    const ranked = {
      tier: summoner.tier ?? "UNRANKED",
      rank: summoner.rank ?? "",
      lp: summoner.leaguePoints ?? 0,
    };

    // entries 시즌 누적 승/패 (솔로) + 자유랭크 전체
    const season = {
      soloWins: summoner.wins ?? 0,
      soloLosses: summoner.losses ?? 0,
      flexTier: summoner.flex?.tier ?? "UNRANKED",
      flexRank: summoner.flex?.rank ?? "",
      flexLp: summoner.flex?.lp ?? 0,
      flexWins: summoner.flex?.wins ?? 0,
      flexLosses: summoner.flex?.losses ?? 0,
    };

    // Validate champion preferences (at least 3 per role)
    for (const role of [dto.mainRole, dto.subRole]) {
      const champions = dto.championsByRole[role] || [];
      if (champions.length < 3) {
        throw new BadRequestException(
          `At least 3 champions required for ${role}`,
        );
      }
    }

    // Check if account already exists
    const existing = await this.prisma.riotAccount.findUnique({
      where: { puuid: summoner.puuid },
    });

    if (existing && existing.userId !== userId) {
      throw new BadRequestException(
        "이미 다른 유저가 등록한 라이엇 계정입니다.",
      );
    }

    // Set other accounts as non-primary
    await this.prisma.riotAccount.updateMany({
      where: { userId, isPrimary: true },
      data: { isPrimary: false },
    });

    const APEX_TIERS_SET = new Set(["MASTER", "GRANDMASTER", "CHALLENGER"]);

    let finalPeak: { peakTier: string | null; peakRank: string | null } =
      existing?.peakTier && existing.peakTier.toUpperCase() !== "UNRANKED"
        ? toStoredPeakTier(existing.peakTier, existing.peakRank)
        : { peakTier: null, peakRank: null };
    // manualPeak가 LP를 보유한 기록인지 추적
    let finalPeakLp: number | null = existing?.peakLp ?? null;

    if (
      manualPeak &&
      isHigherTier(
        manualPeak.peakTier,
        manualPeak.peakRank,
        finalPeak.peakTier,
        finalPeak.peakRank,
      )
    ) {
      finalPeak = manualPeak;
      // 수동 입력 peakLp: 마스터 이상 티어일 때만 적용
      finalPeakLp = APEX_TIERS_SET.has(manualPeak.peakTier)
        ? (dto.peakLp ?? null)
        : null;
    }

    if (
      ranked.tier !== "UNRANKED" &&
      isHigherTier(
        ranked.tier,
        ranked.rank,
        finalPeak.peakTier,
        finalPeak.peakRank,
      )
    ) {
      finalPeak = toStoredPeakTier(ranked.tier, ranked.rank);
      // 현재 랭크가 최고 기록으로 올라가면 LP 초기화 (수동 입력값 아님)
      finalPeakLp = null;
    }

    // Create or update Riot account
    const riotAccount = await this.prisma.riotAccount.upsert({
      where: { puuid: summoner.puuid },
      update: {
        gameName: summoner.gameName,
        tagLine: summoner.tagLine,
        summonerId: summoner.summonerId,
        tier: ranked.tier,
        rank: ranked.rank,
        lp: ranked.lp,
        ...season,
        peakTier: finalPeak.peakTier,
        peakRank: finalPeak.peakRank,
        peakLp: finalPeakLp,
        mainRole: dto.mainRole,
        subRole: dto.subRole,
        isPrimary: true,
        verifiedAt: new Date(),
        lastSyncedAt: new Date(),
      },
      create: {
        userId,
        puuid: summoner.puuid,
        gameName: summoner.gameName,
        tagLine: summoner.tagLine,
        summonerId: summoner.summonerId,
        tier: ranked.tier,
        rank: ranked.rank,
        lp: ranked.lp,
        ...season,
        peakTier: finalPeak.peakTier,
        peakRank: finalPeak.peakRank,
        peakLp: finalPeakLp,
        mainRole: dto.mainRole,
        subRole: dto.subRole,
        isPrimary: true,
        verifiedAt: new Date(),
        lastSyncedAt: new Date(),
      },
    });

    // Delete existing champion preferences
    await this.prisma.championPreference.deleteMany({
      where: { riotAccountId: riotAccount.id },
    });

    // Create champion preferences
    const championPreferences = [];
    for (const [role, championIds] of Object.entries(dto.championsByRole)) {
      if (!championIds || championIds.length === 0) continue;

      for (let i = 0; i < championIds.length; i++) {
        championPreferences.push({
          riotAccountId: riotAccount.id,
          role: role as Role,
          championId: championIds[i],
          order: i + 1,
        });
      }
    }

    if (championPreferences.length > 0) {
      await this.prisma.championPreference.createMany({
        data: championPreferences,
      });
    }

    if (roleTiers) {
      await this.replaceRoleTiers(riotAccount.id, roleTiers);
    }

    // 티어·라인 티어가 정해졌으니 밸런스 점수를 만들어 둔다.
    await this.balanceScores.refreshAccount(riotAccount.id);

    // 숙련도 최초 수집 (실패해도 등록 자체는 성공 처리)
    await this.syncChampionMastery(riotAccount.id, summoner.puuid);

    await this.upsertKnownPuuid(summoner.puuid, {
      gameName: summoner.gameName,
      tagLine: summoner.tagLine,
      priority: 10,
      isNexusUser: true,
    });
    await this.enqueueStatsRecompute(userId, "account-linked");
    await this.discordBotService.syncUserTierAndLineRoles(userId).catch(() => {
      this.logger.warn(
        `Discord tier/line role sync failed (register): ${userId}`,
      );
    });

    // 옛 아이콘 인증 흔적이 남아 있다면 청소(이전 버전에서 step2 진행 중이던 유저 대비).
    await this.redis.del(`verify:${userId}`).catch(() => undefined);

    return this.prisma.riotAccount.findUnique({
      where: { id: riotAccount.id },
      include: {
        roleTiers: { orderBy: { role: "asc" } },
        championPreferences: {
          orderBy: [{ role: "asc" }, { order: "asc" }],
        },
      },
    });
  }

  // ========================================
  // Account Sync
  // ========================================

  async syncRankedInfo(userId: string, riotAccountId: string) {
    const account = await this.prisma.riotAccount.findUnique({
      where: { id: riotAccountId },
    });

    if (!account) {
      throw new NotFoundException("Riot account not found");
    }
    if (account.userId !== userId) {
      throw new ForbiddenException("Cannot sync another user's account");
    }

    // Use PUUID for ranked info to avoid issues with undefined summonerId
    const ranked = await this.getRankedInfoByPuuid(account.puuid);

    // 현재 티어가 최고 티어보다 높으면 peakTier 갱신
    const peakUpdate = getPeakTierUpdate(
      ranked.tier,
      ranked.rank,
      account.peakTier,
      account.peakRank,
    );

    const updated = await this.prisma.riotAccount.update({
      where: { id: riotAccountId },
      data: {
        tier: ranked.tier,
        rank: ranked.rank,
        lp: ranked.lp,
        soloWins: ranked.wins,
        soloLosses: ranked.losses,
        flexTier: ranked.flex.tier,
        flexRank: ranked.flex.rank,
        flexLp: ranked.flex.lp,
        flexWins: ranked.flex.wins,
        flexLosses: ranked.flex.losses,
        ...peakUpdate,
        lastSyncedAt: new Date(),
      },
    });

    // 티어·솔랭 전적이 바뀌면 밸런스 점수도 다시 계산한다.
    await this.balanceScores.refreshAccount(riotAccountId);

    // 숙련도 최신화 (실패해도 동기화 자체는 성공 처리)
    await this.syncChampionMastery(riotAccountId, account.puuid);

    await this.upsertKnownPuuid(account.puuid, {
      gameName: account.gameName,
      tagLine: account.tagLine,
      priority: 10,
      isNexusUser: true,
    });
    await this.enqueueStatsRecompute(userId, "rank-sync");
    await this.discordBotService.syncUserTierAndLineRoles(userId).catch(() => {
      this.logger.warn(
        `Discord tier/line role sync failed (rank-sync): ${userId}`,
      );
    });

    return updated;
  }

  async updateChampionPreferences(
    userId: string,
    riotAccountId: string,
    role: Role,
    championIds: string[],
  ) {
    if (championIds.length < 3) {
      throw new BadRequestException("At least 3 champions required");
    }

    const account = await this.prisma.riotAccount.findUnique({
      where: { id: riotAccountId },
    });
    if (!account) {
      throw new NotFoundException("Riot account not found");
    }
    if (account.userId !== userId) {
      throw new ForbiddenException(
        "Cannot modify another user's champion preferences",
      );
    }

    // Delete existing preferences for this role
    await this.prisma.championPreference.deleteMany({
      where: { riotAccountId, role },
    });

    // Create new preferences
    const preferences = championIds.map((championId, index) => ({
      riotAccountId,
      role,
      championId,
      order: index + 1,
    }));

    await this.prisma.championPreference.createMany({
      data: preferences,
    });

    return this.prisma.championPreference.findMany({
      where: { riotAccountId, role },
      orderBy: { order: "asc" },
    });
  }

  // ========================================
  // User Riot Accounts
  // ========================================

  async getUserRiotAccounts(userId: string) {
    const accounts = await this.prisma.riotAccount.findMany({
      where: { userId },
      include: {
        roleTiers: { orderBy: { role: "asc" } },
        championPreferences: {
          orderBy: [{ role: "asc" }, { order: "asc" }],
        },
      },
      orderBy: [{ isPrimary: "desc" }, { verifiedAt: "desc" }],
    });

    // 자가 치유: 계정은 있는데 primary가 하나도 없는 경우 가장 최근 계정을 primary로 승격
    if (accounts.length > 0 && !accounts.some((a) => a.isPrimary)) {
      const target = accounts[0];
      await this.prisma.riotAccount.update({
        where: { id: target.id },
        data: { isPrimary: true },
      });
      target.isPrimary = true;
    }

    return accounts;
  }

  async setPrimaryAccount(userId: string, riotAccountId: string) {
    const account = await this.prisma.riotAccount.findFirst({
      where: { id: riotAccountId, userId },
    });

    if (!account) {
      throw new NotFoundException("Riot account not found");
    }

    await this.prisma.riotAccount.updateMany({
      where: { userId, isPrimary: true },
      data: { isPrimary: false },
    });

    const updated = await this.prisma.riotAccount.update({
      where: { id: riotAccountId },
      data: { isPrimary: true },
    });

    // 밸런스 점수는 대표 계정 기준으로 읽는다. 새로 대표가 된 계정에 캐시가
    // 없으면(기능 도입 전 등록된 계정 등) 점수가 화면에서 사라지므로 채워 둔다.
    await this.balanceScores.refreshAccount(riotAccountId);

    await this.discordBotService.syncUserTierAndLineRoles(userId).catch(() => {
      this.logger.warn(
        `Discord tier/line role sync failed (primary): ${userId}`,
      );
    });
    return updated;
  }

  async deleteRiotAccount(
    userId: string,
    riotAccountId: string,
  ): Promise<void> {
    const account = await this.prisma.riotAccount.findUnique({
      where: { id: riotAccountId },
    });

    if (!account) {
      throw new NotFoundException("Riot account not found");
    }
    if (account.userId !== userId) {
      throw new ForbiddenException("Cannot delete another user's account");
    }

    // 삭제하려는 계정이 대표 계정이면 다른 계정을 대표로 지정
    if (account.isPrimary) {
      const other = await this.prisma.riotAccount.findFirst({
        where: { userId, id: { not: riotAccountId } },
        orderBy: { verifiedAt: "desc" },
      });
      if (other) {
        await this.prisma.riotAccount.update({
          where: { id: other.id },
          data: { isPrimary: true },
        });
      }
    }

    await this.prisma.riotAccount.delete({ where: { id: riotAccountId } });
    await this.discordBotService.syncUserTierAndLineRoles(userId).catch(() => {
      this.logger.warn(
        `Discord tier/line role sync failed (delete): ${userId}`,
      );
    });
  }

  async updateRiotAccountInfo(
    userId: string,
    riotAccountId: string,
    dto: {
      mainRole: Role;
      subRole: Role;
      peakTier?: string;
      peakRank?: string;
      peakLp?: number;
      championsByRole?: { [key in Role]?: string[] };
      roleTiers?: Record<string, { tier?: string; rank?: string; lp?: number }>;
    },
  ) {
    const account = await this.prisma.riotAccount.findUnique({
      where: { id: riotAccountId },
    });

    if (!account) {
      throw new NotFoundException("Riot account not found");
    }
    if (account.userId !== userId) {
      throw new ForbiddenException("Cannot modify another user's account");
    }

    if (dto.mainRole === dto.subRole) {
      throw new BadRequestException("주 역할과 부 역할은 동일할 수 없습니다");
    }

    const roleTiers = this.normalizeRoleTiers(dto.roleTiers);

    const APEX_TIERS_UPDATE = new Set(["MASTER", "GRANDMASTER", "CHALLENGER"]);
    let peakUpdate: Record<string, unknown> = {};
    if (dto.peakTier !== undefined) {
      const manualPeak = this.normalizeManualPeakTier(
        dto.peakTier,
        dto.peakRank,
      );
      if (manualPeak) {
        peakUpdate = getPeakTierUpdate(
          manualPeak.peakTier,
          manualPeak.peakRank,
          account.peakTier,
          account.peakRank,
        );
        // 마스터 이상 수동 입력 시 peakLp 저장, 그 외 초기화
        if (APEX_TIERS_UPDATE.has(manualPeak.peakTier)) {
          peakUpdate = { ...peakUpdate, peakLp: dto.peakLp ?? null };
        } else {
          peakUpdate = { ...peakUpdate, peakLp: null };
        }
      }
    } else if (dto.peakRank !== undefined) {
      this.normalizeManualPeakTier(dto.peakTier, dto.peakRank);
    }

    await this.prisma.riotAccount.update({
      where: { id: riotAccountId },
      data: {
        mainRole: dto.mainRole,
        subRole: dto.subRole,
        ...peakUpdate,
      },
    });

    if (dto.championsByRole) {
      for (const [role, championIds] of Object.entries(dto.championsByRole)) {
        if (championIds && championIds.length >= 3) {
          await this.updateChampionPreferences(
            userId,
            riotAccountId,
            role as Role,
            championIds,
          );
        }
      }
    }
    if (roleTiers) {
      await this.replaceRoleTiers(riotAccountId, roleTiers);
    }

    // 최고 티어와 라인 티어가 모두 점수에 반영된다. 라인 티어를 저장하기 전에
    // 계산하면 이전 값으로 캐시가 굳으므로 반드시 이 순서를 지킨다.
    await this.balanceScores.refreshAccount(riotAccountId);

    await this.discordBotService.syncUserTierAndLineRoles(userId).catch(() => {
      this.logger.warn(
        `Discord tier/line role sync failed (update): ${userId}`,
      );
    });

    return this.prisma.riotAccount.findUnique({
      where: { id: riotAccountId },
      include: {
        roleTiers: { orderBy: { role: "asc" } },
        championPreferences: { orderBy: [{ role: "asc" }, { order: "asc" }] },
      },
    });
  }
}
