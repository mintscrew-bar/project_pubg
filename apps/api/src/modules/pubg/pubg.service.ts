import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, PubgPlatform, PubgTierSource } from "@nexus/database";
import type { PubgSeasonStats } from "@nexus/types";
import { PrismaService } from "../prisma/prisma.service";
import { RedisService } from "../redis/redis.service";
import { RegisterPubgAccountDto, UpdatePubgScoreDto } from "./dto";
import { PubgApiService, type PubgPlayerLookup } from "./pubg-api.service";
import { calculateNexusScore, calculateNexusTier } from "./pubg-score.util";
import {
  PUBG_CLAIM_REVIEW_GAP,
  normalizePubgEvalAdjustments,
  pubgTierGap,
  stabilizePubgTier,
  buildPubgAbilities,
  isPubgTierBand,
  pubgTierBand,
  PUBG_NEWBIE_TIER,
  type PubgEvalAdjustments,
} from "@nexus/types";
import { PubgHistoryService } from "./pubg-history.service";
import { PubgEvalService } from "./pubg-eval.service";
import { summarizeReviews } from "../streamer/streamer-review.service";

/** 매치가 없어 샤드를 못 정한 계정을 다시 탐색하기까지 두는 간격. */
const SHARD_RECHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * 공식 랭크 갱신(rank-sync)을 같은 계정에 다시 허용하기까지의 간격.
 *
 * 누를 때마다 PUBG API 를 1~3콜 쓴다(시즌 통계 1 + 랭크 1, 캐시가 비면 시즌 목록 1).
 * 앱 전체 예산이 분당 9콜이라 한 사람이 버튼을 두드리면 진행 중인 킬내기 방의
 * 전적 수집이 밀린다. 공식 랭크는 몇 판을 해야 바뀌는 값이라 10분이면 충분하다.
 */
export const RANK_SYNC_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * 갱신이 실패한 뒤 다시 시도할 수 있기까지의 간격(초).
 *
 * 실패했더라도 그 전에 시즌 통계 1콜은 이미 나갔을 수 있다. 바로 다시 누르게 두면
 * 「실패 → 재시도」 반복으로 예산이 샌다. 다만 10분을 다 채우게 하면 일시 장애에
 * 사용자가 너무 오래 묶이므로 짧게 둔다.
 */
export const RANK_SYNC_FAILURE_RETRY_SEC = 60;

/** 쿨다운 키에 적는 「직전 시도가 실패했다」 표시 */
const RANK_SYNC_FAILED = "failed";

/** 계정별 rank-sync 쿨다운 키 */
const rankSyncKey = (accountId: string) =>
  `pubg:rank-sync:cooldown:${accountId}`;

/** 계정별 시즌 통계 뒤 갱신 시도 표시 키 */
const seasonStatsAttemptKey = (accountId: string) =>
  `pubg:season-stats:attempt:${accountId}`;

/**
 * 플랫폼(샤드)을 몰라 공식 랭크를 물을 수 없는 경우.
 *
 * PUBG 를 부르지 않고 끝난 실패라 쿨다운을 남기지 않는다 — 그 구분을 위해
 * 일반 `BadRequestException` 과 타입을 갈라 둔다. 밖으로는 400 으로 나간다.
 */
class PlatformUnknownError extends Error {}

@Injectable()
export class PubgService {
  private readonly logger = new Logger(PubgService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pubgApi: PubgApiService,
    private readonly history: PubgHistoryService,
    // RedisModule 이 전역(@Global)이라 모듈 imports 를 따로 고치지 않아도 주입된다.
    private readonly redis: RedisService,
    private readonly evalService: PubgEvalService,
  ) {}

  async getAccounts(userId: string) {
    return this.prisma.pubgAccount.findMany({
      where: { userId },
      orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
    });
  }

  /**
   * 등록 전 닉네임 확인.
   *
   * 등록 버튼을 누르기 전에 "이 계정이 맞는지"와 "어느 플랫폼에서 하는지"를
   * 보여준다. 소유권은 검증되지 않는다는 사실도 여기서 함께 알린다.
   */
  async lookupPlayer(playerName: string) {
    const found = await this.lookupIgnoringCase(playerName);
    if (!found) {
      return {
        found: false as const,
        message:
          "해당 닉네임의 PUBG 계정을 찾지 못했습니다. 대소문자까지 정확히 입력해주세요.",
      };
    }

    // 이미 누가 등록했는지도 같이 알려준다. 등록 버튼을 누른 뒤에 막히는 것보다 낫다.
    const taken = await this.prisma.pubgAccount.findUnique({
      where: { playerId: found.playerId },
      select: { userId: true },
    });

    return {
      found: true as const,
      playerId: found.playerId,
      playerName: found.playerName,
      matchShard: found.matchShard,
      recentMatchCount: found.recentMatchIds.length,
      alreadyRegistered: !!taken,
      // PUBG API 는 계정 소유권을 인증하지 않는다. 화면에서 이 사실을 명시한다.
      ownershipVerified: false as const,
    };
  }

