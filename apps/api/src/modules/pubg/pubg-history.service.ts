import { ForbiddenException, Injectable } from "@nestjs/common";
import { findCoopTargetReach, type PubgGameMode } from "@nexus/types";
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
      throw new ForbiddenException("이 유저는 내전 전적을 공개하지 않습니다.");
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
