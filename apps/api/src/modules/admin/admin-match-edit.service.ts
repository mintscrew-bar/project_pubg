import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { AdminAction, MedalReason } from "@nexus/database";
import { PrismaService } from "../prisma/prisma.service";
import { RankingService } from "../ranking/ranking.service";
import { MatchMedalService } from "../medal/match-medal.service";
import { MedalService } from "../medal/medal.service";
import { TasksService } from "../tasks/tasks.service";
import { resolveWinnerSlot } from "../match/match-roster.util";

/** 수정·삭제 판단에 쓰는 매치 필드 */
const EDIT_MATCH_SELECT = {
  id: true,
  isInternal: true,
  status: true,
  roomId: true,
  roomName: true,
  round: true,
  bracketRound: true,
  seriesId: true,
  riotMatchId: true,
  completedAt: true,
  teamAId: true,
  teamBId: true,
  teamAIdSnapshot: true,
  teamBIdSnapshot: true,
  teamAName: true,
  teamBName: true,
  winnerId: true,
  winnerIdSnapshot: true,
  winnerName: true,
  series: { select: { id: true, bestOf: true } },
} as const;

type EditMatch = {
  id: string;
  isInternal: boolean;
  status: string;
  roomId: string | null;
  roomName: string | null;
  round: number | null;
  bracketRound: string | null;
  seriesId: string | null;
  riotMatchId: string | null;
  completedAt: Date | null;
  teamAId: string | null;
  teamBId: string | null;
  teamAIdSnapshot: string | null;
  teamBIdSnapshot: string | null;
  teamAName: string | null;
  teamBName: string | null;
  winnerId: string | null;
  winnerIdSnapshot: string | null;
  winnerName: string | null;
  series: { id: string; bestOf: number } | null;
};

/**
 * 관리자 내전 기록 정정 — 잘못된 매치 삭제, 승패 수정.
 *
 * 전적·승률·라인 기록·클랜 랭킹은 매치 기록에서 유저별로 다시 계산하는 구조라
 * (ranking.service updateRanking), 고친 뒤 그 판 참가자만 다시 계산하면 맞아진다.
 * 메달은 원장에 이미 들어가 있으므로 회수 줄을 따로 남겨 되돌린다.
 */
@Injectable()
export class AdminMatchEditService {
  private readonly logger = new Logger(AdminMatchEditService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rankingService: RankingService,
    private readonly matchMedals: MatchMedalService,
    private readonly medalService: MedalService,
    private readonly tasksService: TasksService,
  ) {}