  /**
   * 대소문자를 틀리게 적어도 찾아 준다 — 단, 우리가 한 번이라도 본 닉네임에 한해서다.
   *
   * PUBG API 의 닉네임 조회는 대소문자를 가리고, 무시하고 찾는 방법을 주지 않는다.
   * 가능한 표기를 전부 찔러 보는 것은 전역 예산(10 req/분)으로 불가능하다.
   * 그래서 입력 그대로 먼저 찾고, 없으면 사이트에 남아 있는 표기(등록된 계정,
   * 내전 결과에 찍힌 닉네임)를 대소문자 무시로 찾아 그 표기로 한 번 더 조회한다.
   * 처음 보는 닉네임은 여전히 정확히 적어야 한다.
   */
  private async lookupIgnoringCase(playerName: string) {
    const typed = playerName.trim();
    const exact = await this.pubgApi.lookupPlayer(playerName);
    if (exact || !typed) return exact;

    const where = { equals: typed, mode: "insensitive" as const };
    const known =
      (
        await this.prisma.pubgAccount.findFirst({
          where: { playerName: where },
          select: { playerName: true },
        })
      )?.playerName ??
      (
        await this.prisma.scrimPlayerResult.findFirst({
          where: { playerName: where },
          select: { playerName: true },
        })
      )?.playerName;

    // 같은 표기면 방금 못 찾은 그 이름이다. 다시 부르지 않는다.
    if (!known || known === typed) return null;
    return this.pubgApi.lookupPlayer(known);
  }

