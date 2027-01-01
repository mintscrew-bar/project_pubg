import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  findCoopTargetReach,
  pubgTierBand,
  type PubgGameMode,
} from "@nexus/types";
import { isProvisionalTier } from "./pubg-card.service";
import { PrismaService } from "../prisma/prisma.service";
import { resultTeamId } from "../scrim/scrim-snapshot.util";

/** 한 번에 돌려주는 전적 수. */
const DEFAULT_LIMIT = 20;

export interface PubgHistoryItem {
  /** 배틀로얄 스크림인지 킬내기인지. 같은 Scrim 모델을 쓰지만 읽는 법이 다르다. */
  mode: PubgGameMode;
  /** 스크림 ID — 방이 지워진 뒤에도 남는 고유 값 */
  scrimId: string;
  /** 방이 지워졌으면 null. 방 화면으로 이어 줄 수 없다 */
  roomId: string | null;
  roomName: string;
  pubgPlatform: string | null;
  teamName: string;
  /** 이 스크림에서 우리 팀의 최종 순위 (누적 포인트 기준) */
  finalRank: number | null;
  totalTeams: number;
  totalPoints: number;
  totalKills: number;
  totalDeaths: number;
  rounds: number;
  completedAt: Date | null;
  /** 킬내기 승부 방식. `COOP` 이면 벽킬내기(협동)다. 킬내기가 아니면 null. */
  killMatchWinRule?: string | null;
  /**
   * 벽킬내기 결과 — 목표를 채웠으면 SUCCESS, 확정까지 못 채웠으면 FAIL.
   * 아직 진행 중이면 null. 벽킬내기가 아니면 없다.
   * 팀이 하나뿐이라 `finalRank` 는 늘 1이 되므로 승패는 이 값으로 읽는다.
   */
  coopOutcome?: "SUCCESS" | "FAIL" | null;
  /** 벽킬내기 — 모든 스쿼드 합산 점수 */
  coopTotalPoints?: number;
  /** 벽킬내기 — 목표 점수 */
  coopTargetPoints?: number | null;
}

/** 벽킬내기(협동) 판인지 — 겨루기 승패·순위 집계에서 뺀다 */
function isCoopItem(item: PubgHistoryItem) {
  return item.mode === "KILL_MATCH" && item.killMatchWinRule === "COOP";
}

/**
 * 배그 전적.
 *
 * 배틀로얄과 킬내기가 같은 `Scrim` 모델을 쓴다 — 둘 다 라운드를 반복하며
 * 포인트를 누적하는 구조라서다. 갈리는 건 팀 수와 포인트 규칙(킬내기는 사망이 감점)이다.
 * 킬내기 중 벽킬내기(COOP)는 팀끼리 겨루지 않아 순위·승패 대신 목표 달성 여부로 읽는다.
 */
