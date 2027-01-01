import { Injectable, Logger } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { Prisma, PubgPlatform } from "@nexus/database";
import {
  calculateDetailedMatchPoints,
  needsDetailedPoints,
  TOP10_SURVIVOR_COUNT,
  findTargetReach,
  findCoopTargetReach,
  killMatchIsCoop,
  calculateScrimPoints,
  defaultPointRuleForMode,
  isValidPointRule,
} from "@nexus/types";
import { PrismaService } from "../prisma/prisma.service";
import { RedisService } from "../redis/redis.service";
import { PLAYERS_PER_REQUEST, PubgApiService } from "../pubg/pubg-api.service";
import { ConfigService } from "@nestjs/config";

/**
 * 진행 중인 방을 보는 주기.
 *
 * 예산은 앱 전체 9 req/분이다(`PubgRateLimiterService`, 무료 키 10 에서
 * 마진 1). 닉네임 조회 같은 사용자 대기 호출이 같은 예산을 쓰고,
 * `acquireInteractive` 는 2초만 기다리고 429 를 낸다.
 *
 * 1분마다 본다(사용자 결정 2026-12-21 — 3분이면 판이 끝나고 점수가 오르기까지
 * 너무 오래 걸려 「안 가져온다」로 보였다).
 *
 * 예산을 쓰는 건 **목록 조회뿐이다.** 매치 상세(/matches)는 PUBG 한도에 잡히지
 * 않는다(`PubgApiService.getMatch`). 목록은 모든 팀을 10명씩 묶어 한 번에 받으므로
 * 방 하나가 1분에 쓰는 예산은 `ceil(팀 수 / 10)` 콜 — 보통 1콜이다.
 * 한 사이클이 여러 방을 보되 목록 콜 합이 `LIST_CALLS_PER_TICK` 을 넘지 않는다.
 */
export const TICK_MS = 60_000;

/**
 * 한 사이클(1분)에 모든 방이 함께 쓰는 목록 조회 콜 상한.
 *
 * 9 중 4 — 닉네임 조회 같은 사용자 대기 호출에 절반 넘게(5) 남긴다.
 * 방이 많아 한 사이클에 다 못 보면 가장 오래 안 본 방부터 다음 사이클에 본다.
 */
export const LIST_CALLS_PER_TICK = 4;

/**
 * 한 방에서 한 사이클에 읽는 매치 상세 상한.
 *
 * 상세는 예산을 쓰지 않지만, 한 사이클이 너무 길어지면 다음 사이클과 겹치고
 * 락(5분)을 넘길 수 있다. 1분 사이 한 방에서 끝나는 판은 많아야 팀 수만큼이라
 * 넉넉히 잡는다. 남은 것은 다음 사이클에 이어 읽는다.
 */
export const MAX_DETAILS_PER_ROOM = 12;

/**
 * 팀마다 대표 계정 하나.
 *
 * 정식 팀은 네 계정이 같은 판에 있어야 세므로 한 계정의 목록만 봐도 그 팀의 판을
 * 모두 찾는다. 시험 팀(봇을 채운 팀)도 사람 계정이 모두 같은 판에 있어야 한다.
 */
export function killMatchAnchors<T extends { teamId: string }>(
  roster: T[],
): T[] {
  return [...new Set(roster.map((p) => p.teamId))].map((teamId) =>
    roster.find((p) => p.teamId === teamId)!,
  );
}

/** 이 방의 목록 조회 한 번에 드는 예산(플랫폼마다 10명씩 끊는다). */
export function listCallsFor(roster: { teamId: string; platform: string }[]) {
  const anchors = killMatchAnchors(roster);
  let calls = 0;
  for (const platform of new Set(anchors.map((p) => p.platform)))
    calls += Math.ceil(
      anchors.filter((p) => p.platform === platform).length /
        PLAYERS_PER_REQUEST,
    );
  return calls;
}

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
 * 「마지막 조회로부터 주기가 지났나」를 볼 때 봐주는 오차.
 *
 * 사이클은 정확히 60초 간격이 아니고, `lastCollectedAt` 은 사이클 시작보다 조금
 * 늦게 찍힌다. 오차 없이 비교하면 59.5초 < 60초로 걸러져 종료된 방이 **2분에
 * 한 번**만 보였다.
 */
