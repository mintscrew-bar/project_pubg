import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import {
  Prisma,
  RoomStatus,
  ScrimRoundStatus,
  ScrimStatus,
} from "@nexus/database";
import { syncScrimSnapshot } from "./scrim-snapshot.util";
import {
  DEFAULT_PUBG_POINT_RULE,
  calculateScrimPoints,
  defaultPointRuleForMode,
  killMatchPointRule,
  isValidPointRule,
  sortScrimLeaderboard,
  findTargetReach,
  findCoopTargetReach,
  killMatchIsCoop,
  needsDetailedPoints,
  damagePointsOf,
  killMatchUsesTarget,
  KILL_MATCH_TARGET_ONLY_CAP_MINUTES,
  type PubgPointRule,
  type ScrimLeaderboardRow,
} from "@nexus/types";
import { Inject, Optional } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { PrismaService } from "../prisma/prisma.service";
import { isTestBotUser } from "../common/test-bot.util";
import type { RoomProgressScrim } from "../discord/room-progress-panel";
import {
  CreateScrimDto,
  ProvisionalResultDto,
  SubmitRoundResultDto,
} from "./dto";
import {
  COLLECT_GRACE_AFTER_CUTOFF_MS,
  type KillMatchCollectionState,
  killMatchAnchors,
  killMatchFinalizeAt,
  PROVISIONAL_SOURCE,
  TICK_MS,
} from "./kill-match-collector.service";
import { PubgApiService } from "../pubg/pubg-api.service";
import { ConfigService } from "@nestjs/config";

/** 결과를 어디서 받았는지. 자동 수집이 붙기 전에는 전부 수동이다. */
const RESULT_SOURCE_MANUAL = "MANUAL";

/** 한 사람의 누적 기록 */
export interface ScrimPlayerTotal {
  playerId: string;
  playerName: string;
  userId: string | null;
  username: string | null;
  avatar: string | null;
  /** 기록이 있는 판 수 */
  rounds: number;
  kills: number;
  assists: number;
  knocks: number;
  damage: number;
  deaths: number;
  /**
   * 개인 점수 — 킬 점수 + 사망 점수(+ 킬딜내기면 딜 점수).
   * 순위 점수(치킨 보너스)는 팀이 받는 것이라 개인에게 나누지 않는다.
   */
  points: number;
}

/**
 * 개인 기록을 팀별로 묶어 누적한다.
 *
 * 팀 안에서는 개인 점수 → 킬 → 딜량 순으로 줄 세운다.
 */
export function buildTeamPlayers(
  results: {
    teamId: string | null;
    userId: string | null;
    playerId: string;
    playerName: string;
    kills: number;
    assists: number;
    knocks: number;
    damage: number;
    died: boolean;
    /** 탑텐 면제로 감점하지 않은 사망(벽킬내기). 없으면 감점 대상 */
    deathExempt?: boolean;
  }[],
  users: { id: string; username: string; avatar: string | null }[],
  rule: PubgPointRule,
): { teamId: string; players: ScrimPlayerTotal[] }[] {
  const userById = new Map(users.map((user) => [user.id, user]));
  const byTeam = new Map<
    string,
    Map<
      string,
      ScrimPlayerTotal & { deathPenalty: number; damagePoints: number }
    >
  >();
  for (const result of results) {
    if (!result.teamId) continue;
    const team =
      byTeam.get(result.teamId) ??
      new Map<
        string,
        ScrimPlayerTotal & { deathPenalty: number; damagePoints: number }
      >();
    byTeam.set(result.teamId, team);
    const user = result.userId ? userById.get(result.userId) : undefined;
    const total = team.get(result.playerId) ?? {
      playerId: result.playerId,
      playerName: result.playerName,
      userId: result.userId,
      username: user?.username ?? null,
      avatar: user?.avatar ?? null,
      rounds: 0,
      kills: 0,
      assists: 0,
      knocks: 0,
      damage: 0,
      deaths: 0,
      points: 0,
      deathPenalty: 0,
      damagePoints: 0,
    };
    total.rounds += 1;
    total.kills += result.kills;
    total.assists += result.assists;
    total.knocks += result.knocks;
    total.damage += result.damage;
    // 킬딜내기 — 판마다 나머지를 버린 딜 점수를 쌓는다(누적 딜을 나누면 팀 점수와 어긋난다)
    total.damagePoints += damagePointsOf(result.damage, rule);
    if (result.died) total.deaths += 1;
    // 감점은 사람별 값(벽킬내기 −3/−2/−1)이 있으면 그걸로, 탑텐 면제 사망은 0
    if (result.died && !result.deathExempt)
      total.deathPenalty +=
        (result.userId ? rule.deathPointsByUser?.[result.userId] : undefined) ??
        rule.deathPoints ??
        0;
    team.set(result.playerId, total);
  }
  return [...byTeam.entries()].map(([teamId, players]) => ({
    teamId,
    players: [...players.values()]
      .map(({ deathPenalty, damagePoints, ...player }) => ({
        ...player,
        damage: Math.round(player.damage),
        points: player.kills * rule.killPoints + deathPenalty + damagePoints,
      }))
      .sort(
        (a, b) =>
          b.points - a.points || b.kills - a.kills || b.damage - a.damage,
      ),
  }));
}

/** 수기 결과 중복으로 보는 시간 — 같은 팀·같은 순위가 이 안에 또 오면 막는다 */
const PROVISIONAL_DUPLICATE_MS = 2 * 60_000;

@Injectable()
export class ScrimService {
  private readonly logger = new Logger(ScrimService.name);