  /**
   * 무효 매치를 통째로 지운다.
   *
   * 1. 그 판으로 지급된 메달을 전부 회수한다(메달 무효 처리 — 이후 정산에서도 빠진다).
   * 2. 매치와 딸린 기록(참가자·로스터·투표·칭찬 등, onDelete: Cascade)을 지운다.
   * 3. 참가자 전적·랭킹·챔피언 통계를 다시 계산한다.
   */
  async deleteMatch(matchId: string, adminId: string, memo: string) {
    const match = await this.loadMatch(matchId);
    await this.assertNotAdvanced(match, "삭제");

    // 매치가 지워지면 로스터도 같이 지워지므로, 다시 계산할 사람을 먼저 모아 둔다.
    const userIds = await this.rosterUserIds(matchId);

    // 메달 회수 — 무효 기록(medal_match_voids)은 matchId 문자열로만 남아 매치를 지워도 유지된다.
    const medal = await this.matchMedals.voidMatch(
      matchId,
      adminId,
      `[매치 삭제] ${memo}`,
    );

    await this.prisma.$transaction(async (tx) => {
      // 신고의 매치 연결은 onDelete 지정이 없어 끊어 두고 지운다(신고 자체는 남긴다).
      await tx.userReport.updateMany({
        where: { matchId },
        data: { matchId: null },
      });
      await tx.match.delete({ where: { id: matchId } });

      // 지운 뒤에도 복구 판단을 할 수 있게 핵심 정보를 감사 로그에 남긴다.
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.MATCH_DELETE,
          targetType: "match",
          targetId: matchId,
          details: {
            memo,
            roomId: match.roomId,
            roomName: match.roomName,
            bracketRound: match.bracketRound,
            teamA: match.teamAName,
            teamB: match.teamBName,
            winner: match.winnerName,
            riotMatchId: match.riotMatchId,
            completedAt: match.completedAt?.toISOString() ?? null,
            participants: userIds,
            medalClawed: medal.clawed,
          },
        },
      });
    });

    await this.recomputeFor(userIds, { championStats: true });
    return {
      ok: true,
      medalClawed: medal.clawed,
      affectedUsers: userIds.length,
    };
  }

  /**
   * 승패를 반대로 고친다. 이긴 팀을 상대 팀으로 바꾼다.
   *
   * 메달: 잘못 이긴 쪽이 받은 승리 메달은 회수하고, 실제로 이긴 쪽에는 승리 메달을 준다.
   * MVP·ACE 는 Riot 기록(참가자 win)으로 정하므로 건드리지 않는다.
   */
  async changeWinner(
    matchId: string,
    winnerSlot: "A" | "B",
    adminId: string,
    memo: string,
  ) {
    const match = await this.loadMatch(matchId);
    if (match.status !== "COMPLETED") {
      throw new BadRequestException("끝난 경기만 승패를 수정할 수 있습니다.");
    }
    const currentSlot = resolveWinnerSlot(match);
    if (currentSlot === winnerSlot) {
      throw new BadRequestException(
        "이미 그 팀이 이긴 것으로 기록돼 있습니다.",
      );
    }
    await this.assertNotAdvanced(match, "승패 수정");

    const next =
      winnerSlot === "A"
        ? {
            winnerId: match.teamAId,
            winnerIdSnapshot: match.teamAIdSnapshot,
            winnerName: match.teamAName,
          }
        : {
            winnerId: match.teamBId,
            winnerIdSnapshot: match.teamBIdSnapshot,
            winnerName: match.teamBName,
          };
    if (!next.winnerIdSnapshot && !next.winnerId) {
      throw new BadRequestException(
        "그 팀의 정보가 남아 있지 않아 바꿀 수 없습니다.",
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.match.update({ where: { id: matchId }, data: next });
      // 단판 시리즈는 시리즈 승자도 같이 맞춘다(다전제는 assertNotAdvanced 에서 막는다).
      if (match.seriesId && next.winnerId) {
        await tx.matchSeries.update({
          where: { id: match.seriesId },
          data: { winnerId: next.winnerId },
        });
      }
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.MATCH_RESULT_EDIT,
          targetType: "match",
          targetId: matchId,
          details: {
            memo,
            from: match.winnerName,
            to: next.winnerName,
            roomName: match.roomName,
          },
        },
      });
    });

    const medal = await this.fixWinMedals(matchId, winnerSlot, adminId, memo);

    const userIds = await this.rosterUserIds(matchId);
    await this.recomputeFor(userIds, { championStats: false });
    return {
      ok: true,
      winnerName: next.winnerName,
      medalClawed: medal.clawed,
      medalGranted: medal.granted,
    };
  }

  // ── 내부 도우미 ─────────────────────────────────────────────────────────────

  private async loadMatch(matchId: string): Promise<EditMatch> {
    const match = (await this.prisma.match.findUnique({
      where: { id: matchId },
      select: EDIT_MATCH_SELECT,
    })) as EditMatch | null;
    if (!match || !match.isInternal) {
      throw new NotFoundException("게임 기록을 찾을 수 없습니다.");
    }
    return match;
  }

  /**
   * 대진표가 이 판 결과로 이미 다음으로 넘어갔으면 막는다.
   *
   * - 다전제(bestOf > 1) 세트는 시리즈 점수·다음 세트와 얽혀 있어 한 판만 고치면 어긋난다.
   * - 이 판 승자가 같은 방의 더 뒤 라운드 경기에 올라가 있으면, 그 경기를 먼저 정리해야 한다.
   * 방이 지워진 판(roomId 없음)은 대진표가 남아 있지 않아 따질 것이 없다.
   */
  private async assertNotAdvanced(match: EditMatch, label: string) {
    if (match.series && match.series.bestOf > 1) {
      throw new BadRequestException(
        `다전제(${match.series.bestOf}판) 세트는 ${label}할 수 없습니다. 시리즈 점수와 다음 세트가 어긋납니다.`,
      );
    }
    if (!match.roomId || match.round === null || !match.winnerId) return;

    const advanced = await this.prisma.match.count({
      where: {
        roomId: match.roomId,
        id: { not: match.id },
        round: { gt: match.round },
        OR: [{ teamAId: match.winnerId }, { teamBId: match.winnerId }],
      },
    });
    if (advanced > 0) {
      throw new BadRequestException(
        `이 경기의 승자가 이미 다음 라운드에 올라가 있어 ${label}할 수 없습니다. 뒤 경기를 먼저 정리해 주세요.`,
      );
    }
  }

  private async rosterUserIds(matchId: string): Promise<string[]> {
    const rows = await this.prisma.matchRosterSnapshot.findMany({
      where: { matchId, userId: { not: null } },
      select: { userId: true },
    });
    return [...new Set(rows.map((row) => row.userId!))];
  }

  /**
   * 승리 메달을 실제 승자 쪽으로 옮긴다.
   *
   * 사람마다 이 판의 승리 메달 순액(지급 + 정정 회수)을 보고
   * - 진 쪽인데 남아 있으면 → 그만큼 회수
   * - 이긴 쪽인데 없으면 → 예전에 받았다가 회수된 사람은 그 금액을 돌려주고,
   *   한 번도 안 받은 사람은 정상 정산(settleMatch)으로 받게 한다(하루 상한 등 규칙 그대로).
   * 메달 무효 처리된 판은 줄 것도 뺄 것도 없다.
   */
  private async fixWinMedals(
    matchId: string,
    winnerSlot: "A" | "B",
    adminId: string,
    memo: string,
  ): Promise<{ clawed: number; granted: number }> {
    const voided = await this.prisma.medalMatchVoid.findUnique({
      where: { matchId },
      select: { matchId: true },
    });
    if (voided) return { clawed: 0, granted: 0 };

    const roster = await this.prisma.matchRosterSnapshot.findMany({
      where: { matchId, userId: { not: null } },
      select: { userId: true, teamSlot: true },
    });
    const rows = await this.prisma.medalLedger.findMany({
      where: {
        sourceId: matchId,
        userId: { not: null },
        OR: [
          { reason: MedalReason.MATCH_WIN },
          {
            reason: MedalReason.MATCH_VOID,
            metadata: { path: ["kind"], equals: "win-fix" },
          },
        ],
      },
      select: { userId: true, amount: true, reason: true },
    });

    // 사람별 순액과, 처음 받았던 승리 메달 금액(돌려줄 때 쓴다)
    const net = new Map<string, number>();
    const originalWin = new Map<string, number>();
    for (const row of rows) {
      const userId = row.userId!;
      net.set(userId, (net.get(userId) ?? 0) + row.amount);
      if (row.reason === MedalReason.MATCH_WIN && row.amount > 0) {
        originalWin.set(
          userId,
          Math.max(originalWin.get(userId) ?? 0, row.amount),
        );
      }
    }

    // 같은 사람이 여러 번 정정돼도 원장 키가 겹치지 않게 이번 정정의 번호를 붙인다.
    const op = `winfix:${matchId}:${Date.now()}`;
    let clawed = 0;
    let granted = 0;
    let needsSettle = false;

    for (const { userId, teamSlot } of roster) {
      const uid = userId!;
      const balance = net.get(uid) ?? 0;
      if (teamSlot !== winnerSlot && balance > 0) {
        const res = await this.medalService.record({
          userId: uid,
          amount: -balance,
          reason: MedalReason.MATCH_VOID,
          idempotencyKey: `${op}:${uid}`,
          sourceId: matchId,
          allowNegative: true,
          metadata: { kind: "win-fix", matchId, memo, adminId },
        });
        if (!res.duplicated) clawed += balance;
      } else if (teamSlot === winnerSlot && balance <= 0) {
        const restore = originalWin.get(uid);
        if (restore) {
          const res = await this.medalService.record({
            userId: uid,
            amount: restore - balance,
            reason: MedalReason.MATCH_WIN,
            idempotencyKey: `${op}:${uid}`,
            sourceId: matchId,
            metadata: { kind: "win-fix", matchId, memo, adminId },
          });
          if (!res.duplicated) granted += restore - balance;
        } else {
          needsSettle = true;
        }
      }
    }

    // 승리 메달을 한 번도 안 받은 승자 — 원래 정산 규칙(키·상한)으로 받게 한다.
    if (needsSettle) {
      try {
        const settled = await this.matchMedals.settleMatch(matchId);
        granted += settled.granted;
      } catch (error) {
        this.logger.warn(
          `승패 수정 후 메달 정산 실패 matchId=${matchId}: ${error}`,
        );
      }
    }
    return { clawed, granted };
  }

  /**
   * 참가자 전적·랭킹(라인 기록·클랜 랭킹 포함)을 다시 계산한다.
   * 매치를 지운 경우엔 Riot 참가자 기록도 사라졌으니 챔피언 통계도 다시 계산한다.
   * 실패해도 정정 자체는 끝났으므로 경고만 남긴다(관리자 "랭킹 전체 재계산"으로 복구 가능).
   */
  private async recomputeFor(
    userIds: string[],
    opts: { championStats: boolean },
  ) {
    for (const userId of userIds) {
      try {
        await this.rankingService.updateRanking(userId);
        if (opts.championStats) {
          await this.tasksService.runMatchStatsCompute(userId);
        }
      } catch (error) {
        this.logger.warn(`전적 재계산 실패 userId=${userId}: ${error}`);
      }
    }
  }
}