export const INTERVAL_SLACK_MS = 15_000;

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
  /** 예전에 한 팀씩 돌아가며 볼 때 쓰던 위치. 지금은 모든 팀을 한 번에 봐서 안 쓴다 */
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
      // 이번 사이클에 볼 방들 — 가장 오래 안 본 방부터. 방마다 목록 1콜 이상이라
      // 상한만큼만 뽑는다.
      const targets = await this.prisma.scrim.findMany({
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
                lt: new Date(
                  now.getTime() - POST_CUTOFF_INTERVAL_MS + INTERVAL_SLACK_MS,
                ),
              },
            },
          ],
        },
        orderBy: [
          { lastCollectedAt: { sort: "asc", nulls: "first" } },
          { createdAt: "asc" },
        ],
        select: { id: true, collectorState: true },
        take: LIST_CALLS_PER_TICK,
      });

      let budget = LIST_CALLS_PER_TICK;
      for (const [index, target] of targets.entries()) {
        const state =
          target.collectorState as unknown as KillMatchCollectionState | null;
        const cost = state ? listCallsFor(state.roster) : 0;
        // 예산이 모자라면 이번 사이클은 여기까지. 이 방이 가장 오래 안 본 방으로
        // 남아 다음 사이클 맨 앞에 온다. 첫 방은 크더라도(40팀 넘게) 본다 — 안 그러면
        // 그 방은 영영 차례가 안 온다.
        if (index > 0 && cost > budget) break;
        budget -= cost;
        if (!(await this.collectRoom(target.id, key, token))) break;
      }
    } catch (error) {
      this.logger.warn((error as Error).message);
    } finally {
      await this.redis.releaseLock(key, token);
    }
  }

  /**
   * 방 하나를 본다 — 목록 한 번으로 새 판을 찾고, 읽을 판을 이어서 다 읽는다.
   *
   * @returns 락을 지켰는지. false 면 이번 사이클을 멈춘다
   */
  private async collectRoom(
    scrimId: string,
    key: string,
    token: string,
  ): Promise<boolean> {
    const pending = await this.listStep(scrimId, key, token);
    if (pending === null) return false;
    // 실패한 판은 뒤로 돌리므로, 처음 쌓인 개수만큼만 시도해 같은 판을
    // 한 사이클에 두 번 두드리지 않는다.
    const attempts = Math.min(MAX_DETAILS_PER_ROOM, pending);
    for (let i = 0; i < attempts; i++) {
      const result = await this.detailStep(scrimId, key, token);
      if (result === "lost") return false;
      if (result === "empty") break;
    }
    return true;
  }

  /**
   * 목록 조회 — 모든 팀 대표 계정의 최근 판을 묶어서 한 번에 받는다.
   *
   * 예전에는 1분에 한 팀씩 돌아가며 봐서 4팀이면 우리 팀 판이 잡히는 데 최대 4분이
   * 걸렸다. 이제 10팀까지는 1콜로 모든 팀을 매분 본다.
   *
   * @returns 읽을 판 수. 락을 잃었으면 null
   */
  private async listStep(
    scrimId: string,
    key: string,
    token: string,
  ): Promise<number | null> {
    const scrim = await this.prisma.scrim.findUnique({
      where: { id: scrimId },
    });
    if (!scrim?.startsAt || !scrim.cutoffAt || !scrim.collectorState) return 0;
    const state = scrim.collectorState as unknown as KillMatchCollectionState;
    const anchors = killMatchAnchors(state.roster);
    // 전원이 테스트 봇인 방은 조회할 계정이 없다 — 수집할 것도 없다.
    if (anchors.length === 0) return 0;
    let error: string | null = null;
    try {
      const known = new Set([...state.seen, ...state.pending.map((p) => p.id)]);
      for (const platform of new Set(anchors.map((p) => p.platform))) {
        const lists = await this.api.getPlayersMatchIds(
          platform,
          anchors.filter((p) => p.platform === platform).map((p) => p.playerId),
        );
        for (const ids of lists.values())
          for (const id of ids) {
            if (known.has(id)) continue;
            known.add(id);
            state.pending.push({ id, platform });
          }
      }
    } catch (e) {
      // 목록을 못 받아도 이미 쌓인 판은 읽는다.
      error = "경기 조회가 지연되어 자동 재시도 중입니다.";
      this.logger.warn(`킬내기 목록 ${scrim.id}: ${(e as Error).message}`);
    }
    if (!(await this.redis.extendLock(key, token, 300_000))) return null;
    await this.prisma.scrim.updateMany({
      where: {
        id: scrim.id,
        status: "IN_PROGRESS",
        updatedAt: scrim.updatedAt,
      },
      data: {
        collectorState: state as unknown as Prisma.InputJsonValue,
        lastCollectedAt: new Date(),
        collectionError: error,
      },
    });
    return state.pending.length;
  }

  /**
   * 상세 조회 한 건 — 읽을 판 맨 앞 하나를 점수로 올린다.
   *
   * 매번 스크림을 다시 읽는다. 같은 사이클에서 이어 돌 때 앞 단계가 이미
   * `updatedAt` 을 바꿔 놓기 때문에, 들고 있던 값으로 낙관적 잠금을 걸면
   * 두 번째 단계가 제 손으로 쓴 변경에 막힌다.
   *
   * @returns done 처리함 · retry 지연이라 뒤로 돌림 · empty 읽을 판 없음 · lost 락 잃음
   */
  private async detailStep(
    scrimId: string,
    key: string,
    token: string,
  ): Promise<"done" | "retry" | "empty" | "lost"> {
    const scrim = await this.prisma.scrim.findUnique({
      where: { id: scrimId },
      include: { room: { select: { killMatchWinRule: true } } },
    });
    if (!scrim?.startsAt || !scrim.cutoffAt || !scrim.collectorState)
      return "empty";
    // 아래 트랜잭션 안(콜백)에서는 null 검사가 이어지지 않아 값으로 잡아 둔다
    const cutoffMs = scrim.cutoffAt.getTime();
    const state = scrim.collectorState as unknown as KillMatchCollectionState;
    if (!state.pending.length) return "empty";
    try {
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
        /** 팀 딜 합계 — 매치 기록 표의 딜 칸에 쓴다 */
        damage: number;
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
        // 벽킬내기처럼 누가·언제 죽었는지가 점수를 바꾸는 규칙은 판 전체 생존 시간이 필요하다
        const detailed = needsDetailedPoints(rule);
        const everyoneSurvivedSec = detail.teams.flatMap((t) =>
          (t.players ?? []).map((player) => player.survivedSec),
        );
        // 탑텐 면제 — 죽은 순간 판에 살아 있던 사람(본인 포함)이 10명 이하
        const deathExempt = (player: { died: boolean; survivedSec: number }) =>
          !!rule.top10SurvivorNoDeathPenalty &&
          player.died &&
          everyoneSurvivedSec.filter((sec) => sec >= player.survivedSec)
            .length <= TOP10_SURVIVOR_COUNT;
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
              deathExempt: deathExempt(player),
              survivedSec: player.survivedSec,
              headshotKills: player.headshotKills,
              longestKill: player.longestKill,
              revives: player.revives,
              heals: player.heals,
              boosts: player.boosts,
              moveDistance: player.moveDistance,
              killPlace: player.killPlace || null,
              teamKills: player.teamKills,
              deathType: player.deathType,
            });
          }
          const userIdOf = (playerId: string) =>
            members.find((p) => p.playerId === playerId)?.userId ?? null;
          rows.push({
            teamId,
            teamName: members[0].teamName,
            placement: team.placement,
            kills,
            deaths,
            points: detailed
              ? calculateDetailedMatchPoints({
                  placement: team.placement,
                  kills,
                  mapName: detail.mapName,
                  players: ours.map((player) => ({
                    userId: userIdOf(player.playerId),
                    died: player.died,
                    survivedSec: player.survivedSec,
                    damage: player.damage,
                  })),
                  everyoneSurvivedSec,
                  rule,
                }).points
              : calculateScrimPoints(team.placement, kills, rule, deaths),
            damage: ours.reduce((sum, player) => sum + player.damage, 0),
            // 이 팀이 판을 끝낸 시각 = 시작 + 가장 오래 산 팀원.
            // 목표 선착에서 「누가 먼저 닿았나」를 이 값으로 가른다.
            finishedAt: new Date(
              started.getTime() +
                Math.max(0, ...ours.map((p) => p.survivedSec)) * 1000,
            ),
          });
        }
      }
      if (!(await this.redis.extendLock(key, token, 300_000))) return "lost";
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
                mapName: detail.mapName || null,
                durationSec: detail.durationSec || null,
                teamCount: detail.teams.length || null,
                participantCount: detail.participantCount || null,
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
              // 벽킬내기(협동)는 팀끼리 겨루지 않고 모든 팀 점수를 합쳐 목표에 닿는다
              const earliest = killMatchIsCoop(scrim.room?.killMatchWinRule)
                ? (findCoopTargetReach(all, scrim.targetPoints) ?? Infinity)
                : Math.min(
                    ...findTargetReach(all, scrim.targetPoints).values(),
                  );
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
      return "done";
    } catch (error) {
      // 한 경기의 지연이 나머지 경기 조회를 막지 않도록 뒤로 보낸다.
      if (state.pending.length > 1) state.pending.push(state.pending.shift()!);
      this.logger.warn(`킬내기 수집 ${scrim.id}: ${(error as Error).message}`);
      if (!(await this.redis.extendLock(key, token, 300_000))) return "lost";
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
      // 같은 판은 다음 사이클에 다시 본다. 남은 다른 판은 이어서 읽는다.
      return "retry";
    }
  }
}