@Injectable()
export class PubgHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 남의 내전 전적을 열어도 되는지 확인한다. 본인은 항상 볼 수 있다.
   *
   * `showMatchHistory` 설정이 있었지만 어디서도 지키지 않아, 검색으로 남의 기록을 열 수 있게 되면서
   * 배그 전적부터 적용한다. 설정 행이 없으면 기본값(공개)이다.
   */
  async assertHistoryVisible(requesterId: string, targetUserId: string) {
    if (requesterId === targetUserId) return;
    const settings = await this.prisma.userSettings.findUnique({
      where: { userId: targetUserId },
      select: { showMatchHistory: true },
    });
    if (settings?.showMatchHistory === false) {
      throw new ForbiddenException("이 유저는 게임 전적을 공개하지 않습니다.");
    }
  }

  async getUserHistory(userId: string, limit = DEFAULT_LIMIT) {
    // 방 → 팀 → 팀원이 아니라 스크림 명단으로 찾는다. 방이 지워져도 전적은 남는다.
    const memberships = await this.prisma.scrimMember.findMany({
      where: { userId },
      select: {
        teamId: true,
        teamName: true,
        scrim: {
          select: {
            id: true,
            updatedAt: true,
            status: true,
            targetPoints: true,
            // 방이 남아 있을 때만 방 화면으로 이어 준다
            roomId: true,
            roomName: true,
            pubgPlatform: true,
            pubgGameMode: true,
            // 벽킬내기(COOP)는 승패가 아니라 목표 달성 여부로 읽는다
            killMatchWinRule: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    const items: PubgHistoryItem[] = [];

    for (const membership of memberships) {
      const scrim = membership.scrim;
      const team = { id: membership.teamId, name: membership.teamName };
      const room = {
        id: scrim.roomId,
        name: scrim.roomName ?? "지워진 방",
        pubgPlatform: scrim.pubgPlatform,
        pubgGameMode: scrim.pubgGameMode,
        killMatchWinRule: scrim.killMatchWinRule,
      };

      const results = await this.prisma.scrimTeamResult.findMany({
        where: { round: { scrimId: scrim.id } },
        select: {
          teamId: true,
          teamIdSnapshot: true,
          points: true,
          kills: true,
          deaths: true,
          // 벽킬내기 목표 도달 판정에 쓴다(판이 끝난 시각 순으로 쌓는다)
          finishedAt: true,
        },
      });
      if (results.length === 0) continue;

      const totals = new Map<
        string,
        { points: number; kills: number; deaths: number }
      >();
      for (const result of results) {
        const key = resultTeamId(result) ?? "unknown";
        const current = totals.get(key) ?? { points: 0, kills: 0, deaths: 0 };
        current.points += result.points;
        current.kills += result.kills;
        current.deaths += result.deaths;
        totals.set(key, current);
      }

      const ranked = [...totals.entries()].sort(
        (a, b) => b[1].points - a[1].points,
      );
      const myIndex = ranked.findIndex(([teamId]) => teamId === team.id);
      const mine = totals.get(team.id);

      const roundCount = await this.prisma.scrimRound.count({
        where: { scrimId: scrim.id, status: "COMPLETED" },
      });

      const mode = (room.pubgGameMode ?? "BATTLE_ROYALE") as PubgGameMode;
      const isKillMatch = mode === "KILL_MATCH";
      const isCoop = isKillMatch && room.killMatchWinRule === "COOP";

      // 벽킬내기 성공 판정은 스크림 화면(ScrimService.coopState)과 같은 방식이다 —
      // 전 스쿼드 합산이 목표에 닿았으면 성공, 확정(COMPLETED)까지 못 닿았으면 실패.
      let coop: Pick<
        PubgHistoryItem,
        "coopOutcome" | "coopTotalPoints" | "coopTargetPoints"
      > = {};
      if (isCoop) {
        const reachedAt = scrim.targetPoints
          ? findCoopTargetReach(
              results.map((result) => ({
                teamId: resultTeamId(result),
                points: result.points,
                finishedAt: result.finishedAt ?? null,
              })),
              scrim.targetPoints,
            )
          : null;
        coop = {
          coopOutcome:
            reachedAt !== null
              ? "SUCCESS"
              : scrim.status === "COMPLETED"
                ? "FAIL"
                : null,
          coopTotalPoints: results.reduce(
            (sum, result) => sum + result.points,
            0,
          ),
          coopTargetPoints: scrim.targetPoints ?? null,
        };
      }

      items.push({
        mode,
        scrimId: scrim.id,
        roomId: room.id,
        roomName: room.name,
        pubgPlatform: room.pubgPlatform,
        teamName: team.name,
        finalRank: myIndex >= 0 ? myIndex + 1 : null,
        totalTeams: ranked.length,
        totalPoints: mine?.points ?? 0,
        totalKills: mine?.kills ?? 0,
        totalDeaths: mine?.deaths ?? 0,
        rounds: roundCount,
        completedAt: scrim.updatedAt,
        killMatchWinRule: isKillMatch ? room.killMatchWinRule : null,
        ...coop,
      });
    }

    items.sort(
      (a, b) =>
        (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0),
    );

    return { items: items.slice(0, limit), summary: this.summarize(items) };
  }

  /** 이 사람이 등록한 PUBG 계정 ID — 유저와 이어지지 않은 옛 개인 기록을 찾는 데 쓴다 */
  private async playerIdsOf(userId: string) {
    const accounts = await this.prisma.pubgAccount.findMany({
      where: { userId },
      select: { playerId: true },
    });
    return accounts
      .map((account) => account.playerId)
      .filter((id): id is string => !!id);
  }

  /** 전적 화면 머리 — 이름과 편성 등급(지금 있는 1~9티어 그대로) */
  async getProfile(userId: string, staff = false) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        avatar: true,
        pubgAccounts: {
          where: { isPrimary: true },
          take: 1,
          select: {
            playerName: true,
            lastMatchShard: true,
            nexusTier: true,
            nexusScore: true,
            nexusTierBand: true,
            nexusTierSource: true,
            balanceSampleSize: true,
          },
        },
      },
    });
    if (!user) return null;
    const account = user.pubgAccounts[0] ?? null;
    return {
      id: user.id,
      username: user.username,
      avatar: user.avatar,
      playerName: account?.playerName ?? null,
      platform: account?.lastMatchShard ?? null,
      nexusTier: account?.nexusTier ?? null,
      /** 등급 안 상·중·하 */
      nexusBand: pubgTierBand(
        account?.nexusTier,
        account?.nexusScore,
        account?.nexusTierBand,
      ),
      /** 판수가 모자라 보수적으로 잡은 등급 */
      provisional: isProvisionalTier(account),
      // 편성 점수는 운영자(관리자·부운영자)만 본다
      nexusScore: staff ? (account?.nexusScore ?? null) : null,
      /** 등급 산정에 쓰인 라운드 수 */
      tierSampleSize: account?.balanceSampleSize ?? null,
    };
  }

  /**
   * 모드별 전적 요약.
   *
   * 개인 기록(`ScrimPlayerResult`)은 PUBG 에서 자동으로 받은 판에만 있다. 수기로만 남은
   * 판은 여기 들어가지 않는다. 순위는 그 판 내 팀의 결과에서 읽는다.
   */
  async getStats(
    userId: string,
  ): Promise<Record<PubgStatsMode, PubgPlayerStats>> {
    const [memberships, playerIds] = await Promise.all([
      this.prisma.scrimMember.findMany({
        where: { userId },
        select: {
          scrimId: true,
          teamId: true,
          scrim: { select: { pubgGameMode: true, killMatchWinRule: true } },
        },
      }),
      this.playerIdsOf(userId),
    ]);
    const byScrim = new Map(memberships.map((m) => [m.scrimId, m]));

    const rows =
      memberships.length === 0
        ? []
        : await this.prisma.scrimPlayerResult.findMany({
            where: {
              round: {
                scrimId: { in: [...byScrim.keys()] },
                OR: [
                  { resultSource: null },
                  { resultSource: { not: "PROVISIONAL" } },
                ],
              },
              // 예전에 수집한 기록은 유저와 이어져 있지 않아 계정 ID 로도 찾는다
              OR: [{ userId }, { playerId: { in: playerIds } }],
            },
            select: {
              kills: true,
              assists: true,
              knocks: true,
              damage: true,
              died: true,
              survivedSec: true,
              headshotKills: true,
              longestKill: true,
              revives: true,
              moveDistance: true,
              round: {
                select: {
                  scrimId: true,
                  results: {
                    select: {
                      teamId: true,
                      teamIdSnapshot: true,
                      placement: true,
                    },
                  },
                },
              },
            },
          });

    const stat = rows.map((row) => {
      const membership = byScrim.get(row.round.scrimId);
      const scrim = membership?.scrim;
      const mine = row.round.results.find(
        (result) => resultTeamId(result) === membership?.teamId,
      );
      const mode: Exclude<PubgStatsMode, "ALL"> =
        scrim?.pubgGameMode === "KILL_MATCH"
          ? scrim.killMatchWinRule === "COOP"
            ? "COOP"
            : "KILL_MATCH"
          : "BATTLE_ROYALE";
      return {
        mode,
        placement: mine?.placement ?? null,
        kills: row.kills,
        assists: row.assists,
        knocks: row.knocks,
        damage: row.damage,
        died: row.died,
        survivedSec: row.survivedSec,
        headshotKills: row.headshotKills,
        longestKill: row.longestKill,
        revives: row.revives,
        moveDistance: row.moveDistance,
      };
    });
    const of = (mode: Exclude<PubgStatsMode, "ALL">) =>
      summarizePlayerRows(stat.filter((row) => row.mode === mode));
    return {
      ALL: summarizePlayerRows(stat),
      BATTLE_ROYALE: of("BATTLE_ROYALE"),
      KILL_MATCH: of("KILL_MATCH"),
      COOP: of("COOP"),
    };
  }

  /**
   * 내전 하나의 판 목록 — 그 사람 팀이 치른 판과 팀원 기록.
   *
   * 킬내기는 팀마다 따로 판을 돌리므로, 한 스크림의 라운드 가운데 내 팀 결과가 있는
   * 것만 내 판이다. 방이 지워진 뒤에도 스크림 명단으로 찾는다.
   */
  async getScrimMatches(userId: string, scrimId: string) {
    const membership = await this.prisma.scrimMember.findUnique({
      where: { scrimId_userId: { scrimId, userId } },
      select: {
        teamId: true,
        teamName: true,
        scrim: { select: { pointRule: true } },
      },
    });
    if (!membership)
      throw new NotFoundException("이 게임에 참가한 기록이 없습니다.");
    const teamId = membership.teamId;

    const [rounds, members, playerIds] = await Promise.all([
      this.prisma.scrimRound.findMany({
        where: {
          scrimId,
          status: "COMPLETED",
          AND: [
            {
              OR: [
                { resultSource: null },
                { resultSource: { not: "PROVISIONAL" } },
              ],
            },
            {
              results: {
                some: { OR: [{ teamId }, { teamIdSnapshot: teamId }] },
              },
            },
          ],
        },
        orderBy: [{ startedAt: "asc" }, { roundNumber: "asc" }],
        select: {
          id: true,
          mapName: true,
          startedAt: true,
          durationSec: true,
          teamCount: true,
          results: {
            where: { OR: [{ teamId }, { teamIdSnapshot: teamId }] },
            select: {
              placement: true,
              kills: true,
              deaths: true,
              points: true,
            },
          },
          playerResults: {
            where: { teamId },
            orderBy: [{ kills: "desc" }, { damage: "desc" }],
          },
        },
      }),
      this.prisma.scrimMember.findMany({
        where: { scrimId, teamId },
        select: {
          userId: true,
          user: {
            select: {
              username: true,
              pubgAccounts: { select: { playerId: true } },
            },
          },
        },
      }),
      this.playerIdsOf(userId),
    ]);

    // 개인 기록 → 사이트 닉네임. 유저와 이어지지 않은 기록은 계정 ID 로 잇는다
    const nameByUser = new Map(members.map((m) => [m.userId, m.user.username]));
    const userByPlayer = new Map(
      members.flatMap((m) =>
        m.user.pubgAccounts
          .filter((account) => !!account.playerId)
          .map((account) => [account.playerId as string, m.userId] as const),
      ),
    );
    const rule = membership.scrim.pointRule as Parameters<
      typeof pointBreakdown
    >[0]["rule"];

    const matches = rounds.map((round, index) => {
      const result = round.results[0];
      const players = round.playerResults.map((player) => {
        const owner =
          player.userId ?? userByPlayer.get(player.playerId) ?? null;
        return {
          userId: owner,
          name: (owner && nameByUser.get(owner)) ?? player.playerName,
          playerName: player.playerName,
          isMe: owner === userId || playerIds.includes(player.playerId),
          kills: player.kills,
          assists: player.assists,
          knocks: player.knocks,
          damage: Math.round(player.damage),
          died: player.died,
          survivedSec: player.survivedSec,
          headshotKills: player.headshotKills,
          longestKill:
            player.longestKill === null ? null : Math.round(player.longestKill),
          revives: player.revives,
          heals: player.heals,
          boosts: player.boosts,
          moveDistance: player.moveDistance,
          killPlace: player.killPlace,
        };
      });
      return {
        id: round.id,
        /** 내 팀이 치른 순서(1부터) */
        no: index + 1,
        mapName: round.mapName,
        startedAt: round.startedAt,
        durationSec: round.durationSec,
        teamCount: round.teamCount,
        placement: result?.placement ?? 0,
        teamKills: result?.kills ?? 0,
        teamDeaths: result?.deaths ?? 0,
        points: result?.points ?? 0,
        breakdown: pointBreakdown({
          points: result?.points ?? 0,
          kills: result?.kills ?? 0,
          placement: result?.placement ?? 0,
          mapName: round.mapName,
          rule,
        }),
        me: players.find((player) => player.isMe) ?? null,
        players,
      };
    });

    // 최근 판이 위로
    return { teamName: membership.teamName, matches: matches.reverse() };
  }

  /**
   * 프로필 요약.
   *
   * 배그는 "승률"보다 평균 순위·평균 킬이 실력을 더 잘 드러낸다.
   * 표본이 적을 때 평균은 쉽게 흔들리므로 판수를 함께 내보낸다.
   *
   * 배틀로얄과 킬내기는 순위의 의미가 달라(16팀 중 3위 ≠ 2팀 중 1위)
   * 평균 순위는 배틀로얄만 센다.
   */
  private summarize(items: PubgHistoryItem[]) {
    const battleRoyale = items.filter((item) => item.mode === "BATTLE_ROYALE");
    // 벽킬내기는 팀이 하나라 늘 1위가 된다. 겨루기 킬내기 승수·전수에 섞으면
    // 목표에 실패한 판까지 「승」으로 세므로 따로 센다.
    const killMatch = items.filter(
      (item) => item.mode === "KILL_MATCH" && !isCoopItem(item),
    );
    const coop = items.filter(isCoopItem);

    const ranked = battleRoyale.filter((item) => item.finalRank !== null);
    const averageRank =
      ranked.length > 0
        ? ranked.reduce((sum, item) => sum + (item.finalRank ?? 0), 0) /
          ranked.length
        : null;

    const rounds = items.reduce((sum, item) => sum + item.rounds, 0);
    const kills = items.reduce((sum, item) => sum + item.totalKills, 0);

    return {
      scrimCount: battleRoyale.length,
      /** 겨루기 킬내기 판수. 벽킬내기는 `coopKillMatchCount` 로 따로 센다. */
      killMatchCount: killMatch.length,
      /** 배틀로얄 최종 순위 평균. 판수가 적으면 크게 흔들린다. */
      averageScrimRank:
        averageRank === null ? null : Math.round(averageRank * 10) / 10,
      /** 라운드당 팀 킬 평균 (두 모드 합산) */
      averageKillsPerRound:
        rounds > 0 ? Math.round((kills / rounds) * 10) / 10 : null,
      /** 킬내기에서 상대 팀을 앞선 횟수 (벽킬내기 제외) */
      killMatchWins: killMatch.filter((item) => item.finalRank === 1).length,
      /** 벽킬내기(협동) 판수 — 진행 중인 판 포함 */
      coopKillMatchCount: coop.length,
      /** 벽킬내기에서 목표를 채운 횟수 */
      coopKillMatchSuccesses: coop.filter(
        (item) => item.coopOutcome === "SUCCESS",
      ).length,
      /** 벽킬내기에서 목표를 못 채운 횟수 */
      coopKillMatchFails: coop.filter((item) => item.coopOutcome === "FAIL")
        .length,
    };
  }
}

