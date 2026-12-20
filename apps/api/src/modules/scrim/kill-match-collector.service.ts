import { Injectable, Logger, Optional } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { Prisma, PubgPlatform } from "@nexus/database";
import {
  calculateScrimPoints,
  defaultPointRuleForMode,
  findKillMatchGoalWinner,
  isValidPointRule,
} from "@nexus/types";
import { PrismaService } from "../prisma/prisma.service";
import { scrimTeamIdMap } from "./scrim-snapshot.util";
import { RedisService } from "../redis/redis.service";
import { PubgApiService } from "../pubg/pubg-api.service";
import { ConfigService } from "@nestjs/config";
import { ScrimGateway } from "./scrim.gateway";

/**
 * 진행 중인 방을 보는 주기.
 *
 * 예산은 앱 전체 9 req/분이다(`PubgRateLimiterService`, 무료 키 10 에서
 * 마진 1). 닉네임 조회 같은 사용자 대기 호출이 같은 예산을 쓰고,
 * `acquireInteractive` 는 2초만 기다리고 429 를 낸다.
 *
 * 자주 볼 이유가 없다. 점수는 **한 판이 끝나야** 움직인다. 킬내기는 핫드랍
 * 급사가 잦아 판이 짧게 끝나는 편이지만, 그래도 분 단위지 초 단위가 아니다.
 *
 * 늦게 보는 것이 손해도 아니다 — 한 사이클에 못 받아도 다음 사이클에
 * 그때 진행 중이던 판과 그 사이 끝난 판을 **함께** 받는다. 목록 조회가
 * 매치 ID 를 통째로 돌려주므로 놓치는 게 아니라 묶여서 올 뿐이다.
 *
 * 비용은 할 일에 따라 붙는다. 새 판이 없으면 목록 확인 1콜로 끝나
 * 0.33 req/분(4%)이고, 판이 끝난 사이클에만 아래 상한까지 쓴다.
 */
export const TICK_MS = 3 * 60_000;

/**
 * 종료된 방을 보는 주기.
 *
 * 종료 뒤에 새로 들어올 수 있는 건 제한시간 안에 시작해 종료를 넘겨 끝난
 * 경기뿐이고, 그 사이엔 아무도 화면을 보고 있지 않다.
 */
export const POST_CUTOFF_INTERVAL_MS = 10 * 60_000;

/**
 * 한 사이클에 허용하는 PUBG 호출 수.
 *
 * 한 콜만 하면 새 판 하나를 점수에 올리는 데 두 사이클이 든다 — 목록에서
 * ID 를 찾고(1콜), 다음 사이클에 상세를 읽는다(1콜). 5분 주기면 10분이
 * 걸리고, 그 사이 판이 더 끝났으면 한 판씩 차례를 기다린다.
 *
 * 몇 콜을 묶어 쓰면 목록 한 번 + 상세 두 건까지 한 자리에서 끝난다.
 * 3콜 / 3분이면 1 req/분 — 예산의 11% 이고, 그마저 판이 끝난 사이클에만
 * 든다. 몰아 쓰는 순간에도 전역 리미터가 창을 지키므로 사용자 조회를
 * 밀어내지 않는다.
 */
export const MAX_CALLS_PER_CYCLE = 3;

/**
 * 종료 시각이 지난 뒤에도 수집을 이어가는 시간.
 *
 * 제한시간 안에 **시작한** 경기는 종료 시각을 넘겨 끝나고, PUBG 매치 상세는
 * 경기가 끝난 뒤에야 나온다. 종료 즉시 멈추면 마지막 판을 놓친다.
 *
 * 길이는 **예산이 아니라 경기 길이가 정한다.** 비용은 위의 느린 주기가
 * 누르기 때문이다 — 창 전체가 45/10 = 4~5 사이클, 최대 15콜이다.
 * 킬내기는 핫드랍 급사가 잦아 판이 짧게 끝나므로 45분이면 넉넉하다.
 */
export const COLLECT_GRACE_AFTER_CUTOFF_MS = 45 * 60_000;

export interface KillMatchCollectionState {
  roster: {
    teamId: string;
    teamName: string;
    playerId: string;
    platform: PubgPlatform;
  }[];
  cursor: number;
  pending: { id: string; platform: PubgPlatform }[];
  seen: string[];
}

/** 서버가 재시작돼도 참가 계정, 조회 위치와 미처리 경기는 DB에서 복구한다. */
@Injectable()
export class KillMatchCollectorService {
  private readonly logger = new Logger(KillMatchCollectorService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly api: PubgApiService,
    private readonly config: ConfigService,
    // 새 경기를 기록하면 화면에 바로 알린다. 없으면 화면의 15초 새로고침에 맡긴다.
    @Optional() private readonly gateway?: ScrimGateway,
  ) {}

