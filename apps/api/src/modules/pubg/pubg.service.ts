import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, PubgPlatform, PubgTierSource } from "@nexus/database";
import type { PubgSeasonStats } from "@nexus/types";
import { PrismaService } from "../prisma/prisma.service";
import { RegisterPubgAccountDto, UpdatePubgScoreDto } from "./dto";
import { PubgApiService, type PubgPlayerLookup } from "./pubg-api.service";
import { calculateNexusScore, calculateNexusTier } from "./pubg-score.util";
import {
  PUBG_BALANCE_VERSION,
  PUBG_CLAIM_REVIEW_GAP,
  calculateAutoBalanceScore,
  pubgTierGap,
} from "@nexus/types";
import { PubgHistoryService } from "./pubg-history.service";

/** 매치가 없어 샤드를 못 정한 계정을 다시 탐색하기까지 두는 간격. */
const SHARD_RECHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class PubgService {
  private readonly logger = new Logger(PubgService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pubgApi: PubgApiService,
    private readonly history: PubgHistoryService,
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
    const found = await this.pubgApi.lookupPlayer(playerName);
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
   * 계정 등록.
   *
   * 조회에 성공한 계정만 등록한다 — 손으로 적은 식별자를 그대로 받으면
   * 오타든 사칭이든 걸러낼 방법이 전혀 없어진다.
   */
  async registerAccount(userId: string, dto: RegisterPubgAccountDto) {
    const found = await this.pubgApi.lookupPlayer(dto.playerName);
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
  private async computeAutoScore(userId: string, officialTier: string | null) {
    const history = await this.history.getUserHistory(userId, 50);
    // 편성 점수는 배틀로얄 성적으로 낸다. 킬내기는 항상 2팀이라 순위가
    // 사실상 승/패이고, 그걸 16팀 스크림의 순위와 같은 눈금에 올릴 수 없다.
    const scrims = history.items.filter(
      (item) => item.mode === "BATTLE_ROYALE",
    );
    const roundsPlayed = scrims.reduce((sum, item) => sum + item.rounds, 0);
    const averageTeamCount =
      scrims.length > 0
        ? scrims.reduce((sum, item) => sum + item.totalTeams, 0) / scrims.length
        : null;

    const result = calculateAutoBalanceScore({
      officialTier,
      averageScrimRank: history.summary.averageScrimRank,
      averageTeamCount,
      averageKillsPerRound: history.summary.averageKillsPerRound,
      roundsPlayed,
    });
    return { result, roundsPlayed };
  }

  /**
   * 공식 PUBG 랭크 스냅샷 갱신.
   *
   * 공식 랭크는 NEXUS 편성 등급과 **다른 값이다.** 편성 등급을 대체하지 않고,
   * 화면에서도 라벨을 갈라 적는다. 랭크가 없는 계정(배치 미완)은 null 로 둔다 —
   * "브론즈"로 떨어뜨리면 없는 정보를 지어내는 셈이다.
   */
  async refreshRankSnapshot(userId: string, accountId: string) {
    const account = await this.findOwned(userId, accountId);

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
      throw new BadRequestException(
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
  /** 한 계정을 다시 시도하기까지의 간격 — 실패가 이어져도 예산을 계속 쓰지 않게 한다 */
  private static readonly SEASON_STATS_RETRY_MS = 10 * 60 * 1000;
  private seasonStatsAttempts = new Map<string, number>();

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
    const lastAttempt = this.seasonStatsAttempts.get(account.id) ?? 0;
    if (
      account.lastMatchShard &&
      now - syncedAt > PubgService.SEASON_STATS_STALE_MS &&
      now - lastAttempt > PubgService.SEASON_STATS_RETRY_MS
    ) {
      this.seasonStatsAttempts.set(account.id, now);
      void this.refreshSeasonStats(account.id, { background: true }).catch(
        (error: unknown) =>
          this.logger.warn(
            `시즌 통계 뒤 갱신 실패(${account.playerName}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
      );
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
    options?: { force?: boolean; overrideSelf?: boolean },
  ) {
    const account = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: {
        id: true,
        userId: true,
        pubgTier: true,
        nexusTierSource: true,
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

    const { result, roundsPlayed } = await this.computeAutoScore(
      account.userId,
      account.pubgTier,
    );

    const newTier = calculateNexusTier(result.score);
    const previous = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: { nexusTier: true, nexusScore: true },
    });

    const [updated] = await this.prisma.$transaction([
      this.prisma.pubgAccount.update({
        where: { id: accountId },
        data: {
          nexusScore: result.score,
          nexusTier: newTier,
          nexusTierSource:
            result.score === null ? PubgTierSource.NONE : PubgTierSource.AUTO,
          balanceVersion: result.score === null ? null : PUBG_BALANCE_VERSION,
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
                newScore: result.score,
                source:
                  result.score === null
                    ? PubgTierSource.NONE
                    : PubgTierSource.AUTO,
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
  ) {
    const account = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: { id: true, nexusTier: true, nexusScore: true },
    });
    if (!account) throw new NotFoundException("PUBG 계정을 찾을 수 없습니다.");

    const [updated] = await this.prisma.$transaction([
      this.prisma.pubgAccount.update({
        where: { id: accountId },
        data: {
          nexusTier: tier,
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
          note: note ?? null,
          changedById: adminId,
        },
      }),
    ]);
    return updated;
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
