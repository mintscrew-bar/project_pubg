import { Injectable, Logger } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { Prisma, PubgPlatform } from "@nexus/database";
import {
  findTargetReach,
  calculateScrimPoints,
  defaultPointRuleForMode,
  isValidPointRule,
} from "@nexus/types";
import { PrismaService } from "../prisma/prisma.service";
import { RedisService } from "../redis/redis.service";
import { PubgApiService } from "../pubg/pubg-api.service";
import { ConfigService } from "@nestjs/config";

/**
 * 진행 중인 방을 보는 주기.
 *
 * 예산은 앱 전체 9 req/분이다(`PubgRateLimiterService`, 무료 키 10 에서
 * 마진 1). 닉네임 조회 같은 사용자 대기 호출이 같은 예산을 쓰고,
 * `acquireInteractive` 는 2초만 기다리고 429 를 낸다.
 *
 * 1분마다 본다(사용자 결정 2026-12-21 — 3분이면 판이 끝나고 점수가 오르기까지
 * 너무 오래 걸려 「안 가져온다」로 보였다). 한 사이클은 방 하나만 보므로 방이
 * 몇 개든 앱 전체 소비는 사이클 상한(3콜)/분 = 예산의 1/3 을 넘지 않는다.
 *
 * 늦게 보는 것이 손해도 아니다 — 한 사이클에 못 받아도 다음 사이클에
 * 그때 진행 중이던 판과 그 사이 끝난 판을 **함께** 받는다. 목록 조회가
 * 매치 ID 를 통째로 돌려주므로 놓치는 게 아니라 묶여서 올 뿐이다.
 *
 * 비용은 할 일에 따라 붙는다. 새 판이 없으면 목록 확인 1콜로 끝나
 * 1 req/분(11%)이고, 판이 끝난 사이클에만 아래 상한까지 쓴다.
 */
export const TICK_MS = 60_000;

/**
 * 팀이 판 끝나자마자 직접 적은 수기(임시) 결과의 `ScrimRound.resultSource`.
 * 진짜 기록(AUTO)이 들어오면 지우고 바꾼다 — `ScrimService.addProvisionalResult` 참고.
 */
export const PROVISIONAL_SOURCE = "PROVISIONAL";

/**
 * 종료된 방을 보는 주기.
 *
 * 종료 뒤에 새로 들어올 수 있는 건 제한시간 안에 시작해 종료를 넘겨 끝난
 * 경기뿐이다. 그래도 그 판이 우승을 가르므로 진행 중과 같은 1분으로 본다
 * (사용자 결정 2026-12-21 — 예전 10분은 결과 확인을 너무 늦췄다).
 */
export const POST_CUTOFF_INTERVAL_MS = TICK_MS;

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
 * 길이는 **예산이 아니라 경기 길이가 정한다.** 종료 직전에 시작한 판이 끝까지
 * 가면 25~30분, PUBG 공개 API 반영이 10~15분 더 걸린다(2026-12-21 실측).
 * 그래서 60분. 이 시간이 지나면 결과를 자동으로 확정한다.
 */
export const COLLECT_GRACE_AFTER_CUTOFF_MS = 60 * 60_000;

/**
 * 모든 팀장이 「마지막 판 끝남」을 누른 뒤 기다리는 시간.
 *
 * 끝난 판이 PUBG 공개 API 에 올라오기까지 10~15분이 걸린다. 그만큼 더 받아 본 뒤
 * 확정한다 — 그래서 모두가 일찍 끝내면 60분을 다 기다리지 않아도 된다.
 */
export const FINISH_CONFIRM_LAG_MS = 20 * 60_000;

/**
 * 킬내기 결과를 자동 확정하는 시각.
 *
 * - 기본: 종료 + 60분 (`COLLECT_GRACE_AFTER_CUTOFF_MS`)
 * - 모든 팀이 「마지막 판 끝남」을 눌렀으면: 마지막으로 누른 시각 + 20분 중 이른 쪽
 *
 * @param finishedAt 팀마다 끝남을 누른 시각. 봇 팀장 팀은 종료 시각으로 넣는다
 */