  /**
   * 계정 등록.
   *
   * 조회에 성공한 계정만 등록한다 — 손으로 적은 식별자를 그대로 받으면
   * 오타든 사칭이든 걸러낼 방법이 전혀 없어진다.
   */
  async registerAccount(userId: string, dto: RegisterPubgAccountDto) {
    const found = await this.lookupIgnoringCase(dto.playerName);
    if (!found) {
      throw new NotFoundException(
        "해당 닉네임의 PUBG 계정을 찾지 못했습니다. 대소문자까지 정확히 입력해주세요.",
      );
    }

    // 같은 계정을 두 사람이 가져갈 수 없다(Task 17).
    // 소유권을 인증할 방법이 없으므로 "먼저 등록한 사람"이 유일한 기준이다.
    const existing = await this.prisma.pubgAccount.findUnique({
      where: { playerId: found.playerId },
      select: { userId: true },
    });
    if (existing) {
      throw new ConflictException(
        existing.userId === userId
          ? "이미 등록한 PUBG 계정입니다."
          : "이미 다른 사용자에게 등록된 PUBG 계정입니다. 본인 계정이라면 문의해주세요.",
      );
    }

    const isFirst =
      (await this.prisma.pubgAccount.count({ where: { userId } })) === 0;

    const created = await this.prisma.pubgAccount.create({
      data: {
        userId,
        playerId: found.playerId,
        playerName: found.playerName,
        lastMatchShard: found.matchShard,
        lastMatchShardCheckedAt: new Date(),
        isPrimary: isFirst,
        // PUBG API 에 소유권 인증이 없다. 상태를 올릴 경로 자체가 없다.
        verificationStatus: "UNVERIFIED",
      },
    });

    // 등급은 자동 산정이 기본이다. 등록하자마자 공식 랭크를 가져와 한 번 매겨 둔다.
    // 랭크가 없거나 PUBG API 예산이 떨어져도 등록 자체는 성공해야 하므로 실패는 삼킨다
    // (그때는 "등급 산정 전"으로 남고, 계정 화면의 「자동 산정」으로 다시 매길 수 있다).
    try {
      await this.refreshRankSnapshot(userId, created.id);
      const scored = await this.recomputeBalanceScore(created.id);
      if (scored) return scored;
    } catch (error) {
      this.logger.warn(
        `등록 직후 자동 산정 실패(${created.playerName}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return created;
  }

  async deleteAccount(userId: string, accountId: string) {
    const account = await this.findOwned(userId, accountId);
    await this.prisma.$transaction(async (tx) => {
      await tx.pubgAccount.delete({ where: { id: accountId } });
      if (!account.isPrimary) return;
      // 대표 계정을 지웠으면 남은 것 중 가장 오래된 것을 승격한다.
      // 대표가 없으면 로비·프로필이 계정을 못 고른다.
      const next = await tx.pubgAccount.findFirst({
        where: { userId },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      if (next) {
        await tx.pubgAccount.update({
          where: { id: next.id },
          data: { isPrimary: true },
        });
      }
    });
  }

  /** 대표 계정 지정. 로비·프로필이 보여주는 계정이 바뀐다. */
  async setPrimary(userId: string, accountId: string) {
    await this.findOwned(userId, accountId);
    await this.prisma.$transaction([
      this.prisma.pubgAccount.updateMany({
        where: { userId },
        data: { isPrimary: false },
      }),
      this.prisma.pubgAccount.update({
        where: { id: accountId },
        data: { isPrimary: true },
      }),
    ]);
    return this.getAccounts(userId);
  }

  async updateScore(
    userId: string,
    accountId: string,
    dto: UpdatePubgScoreDto,
  ) {
    const account = await this.findOwned(userId, accountId);

    const claimedScore = calculateNexusScore(dto);
    if (claimedScore === null) {
      throw new BadRequestException("편성 점수 항목을 모두 입력해주세요.");
    }
    const claimedTier = calculateNexusTier(claimedScore);

    /**
     * 본인 신고는 자동 산정과 견준다(사용자 결정 2026-12-21).
     *
     * 자동 산정 등급과 2단계 이상 벌어지면 운영자가 확인하기 전까지 반영하지 않는다 —
     * 본인 신고만으로 등급이 정해지면 경매·자동 밸런스가 한 사람의 자기 평가에 휘둘린다.
     * 견줄 자동 값이 없으면(공식 랭크도 내전 기록도 없음) 신고를 그대로 받는다.
     */
    const auto = await this.computeAutoScore(account.userId, account.pubgTier);
    const gap = pubgTierGap(claimedTier, calculateNexusTier(auto.result.score));
    const needsReview = gap !== null && gap >= PUBG_CLAIM_REVIEW_GAP;

    if (needsReview) {
      // 등급은 그대로 두고 신고만 적어 둔다. 다섯 항목 값은 운영자가 볼 근거라 함께 저장한다.
      return this.prisma.pubgAccount.update({
        where: { id: accountId },
        data: {
          ...dto,
          claimedScore,
          claimStatus: "PENDING",
          claimedAt: new Date(),
        },
      });
    }

    const [updated] = await this.prisma.$transaction([
      this.prisma.pubgAccount.update({
        where: { id: accountId },
        data: {
          ...dto,
          nexusScore: claimedScore,
          nexusTier: claimedTier,
          nexusTierBand: null,
          // 본인이 넣은 값이다. 운영자 보정·자동 산정과 구분해야 나중에 덮어쓸지
          // 판단할 수 있다.
          nexusTierSource: PubgTierSource.SELF,
          claimedScore,
          claimStatus: "APPROVED",
          claimedAt: new Date(),
          scoreUpdatedAt: new Date(),
        },
      }),
      ...(account.nexusTier !== claimedTier
        ? [
            this.prisma.pubgTierHistory.create({
              data: {
                accountId,
                previousTier: account.nexusTier,
                newTier: claimedTier,
                previousScore: account.nexusScore,
                newScore: claimedScore,
                source: PubgTierSource.SELF,
              },
            }),
          ]
        : []),
    ]);
    return updated;
  }

  /**
   * 본인 신고 확인(운영자).
   *
   * 승인하면 신고 점수가 등급이 되고, 반려하면 지금 등급을 그대로 둔다.
   * 어느 쪽이든 누가 왜 그렇게 했는지 이력에 남긴다.
   */
  async resolveClaimByAdmin(
    adminId: string,
    accountId: string,
    approve: boolean,
    note?: string,
  ) {
    const account = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: {
        id: true,
        nexusTier: true,
        nexusScore: true,
        claimedScore: true,
        claimStatus: true,
      },
    });
    if (!account) throw new NotFoundException("PUBG 계정을 찾을 수 없습니다.");
    if (account.claimStatus !== "PENDING" || account.claimedScore === null) {
      throw new BadRequestException("확인을 기다리는 신고가 없습니다.");
    }

    const claimedTier = calculateNexusTier(account.claimedScore);
    const [updated] = await this.prisma.$transaction([
      this.prisma.pubgAccount.update({
        where: { id: accountId },
        data: approve
          ? {
              nexusScore: account.claimedScore,
              nexusTier: claimedTier,
              nexusTierBand: null,
              // 운영자가 확인한 값이라 자동 산정이 다시 덮지 않는다.
              nexusTierSource: PubgTierSource.ADMIN,
              nexusTierNote: note ?? "본인 신고 승인",
              claimStatus: "APPROVED",
              scoreUpdatedAt: new Date(),
            }
          : { claimStatus: "REJECTED" },
      }),
      this.prisma.pubgTierHistory.create({
        data: {
          accountId,
          previousTier: account.nexusTier,
          newTier: approve ? claimedTier : account.nexusTier,
          previousScore: account.nexusScore,
          newScore: approve ? account.claimedScore : account.nexusScore,
          source: PubgTierSource.ADMIN,
          note:
            note ??
            (approve
              ? "본인 신고 승인"
              : `본인 신고 반려 (신고 ${account.claimedScore}점)`),
          changedById: adminId,
        },
      }),
    ]);
    return updated;
  }

  /** 운영자 확인을 기다리는 본인 신고 목록 — 오래 기다린 순 */
  async listPendingClaims() {
    return this.prisma.pubgAccount.findMany({
      where: { claimStatus: "PENDING" },
      orderBy: { claimedAt: "asc" },
      select: {
        id: true,
        playerName: true,
        pubgTier: true,
        nexusTier: true,
        nexusScore: true,
        claimedScore: true,
        claimedAt: true,
        combatScore: true,
        iglScore: true,
        teamplayScore: true,
        consistencyScore: true,
        experienceScore: true,
        user: { select: { id: true, username: true, avatar: true } },
      },
    });
  }

  /**
   * 자동 산정 값만 계산한다(저장하지 않는다).
   * 재계산과 본인 신고 비교가 같은 근거·같은 산식을 쓰도록 한 곳에 둔다.
   */
  private async computeAutoScore(
    userId: string,
    officialTier: string | null,
    adjustments?: unknown,
  ) {
    // 세부 평가(교전·팀 기여·생존·결과 + 감점)로 낸다. 세 모드의 개인 기록을 모두 본다.
    const result = await this.evalService.evaluate(
      userId,
      officialTier,
      adjustments as PubgEvalAdjustments | null,
    );
    return { result, roundsPlayed: result.games };
  }

  /**
   * 공식 PUBG 랭크 스냅샷 갱신.
   *
   * 공식 랭크는 NEXUS 편성 등급과 **다른 값이다.** 편성 등급을 대체하지 않고,
   * 화면에서도 라벨을 갈라 적는다. 랭크가 없는 계정(배치 미완)은 null 로 둔다 —
   * "브론즈"로 떨어뜨리면 없는 정보를 지어내는 셈이다.
   *
   * ## 계정별 쿨다운 (10분)
   *
   * 같은 계정은 `RANK_SYNC_COOLDOWN_MS` 에 한 번만 실제로 PUBG 를 부른다.
   * 쿨다운 중에는 **오류를 내지 않고 저장된 값을 그대로 돌려준다** — 화면은
   * 성공 응답 뒤 목록을 다시 읽을 뿐이라 사용자가 보는 결과는 「바뀐 게 없다」로
   * 같고, 정상적인 재클릭에 빨간 오류 문구가 뜨는 편이 더 놀랍다.
   *
   * 기준은 둘이다.
   * 1. DB `lastSyncedAt` — 성공한 갱신. Redis 가 비워져도 남는다.
   * 2. Redis 쿨다운 키(SET NX) — 진행 중이거나 실패한 시도. 동시에 두 번 눌러도
   *    한 번만 통과하고, 실패가 이어질 때도 예산이 새지 않는다.
   *
   * 직전 시도가 **실패**했을 때만은 429 로 알린다. 그때 조용히 성공처럼 돌려주면
   * 방금 본 오류가 해결된 것으로 읽힌다.
   */
  async refreshRankSnapshot(userId: string, accountId: string) {
    const account = await this.findOwned(userId, accountId);

    // (1) 최근에 성공한 갱신이 있으면 PUBG 를 부르지 않는다.
    const sinceSync = Date.now() - (account.lastSyncedAt?.getTime() ?? 0);
    if (sinceSync >= 0 && sinceSync < RANK_SYNC_COOLDOWN_MS) return account;

    // (2) 시도 자체를 원자적으로 한 번만 통과시킨다(SET NX PX).
    const key = rankSyncKey(accountId);
    const token = await this.redis.acquireLock(key, RANK_SYNC_COOLDOWN_MS);
    if (!token) {
      if ((await this.redis.get(key)) === RANK_SYNC_FAILED) {
        const remainSec = Math.max(
          1,
          Math.ceil((await this.redis.pttl(key)) / 1000),
        );
        throw new HttpException(
          `조금 전 공식 랭크 갱신에 실패했어요. ${remainSec}초 뒤에 다시 눌러 주세요.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      // 다른 요청이 갱신 중이거나 방금 끝났다 — 저장된 값을 그대로 돌려준다.
      return account;
    }

    try {
      return await this.syncRankSnapshot(account);
    } catch (error) {
      if (error instanceof PlatformUnknownError) {
        // PUBG 를 부르지 않고 끝난 실패다(플랫폼 미확인). 쿨다운을 걸면 안내 문구 대신
        // 「조금 전 실패」가 떠서 무엇을 해야 하는지 가려진다. 표시를 지운다.
        await this.redis.del(key).catch(() => undefined);
        throw new BadRequestException(error.message);
      }
      // 그 밖의 실패(예산 초과·PUBG 장애)는 짧은 재시도 간격만 남긴다.
      await this.redis
        .set(key, RANK_SYNC_FAILED, RANK_SYNC_FAILURE_RETRY_SEC)
        .catch(() => undefined);
      throw error;
    }
  }

  /** 쿨다운을 통과한 뒤의 실제 갱신. PUBG API 를 부른다. */
  private async syncRankSnapshot(account: {
    id: string;
    playerId: string;
    playerName: string;
    lastMatchShard: PubgPlatform | null;
  }) {
    const accountId = account.id;

    // 같은 버튼으로 시즌 통계(평균 딜량·KDA·생존 시간)도 함께 새로 받는다.
    // 랭크와 별개 정보라 실패해도 랭크 갱신은 계속한다.
    await this.refreshSeasonStats(accountId).catch((error: unknown) =>
      this.logger.warn(
        `시즌 통계 갱신 실패(${account.playerName}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      ),
    );

    // 매치가 나온 샤드를 모르면 어느 쪽 랭크를 물어야 할지 알 수 없다.
    const shard =
      account.lastMatchShard ?? (await this.refreshShardIfUnknown(accountId));
    if (!shard) {
      throw new PlatformUnknownError(
        "플레이 플랫폼이 확인되지 않아 공식 랭크를 가져올 수 없습니다. 커스텀이 아닌 경기를 한 판 치른 뒤 다시 시도해주세요.",
      );
    }

    const snapshot = await this.pubgApi.getRankedStats(shard, account.playerId);

    return this.prisma.pubgAccount.update({
      where: { id: accountId },
      data: {
        // 티어 + 서브티어를 한 문자열로 둔다(예: "Diamond 3"). 모드까지 붙이면
        // 화면마다 다시 쪼개야 해서 표시용 한 줄로 저장한다.
        pubgTier: snapshot
          ? [snapshot.tier, snapshot.subTier].filter(Boolean).join(" ") || null
          : null,
        lastSyncedAt: new Date(),
      },
    });
  }

  /**
   * 공식 시즌 통계 합계를 받아 계정에 저장한다.
   *
   * 플랫폼을 모르거나 응답을 못 받았으면 저장된 값을 그대로 둔다(false).
   */
  async refreshSeasonStats(
    accountId: string,
    options: { background?: boolean } = {},
  ): Promise<boolean> {
    const account = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: { playerId: true, lastMatchShard: true },
    });
    if (!account?.lastMatchShard) return false;
    const stats = await this.pubgApi.getSeasonStats(
      account.lastMatchShard,
      account.playerId,
      options,
    );
    if (!stats) return false;
    await this.prisma.pubgAccount.update({
      where: { id: accountId },
      data: {
        seasonStats: stats as unknown as Prisma.InputJsonValue,
        seasonStatsSyncedAt: new Date(),
      },
    });
    return true;
  }

  /** 시즌 통계를 다시 받을 때까지의 간격 */
  private static readonly SEASON_STATS_STALE_MS = 12 * 60 * 60 * 1000;
  /**
   * 한 계정을 다시 시도하기까지의 간격 — 실패가 이어져도 예산을 계속 쓰지 않게 한다.
   *
   * 시도 표시는 Redis 에 둔다(SET NX PX). 예전에는 프로세스 메모리 Map 이라
   * 재시작하면 전부 잊었고, 인스턴스가 여럿이면 인스턴스마다 따로 한 번씩 나갔다.
   */
  private static readonly SEASON_STATS_RETRY_MS = 10 * 60 * 1000;

  /**
   * 대표 계정의 시즌 통계 스냅샷. 호버 프로필·프로필·전적이 읽는다.
   *
   * 저장된 값을 바로 돌려주고, 오래됐거나 없으면 **뒤에서** 새로 받는다 —
   * 로비에서 여러 사람을 훑어볼 때 화면이 PUBG API 예산(분당 10회)을 기다리면 안 된다.
   * 그래서 처음 여는 계정은 비어 보이다가 다음에 열 때 채워진다.
   */
  async getSeasonStatsSnapshot(userId: string) {
    const account = await this.prisma.pubgAccount.findFirst({
      where: { userId, isPrimary: true },
      select: {
        id: true,
        playerName: true,
        pubgTier: true,
        lastMatchShard: true,
        seasonStats: true,
        seasonStatsSyncedAt: true,
      },
    });
    if (!account) return null;

    const now = Date.now();
    const syncedAt = account.seasonStatsSyncedAt?.getTime() ?? 0;
    if (
      account.lastMatchShard &&
      now - syncedAt > PubgService.SEASON_STATS_STALE_MS
    ) {
      // 응답을 붙잡지 않는다 — 시도 표시 확인(Redis)까지 뒤로 넘긴다.
      void this.refreshSeasonStatsInBackground(account.id, account.playerName);
    }

    return {
      playerName: account.playerName,
      /** 공식 랭크 한 줄 (예: "Diamond 3"). 없으면 null */
      officialTier: account.pubgTier,
      stats: (account.seasonStats as PubgSeasonStats | null) ?? null,
      syncedAt: account.seasonStatsSyncedAt,
    };
  }

  /**
   * 묵은 시즌 통계를 뒤에서 새로 받는다. 절대 던지지 않는다(호출부가 기다리지 않는다).
   *
   * 계정마다 `SEASON_STATS_RETRY_MS` 에 한 번만 시도한다. 표시를 SET NX 로 잡으므로
   * 같은 계정의 전적을 여러 사람이 동시에 열어도, 서버가 여러 대여도 한 번만 나간다.
   * 예산 등급은 `passive`(창당 1콜) — 전적 화면을 훑는 것만으로 회원 조회 몫이나
   * 킬내기 수집 몫이 줄지 않는다.
   */
  private async refreshSeasonStatsInBackground(
    accountId: string,
    playerName: string,
  ): Promise<void> {
    try {
      const token = await this.redis.acquireLock(
        seasonStatsAttemptKey(accountId),
        PubgService.SEASON_STATS_RETRY_MS,
      );
      // 최근에 이미 시도했다(성공이든 실패든). 간격이 지날 때까지 다시 부르지 않는다.
      if (!token) return;
      await this.refreshSeasonStats(accountId, { background: true });
    } catch (error) {
      this.logger.warn(
        `시즌 통계 뒤 갱신 실패(${playerName}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * 편성 점수 자동 산정.
   *
   * 공식 랭크 · 내전 평균 순위 · 내전 평균 킬을 섞는다. 근거가 하나도 없으면
   * 점수를 내지 않는다 — 0점으로 떨어뜨리면 "데이터 부족"이 "실력 없음"이 된다.
   *
   * 본인이 직접 넣은 점수(SELF)나 운영자 보정(ADMIN)은 덮지 않는다.
   * 사람이 판단한 값을 기계가 조용히 지우면 왜 바뀌었는지 아무도 모른다.
   */
  async recomputeBalanceScore(
    accountId: string,
    options?: { force?: boolean; overrideSelf?: boolean; changedById?: string },
  ) {
    const account = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: {
        id: true,
        userId: true,
        pubgTier: true,
        nexusTierSource: true,
        balanceAdjustments: true,
      },
    });
    if (!account) return null;

    // 운영자가 정한 값은 강제(force)일 때만 덮는다. 본인 신고 값은 본인이 「자동 산정」을
    // 직접 눌렀을 때(overrideSelf)도 덮는다 — 그래야 신고를 거두고 자동으로 돌아갈 수 있다.
    const blocked =
      account.nexusTierSource === PubgTierSource.ADMIN ||
      (account.nexusTierSource === PubgTierSource.SELF &&
        !options?.overrideSelf);
    if (blocked && !options?.force) return null;

    // 운영자 보정은 재계산이 지우지 않고 매번 다시 얹는다
    const { result, roundsPlayed } = await this.computeAutoScore(
      account.userId,
      account.pubgTier,
      account.balanceAdjustments,
    );

    const previous = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: { nexusTier: true, nexusScore: true },
    });
    // 등급이 확확 바뀌지 않게 한다 — 이미 자동 산정된 등급이면 경계를 여유 있게 넘어야
    // 바뀌고, 한 번에 한 단계만 움직인다. 본인 신고·운영자 지정에서 넘어올 때와 처음
    // 정해질 때는 점수 그대로 낸다.
    const newTier =
      account.nexusTierSource === PubgTierSource.AUTO
        ? stabilizePubgTier({
            previousTier: previous?.nexusTier,
            score: result.score,
          })
        : calculateNexusTier(result.score);

    const [updated] = await this.prisma.$transaction([
      this.prisma.pubgAccount.update({
        where: { id: accountId },
        data: {
          // 저장 칸은 정수다. 내림해야 소수 점수로 낸 등급과 어긋나지 않는다(39.6 → 39 = 8티어)
          nexusScore: result.score === null ? null : Math.floor(result.score),
          nexusTier: newTier,
          // 자동 산정으로 등급이 다시 정해지면 손으로 고른 구간은 지운다
          nexusTierBand: null,
          nexusTierSource:
            result.score === null ? PubgTierSource.NONE : PubgTierSource.AUTO,
          balanceVersion: result.score === null ? null : result.version,
          balanceDetail: result as unknown as Prisma.InputJsonValue,
          balanceSampleSize: roundsPlayed,
          balanceComputedAt: new Date(),
        },
      }),
      // 등급이 실제로 바뀐 경우에만 이력을 남긴다. 재계산할 때마다 같은 값을
      // 쌓으면 정작 언제 바뀌었는지가 묻힌다.
      ...(previous?.nexusTier !== newTier
        ? [
            this.prisma.pubgTierHistory.create({
              data: {
                accountId,
                previousTier: previous?.nexusTier ?? null,
                newTier,
                previousScore: previous?.nexusScore ?? null,
                newScore:
                  result.score === null ? null : Math.floor(result.score),
                source:
                  result.score === null
                    ? PubgTierSource.NONE
                    : PubgTierSource.AUTO,
                // 운영자가 평가 화면에서 적용한 경우 누가 눌렀는지 남긴다
                changedById: options?.changedById ?? null,
              },
            }),
          ]
        : []),
    ]);
    return updated;
  }

  /**
   * 운영자 등급 보정.
   *
   * 자동 산정이 사람 눈에 명백히 틀린 경우를 위한 경로다. 사유를 남기게 해서
   * "누가 왜 올렸는지"가 기록에 남는다.
   */
  async setTierByAdmin(
    adminId: string,
    accountId: string,
    tier: string,
    note?: string,
    band?: string,
  ) {
    const account = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: { id: true, nexusTier: true, nexusScore: true },
    });
    // 배린이는 구간을 나누지 않는다
    const tierBand =
      tier !== PUBG_NEWBIE_TIER && isPubgTierBand(band) ? band : null;
    const bandNote = tierBand ? `${tierBand} · ` : "";
    if (!account) throw new NotFoundException("PUBG 계정을 찾을 수 없습니다.");

