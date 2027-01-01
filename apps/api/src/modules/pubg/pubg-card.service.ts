import { Injectable, NotFoundException } from "@nestjs/common";
import {
  PUBG_EVAL_FULL_CONFIDENCE_GAMES,
  buildPubgAbilities,
  normalizePubgAbilityRating,
  pubgTierBand,
  type PubgAbility,
  type PubgPlayerCard,
} from "@nexus/types";
import { PubgEvalService } from "./pubg-eval.service";
import { PrismaService } from "../prisma/prisma.service";
import { TEST_BOT_USER_WHERE } from "../common/test-bot.util";

/** 한 번에 물어볼 수 있는 사람 수 — 대기실 정원(최대 100명)보다 넉넉하게 */
export const PUBG_CARD_MAX_IDS = 120;

/** 판 기록을 더한 값 → 카드에 적는 숫자. 순수 함수라 따로 시험한다 */
export function summarizeCardStats(input: {
  games: number;
  kills: number;
  assists: number;
  deaths: number;
  damage: number;
}) {
  if (input.games <= 0) return { games: 0, kda: null, averageDamage: null };
  return {
    games: input.games,
    // 한 번도 안 죽었으면 0으로 나눌 수 없다 — 전적 화면과 같은 관례
    kda:
      Math.round(
        ((input.kills + input.assists) / Math.max(1, input.deaths)) * 100,
      ) / 100,
    averageDamage: Math.round(input.damage / input.games),
  };
}

/**
 * 등급 카드 — 티어표와 대기실 카드가 쓰는 한 사람 요약(등급·상중하·내전 기록).
 *
 * 편성 점수는 운영자(관리자·부운영자)에게만 싣는다. 일반 사용자에게는 상·중·하만 나간다
 * (사용자 결정 2026-12-26).
 */