/** 전적 요약을 나누는 모드. 벽킬내기는 킬내기와 읽는 법이 달라 따로 둔다 */
export type PubgStatsMode = "ALL" | "BATTLE_ROYALE" | "KILL_MATCH" | "COOP";

/** 한 사람의 판 기록을 모은 요약 — 전적 화면 왼쪽 「전적 요약」 */
export interface PubgPlayerStats {
  /** 개인 기록이 있는 판수(자동 수집한 판) */
  games: number;
  wins: number;
  /** 10위 안(치킨 포함) */
  top10: number;
  averageRank: number | null;
  kills: number;
  deaths: number;
  assists: number;
  kd: number | null;
  kda: number | null;
  averageDamage: number | null;
  averageKills: number | null;
  averageAssists: number | null;
  averageKnocks: number | null;
  averageSurvivedSec: number | null;
  mostKills: number;
  /** 아래는 세부 스탯을 저장하기 시작한 뒤의 판만으로 낸다. 그런 판이 없으면 null */
  headshotRate: number | null;
  longestKill: number | null;
  averageRevives: number | null;
  averageMoveDistance: number | null;
}

type StatRow = {
  mode: Exclude<PubgStatsMode, "ALL">;
  placement: number | null;
  kills: number;
  assists: number;
  knocks: number;
  damage: number;
  died: boolean;
  survivedSec: number;
  headshotKills: number | null;
  longestKill: number | null;
  revives: number | null;
  moveDistance: number | null;
};