    const [updated] = await this.prisma.$transaction([
      this.prisma.pubgAccount.update({
        where: { id: accountId },
        data: {
          nexusTier: tier,
          // 운영자가 고른 상·중·하 — 안 골랐으면 비워서 편성 점수로 정한다
          nexusTierBand: tierBand,
          nexusTierSource: PubgTierSource.ADMIN,
          nexusTierNote: note ?? null,
          scoreUpdatedAt: new Date(),
        },
      }),
      // 사람이 손으로 바꾼 값은 반드시 근거가 남아야 한다.
      this.prisma.pubgTierHistory.create({
        data: {
          accountId,
          previousTier: account.nexusTier,
          newTier: tier,
          previousScore: account.nexusScore,
          newScore: account.nexusScore,
          source: PubgTierSource.ADMIN,
          // 이력에는 구간 칸이 없어 메모 앞에 적어 둔다
          note: `${bandNote}${note ?? ""}`.trim() || null,
          changedById: adminId,
        },
      }),
    ]);
    return updated;
  }

  /**
   * 등급 평가 목록(운영자) — 대표 계정마다 세부 평가를 지금 기록으로 계산해 보여준다.
   * 계산만 하고 저장하지 않는다. 등급에 반영하려면 「적용」을 눌러야 한다.
   */
  async listEvaluations() {
    const accounts = await this.prisma.pubgAccount.findMany({
      where: { isPrimary: true },
      orderBy: { createdAt: "asc" },
      take: 300,
      select: {
        id: true,
        userId: true,
        playerName: true,
        pubgTier: true,
        nexusTier: true,
        nexusScore: true,
        nexusTierSource: true,
        nexusTierNote: true,
        nexusTierBand: true,
        balanceAdjustments: true,
        balanceAdjustNote: true,
        balanceAdjustedAt: true,
        balanceComputedAt: true,
        // 6각형 능력치의 운영·소통 — 평가 화면에서 넣는다
        opsRating: true,
        commsRating: true,
        user: { select: { id: true, username: true, avatar: true } },
      },
    });
    // 스트리머 평가(같이 내전한 사람들의 별점) — 점수에는 안 들어가고 옆에 참고로 보여준다
    const reviews = await this.prisma.streamerReview.findMany({
      where: { streamerId: { in: accounts.map((account) => account.userId) } },
      select: {
        streamerId: true,
        manner: true,
        shotcall: true,
        carry: true,
        teamwork: true,
        mental: true,
      },
    });
    const rows = [];
    for (const account of accounts) {
      const evaluation = await this.evalService.evaluate(
        account.userId,
        account.pubgTier,
        account.balanceAdjustments as PubgEvalAdjustments | null,
      );
      rows.push({
        ...account,
        evaluation,
        // 지금 보이는 상·중·하 — 직접 고른 값이 있으면 그것, 없으면 편성 점수로
        nexusBand: pubgTierBand(
          account.nexusTier,
          account.nexusScore,
          account.nexusTierBand,
        ),
        // 프로필에 나가는 것과 같은 6각형 능력치(보정을 뺀 기록 그대로 + 운영·소통)
        abilities: buildPubgAbilities(
          {
            kills: evaluation.items.kills?.score ?? null,
            damage: evaluation.items.damage?.score ?? null,
            survival: evaluation.autoGroups.SURVIVAL,
            ops: account.opsRating,
            comms: account.commsRating,
            teamplay: evaluation.autoGroups.TEAMPLAY,
          },
          true,
        ),
        // 「적용」을 누르면 실제로 되는 등급 — 자동 산정된 등급은 한 번에 한 단계만 움직인다
        evaluatedTier:
          account.nexusTierSource === PubgTierSource.AUTO
            ? stabilizePubgTier({
                previousTier: account.nexusTier,
                score: evaluation.score,
              })
            : calculateNexusTier(evaluation.score),
        // 점수만으로 본 등급(버티는 구간·한 단계 제한을 뺀 값)
        scoreTier: calculateNexusTier(evaluation.score),
        reviewSummary: summarizeReviews(
          reviews.filter((review) => review.streamerId === account.userId),
        ),
      });
    }
    // 평가 점수가 높은 순, 평가할 기록이 없는 계정은 뒤로
    return rows.sort(
      (a, b) => (b.evaluation.score ?? -1) - (a.evaluation.score ?? -1),
    );
  }

  /**
   * 운영자 보정 저장 — 묶음별 ±점수와 태도.
   *
   * 숫자로 안 보이는 부분(오더·태도·트롤)을 사람이 얹는 자리다. 저장만 하고 등급은
   * 바꾸지 않는다 — 결과를 보고 「적용」을 따로 누른다. 자동 재계산은 이 보정을 지우지
   * 않고 매번 다시 얹는다.
   */
  async setBalanceAdjustments(
    adminId: string,
    accountId: string,
    adjustments: PubgEvalAdjustments,
    note?: string,
  ) {
    const account = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: { id: true, userId: true, pubgTier: true },
    });
    if (!account) throw new NotFoundException("PUBG 계정을 찾을 수 없습니다.");
    const normalized = normalizePubgEvalAdjustments(adjustments);
    const empty = Object.keys(normalized).length === 0;
    await this.prisma.pubgAccount.update({
      where: { id: accountId },
      data: {
        balanceAdjustments: empty ? Prisma.DbNull : normalized,
        balanceAdjustNote: empty ? null : note?.trim() || null,
        balanceAdjustedById: adminId,
        balanceAdjustedAt: new Date(),
      },
    });
    const evaluation = await this.evalService.evaluate(
      account.userId,
      account.pubgTier,
      normalized,
    );
    return { evaluation, evaluatedTier: calculateNexusTier(evaluation.score) };
  }

  /**
   * 평가 결과를 등급에 적용(운영자).
   * 본인 신고·운영자 지정 등급도 덮는다 — 운영자가 결과를 보고 누른 것이기 때문이다.
   */
  async applyEvaluation(adminId: string, accountId: string) {
    const updated = await this.recomputeBalanceScore(accountId, {
      force: true,
      changedById: adminId,
    });
    if (!updated) throw new NotFoundException("PUBG 계정을 찾을 수 없습니다.");
    return updated;
  }

  /** 세부 스탯이 비어 있는 이전 판을 PUBG 에서 다시 받아 채운다(운영자) */
  backfillRoundDetails() {
    return this.evalService.backfillRoundDetails();
  }

  /** 등급 변경 이력. 왜 이 등급이 됐는지 되짚을 수 있어야 한다. */
  async getTierHistory(accountId: string) {
    return this.prisma.pubgTierHistory.findMany({
      where: { accountId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
  }

  /**
   * 매치가 나오는 샤드를 다시 찾는다.
   *
   * 등록 시점에 최근 매치가 없었던 계정은 샤드가 비어 있다. 그 상태로 두면
   * 결과 수집이 두 샤드를 매번 훑어 예산을 두 배로 쓴다. 하루에 한 번만 다시 본다.
   */
  async refreshShardIfUnknown(accountId: string): Promise<PubgPlatform | null> {
    const account = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
    });
    if (!account) return null;
    if (account.lastMatchShard) return account.lastMatchShard;

    const checkedAt = account.lastMatchShardCheckedAt?.getTime() ?? 0;
    if (Date.now() - checkedAt < SHARD_RECHECK_INTERVAL_MS) return null;

    let found: PubgPlayerLookup | null = null;
    try {
      found = await this.pubgApi.lookupPlayer(account.playerName);
    } catch (error) {
      // 예산 초과·일시 장애로 실패해도 등록 상태는 그대로 둔다.
      this.logger.warn(
        `샤드 재탐색 실패 (${account.playerName}): ${(error as Error).message}`,
      );
      return null;
    }

    await this.prisma.pubgAccount.update({
      where: { id: accountId },
      data: {
        lastMatchShard: found?.matchShard ?? null,
        lastMatchShardCheckedAt: new Date(),
        // 닉네임이 바뀌었을 수 있다. 조회로 확인된 표기를 따라간다.
        ...(found?.playerName ? { playerName: found.playerName } : {}),
      },
    });
    return found?.matchShard ?? null;
  }

  private async findOwned(userId: string, accountId: string) {
    const account = await this.prisma.pubgAccount.findFirst({
      where: { id: accountId, userId },
    });
    if (!account) throw new NotFoundException("PUBG 계정을 찾을 수 없습니다.");
    return account;
  }
}