  /** 디스코드 봇 (선택 의존). 봇이 꺼져 있어도 스크림은 굴러가야 한다. */
  private readonly discordBot?: {
    updateRoomNotification: (roomId: string) => Promise<void>;
    setScrimProgressProvider?: (
      provider: (roomId: string) => Promise<RoomProgressScrim | null>,
    ) => void;
  };

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject("DISCORD_BOT_SERVICE") discordBot?: any,
    @Optional() private readonly pubgApi?: PubgApiService,
    @Optional() private readonly config?: ConfigService,
  ) {
    this.discordBot = discordBot;
    // 디스코드 공지 패널이 순위를 그릴 수 있게 넘겨준다. 순위 규칙(SUPER 동점
    // 처리 등)을 봇 쪽에서 다시 짜면 웹 리더보드와 어긋난다.
    this.discordBot?.setScrimProgressProvider?.((roomId) =>
      this.getDiscordProgress(roomId),
    );
  }

  /**
   * 스크림 생성.
   *
   * 팀 편성이 끝난 배그 배틀로얄 방에서만 만들 수 있다. 팀이 없으면
   * 라운드 결과를 어느 팀에 붙일지가 없어 리더보드가 성립하지 않는다.
   */
  async createScrim(hostId: string, roomId: string, dto: CreateScrimDto) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: { teams: { select: { id: true } }, scrim: true },
    });
    if (!room) throw new NotFoundException("방을 찾을 수 없습니다.");
    if (room.hostId !== hostId) {
      throw new ForbiddenException("방장만 스크림을 시작할 수 있습니다.");
    }
    // 배틀로얄과 킬내기가 같은 모델을 쓴다 — 둘 다 라운드를 반복하며 포인트를
    // 누적한다. 자유 매치만 결과를 남기지 않는다.
    if (
      room.gameTitle !== "PUBG" ||
      (room.pubgGameMode !== "BATTLE_ROYALE" &&
        room.pubgGameMode !== "KILL_MATCH")
    ) {
      throw new BadRequestException(
        "배틀로얄 게임 또는 킬내기 방에서만 스크림을 만들 수 있습니다.",
      );
    }
    if (room.scrim) {
      throw new BadRequestException("이미 스크림이 시작된 방입니다.");
    }
    // 벽킬내기(협동)는 상대가 없어 한 스쿼드로도 연다
    const coop =
      room.pubgGameMode === "KILL_MATCH" &&
      killMatchIsCoop(room.killMatchWinRule);
    if (room.teams.length < (coop ? 1 : 2)) {
      throw new BadRequestException(
        "팀 편성을 먼저 끝내야 스크림을 시작할 수 있습니다.",
      );
    }
    const teamSizes = await this.prisma.team.findMany({
      where: { roomId },
      include: { _count: { select: { members: true } } },
    });
    if (
      teamSizes.length * 4 !== room.maxParticipants ||
      teamSizes.some((team) => team._count.members !== 4)
    ) {
      throw new BadRequestException(
        "방 정원에 맞게 모든 팀을 4명씩 채운 뒤 시작해주세요.",
      );
    }

    // 킬내기와 배틀로얄은 점수 규칙이 아예 다르다(킬내기는 사망이 감점).
    // 킬내기는 방에서 고른 킬·치킨 점수가 기준이다. 벽킬내기의 사람별 감점만
    // 시작 화면에서 받는다.
    const pointRule: PubgPointRule =
      room.pubgGameMode === "KILL_MATCH"
        ? {
            ...killMatchPointRule(room.killMatchWinRule, {
              killPoints: room.killMatchKillPoints,
              chickenPoints: room.killMatchChickenPoints,
              sanhokChickenPoints: room.killMatchSanhokChickenPoints,
              top10Exempt: room.killMatchTop10Exempt,
              damagePoints: room.killMatchDamagePoints,
            }),
            ...(coop && dto.pointRule?.deathPointsByUser
              ? { deathPointsByUser: dto.pointRule.deathPointsByUser }
              : {}),
          }
        : (dto.pointRule ??
          defaultPointRuleForMode(
            room.pubgGameMode ?? "BATTLE_ROYALE",
            room.killMatchWinRule,
          ));
    if (!isValidPointRule(pointRule)) {
      throw new BadRequestException("포인트 규칙표가 올바르지 않습니다.");
    }

    const timed = room.pubgGameMode === "KILL_MATCH";
    if (
      timed &&
      (!this.pubgApi?.isEnabled ||
        this.config?.get("PUBG_SCRIM_AUTO_COLLECT") === "false")
    ) {
      throw new BadRequestException(
        "배그 자동 수집 연결을 사용할 수 없어 시간제 킬내기를 시작할 수 없습니다.",
      );
    }
    const totalRounds = timed ? 0 : room.battleRoyaleRounds;
    let collection: KillMatchCollectionState | undefined;
    if (timed) {
      const teams = await this.prisma.team.findMany({
        where: { roomId },
        include: {
          members: {
            include: {
              user: {
                include: { pubgAccounts: { where: { isPrimary: true } } },
              },
            },
          },
        },
      });
      if (
        teams.length < (coop ? 1 : 2) ||
        teams.some((team) => team.members.length !== 4)
      ) {
        throw new BadRequestException(
          "모든 팀을 4인 스쿼드로 편성한 뒤 시작해주세요.",
        );
      }
      const roster: KillMatchCollectionState["roster"] = [];
      for (const team of teams)
        for (const member of team.members) {
          // 테스트 봇은 배그 계정이 없다. 봇을 채워 기능을 시험하는 방이 여기서
          // 막히면 킬내기를 끝까지 돌려볼 수 없으므로 봇은 수집 명단에서만 뺀다.
          // 봇이 낀 팀은 네 계정이 다 모이지 않아 자동 집계에 잡히지 않는다
          // (실제 경기가 없으니 잡힐 것도 없다). 사람 참가자는 그대로 검사한다.
          if (isTestBotUser(member.user)) continue;
          const account = member.user.pubgAccounts[0];
          if (!account?.playerId) {
            throw new BadRequestException(
              `${member.user.username} 님의 대표 배그 계정이 없습니다. 프로필에서 계정을 등록해주세요.`,
            );
          }
          // 플랫폼은 등록할 때 최근 경기가 나온 쪽을 보고 채운다. 최근 경기가
          // 없던 계정은 비어 있는데, 그걸로 시작을 막으면 한동안 쉬었던 사람이나
          // 새 계정은 방에 들어와 놓고도 경기를 못 한다(하루에 한 번만 다시
          // 확인하므로 그 자리에서 풀 방법도 없다). 모르면 방 플랫폼으로 본다.
          // 다른 플랫폼으로 확인된 계정만 막는다.
          const platform = account.lastMatchShard ?? room.pubgPlatform;
          if (!platform || platform !== room.pubgPlatform) {
            throw new BadRequestException(
              `${member.user.username} 님의 대표 배그 계정 플랫폼이 방 플랫폼과 다릅니다.`,
            );
          }
          roster.push({
            teamId: team.id,
            teamName: team.name,
            playerId: account.playerId,
            platform,
            userId: member.userId,
          });
        }
      if (new Set(roster.map((p) => p.playerId)).size !== roster.length)
        throw new BadRequestException("참가 계정이 중복됩니다.");
      collection = { roster, cursor: 0, pending: [], seen: [] };
      // 시작 전에 기존 경기 ID를 제외해 첫 집계가 과거 기록 탐색으로 밀리지 않게 한다.
      // 각 스쿼드의 네 계정은 같은 경기에 참가하므로 팀당 한 계정의 목록을 조회한다.
      // 10명씩 묶어 부르므로 25팀 방도 3콜이다(팀마다 1콜이면 예산 9를 넘겨 시작이 막혔다).
      const anchors = killMatchAnchors(roster);
      for (const platform of new Set(anchors.map((p) => p.platform))) {
        const lists = await this.pubgApi!.getPlayersMatchIds(
          platform,
          anchors.filter((p) => p.platform === platform).map((p) => p.playerId),
          false,
        );
        for (const ids of lists.values()) collection.seen.push(...ids);
      }
      collection.seen = [...new Set(collection.seen)];
    }
    const startsAt = timed ? new Date() : null;

    const created = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.room.updateMany({
        where: { id: roomId, updatedAt: room.updatedAt },
        data: { status: "IN_PROGRESS" },
      });
      if (!changed.count)
        throw new BadRequestException(
          "방 상태가 바뀌었습니다. 팀 편성을 확인하고 다시 시작해주세요.",
        );
      const scrim = await tx.scrim.create({
        data: {
          roomId,
          totalRounds,
          // 시간제(킬내기)는 팀장이 전원 준비하기 전까지 시계를 돌리지 않는다.
          // 만들자마자 시작하면 아무도 안 모인 채로 제한시간이 흘러간다.
          startsAt: timed ? null : startsAt,
          cutoffAt: null,
          ...(collection && {
            collectorState: collection as unknown as Prisma.InputJsonValue,
          }),
          pointRule: pointRule as unknown as Prisma.InputJsonValue,
          // 시간제는 준비가 끝나야 시작이다.
          status: timed ? ScrimStatus.PENDING : ScrimStatus.IN_PROGRESS,
          // 라운드는 미리 다 만들어 둔다. 몇 판 남았는지가 화면에 바로 보여야 한다.
          rounds: {
            create: Array.from({ length: totalRounds }, (_, index) => ({
              roundNumber: index + 1,
            })),
          },
        },
        include: { rounds: { orderBy: { roundNumber: "asc" } } },
      });
      // 방이 지워져도 전적이 남도록 방 정보와 명단을 스크림에 적어 둔다
      await syncScrimSnapshot(tx, scrim.id);
      return scrim;
    });
    return { ...created, collectorState: undefined };
  }

  /** 방 기준 스크림 조회 + 누적 리더보드 */
  async getScrimByRoom(roomId: string) {
    const scrim = await this.prisma.scrim.findUnique({
      where: { roomId },
      include: {
        rounds: {
          orderBy: { roundNumber: "asc" },
          include: {
            results: { orderBy: { placement: "asc" } },
            playerResults: true,
          },
        },
      },
    });
    if (!scrim) return null;

    const teams = await this.prisma.team.findMany({
      where: { roomId },
      select: { id: true, name: true, color: true },
      orderBy: { createdAt: "asc" },
    });
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { killMatchWinRule: true, pubgGameMode: true },
    });
    const coop =
      room?.pubgGameMode === "KILL_MATCH" &&
      killMatchIsCoop(room.killMatchWinRule);

    const pointRule = this.readPointRule(scrim.pointRule);
    const playerResults = scrim.rounds.flatMap((round) => round.playerResults);
    const userIds = [
      ...new Set(
        playerResults.map((p) => p.userId).filter((id): id is string => !!id),
      ),
    ];
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, username: true, avatar: true },
        })
      : [];

    return {
      ...scrim,
      // 개인 기록은 아래 teamPlayers 로 합쳐 보낸다 — 라운드마다 싣지 않는다
      rounds: scrim.rounds.map(
        ({ playerResults: _players, ...round }) => round,
      ),
      teamPlayers: buildTeamPlayers(playerResults, users, pointRule),
      collectorState: undefined,
      pointRule: this.readPointRule(scrim.pointRule),
      leaderboard: this.buildLeaderboard(scrim, teams),
      // 목표에 먼저 닿은 팀 (목표 규칙이고 누군가 닿았을 때만).
      // 벽킬내기는 팀끼리 겨루지 않으므로 이긴 팀이 없다 — 대신 아래 coop 이 성공/실패를 말한다.
      targetWinner: coop ? null : this.findTargetWinner(scrim),
      coop: coop ? this.coopState(scrim) : null,
      // 시작 전에는 누가 준비했는지가 화면의 전부다.
      ready:
        scrim.status === ScrimStatus.PENDING
          ? await this.getReadyState(roomId)
          : null,
      // 킬내기 종료 뒤 — 팀장 「마지막 판 끝남」과 자동 확정 시각
      finish:
        scrim.cutoffAt && scrim.status === ScrimStatus.IN_PROGRESS
          ? await this.killMatchFinishState({ ...scrim, roomId })
          : null,
    };
  }

  /**
   * 킬내기 종료 뒤 상태 — 어느 팀이 「마지막 판 끝남」을 눌렀고 언제 자동 확정하나.
   *
   * 봇 팀장 팀(관리자 테스트방)은 누를 사람이 없으니 종료 시각에 누른 것으로 친다.
   */
  private async killMatchFinishState(scrim: {
    roomId: string;
    cutoffAt: Date | null;
    collectorState: unknown;
  }) {
    const teams = await this.prisma.team.findMany({
      where: { roomId: scrim.roomId },
      select: { id: true, captain: { select: { username: true } } },
    });
    const state = scrim.collectorState as KillMatchCollectionState | null;
    const finished: Record<string, string> = { ...(state?.finished ?? {}) };
    for (const team of teams) {
      if (!finished[team.id] && team.captain && isTestBotUser(team.captain)) {
        finished[team.id] = scrim.cutoffAt!.toISOString();
      }
    }
    return {
      finishedTeamIds: teams.map((t) => t.id).filter((id) => finished[id]),
      finalizeAt: killMatchFinalizeAt(
        scrim.cutoffAt!,
        teams.map((t) => t.id),
        finished,
      ).toISOString(),
    };
  }

  /**
   * 킬내기 수기 결과 입력.
   *
   * PUBG 공개 API 는 판이 끝나고 10~15분 뒤에야 기록을 준다. 그동안 순위표·방송
   * 패널이 멈춰 있지 않게, 팀원(또는 방장)이 적은 값을 「임시」 라운드로 먼저 올린다.
   *  - 자동 수집이 그 팀의 진짜 기록을 가져오면 수기 라운드를 지우고 바꾼다
   *  - 끝까지 확인되지 않은 수기 라운드는 확정 때 빠진다(거짓 입력 방지)
   *  - 목표 선착·동점 판정에는 쓰지 않는다 — 끝난 시각(finishedAt)이 없어서
   *    `findTargetReach` 가 건너뛴다. 판정은 PUBG 기록 시각으로만 한다
   *    (사용자 결정 2026-12-21)
   */
  async addProvisionalResult(
    userId: string,
    roomId: string,
    dto: ProvisionalResultDto,
  ) {
    const { room, scrim } = await this.findKillMatchForEntry(roomId);
    const isHost = room.hostId === userId;
    const myTeamId = room.teams.find((team) =>
      team.members.some((member) => member.userId === userId),
    )?.id;
    const teamId = dto.teamId ?? myTeamId;
    if (!teamId) throw new BadRequestException("팀을 골라주세요.");
    // 팀원은 자기 팀만, 방장은 어느 팀이든
    if (!isHost && teamId !== myTeamId) {
      throw new ForbiddenException("자기 팀 결과만 입력할 수 있습니다.");
    }
    const team = room.teams.find((t) => t.id === teamId);
    if (!team) throw new NotFoundException("팀을 찾을 수 없습니다.");

    const rule = this.readPointRule(scrim.pointRule);
    await this.prisma.$transaction(async (tx) => {
      // 같은 판 중복 막기 — 팀원 둘이 같은 판을 각자 올리면 점수가 두 번 더해진다.
      // 같은 팀이 2분 안에 같은 순위로 또 올리면 이미 올라온 판으로 본다.
      const duplicate = await tx.scrimRound.findFirst({
        where: {
          scrimId: scrim.id,
          resultSource: PROVISIONAL_SOURCE,
          createdAt: { gte: new Date(Date.now() - PROVISIONAL_DUPLICATE_MS) },
          results: { some: { teamId, placement: dto.placement } },
        },
        select: { id: true },
      });
      if (duplicate) {
        throw new ConflictException(
          "이미 올라온 판 같습니다. 같은 순위 결과가 방금 올라왔어요. 잘못 올렸다면 매치 기록에서 지우고 다시 올려 주세요.",
        );
      }
      const last = await tx.scrimRound.aggregate({
        where: { scrimId: scrim.id },
        _max: { roundNumber: true },
      });
      await tx.scrimRound.create({
        data: {
          scrimId: scrim.id,
          roundNumber: (last._max.roundNumber ?? 0) + 1,
          endedAt: new Date(),
          status: ScrimRoundStatus.COMPLETED,
          resultSource: PROVISIONAL_SOURCE,
          results: {
            create: [
              {
                teamId,
                teamName: team.name,
                placement: dto.placement,
                kills: dto.kills,
                deaths: dto.deaths,
                points: calculateScrimPoints(
                  dto.placement,
                  dto.kills,
                  rule,
                  dto.deaths,
                ),
                // finishedAt 은 비워 둔다 — 목표 선착·동점 판정에서 빠지게
              },
            ],
          },
        },
      });
    });
    return this.getScrimByRoom(roomId);
  }

  /** 수기 결과 지우기 — 잘못 적었을 때. 그 팀 팀원이나 방장만 */
  async removeProvisionalResult(
    userId: string,
    roomId: string,
    roundNumber: number,
  ) {
    const { room, scrim } = await this.findKillMatchForEntry(roomId);
    const round = await this.prisma.scrimRound.findUnique({
      where: { scrimId_roundNumber: { scrimId: scrim.id, roundNumber } },
      include: { results: { select: { teamId: true } } },
    });
    if (!round || round.resultSource !== PROVISIONAL_SOURCE) {
      throw new NotFoundException("지울 수기 결과가 없습니다.");
    }
    const teamId = round.results[0]?.teamId;
    const isMember = room.teams.some(
      (team) =>
        team.id === teamId &&
        team.members.some((member) => member.userId === userId),
    );
    if (room.hostId !== userId && !isMember) {
      throw new ForbiddenException("자기 팀 결과만 지울 수 있습니다.");
    }
    await this.prisma.scrimRound.delete({ where: { id: round.id } });
    return this.getScrimByRoom(roomId);
  }

  /** 수기 입력을 받을 수 있는 킬내기인지 — 시간제(자동 수집)이고 확정 전 */
  private async findKillMatchForEntry(roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        scrim: true,
        teams: {
          select: {
            id: true,
            name: true,
            members: { select: { userId: true } },
          },
        },
      },
    });
    if (!room) throw new NotFoundException("방을 찾을 수 없습니다.");
    const scrim = room.scrim;
    if (!scrim?.cutoffAt || scrim.status !== ScrimStatus.IN_PROGRESS) {
      throw new BadRequestException(
        "진행 중인 킬내기에서만 입력할 수 있습니다.",
      );
    }
    return { room, scrim };
  }

  /**
   * 팀장 「마지막 판 끝남」 — 제한시간 뒤, 우리 팀이 더 끝날 판이 없다는 표시.
   *
   * PUBG 는 지금 게임 중인지 알려주지 않는다(공개 API 는 끝난 판만 준다). 그래서
   * 마지막 판이 언제 들어올지 서버가 알 수 없어, 팀장의 확인으로 확정을 당긴다.
   * 모든 팀이 누르면 20분 더 받아 보고 확정한다(PUBG 반영 지연 몫).
   * 아직 진행 중인 판이 있는데 먼저 누르면, 그 판은 확정 뒤에 들어와 빠질 수 있다.
   */
  async markTeamFinished(userId: string, roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        scrim: true,
        teams: { select: { id: true, captainId: true } },
      },
    });
    if (!room?.scrim) throw new NotFoundException("시작된 킬내기가 없습니다.");
    const scrim = room.scrim;
    if (!scrim.cutoffAt || scrim.status !== ScrimStatus.IN_PROGRESS) {
      throw new BadRequestException("진행 중인 킬내기가 아닙니다.");
    }
    if (Date.now() < scrim.cutoffAt.getTime()) {
      throw new BadRequestException("제한시간이 끝난 뒤에 누를 수 있습니다.");
    }
    const team = room.teams.find((t) => t.captainId === userId);
    if (!team) throw new ForbiddenException("팀장만 누를 수 있습니다.");

    // 수집기도 같은 JSON 을 고친다 — 갱신 시각이 그대로일 때만 쓰고, 어긋나면 다시 읽는다
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await this.prisma.scrim.findUnique({
        where: { id: scrim.id },
        select: { collectorState: true, updatedAt: true },
      });
      const state = (current?.collectorState ??
        {}) as unknown as KillMatchCollectionState;
      if (state.finished?.[team.id]) break;
      const next = {
        ...state,
        finished: {
          ...(state.finished ?? {}),
          [team.id]: new Date().toISOString(),
        },
      };
      const written = await this.prisma.scrim.updateMany({
        where: {
          id: scrim.id,
          status: ScrimStatus.IN_PROGRESS,
          updatedAt: current?.updatedAt,
        },
        data: { collectorState: next as unknown as Prisma.InputJsonValue },
      });
      if (written.count) break;
      if (attempt === 2)
        throw new BadRequestException("잠시 후 다시 눌러주세요.");
    }
    return this.getScrimByRoom(roomId);
  }

  /**
   * 킬내기 자동 확정 — 확정 시각이 지난 시간제 킬내기를 1분마다 확정한다.
   *
   * 방장이 종료 직후 서둘러 확정하면 PUBG 에 아직 안 올라온 마지막 판이 빠져
   * 우승자가 바뀔 수 있었다(사용자 결정 2026-12-21). 그래서 시간제는 방장 확정
   * 대신 이 자동 확정만 쓴다. 상태를 조건으로 걸어 갱신하므로 겹쳐 돌아도 한 번만 된다.
   */
  @Interval(TICK_MS)
  async autoFinalizeKillMatches(now = new Date()) {
    const due = await this.prisma.scrim.findMany({
      where: {
        status: ScrimStatus.IN_PROGRESS,
        cutoffAt: { lte: now },
        room: { status: RoomStatus.IN_PROGRESS },
      },
      select: { id: true, roomId: true, cutoffAt: true, collectorState: true },
      take: 20,
    });
    for (const scrim of due) {
      // 방이 이미 지워진 스크림은 전적으로만 남는다(조건의 room 필터로도 걸러진다)
      const roomId = scrim.roomId;
      if (!roomId) continue;
      try {
        const { finalizeAt } = await this.killMatchFinishState({
          ...scrim,
          roomId,
        });
        const state = scrim.collectorState as KillMatchCollectionState | null;
        const hardStop =
          now.getTime() >=
          scrim.cutoffAt!.getTime() + COLLECT_GRACE_AFTER_CUTOFF_MS;
        // 일찍 확정할 때는 읽다 만 판이 없어야 한다. 60분이 지나면 그대로 확정
        if (now < new Date(finalizeAt)) continue;
        if (!hardStop && state?.pending?.length) continue;
        await this.finalizeScrim(scrim.id, roomId);
      } catch (error) {
        this.logger.warn(
          `킬내기 자동 확정 실패 ${scrim.id}: ${(error as Error).message}`,
        );
      }
    }
  }

  /** 확정 — 스크림·방을 끝내고 디스코드 공지 패널을 결과로 바꾼다 */
  private async finalizeScrim(scrimId: string, roomId: string) {
    const done = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.scrim.updateMany({
        where: { id: scrimId, status: ScrimStatus.IN_PROGRESS },
        data: { status: ScrimStatus.COMPLETED },
      });
      if (!changed.count) return false;
      // 끝까지 PUBG 기록으로 확인되지 않은 수기 결과는 결과에 넣지 않는다(거짓 입력 방지)
      await tx.scrimRound.deleteMany({
        where: { scrimId, resultSource: PROVISIONAL_SOURCE },
      });
      // 확정한 순간의 명단으로 다시 맞춘다 — 중간에 팀원이 바뀌었을 수 있다
      await syncScrimSnapshot(tx, scrimId);
      await tx.room.update({
        where: { id: roomId },
        data: { status: RoomStatus.COMPLETED },
      });
      return true;
    });
    if (!done) return;
    // 결과는 새 메시지로 보내지 않고 모집 공지 패널을 "종료" 카드로 바꿔 보여준다
    // (운영자 결정, 2026-09-22). 공지 실패로 확정이 막히면 안 되므로 붙잡지 않는다.
    void this.discordBot
      ?.updateRoomNotification(roomId)
      .catch((error: Error) =>
        this.logger.warn(`스크림 결과 패널 갱신 실패: ${error.message}`),
      );
  }

  /**
   * 시간제 킬내기의 팀장 준비.
   *
   * 팀장이 전원 준비를 누르면 그 순간 제한시간이 돈다. 마지막 사람이 누르는
   * 즉시 시작하므로 방장이 따로 시작을 누를 필요가 없다.
   *
   * 준비 상태는 메모리에만 둔다. 시작 전 몇 초짜리 상태라 서버가 내려가면
   * 다시 누르면 그만이고, 이걸 DB 에 넣으면 시작 뒤에도 남아 정리 대상이 된다.
   */
  private readonly readyCaptains = new Map<string, Set<string>>();

  /** 방의 팀장 목록 — 준비를 받을 대상 */
  private async loadCaptains(roomId: string) {
    return this.prisma.team.findMany({
      where: { roomId },
      select: {
        id: true,
        name: true,
        captainId: true,
        captain: { select: { id: true, username: true, avatar: true } },
      },
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * 테스트 봇 팀장은 늘 준비된 것으로 친다.
   *
   * 봇은 준비 버튼을 누를 수 없어, 봇을 채워 시험하는 방이 "전원 준비"에서
   * 영영 멈췄다. 사람 팀장의 준비는 그대로 받는다.
   */
  private readyWithBots(
    captains: { captainId: string; captain: { username: string } | null }[],
    pressed: Set<string>,
  ) {
    const ready = new Set(pressed);
    for (const team of captains) {
      if (team.captain && isTestBotUser(team.captain)) {
        ready.add(team.captainId);
      }
    }
    return ready;
  }

  /** 준비 현황. 화면이 누가 남았는지 보여준다. */
  async getReadyState(roomId: string) {
    const captains = await this.loadCaptains(roomId);
    const ready = this.readyWithBots(
      captains,
      this.readyCaptains.get(roomId) ?? new Set<string>(),
    );
    return {
      captains: captains.map((team) => ({
        teamId: team.id,
        teamName: team.name,
        userId: team.captainId,
        username: team.captain?.username ?? "알 수 없음",
        avatar: team.captain?.avatar ?? null,
        ready: ready.has(team.captainId),
      })),
      readyCount: captains.filter((team) => ready.has(team.captainId)).length,
      requiredCount: captains.length,
    };
  }

  /**
   * 준비 토글. 전원이 준비되면 그 자리에서 시작한다.
   *
   * @returns 시작됐는지와 준비 현황
   */
  async toggleReady(userId: string, roomId: string) {
    const scrim = await this.prisma.scrim.findUnique({
      where: { roomId },
      select: { id: true, status: true, cutoffAt: true },
    });
    if (!scrim) throw new NotFoundException("시작된 스크림이 없습니다.");
    if (scrim.status !== ScrimStatus.PENDING) {
      throw new BadRequestException("이미 시작한 경기입니다.");
    }

    const captains = await this.loadCaptains(roomId);
    const isCaptain = captains.some((team) => team.captainId === userId);
    // 팀장이 전부 테스트 봇이면 누를 사람이 없다 — 그때만 방장이 대신 시작한다.
    const allBotCaptains =
      captains.length > 0 &&
      captains.every((team) => team.captain && isTestBotUser(team.captain));
    let hostStartsForBots = false;
    if (!isCaptain && allBotCaptains) {
      const room = await this.prisma.room.findUnique({
        where: { id: roomId },
        select: { hostId: true },
      });
      hostStartsForBots = room?.hostId === userId;
    }
    if (!isCaptain && !hostStartsForBots) {
      throw new ForbiddenException("팀장만 준비할 수 있습니다.");
    }

    const pressed = this.readyCaptains.get(roomId) ?? new Set<string>();
    if (isCaptain) {
      if (pressed.has(userId)) pressed.delete(userId);
      else pressed.add(userId);
      this.readyCaptains.set(roomId, pressed);
    }
    const ready = this.readyWithBots(captains, pressed);

    const allReady =
      captains.length > 0 &&
      captains.every((team) => ready.has(team.captainId));

    if (!allReady) {
      return { started: false as const, ...(await this.getReadyState(roomId)) };
    }

    // 마지막 팀장이 누른 순간이 시작이다.
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        killMatchDurationMinutes: true,
        killMatchWinRule: true,
        killMatchTargetPoints: true,
      },
    });
    const winRule = room?.killMatchWinRule ?? "TARGET_OR_TIME";
    // 「목표 선착만」은 시간 제한이 없지만 기록을 끝없이 받을 수는 없어 상한을 둔다.
    const minutes =
      winRule === "TARGET"
        ? KILL_MATCH_TARGET_ONLY_CAP_MINUTES
        : (room?.killMatchDurationMinutes ?? 60);
    const startsAt = new Date();
    // 아직 PENDING 인 경우에만 시작한다.
    //
    // 위의 상태 확인과 여기 사이에 `loadCaptains` 를 기다리므로, 마지막 두
    // 팀장이 거의 동시에 누르면 양쪽 다 "전원 준비"로 판정될 수 있다. 조건
    // 없이 갱신하면 나중 요청이 startsAt·cutoffAt 을 다시 써서 제한시간이
    // 슬쩍 밀린다.
    const started = await this.prisma.scrim.updateMany({
      where: { id: scrim.id, status: ScrimStatus.PENDING },
      data: {
        status: ScrimStatus.IN_PROGRESS,
        startsAt,
        cutoffAt: new Date(startsAt.getTime() + minutes * 60_000),
        // 목표 점수는 시작 순간에 굳힌다 — 진행 중 방 설정이 바뀌어도 판정이 그대로다
        targetPoints: killMatchUsesTarget(winRule)
          ? (room?.killMatchTargetPoints ?? 20)
          : null,
      },
    });
    this.readyCaptains.delete(roomId);

    // 경합에서 진 요청도 "시작됨"으로 답한다. 먼저 들어온 요청이 이미 시작한
    // 상태라, 준비 화면을 다시 띄우면 실제와 어긋난다.
    if (!started.count) {
      const current = await this.prisma.scrim.findUnique({
        where: { id: scrim.id },
        select: { status: true },
      });
      if (current?.status !== ScrimStatus.IN_PROGRESS) {
        throw new BadRequestException("경기를 시작할 수 없는 상태입니다.");
      }
    }

    return { started: true as const, ...(await this.getReadyState(roomId)) };
  }

  /** 라운드 시작 — 호스트가 인게임에서 커스텀 매치를 여는 시점 */
  async startRound(hostId: string, roomId: string, roundNumber: number) {
    const { scrim } = await this.findOwnedScrim(hostId, roomId);
    if (scrim.cutoffAt)
      throw new BadRequestException(
        "시간제 킬내기는 경기를 자동으로 등록합니다.",
      );

    const round = await this.prisma.scrimRound.findUnique({
      where: { scrimId_roundNumber: { scrimId: scrim.id, roundNumber } },
    });
    if (!round) throw new NotFoundException("라운드를 찾을 수 없습니다.");
    if (round.status === ScrimRoundStatus.COMPLETED) {
      throw new BadRequestException("이미 결과가 확정된 라운드입니다.");
    }
    const prior = await this.prisma.scrimRound.count({
      where: {
        scrimId: scrim.id,
        roundNumber: { lt: roundNumber },
        status: "COMPLETED",
      },
    });
    if (prior !== roundNumber - 1)
      throw new BadRequestException("이전 경기 결과를 먼저 확정해주세요.");

    // 여러 라운드가 동시에 진행 중이면 결과를 어느 라운드에 붙일지 알 수 없다.
    const running = await this.prisma.scrimRound.findFirst({
      where: {
        scrimId: scrim.id,
        status: ScrimRoundStatus.IN_PROGRESS,
        roundNumber: { not: roundNumber },
      },
      select: { roundNumber: true },
    });
    if (running) {
      throw new BadRequestException(
        `${running.roundNumber}라운드가 진행 중입니다. 먼저 끝내주세요.`,
      );
    }

    return this.prisma.scrimRound.update({
      where: { id: round.id },
      data: {
        status: ScrimRoundStatus.IN_PROGRESS,
        // 시작 시각은 나중에 매치를 특정할 때 기준이 된다.
        startedAt: round.startedAt ?? new Date(),
      },
    });
  }

  /**
   * 라운드 결과 입력(수동).
   *
   * 자동 매칭이 붙기 전에는 유일한 경로이고, 붙은 뒤에도 실패했을 때의 보험이다.
   * 커스텀 매치 기록은 2주만 보존돼서 놓치면 영영 못 받는다.
   */
  async submitRoundResult(
    hostId: string,
    roomId: string,
    roundNumber: number,
    dto: SubmitRoundResultDto,
  ) {
    const { scrim, teams } = await this.findOwnedScrim(hostId, roomId);

    const round = await this.prisma.scrimRound.findUnique({
      where: { scrimId_roundNumber: { scrimId: scrim.id, roundNumber } },
    });
    if (!round) throw new NotFoundException("라운드를 찾을 수 없습니다.");

    const rule = this.readPointRule(scrim.pointRule);
    // PUBG 기록으로 집계한 판인지 — 매치 ID 가 붙어 있고, 방장이 손으로 넣은 결과가 아니다.
    // (방장이 매치 ID 를 직접 적어 넣은 판은 resultSource 가 MANUAL 이고, 그 판에는
    //  지킬 개인 기록·끝난 시각이 처음부터 없으므로 다시 고쳐도 잃는 것이 없다.)
    const collectedFromPubg =
      !!round.pubgMatchId && round.resultSource !== RESULT_SOURCE_MANUAL;
    // 상세 점수표(맵별 치킨·사람별 감점·탑텐 면제)는 팀원 한 명 한 명의 기록과 맵을 봐야
    // 점수가 나온다. 이 입력은 팀 합계(순위·킬·사망 수)만 받아 calculateScrimPoints 로
    // 다시 매기므로, 수집 판을 이걸로 덮으면 그 감점·면제·맵별 치킨이 전부 사라진 틀린 점수가 된다.
    // 잘못 붙은 판은 관리자 「라운드 결과 초기화」로 지우고 다시 수집하는 것이 맞다.
    if (collectedFromPubg && needsDetailedPoints(rule)) {
      throw new BadRequestException(
        "PUBG 기록으로 집계한 판은 맵별 치킨·사람별 감점이 들어 있어 손으로 고칠 수 없습니다.",
      );
    }

    const teamById = new Map(teams.map((team) => [team.id, team]));
    if (scrim.cutoffAt) {
      const existing = await this.prisma.scrimTeamResult.findMany({
        where: { roundId: round.id },
        select: { teamId: true },
      });
      if (
        dto.results.length !== existing.length ||
        dto.results.some(
          (row) => !existing.some((r) => r.teamId === row.teamId),
        ) ||
        (dto.pubgMatchId && dto.pubgMatchId !== round.pubgMatchId)
      ) {
        throw new BadRequestException(
          "자동 수집한 경기의 참가팀과 경기 ID는 변경할 수 없습니다.",
        );
      }
    }
    const unknown = dto.results.filter((row) => !teamById.has(row.teamId));
    if (unknown.length > 0) {
      throw new BadRequestException("이 방에 없는 팀이 포함되어 있습니다.");
    }

    const teamIds = new Set(dto.results.map((row) => row.teamId));
    if (
      !scrim.cutoffAt &&
      (teamIds.size !== teams.length ||
        dto.results.some((row) => row.placement > teams.length))
    ) {
      throw new BadRequestException(
        "매 경기 모든 팀의 결과와 유효한 순위를 입력해주세요.",
      );
    }
    if (teamIds.size !== dto.results.length) {
      throw new BadRequestException("같은 팀이 두 번 들어 있습니다.");
    }

    // 순위가 겹치면 리더보드 순서가 뒤집힌다. 여기서 막지 않으면 나중에 못 고친다.
    const placements = dto.results.map((row) => row.placement);
    if (new Set(placements).size !== placements.length) {
      throw new BadRequestException("순위가 중복됩니다.");
    }

    await this.prisma.$transaction(async (tx) => {
      // PUBG 매치가 붙은 판을 고칠 때는 팀별 「끝난 시각」을 새 결과로 옮긴다.
      // finishedAt 은 PUBG 기록(경기 시작 + 가장 오래 산 팀원)에서만 나오는 값이라
      // 방장이 입력할 수 없다. 이걸 버리면 목표 도달 판정(findTargetReach ·
      // findCoopTargetReach)과 동점 시각 계산이 이 판을 「시각 없는 수기 결과」로 보고
      // 건너뛰어, 이미 목표에 닿은 팀이 도달하지 않은 것으로 바뀐다.
      // 매치가 없는 판(순수 수기)은 옮길 시각이 없으므로 조회하지 않는다.
      const finishedAtByTeam = new Map<string, Date | null>();
      if (round.pubgMatchId) {
        const previous = await tx.scrimTeamResult.findMany({
          where: { roundId: round.id },
          select: { teamId: true, finishedAt: true },
        });
        for (const row of previous) {
          if (row.teamId) finishedAtByTeam.set(row.teamId, row.finishedAt);
        }
      }
      // 다시 입력하면 통째로 갈아끼운다. 부분 수정은 합계가 어긋나기 쉽다.
      await tx.scrimTeamResult.deleteMany({ where: { roundId: round.id } });
      // 직접 입력은 팀 합계만 받는다. 자동 수집이 남긴 개인 기록(사람별 킬·사망)을
      // 그대로 두면 화면의 팀원별 합(teamPlayers)이 방장이 새로 적은 팀 합계와 어긋나
      // 같은 판에 숫자가 두 벌 보인다. 그래서 함께 지운다.
      // 개인 기록이 꼭 필요한 상세 점수표의 수집 판은 위에서 이미 거절했으므로,
      // 여기까지 온 판은 개인 기록 없이도 점수가 맞게 계산된다.
      await tx.scrimPlayerResult.deleteMany({ where: { roundId: round.id } });
      await tx.scrimTeamResult.createMany({
        data: dto.results.map((row) => ({
          roundId: round.id,
          teamId: row.teamId,
          // 팀이 지워져도 리더보드를 읽을 수 있어야 한다.
          teamName: teamById.get(row.teamId)?.name ?? "삭제된 팀",
          placement: row.placement,
          kills: row.kills,
          deaths: row.deaths ?? 0,
          damage: row.damage ?? 0,
          points: calculateScrimPoints(
            row.placement,
            row.kills,
            rule,
            row.deaths ?? 0,
          ),
          // 수집 판에서 가져온 끝난 시각 — 없던 팀(또는 수기 판)은 null 로 남는다
          finishedAt: finishedAtByTeam.get(row.teamId) ?? null,
        })),
      });
      await tx.scrimRound.update({
        where: { id: round.id },
        data: {
          status: ScrimRoundStatus.COMPLETED,
          endedAt: new Date(),
          pubgMatchId: dto.pubgMatchId ?? round.pubgMatchId,
          resultSource: RESULT_SOURCE_MANUAL,
        },
      });
    });

    return this.getScrimByRoom(roomId);
  }

  /**
   * 스크림 확정 — 더 이상 결과를 받지 않는다.
   * 배틀로얄은 전 경기 완료, 시간제는 종료 시각 이후 결과 확인이 필요하다.
   */
  async completeScrim(hostId: string, roomId: string) {
    const { scrim } = await this.findOwnedScrim(hostId, roomId);
    if (scrim.cutoffAt && new Date() < scrim.cutoffAt)
      throw new BadRequestException("진행시간이 끝난 뒤 확정할 수 있습니다.");
    // 수집이 **아직 도는 동안**만 확정을 미룬다.
    //
    // 여유 시간이 지나면 수집기는 이 방을 더 보지 않는다. 그때까지 남은
    // `pending` 은 내전이 끝난 뒤 참가자가 돌린 다른 판일 수 있고, 그건 영영
    // 줄지 않는다 — 수집 상태만 보고 막으면 방을 확정할 방법이 없어진다.
    const collectorRunning =
      !!scrim.cutoffAt &&
      Date.now() < scrim.cutoffAt.getTime() + COLLECT_GRACE_AFTER_CUTOFF_MS;
    if (
      collectorRunning &&
      (scrim.collectionError ||
        (scrim.collectorState as unknown as KillMatchCollectionState)?.pending
          ?.length)
    ) {
      throw new BadRequestException(
        "수집 중인 경기 기록이 있습니다. 자동 수집이 끝난 뒤 확정해주세요.",
      );
    }
    // 시간제 킬내기는 최종 집계 시각 전에는 확정하지 않는다 — 마지막 판이 PUBG 에
    // 아직 안 올라왔을 수 있다. 그 시각이 되면 자동 확정(autoFinalizeKillMatches)이 한다.
    if (scrim.cutoffAt && collectorRunning) {
      const { finalizeAt } = await this.killMatchFinishState({
        ...scrim,
        roomId,
      });
      if (Date.now() < Date.parse(finalizeAt)) {
        throw new BadRequestException(
          "최종 집계 중입니다. 모든 팀장이 「마지막 판 끝남」을 누르면 20분 뒤, 아니면 종료 60분 뒤 자동으로 확정됩니다.",
        );
      }
    }

    // 끝까지 PUBG 기록으로 확인되지 않은 수기 결과는 결과에 넣지 않는다
    const completed = await this.prisma.scrimRound.count({
      where: {
        scrimId: scrim.id,
        status: ScrimRoundStatus.COMPLETED,
        // resultSource 는 비어 있을 수 있다 — not 만 쓰면 NULL 행이 같이 빠진다
        OR: [
          { resultSource: null },
          { resultSource: { not: PROVISIONAL_SOURCE } },
        ],
      },
    });
    if (!scrim.cutoffAt && completed !== scrim.totalRounds)
      throw new BadRequestException(
        "예정된 모든 경기의 결과를 입력한 뒤 확정해주세요.",
      );
    if (completed === 0) {
      throw new BadRequestException(
        "결과가 입력된 라운드가 없어 확정할 수 없습니다.",
      );
    }

    await this.prisma.$transaction([
      this.prisma.scrimRound.deleteMany({
        where: { scrimId: scrim.id, resultSource: PROVISIONAL_SOURCE },
      }),
      this.prisma.scrim.update({
        where: { id: scrim.id },
        data: { status: ScrimStatus.COMPLETED },
      }),
      this.prisma.room.update({
        where: { id: roomId },
        data: { status: RoomStatus.COMPLETED },
      }),
    ]);
    // 확정한 순간의 명단으로 다시 맞춘다 — 중간에 팀원이 바뀌었을 수 있다
    await this.prisma.$transaction((tx) => syncScrimSnapshot(tx, scrim.id));

    const finished = await this.getScrimByRoom(roomId);

    // 결과는 새 메시지로 보내지 않고 모집 공지 패널을 "종료" 카드로 바꿔 보여준다
    // (운영자 결정, 2026-09-22). 30초 동기화를 기다리지 않고 바로 그린다.
    // 공지 실패로 확정이 막히면 안 되므로 붙잡지 않는다.
    void this.discordBot
      ?.updateRoomNotification(roomId)
      .catch((error: Error) =>
        this.logger.warn(`스크림 결과 패널 갱신 실패: ${error.message}`),
      );

    return finished;
  }

  /**
   * 포인트 규칙 변경 — 이미 입력된 결과의 포인트를 다시 계산해 덮는다.
   *
   * 규칙만 바꾸고 결과를 그대로 두면 화면의 합계와 저장된 포인트가 어긋난다.
   */
  async updatePointRule(hostId: string, roomId: string, rule: PubgPointRule) {
    const { scrim } = await this.findOwnedScrim(hostId, roomId);
    if (!isValidPointRule(rule)) {
      throw new BadRequestException("포인트 규칙표가 올바르지 않습니다.");
    }
    // 벽킬내기 점수(사람별 감점·탑텐 면제·맵별 치킨)는 판 전체 기록이 있어야 다시 계산된다.
    // 저장된 팀 합계만으로 다시 매기면 틀린 점수가 되므로 진행 중 변경을 막는다.
    if (
      needsDetailedPoints(rule) ||
      needsDetailedPoints(this.readPointRule(scrim.pointRule))
    ) {
      throw new BadRequestException(
        "맵별 치킨이나 사람별 감점이 있는 점수표는 시작한 뒤에 바꿀 수 없습니다.",
      );
    }

    const results = await this.prisma.scrimTeamResult.findMany({
      where: { round: { scrimId: scrim.id } },
      select: { id: true, placement: true, kills: true, deaths: true },
    });

    await this.prisma.$transaction([
      this.prisma.scrim.update({
        where: { id: scrim.id },
        data: { pointRule: rule as unknown as Prisma.InputJsonValue },
      }),
      ...results.map((row) =>
        this.prisma.scrimTeamResult.update({
          where: { id: row.id },
          data: {
            points: calculateScrimPoints(
              row.placement,
              row.kills,
              rule,
              row.deaths,
            ),
          },
        }),
      ),
    ]);

    return this.getScrimByRoom(roomId);
  }

  /**
   * 디스코드 공지 패널용 진행 상황.
   *
   * 웹 리더보드와 같은 getScrimByRoom 결과를 그대로 옮긴다. 순위도 이미 정렬돼 있다.
   */
  async getDiscordProgress(roomId: string): Promise<RoomProgressScrim | null> {
    const scrim = await this.getScrimByRoom(roomId);
    if (!scrim) return null;
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { pubgGameMode: true },
    });
    return {
      status: scrim.status,
      totalRounds: scrim.totalRounds,
      completedRounds: scrim.rounds.filter(
        (round) => round.status === ScrimRoundStatus.COMPLETED,
      ).length,
      timed: room?.pubgGameMode === "KILL_MATCH",
      cutoffAt: scrim.cutoffAt ?? null,
      standings: scrim.leaderboard.map((row) => ({
        teamName: row.teamName,
        totalPoints: row.totalPoints,
        totalKills: row.totalKills,
      })),
    };
  }

  private async findOwnedScrim(hostId: string, roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        scrim: true,
        teams: { select: { id: true, name: true } },
      },
    });
    if (!room) throw new NotFoundException("방을 찾을 수 없습니다.");
    if (room.hostId !== hostId) {
      throw new ForbiddenException("방장만 스크림을 조작할 수 있습니다.");
    }
    if (!room.scrim) throw new NotFoundException("시작된 스크림이 없습니다.");
    if (room.scrim.status === ScrimStatus.COMPLETED) {
      throw new BadRequestException("이미 확정된 스크림입니다.");
    }
    return { room, scrim: room.scrim, teams: room.teams };
  }

  /** 저장된 규칙이 깨져 있으면 기본표로 떨어뜨린다. 화면이 비는 것보다 낫다. */
  private readPointRule(value: unknown): PubgPointRule {
    if (isValidPointRule(value)) return value;
    this.logger.warn("스크림 포인트 규칙이 올바르지 않아 기본표를 씁니다.");
    return DEFAULT_PUBG_POINT_RULE;
  }

  /**
   * 누적 리더보드.
   *
   * 결과가 없는 라운드는 0점이 아니라 null 로 둔다. "아직 안 한 판"과
   * "0점을 받은 판"은 다르고, 합계에도 다르게 들어가야 한다.
   */
  /** 목표 점수에 가장 먼저 닿은 팀과 그 시각 */
  private findTargetWinner(scrim: {
    targetPoints?: number | null;
    rounds: {
      results: {
        teamId: string | null;
        teamName: string;
        points: number;
        finishedAt?: Date | null;
      }[];
    }[];
  }): { teamId: string; teamName: string; reachedAt: string } | null {
    if (!scrim.targetPoints) return null;
    const results = scrim.rounds.flatMap((round) => round.results);
    const reach = findTargetReach(
      results.map((r) => ({ ...r, finishedAt: r.finishedAt ?? null })),
      scrim.targetPoints,
    );
    const first = [...reach.entries()].sort((a, b) => a[1] - b[1])[0];
    if (!first) return null;
    return {
      teamId: first[0],
      teamName:
        results.find((r) => r.teamId === first[0])?.teamName ?? "삭제된 팀",
      reachedAt: new Date(first[1]).toISOString(),
    };
  }

  /**
   * 벽킬내기 — 모든 스쿼드 합산과 성공/실패.
   *
   * 합계에는 수기 결과도 들어가지만(화면에 바로 보이게), 성공 판정은 PUBG 기록으로만 한다 —
   * 수기 결과는 끝난 시각(finishedAt)이 없어 `findCoopTargetReach` 가 건너뛴다.
   * 확정(COMPLETED) 때까지 목표에 못 닿았으면 실패(벌칙).
   */
  private coopState(scrim: {
    status: ScrimStatus;
    targetPoints?: number | null;
    rounds: {
      resultSource?: string | null;
      results: {
        teamId: string | null;
        points: number;
        kills: number;
        deaths: number;
        finishedAt?: Date | null;
      }[];
    }[];
  }) {
    const results = scrim.rounds.flatMap((round) => round.results);
    const reachedAt = scrim.targetPoints
      ? findCoopTargetReach(
          results.map((r) => ({ ...r, finishedAt: r.finishedAt ?? null })),
          scrim.targetPoints,
        )
      : null;
    return {
      totalPoints: results.reduce((sum, r) => sum + r.points, 0),
      totalKills: results.reduce((sum, r) => sum + r.kills, 0),
      totalDeaths: results.reduce((sum, r) => sum + r.deaths, 0),
      targetPoints: scrim.targetPoints ?? null,
      reachedAt: reachedAt !== null ? new Date(reachedAt).toISOString() : null,
      outcome:
        reachedAt !== null
          ? ("SUCCESS" as const)
          : scrim.status === ScrimStatus.COMPLETED
            ? ("FAIL" as const)
            : ("PENDING" as const),
    };
  }

  private buildLeaderboard(
    scrim: {
      cutoffAt?: Date | null;
      pointRule?: unknown;
      targetPoints?: number | null;
      rounds: {
        roundNumber: number;
        results: {
          teamId: string | null;
          teamName: string;
          placement: number;
          kills: number;
          deaths: number;
          damage?: number;
          points: number;
          finishedAt?: Date | null;
        }[];
      }[];
    },
    teams: { id: string; name: string }[],
  ): ScrimLeaderboardRow[] {
    const roundCount = scrim.rounds.length;
    const rows = new Map<string, ScrimLeaderboardRow>();
    // 목표 선착 — 팀별 도달 시각. 정렬에서 도달한 팀을 먼저 올린다.
    const reach = scrim.targetPoints
      ? findTargetReach(
          scrim.rounds.flatMap((round) =>
            round.results.map((r) => ({
              ...r,
              finishedAt: r.finishedAt ?? null,
            })),
          ),
          scrim.targetPoints,
        )
      : new Map<string, number>();

    // 결과가 아직 없는 팀도 리더보드에 나와야 한다. 빠져 있으면 누가 몇 팀인지 안 보인다.
    for (const team of teams) {
      rows.set(team.id, {
        teamId: team.id,
        teamName: team.name,
        roundPoints: Array(roundCount).fill(null),
        totalPoints: 0,
        totalKills: 0,
        totalDeaths: 0,
        placementSum: 0,
        bestPlacement: null,
        wins: 0,
      });
    }

    scrim.rounds.forEach((round, index) => {
      for (const result of round.results) {
        // 팀이 지워진 기록은 이름 스냅샷으로 자리를 유지한다.
        const key = result.teamId ?? `removed:${result.teamName}`;
        let row = rows.get(key);
        if (!row) {
          row = {
            teamId: result.teamId,
            teamName: result.teamName,
            roundPoints: Array(roundCount).fill(null),
            totalPoints: 0,
            totalKills: 0,
            totalDeaths: 0,
            placementSum: 0,
            bestPlacement: null,
            wins: 0,
          };
          rows.set(key, row);
        }
        row.roundPoints[index] = result.points;
        row.totalPoints += result.points;
        row.totalKills += result.kills;
        row.totalDeaths += result.deaths;
        if (!scrim.cutoffAt) {
          const rule = this.readPointRule(scrim.pointRule);
          row.totalPlacementPoints =
            (row.totalPlacementPoints ?? 0) +
            (rule.placementPoints[result.placement - 1] ?? 0);
          row.lastPlacement = result.placement;
          row.lastDamage = result.damage ?? 0;
        }
        // 치킨이 아닌 수기 판은 순위를 모른다(0). 순위 합·최고 순위에 넣지 않는다.
        if (result.placement >= 1) {
          row.placementSum += result.placement;
          row.bestPlacement =
            row.bestPlacement === null
              ? result.placement
              : Math.min(row.bestPlacement, result.placement);
        }
        if (result.placement === 1) row.wins += 1;
      }
    });

    for (const row of rows.values()) {
      const at = row.teamId ? reach.get(row.teamId) : undefined;
      if (at !== undefined) row.targetReachedAt = new Date(at).toISOString();
    }
    // 킬내기(시간제) — 지금 점수에 처음 닿은 시각. 총점 동점을 플레이 시간으로 가른다.
    // 목표 도달과 같은 계산(판 시작 + 가장 오래 산 팀원)을 팀마다 「지금 총점」을 목표로 돌린다.
    if (scrim.cutoffAt) {
      const results = scrim.rounds.flatMap((round) =>
        round.results.map((r) => ({ ...r, finishedAt: r.finishedAt ?? null })),
      );
      for (const row of rows.values()) {
        if (!row.teamId) continue;
        const mine = results.filter((r) => r.teamId === row.teamId);
        const at = mine.length
          ? findTargetReach(mine, row.totalPoints).get(row.teamId)
          : undefined;
        row.scoreReachedAt =
          at !== undefined ? new Date(at).toISOString() : null;
      }
    }
    return sortScrimLeaderboard([...rows.values()]);
  }
}