const round1 = (value: number) => Math.round(value * 10) / 10;
const round2 = (value: number) => Math.round(value * 100) / 100;

/** 판 기록 묶음 → 요약. 순수 함수라 따로 시험한다 */
export function summarizePlayerRows(rows: StatRow[]): PubgPlayerStats {
  const games = rows.length;
  const sum = (pick: (row: StatRow) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  const kills = sum((row) => row.kills);
  const assists = sum((row) => row.assists);
  const deaths = rows.filter((row) => row.died).length;
  const ranked = rows.filter((row) => (row.placement ?? 0) >= 1);
  // 세부 스탯은 저장하기 시작한 뒤의 판에만 있다. 없는 판을 0으로 치면 평균이 내려간다
  const detailed = rows.filter((row) => row.headshotKills !== null);
  const detailedKills = detailed.reduce((total, row) => total + row.kills, 0);
  const per = (value: number) => (games > 0 ? round1(value / games) : null);

  return {
    games,
    wins: ranked.filter((row) => row.placement === 1).length,
    top10: ranked.filter((row) => (row.placement ?? 99) <= 10).length,
    averageRank:
      ranked.length > 0
        ? round1(
            ranked.reduce((total, row) => total + (row.placement ?? 0), 0) /
              ranked.length,
          )
        : null,
    kills,
    deaths,
    assists,
    // 한 번도 안 죽었으면 0으로 나눌 수 없다 — 킬 수를 그대로 쓴다(전적 사이트 관례)
    kd: games > 0 ? round2(kills / Math.max(1, deaths)) : null,
    kda: games > 0 ? round2((kills + assists) / Math.max(1, deaths)) : null,
    averageDamage:
      games > 0 ? Math.round(sum((row) => row.damage) / games) : null,
    averageKills: per(kills),
    averageAssists: per(assists),
    averageKnocks: per(sum((row) => row.knocks)),
    averageSurvivedSec:
      games > 0 ? Math.round(sum((row) => row.survivedSec) / games) : null,
    mostKills: Math.max(0, ...rows.map((row) => row.kills)),
    headshotRate:
      detailedKills > 0
        ? Math.round(
            (detailed.reduce(
              (total, row) => total + (row.headshotKills ?? 0),
              0,
            ) /
              detailedKills) *
              100,
          )
        : null,
    longestKill:
      detailed.length > 0
        ? Math.round(
            Math.max(0, ...detailed.map((row) => row.longestKill ?? 0)),
          )
        : null,
    averageRevives:
      detailed.length > 0
        ? round1(
            detailed.reduce((total, row) => total + (row.revives ?? 0), 0) /
              detailed.length,
          )
        : null,
    averageMoveDistance:
      detailed.length > 0
        ? Math.round(
            detailed.reduce(
              (total, row) => total + (row.moveDistance ?? 0),
              0,
            ) / detailed.length,
          )
        : null,
  };
}

/** 그 판 점수가 어디서 나왔는지 — 킬·순위(치킨)·사망 감점 */
export function pointBreakdown(input: {
  points: number;
  kills: number;
  placement: number;
  mapName: string | null;
  rule: {
    killPoints?: number;
    placementPoints?: number[];
    chickenPointsByMap?: Record<string, number>;
  } | null;
}) {
  const rule = input.rule ?? {};
  const kill = input.kills * (rule.killPoints ?? 0);
  const placement =
    input.placement === 1 &&
    input.mapName &&
    rule.chickenPointsByMap?.[input.mapName] !== undefined
      ? rule.chickenPointsByMap[input.mapName]
      : input.placement >= 1
        ? (rule.placementPoints?.[input.placement - 1] ?? 0)
        : 0;
  // 나머지는 사망 감점이다(사람마다·탑텐 면제에 따라 달라 따로 다시 계산하지 않는다)
  return { kill, placement, death: input.points - kill - placement };
}
