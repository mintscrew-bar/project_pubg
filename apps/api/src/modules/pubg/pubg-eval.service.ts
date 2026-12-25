import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import {
  calculateDetailedBalanceScore,
  type PubgDetailedBalanceResult,
  type PubgEvalAdjustments,
  type PubgEvalGame,
} from "@nexus/types";
import { PubgApiService } from "./pubg-api.service";
import { resultTeamId } from "../scrim/scrim-snapshot.util";

/** 한 판에서 같은 팀이 낸 개인 기록 — 팀 딜량·죽은 순서를 내는 재료 */
type TeamRow = {
  playerId: string;
  teamId: string | null;
  damage: number;
  died: boolean;
  survivedSec: number;
};

/**
 * 팀에서 살아남은 순서: 나보다 먼저 죽은 팀원의 비율.
 * 0이면 가장 먼저 죽었고 1이면 끝까지 남았다. 혼자인 팀은 알 수 없다(null).
 */
export function survivalOrderOf(me: TeamRow, team: TeamRow[]): number | null {
  if (!me.died) return 1;
  const others = team.filter((row) => row.playerId !== me.playerId);
  if (others.length === 0) return null;
  return (
    others.filter((row) => row.died && row.survivedSec < me.survivedSec)
      .length / others.length
  );
}

/**
 * 등급 세부 평가의 재료를 모으고 계산한다.
 *
 * 평가는 PUBG 에서 자동으로 받은 판의 개인 기록으로만 한다(수기 결과는 개인 기록이 없다).
 * 배틀로얄·킬내기·벽킬내기 판을 가리지 않고 최근순으로 본다.
 */
@Injectable()
export class PubgEvalService {
  private readonly logger = new Logger(PubgEvalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pubgApi: PubgApiService,
  ) {}

  /** 한 사람의 판 기록(최근순) */
  async getGames(userId: string): Promise<PubgEvalGame[]> {
    const [memberships, accounts] = await Promise.all([
      this.prisma.scrimMember.findMany({
        where: { userId },
        select: { scrimId: true, teamId: true },
      }),
      this.prisma.pubgAccount.findMany({
        where: { userId },
        select: { playerId: true },
      }),
    ]);
    if (memberships.length === 0) return [];
    const teamByScrim = new Map(memberships.map((m) => [m.scrimId, m.teamId]));
    const playerIds = accounts.map((account) => account.playerId);

    const rows = await this.prisma.scrimPlayerResult.findMany({
      where: {
        round: {
          scrimId: { in: [...teamByScrim.keys()] },
          OR: [
            { resultSource: null },
            { resultSource: { not: "PROVISIONAL" } },
          ],
        },
        // 예전에 수집한 기록은 유저와 이어져 있지 않아 계정 ID 로도 찾는다
        OR: [{ userId }, { playerId: { in: playerIds } }],
      },
      orderBy: { round: { startedAt: "desc" } },
      take: 200,
      select: {
        playerId: true,
        teamId: true,
        kills: true,
        assists: true,
        knocks: true,
        damage: true,
        died: true,
        survivedSec: true,
        headshotKills: true,
        revives: true,
        killPlace: true,
        teamKills: true,
        deathType: true,
        round: {
          select: {
            scrimId: true,
            teamCount: true,
            participantCount: true,
            results: {
              select: { teamId: true, teamIdSnapshot: true, placement: true },
            },
            playerResults: {
              select: {
                playerId: true,
                teamId: true,
                damage: true,
                died: true,
                survivedSec: true,
              },
            },
          },
        },
      },
    });

    return rows.map((row) => {
      const team = row.round.playerResults.filter(
        (other) => other.teamId === row.teamId,
      );
      const myTeamId = teamByScrim.get(row.round.scrimId) ?? row.teamId;
      const result = row.round.results.find(
        (r) => resultTeamId(r) === myTeamId,
      );
      return {
        kills: row.kills,
        assists: row.assists,
        knocks: row.knocks,
        damage: row.damage,
        died: row.died,
        survivedSec: row.survivedSec,
        headshotKills: row.headshotKills,
        revives: row.revives,
        killPlace: row.killPlace,
        participants: row.round.participantCount,
        teamDamage: team.reduce((sum, other) => sum + other.damage, 0),
        survivalOrder: survivalOrderOf(row, team),
        teamPlacement: result?.placement ?? null,
        teamCount: row.round.teamCount,
        teamKills: row.teamKills,
        deathType: row.deathType,
      };
    });
  }

  /** 계산만 한다(저장하지 않는다) */
  async evaluate(
    userId: string,
    officialTier: string | null,
    adjustments?: PubgEvalAdjustments | null,
  ): Promise<PubgDetailedBalanceResult> {
    const games = await this.getGames(userId);
    return calculateDetailedBalanceScore({ officialTier, games, adjustments });
  }

  /**
   * 세부 스탯을 저장하기 전에 수집한 판을 PUBG 에서 다시 받아 채운다.
   *
   * PUBG 는 매치를 14일만 보관한다. 그 안에 돌려야 하고, 지난 판은 건너뛴다.
   * 점수·순위는 건드리지 않고 비어 있는 칸만 채운다. `/matches` 는 호출 한도 밖이다.
   */
  async backfillRoundDetails(limit = 100) {
    const rounds = await this.prisma.scrimRound.findMany({
      where: { pubgMatchId: { not: null }, participantCount: null },
      orderBy: { startedAt: "desc" },
      take: limit,
      select: {
        id: true,
        pubgMatchId: true,
        scrim: { select: { pubgPlatform: true } },
      },
    });
    let filled = 0;
    let missing = 0;
    for (const round of rounds) {
      try {
        const detail = await this.pubgApi.getMatch(
          round.scrim.pubgPlatform ?? "STEAM",
          round.pubgMatchId as string,
        );
        if (!detail) {
          missing += 1;
          continue;
        }
        const players = new Map(
          detail.teams.flatMap((team) =>
            team.players.map((player) => [player.playerId, player] as const),
          ),
        );
        const rows = await this.prisma.scrimPlayerResult.findMany({
          where: { roundId: round.id },
          select: { id: true, playerId: true },
        });
        await this.prisma.$transaction([
          this.prisma.scrimRound.update({
            where: { id: round.id },
            data: {
              mapName: detail.mapName || null,
              durationSec: detail.durationSec || null,
              teamCount: detail.teams.length || null,
              participantCount: detail.participantCount || null,
            },
          }),
          ...rows.flatMap((row) => {
            const player = players.get(row.playerId);
            if (!player) return [];
            return [
              this.prisma.scrimPlayerResult.update({
                where: { id: row.id },
                data: {
                  headshotKills: player.headshotKills,
                  longestKill: player.longestKill,
                  revives: player.revives,
                  heals: player.heals,
                  boosts: player.boosts,
                  moveDistance: player.moveDistance,
                  killPlace: player.killPlace || null,
                  teamKills: player.teamKills,
                  deathType: player.deathType,
                },
              }),
            ];
          }),
        ]);
        filled += 1;
      } catch (error) {
        missing += 1;
        this.logger.warn(
          `세부 기록 채우기 실패 round=${round.id}: ${(error as Error).message}`,
        );
      }
    }
    return { checked: rounds.length, filled, missing };
  }
}