export function killMatchFinalizeAt(
  cutoffAt: Date,
  teamIds: string[],
  finishedAt: Record<string, string | undefined>,
): Date {
  const hard = cutoffAt.getTime() + COLLECT_GRACE_AFTER_CUTOFF_MS;
  if (!teamIds.length || teamIds.some((id) => !finishedAt[id])) {
    return new Date(hard);
  }
  const lastPressed = Math.max(
    cutoffAt.getTime(),
    ...teamIds.map((id) => Date.parse(finishedAt[id]!)),
  );
  return new Date(Math.min(hard, lastPressed + FINISH_CONFIRM_LAG_MS));
}

export interface KillMatchCollectionState {
  roster: {
    teamId: string;
    teamName: string;
    playerId: string;
    platform: PubgPlatform;
    /** 이 계정을 등록한 유저 — 개인 기록을 유저와 잇는다. 예전에 시작한 방에는 없다 */
    userId?: string;
  }[];
  cursor: number;
  /** 팀장이 「마지막 판 끝남」을 누른 시각 (teamId → ISO). 종료 뒤에만 받는다 */
  finished?: Record<string, string>;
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
    // 아래 트랜잭션 안(콜백)에서는 null 검사가 이어지지 않아 값으로 잡아 둔다
    const cutoffMs = scrim.cutoffAt.getTime();
    const state = scrim.collectorState as unknown as KillMatchCollectionState;
    try {
      if (!state.pending.length) {
        const anchors = [...new Set(state.roster.map((p) => p.teamId))].map(
          (teamId) => state.roster.find((p) => p.teamId === teamId)!,
        );
        // 전원이 테스트 봇인 방은 조회할 계정이 없다 — 수집할 것도 없다.
        if (anchors.length === 0) return false;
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
        finishedAt: Date;
      }[] = [];
      // 팀 합계의 재료가 된 개인 기록 — 「그 팀에서 누가 몇 킬」을 보여주는 데 쓴다
      const playerRows: Omit<
        Prisma.ScrimPlayerResultCreateManyInput,
        "roundId"
      >[] = [];
      // 정식 팀은 스쿼드 판만 센다. 봇을 채운 시험 팀(관리자 1인 테스트방)은
      // 혼자 솔로·듀오로 돌려 봐도 수집을 확인할 수 있게 모든 인원 모드를 받는다.
      const squadMatch = /^squad(?:-fpp)?$/.test(detail.gameMode);
      const anySizeMatch = /^(?:solo|duo|squad)(?:-fpp)?$/.test(
        detail.gameMode,
      );
      if (
        started >= scrim.startsAt &&
        started < scrim.cutoffAt &&
        anySizeMatch
      ) {
        const rule = isValidPointRule(scrim.pointRule)
          ? scrim.pointRule
          : defaultPointRuleForMode("KILL_MATCH");
        for (const teamId of new Set(state.roster.map((p) => p.teamId))) {
          const members = state.roster.filter((p) => p.teamId === teamId);
          // 수집 명단에서 봇을 빼서 네 명이 안 되는 팀 = 봇을 채운 시험 팀
          const botFilled = members.length < 4;
          if (!botFilled && !squadMatch) continue;
          // 정식 팀: 네 계정이 모두 같은 인게임 스쿼드에 있어야 한다. 외부인의 킬을 더하지 않는다.
          // 시험 팀: 사람 계정이 모두 한 인게임 팀에 있으면 된다(나머지 자리는 아무나).
          const team = detail.teams.find((t) =>
            botFilled
              ? members.every((p) => t.playerIds.includes(p.playerId))
              : t.playerIds.length === 4 &&
                members.length === 4 &&
                members.every((p) => t.playerIds.includes(p.playerId)),
          );
          if (!team || team.placement < 1) continue;
          // 시험 팀은 같은 팀에 섞인 모르는 사람의 기록을 빼고 우리 계정 기록만 센다
          const ours = botFilled
            ? (team.players ?? []).filter((player) =>
                members.some((p) => p.playerId === player.playerId),
              )
            : (team.players ?? []);
          const kills = botFilled
            ? ours.reduce((sum, player) => sum + player.kills, 0)
            : team.kills;
          const deaths = botFilled
            ? ours.filter((player) => player.died).length
            : team.deaths;
          for (const player of ours) {
            playerRows.push({
              teamId,
              userId:
                members.find((p) => p.playerId === player.playerId)?.userId ??
                null,
              playerId: player.playerId,
              playerName: player.name,
              kills: player.kills,
              assists: player.assists,
              knocks: player.knocks,
              damage: player.damage,
              died: player.died,
              survivedSec: player.survivedSec,
            });
          }
          rows.push({
            teamId,
            teamName: members[0].teamName,
            placement: team.placement,
            kills,
            deaths,
            points: calculateScrimPoints(team.placement, kills, rule, deaths),
            // 이 팀이 판을 끝낸 시각 = 시작 + 가장 오래 산 팀원.
            // 목표 선착에서 「누가 먼저 닿았나」를 이 값으로 가른다.
            finishedAt: new Date(
              started.getTime() +
                Math.max(0, ...ours.map((p) => p.survivedSec)) * 1000,
            ),
          });
        }
      }
      if (!(await this.redis.extendLock(key, token, 300_000))) return false;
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
            const last = await tx.scrimRound.aggregate({
              where: { scrimId: scrim.id },
              _max: { roundNumber: true },
            });
            const round = await tx.scrimRound.create({
              data: {
                scrimId: scrim.id,
                roundNumber: (last._max.roundNumber ?? 0) + 1,
                pubgMatchId: detail.matchId,
                startedAt: started,
                endedAt: new Date(),
                status: "COMPLETED",
                resultSource: "AUTO",
                results: { create: rows },
              },
            });
            // 이 판에 기록이 잡힌 팀마다 수기 결과 하나를 진짜 기록으로 바꾼다.
            // 판이 시작된 뒤 적은 것 중 가장 이른 것 = 이 판을 보고 적은 것이다.
            for (const row of rows) {
              const provisional = await tx.scrimRound.findFirst({
                where: {
                  scrimId: scrim.id,
                  resultSource: PROVISIONAL_SOURCE,
                  createdAt: { gte: started },
                  results: { some: { teamId: row.teamId } },
                },
                orderBy: { createdAt: "asc" },
                select: { id: true },
              });
              if (provisional)
                await tx.scrimRound.delete({ where: { id: provisional.id } });
            }
            if (playerRows.length) {
              await tx.scrimPlayerResult.createMany({
                data: playerRows.map((row) => ({ ...row, roundId: round.id })),
                skipDuplicates: true,
              });
            }
            await tx.scrim.update({
              where: { id: scrim.id },
              data: { totalRounds: { increment: 1 } },
            });
            // 목표 선착 — 누군가 목표에 닿았으면 그 시각에 킬내기를 끝낸다.
            // 마감을 도달 시각으로 당기면, 그 뒤에 시작한 판은 더 세지 않고
            // 화면은 「종료」로 바뀌어 방장이 확정할 수 있다. 다른 팀의 더 이른
            // 도달이 늦게 들어오면 다음 기록 때 마감이 더 앞으로 당겨진다.
            if (scrim.targetPoints) {
              const all = await tx.scrimTeamResult.findMany({
                where: { round: { scrimId: scrim.id } },
                select: { teamId: true, points: true, finishedAt: true },
              });
              const reach = findTargetReach(all, scrim.targetPoints);
              const earliest = Math.min(...reach.values());
              if (Number.isFinite(earliest) && earliest < cutoffMs) {
                await tx.scrim.update({
                  where: { id: scrim.id },
                  data: { cutoffAt: new Date(earliest) },
                });
              }
            }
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
}