  @Interval(TICK_MS)
  async tick() {
    if (
      !this.api.isEnabled ||
      this.config.get("PUBG_SCRIM_AUTO_COLLECT") === "false"
    )
      return;
    const key = "pubg:timed-collector";
    const token = await this.redis.acquireLock(key, 300_000);
    if (!token) return;
    try {
      const now = new Date();
      // 이번 사이클에 볼 방을 하나 고른다. 고르는 조건이 주기를 정하고,
      // 아래 반복이 그 방에 쓸 수 있는 콜 수를 정한다.
      const target = await this.prisma.scrim.findFirst({
        where: {
          status: "IN_PROGRESS",
          // 종료 + 여유 시간이 지난 방은 더 보지 않는다. 그 뒤로는 새로 들어올
          // 경기가 없고, 계속 읽으면 전역 예산만 쓴다.
          cutoffAt: {
            gt: new Date(now.getTime() - COLLECT_GRACE_AFTER_CUTOFF_MS),
          },
          room: { status: "IN_PROGRESS" },
          // 진행 중이면 매 사이클, 종료 뒤에는 느린 주기로만 본다.
          // 걸러진 방은 후보에서 빠져 진행 중인 방에 차례가 간다.
          OR: [
            { cutoffAt: { gt: now } },
            { lastCollectedAt: null },
            {
              lastCollectedAt: {
                lt: new Date(now.getTime() - POST_CUTOFF_INTERVAL_MS),
              },
            },
          ],
        },
        orderBy: [
          { lastCollectedAt: { sort: "asc", nulls: "first" } },
          { createdAt: "asc" },
        ],
        select: { id: true },
      });
      if (!target) return;

      // 한 사이클에 목록 한 번 + 상세 몇 건까지 이어서 처리한다.
      // 한 콜만 하면 새 판 하나가 점수에 오르는 데 두 사이클이 든다.
      for (let call = 0; call < MAX_CALLS_PER_CYCLE; call++) {
        const more = await this.collectStep(target.id, key, token);
        if (!more) break;
      }
    } catch (error) {
      this.logger.warn((error as Error).message);
    } finally {
      await this.redis.releaseLock(key, token);
    }
  }