@Injectable()
export class PubgCardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly evalService: PubgEvalService,
  ) {}

  /**
   * 프로필 6각형 능력치 — 평균 킬·평균 딜·생존·팀 기여는 등급 평가의 점수에서,
   * 운영·소통은 운영자가 넣은 값에서. 대표 계정이 없으면 null.
   * 운영자 보정(±점수)은 뺀 기록 그대로의 값을 쓴다 — 보정은 등급을 고치는 장치다.
   */
  async getAbilities(
    userId: string,
    staff: boolean,
  ): Promise<PubgAbility[] | null> {
    const account = await this.prisma.pubgAccount.findFirst({
      where: { userId },
      orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
      select: { pubgTier: true, opsRating: true, commsRating: true },
    });
    if (!account) return null;
    const evaluation = await this.evalService.evaluate(
      userId,
      account.pubgTier,
      null,
    );
    return buildPubgAbilities(
      {
        kills: evaluation.items.kills?.score ?? null,
        damage: evaluation.items.damage?.score ?? null,
        survival: evaluation.autoGroups.SURVIVAL,
        ops: account.opsRating,
        comms: account.commsRating,
        teamplay: evaluation.autoGroups.TEAMPLAY,
      },
      staff,
    );
  }

  /** 운영·소통 저장(운영자). 비우면 「평가 없음」으로 돌아간다 */
  async setAbilityRatings(
    accountId: string,
    input: { ops?: unknown; comms?: unknown },
  ) {
    const account = await this.prisma.pubgAccount.findUnique({
      where: { id: accountId },
      select: { id: true },
    });
    if (!account) throw new NotFoundException("PUBG 계정을 찾을 수 없습니다.");
    return this.prisma.pubgAccount.update({
      where: { id: accountId },
      data: {
        opsRating: normalizePubgAbilityRating(input.ops),
        commsRating: normalizePubgAbilityRating(input.comms),
      },
      select: { id: true, opsRating: true, commsRating: true },
    });
  }

  /**
   * @param userIds 이 사람들만. 비우면 대표 배그 계정이 있는 모두(티어표)
   * @param staff 운영자가 보는지 — 참이면 편성 점수를 싣는다
   */
  async getCards(options: {
    userIds?: string[];
    staff: boolean;
  }): Promise<PubgPlayerCard[]> {
    const users = await this.prisma.user.findMany({
      where: {
        ...(options.userIds ? { id: { in: options.userIds } } : {}),
        pubgAccounts: { some: {} },
        NOT: TEST_BOT_USER_WHERE,
      },
      select: {
        id: true,
        username: true,
        avatar: true,
        streamerProfiles: { where: { isActive: true }, select: { id: true } },
        pubgAccounts: {
          // 대표 계정을 먼저 — 등급은 대표 계정 것을 보여 준다
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          select: {
            playerId: true,
            playerName: true,
            nexusTier: true,
            nexusScore: true,
            nexusTierBand: true,
            nexusTierSource: true,
            balanceSampleSize: true,
          },
        },
      },
    });

    // 개인 기록은 유저가 아니라 배그 계정 ID 로 남는다(예전 기록은 유저와 이어져 있지 않다).
    // 그래서 계정 ID 로 묶어 더한 뒤, 그 사람의 계정들 것을 합친다.
    const playerIds = users.flatMap((user) =>
      user.pubgAccounts
        .map((account) => account.playerId)
        .filter((id): id is string => !!id),
    );
    const roundWhere = {
      // 임시로 넣어 둔 판은 전적에서 뺀다(전적 화면과 같은 기준)
      OR: [{ resultSource: null }, { resultSource: { not: "PROVISIONAL" } }],
    };
    const [totals, deaths] =
      playerIds.length === 0
        ? [[], []]
        : await Promise.all([
            this.prisma.scrimPlayerResult.groupBy({
              by: ["playerId"],
              where: { playerId: { in: playerIds }, round: roundWhere },
              _count: { _all: true },
              _sum: { kills: true, assists: true, damage: true },
            }),
            this.prisma.scrimPlayerResult.groupBy({
              by: ["playerId"],
              where: {
                playerId: { in: playerIds },
                died: true,
                round: roundWhere,
              },
              _count: { _all: true },
            }),
          ]);
    const totalOf = new Map(totals.map((row) => [row.playerId, row]));
    const deathOf = new Map(
      deaths.map((row) => [row.playerId, row._count._all]),
    );

    return users.map((user) => {
      const account = user.pubgAccounts[0] ?? null;
      const sum = { games: 0, kills: 0, assists: 0, deaths: 0, damage: 0 };
      for (const { playerId } of user.pubgAccounts) {
        const row = playerId ? totalOf.get(playerId) : undefined;
        if (!row) continue;
        sum.games += row._count._all;
        sum.kills += row._sum.kills ?? 0;
        sum.assists += row._sum.assists ?? 0;
        sum.damage += row._sum.damage ?? 0;
        sum.deaths += deathOf.get(playerId!) ?? 0;
      }
      const tier = account?.nexusTier ?? null;
      return {
        userId: user.id,
        username: user.username,
        avatar: user.avatar,
        playerName: account?.playerName ?? null,
        tier,
        band: pubgTierBand(tier, account?.nexusScore, account?.nexusTierBand),
        provisional: isProvisionalTier(account),
        streamer: user.streamerProfiles.length > 0,
        ...summarizeCardStats(sum),
        ...(options.staff ? { score: account?.nexusScore ?? null } : {}),
      };
    });
  }
}

/** 자동 산정인데 판수가 모자란 등급 — 화면에 「임시」로 적는다 */
export function isProvisionalTier(
  account:
    | {
        nexusTier: string | null;
        nexusTierSource: string | null;
        balanceSampleSize: number | null;
      }
    | null
    | undefined,
): boolean {
  return (
    !!account?.nexusTier &&
    account.nexusTierSource === "AUTO" &&
    (account.balanceSampleSize ?? 0) < PUBG_EVAL_FULL_CONFIDENCE_GAMES
  );
}