  /**
   * PUBG 호출 한 건 — 목록 조회 **또는** 상세 조회 하나.
   *
   * 매번 스크림을 다시 읽는다. 같은 사이클에서 이어 돌 때 앞 단계가 이미
   * `updatedAt` 을 바꿔 놓기 때문에, 들고 있던 값으로 낙관적 잠금을 걸면
   * 두 번째 단계가 제 손으로 쓴 변경에 막힌다.
   *
   * @returns 이번 사이클에 더 할 일이 남았는지
   */
  private async collectStep(
    scrimId: string,
    key: string,
    token: string,
  ): Promise<boolean> {
    const scrim = await this.prisma.scrim.findUnique({
      where: { id: scrimId },
    });
    if (!scrim?.startsAt || !scrim.cutoffAt || !scrim.collectorState)
      return false;
    const state = scrim.collectorState as unknown as KillMatchCollectionState;
    try {
      if (!state.pending.length) {
        const anchors = [...new Set(state.roster.map((p) => p.teamId))].map(
          (teamId) => state.roster.find((p) => p.teamId === teamId)!,
        );
        const account = anchors[state.cursor % anchors.length];
        const ids = await this.api.getPlayerMatchIds(
          account.platform,
          account.playerId,
        );
        state.cursor = (state.cursor + 1) % anchors.length;
        state.pending = [...new Set(ids)]
          .filter((id) => !state.seen.includes(id))
          .map((id) => ({ id, platform: account.platform }));

        if (!(await this.redis.extendLock(key, token, 300_000))) return false;
        await this.prisma.scrim.updateMany({
          where: {
            id: scrim.id,
            status: "IN_PROGRESS",
            updatedAt: scrim.updatedAt,
          },
          data: {
            collectorState: state as unknown as Prisma.InputJsonValue,
            lastCollectedAt: new Date(),
            collectionError: null,
          },
        });
        // 새로 찾은 경기가 있으면 이어서 상세를 읽는다. 없으면 이번 사이클은
        // 여기서 끝 — 더 물어봐야 같은 답이다.
        return state.pending.length > 0;
      }

      const candidate = state.pending[0];
      const detail = await this.api.getMatch(candidate.platform, candidate.id);
      if (!detail)
        throw new Error(
          "경기 상세가 아직 제공되지 않았습니다. 다시 조회합니다.",
        );
      const started = new Date(detail.createdAt);
      if (!Number.isFinite(started.getTime()))
        throw new Error("경기 시작 시각을 확인하지 못했습니다.");
      const rows: {
        teamId: string;
        teamName: string;
        placement: number;
        kills: number;
        deaths: number;
        points: number;
      }[] = [];
      // 우리 팀들이 이 판에서 가장 늦게까지 버틴 시간. 판이 끝난 시각 계산에 쓴다.
      let survivedSeconds: number | undefined;
      if (
        started >= scrim.startsAt &&
        started < scrim.cutoffAt &&
        // 듀오 팀은 듀오 큐로도 돈다. 3인·4인 팀은 스쿼드 큐뿐이다.
        /^(?:squad|duo)(?:-fpp)?$/.test(detail.gameMode)
      ) {
        const rule = isValidPointRule(scrim.pointRule)
          ? scrim.pointRule
          : defaultPointRuleForMode("KILL_MATCH");
        for (const teamId of new Set(state.roster.map((p) => p.teamId))) {
          const members = state.roster.filter((p) => p.teamId === teamId);
          // 팀원 전원이, 팀원끼리만 같은 인게임 팀에 있어야 한다 (듀오 2 · 3인 3 · 스쿼드 4).
          // 자동 매칭으로 외부인이 섞인 매치는 인원이 달라 걸러진다 — 외부인의 킬을 더하지 않는다.
          const team = detail.teams.find(
            (t) =>
              members.length >= 2 &&
              t.playerIds.length === members.length &&
              members.every((p) => t.playerIds.includes(p.playerId)),
          );
          if (!team || team.placement < 1) continue;
          if (team.survivedSeconds !== undefined)
            survivedSeconds = Math.max(
              survivedSeconds ?? 0,
              team.survivedSeconds,
            );
          rows.push({
            teamId,
            teamName: members[0].teamName,
            placement: team.placement,
            kills: team.kills,
            deaths: team.deaths,
            points: calculateScrimPoints(
              team.placement,
              team.kills,
              rule,
              team.deaths,
            ),
          });
        }
      }
      if (!(await this.redis.extendLock(key, token, 300_000))) return false;
      // 이번 단계에서 새 경기를 기록했는지 — 기록했으면 끝난 뒤 화면에 알린다
      let recorded = false;
      await this.prisma.$transaction(async (tx) => {
        // 완료/삭제된 세션에 늦게 돌아온 API 응답을 쓰지 않는다.
        const active = await tx.scrim.updateMany({
          where: {
            id: scrim.id,
            status: "IN_PROGRESS",
            updatedAt: scrim.updatedAt,
          },
          data: { lastCollectedAt: new Date() },
        });
        if (!active.count)
          throw new Error("집계 상태가 바뀌어 다음 차례에 다시 확인합니다.");
        if (rows.length) {
          const exists = await tx.scrimRound.findUnique({
            where: {
              scrimId_pubgMatchId: {
                scrimId: scrim.id,
                pubgMatchId: detail.matchId,
              },
            },
          });
          if (!exists) {
            // 결과 행에 스냅샷 팀을 붙인다 — 방 팀이 지워져도 개인 전적이 남게
            const snapshotIds = await scrimTeamIdMap(tx, scrim.id);
            const last = await tx.scrimRound.aggregate({
              where: { scrimId: scrim.id },
              _max: { roundNumber: true },
            });
            await tx.scrimRound.create({
              data: {
                scrimId: scrim.id,
                roundNumber: (last._max.roundNumber ?? 0) + 1,
                pubgMatchId: detail.matchId,
                startedAt: started,
                // 판이 **실제로 끝난** 시각. 전에는 서버가 기록을 찾은 시각을 넣었는데,
                // 수집은 몇 분씩 늦고 팀 순서도 뒤섞여서 "누가 먼저 목표를 넘겼나"를
                // 가를 수 없었다. 팀 생존 시간 → 매치 길이 → (둘 다 없으면) 지금 순으로 쓴다.
                endedAt: matchEndedAt(
                  started,
                  survivedSeconds,
                  detail.durationSeconds,
                ),
                status: "COMPLETED",
                resultSource: "AUTO",
                results: {
                  create: rows.map((row) => ({
                    ...row,
                    scrimTeamId: row.teamId
                      ? (snapshotIds.get(row.teamId) ?? null)
                      : null,
                  })),
                },
              },
            });
            await tx.scrim.update({
              where: { id: scrim.id },
              data: { totalRounds: { increment: 1 } },
            });
            recorded = true;
          }
        }
        const nextState = {
          ...state,
          pending: state.pending.slice(1),
          seen: [...state.seen, candidate.id],
        };
        await tx.scrim.update({
          where: { id: scrim.id },
          data: {
            collectorState: nextState as unknown as Prisma.InputJsonValue,
            collectionError: null,
          },
        });
      });
      // 전에는 아무도 알리지 않아 화면이 15초 새로고침 때에야 새 판을 보였다.
      // 방송 중에는 그 몇 초가 길다 — 기록한 즉시 스크림 화면에 다시 받으라고 알린다.
      if (recorded && scrim.roomId) {
        this.gateway?.broadcastScrimUpdate(scrim.roomId, "round-completed", {
          scrimId: scrim.id,
        });
      }
      // 알려진 경기를 다 읽었으면 목표 점수 선착을 본다.
      // 남은 경기가 있을 때 보면 안 된다 — 목록은 최신 판부터 오므로, 아직 안 읽은
      // 앞선 판이 감점이면 "넘긴 줄 알았는데 아니었다"가 된다.
      if (scrim.targetScore && state.pending.length <= 1)
        await this.closeOnGoal(scrim.id, scrim.roomId);
      // 남은 경기가 있으면 같은 사이클에서 이어 읽는다.
      return state.pending.length > 1;
    } catch (error) {
      // 한 경기의 지연이 나머지 경기 조회를 막지 않도록 뒤로 보낸다.
      if (state.pending.length > 1) state.pending.push(state.pending.shift()!);
      this.logger.warn(`킬내기 수집 ${scrim.id}: ${(error as Error).message}`);
      if (await this.redis.extendLock(key, token, 300_000))
        await this.prisma.scrim.updateMany({
          where: {
            id: scrim.id,
            status: "IN_PROGRESS",
            updatedAt: scrim.updatedAt,
          },
          data: {
            collectorState: state as unknown as Prisma.InputJsonValue,
            lastCollectedAt: new Date(),
            collectionError: "경기 조회가 지연되어 자동 재시도 중입니다.",
          },
        });
      // 지연은 다음 사이클에 다시 본다. 같은 자리에서 계속 두드리지 않는다.
      return false;
    }
  }

  /**
   * 목표 점수를 넘긴 팀이 나왔으면 종료 시각을 그 순간으로 당긴다.
   *
   * 자동으로 확정하지는 않는다. 다른 팀의 더 이른 판이 뒤늦게 들어와 승자가
   * 바뀔 수 있어서, 시간이 끝났을 때와 똑같이 방장이 결과를 보고 확정한다.
   * 종료 시각만 당겨 두면 그 뒤에 시작한 판은 더 수집하지 않고, 화면은
   * "목표 달성"으로 바뀐다. 당기기만 하고 늘리지는 않는다.
   */
  private async closeOnGoal(scrimId: string, roomId: string | null) {
    const scrim = await this.prisma.scrim.findUnique({
      where: { id: scrimId },
      select: {
        status: true,
        cutoffAt: true,
        targetScore: true,
        rounds: {
          where: { status: "COMPLETED" },
          select: {
            roundNumber: true,
            endedAt: true,
            results: {
              select: {
                teamId: true,
                scrimTeamId: true,
                teamName: true,
                points: true,
              },
            },
          },
        },
      },
    });
    if (!scrim || scrim.status !== "IN_PROGRESS" || !scrim.cutoffAt) return;
    const winner = findKillMatchGoalWinner(
      scrim.rounds.map((round) => ({
        endedAt: round.endedAt,
        roundNumber: round.roundNumber,
        results: round.results.map((result) => ({
          teamKey: result.scrimTeamId ?? result.teamId ?? result.teamName,
          teamName: result.teamName,
          points: result.points,
        })),
      })),
      scrim.targetScore,
    );
    if (!winner?.reachedAt || winner.reachedAt >= scrim.cutoffAt) return;
    const changed = await this.prisma.scrim.updateMany({
      where: { id: scrimId, status: "IN_PROGRESS", cutoffAt: scrim.cutoffAt },
      data: { cutoffAt: winner.reachedAt },
    });
    if (changed.count && roomId) {
      this.logger.log(
        `킬내기 ${scrimId}: ${winner.teamName} 목표 ${scrim.targetScore}점 달성(${winner.total}점)`,
      );
      this.gateway?.broadcastScrimUpdate(roomId, "goal-reached", { scrimId });
    }
  }
}

/** 판이 끝난 시각 = 시작 + 팀 생존 시간(없으면 매치 길이, 그것도 없으면 지금). */
function matchEndedAt(
  started: Date,
  survivedSeconds: number | undefined,
  durationSeconds: number | undefined,
): Date {
  const seconds = survivedSeconds ?? durationSeconds;
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0)
    return new Date();
  return new Date(started.getTime() + seconds * 1000);
}
