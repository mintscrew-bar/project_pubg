import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from "@nestjs/common";
import {
  Prisma,
  RoomStatus,
  ScrimRoundStatus,
  ScrimStatus,
} from "@nexus/database";
import {
  DEFAULT_PUBG_POINT_RULE,
  calculateScrimPoints,
  defaultPointRuleForMode,
  isValidPointRule,
  sortScrimLeaderboard,
  findKillMatchGoalWinner,
  type PubgPointRule,
  type ScrimLeaderboardRow,
  KILL_MATCH_DURATION_MINUTES,
  formatKillMatchDuration,
  teamSizeForRoom,
} from "@nexus/types";
import { Inject, Optional } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type { RoomProgressScrim } from "../discord/room-progress-panel";
import { CreateScrimDto, SubmitRoundResultDto } from "./dto";
import {
  COLLECT_GRACE_AFTER_CUTOFF_MS,
  type KillMatchCollectionState,
} from "./kill-match-collector.service";
import { PubgApiService } from "../pubg/pubg-api.service";
import {
  ACTIVE_SCRIM_STATUSES,
  currentScrimQuery,
  scrimTeamIdMap,
  snapshotScrimTeams,
} from "./scrim-snapshot.util";
import { ConfigService } from "@nestjs/config";

/** 결과를 어디서 받았는지. 자동 수집이 붙기 전에는 전부 수동이다. */
const RESULT_SOURCE_MANUAL = "MANUAL";

@Injectable()
export class ScrimService implements OnModuleInit {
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

  /** 기동 시 예전 스크림에 스냅샷을 채운다. 기동을 막지 않게 기다리지 않는다. */
  onModuleInit() {
    void this.backfillSnapshots().catch((error: Error) =>
      this.logger.warn(`스크림 스냅샷 백필 실패: ${error.message}`),
    );
  }

  /**
   * 스냅샷이 생기기 전에 만든 스크림을 채운다.
   *
   * 방·팀이 아직 남아 있는 스크림만 살릴 수 있다 — 이미 지워진 방의 기록은
   * 예전 구조(Cascade)에서 함께 사라졌다. 한 번 채우면 다시 하지 않는다.
   */
  async backfillSnapshots() {
    const targets = await this.prisma.scrim.findMany({
      where: { teams: { none: {} }, roomId: { not: null } },
      select: {
        id: true,
        roomId: true,
        status: true,
        updatedAt: true,
        room: {
          select: { name: true, pubgGameMode: true, pubgPlatform: true },
        },
      },
    });
    for (const scrim of targets) {
      if (!scrim.roomId) continue;
      await this.prisma.$transaction(async (tx) => {
        await snapshotScrimTeams(tx, scrim.id, scrim.roomId!);
        const snapshotIds = await scrimTeamIdMap(tx, scrim.id);
        for (const [teamId, scrimTeamId] of snapshotIds) {
          await tx.scrimTeamResult.updateMany({
            where: { teamId, round: { scrimId: scrim.id } },
            data: { scrimTeamId },
          });
        }
        await tx.scrim.update({
          where: { id: scrim.id },
          data: {
            roomName: scrim.room?.name,
            gameMode: scrim.room?.pubgGameMode,
            pubgPlatform: scrim.room?.pubgPlatform,
            completedAt:
              scrim.status === ScrimStatus.COMPLETED ? scrim.updatedAt : null,
          },
        });
      });
    }
    if (targets.length > 0) {
      this.logger.log(`스크림 스냅샷 ${targets.length}건 채움`);
    }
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
      include: {
        teams: { select: { id: true } },
        // 방을 다시 쓰면 지난 스크림이 남아 있다. 막을 건 아직 끝나지 않은 것뿐이다.
        scrims: {
          where: { status: { in: ACTIVE_SCRIM_STATUSES } },
          select: { id: true },
        },
      },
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
        "배틀로얄 내전 또는 킬내기 방에서만 스크림을 만들 수 있습니다.",
      );
    }
    if (room.scrims.length > 0) {
      throw new BadRequestException("이미 스크림이 진행 중인 방입니다.");
    }
    if (room.teams.length < 2) {
      throw new BadRequestException(
        "팀 편성을 먼저 끝내야 스크림을 시작할 수 있습니다.",
      );
    }
    const teamSizes = await this.prisma.team.findMany({
      where: { roomId },
      include: { _count: { select: { members: true } } },
    });
    // 팀 인원은 방마다 다르다 — 킬내기는 듀오·3인·스쿼드 중 방장이 고른 값.
    const teamSize = teamSizeForRoom(room);
    if (
      teamSizes.length * teamSize !== room.maxParticipants ||
      teamSizes.some((team) => team._count.members !== teamSize)
    ) {
      throw new BadRequestException(
        `방 정원에 맞게 모든 팀을 ${teamSize}명씩 채운 뒤 시작해주세요.`,
      );
    }

    // 킬내기와 배틀로얄은 점수 규칙이 아예 다르다(킬내기는 사망이 감점).
    const pointRule =
      dto.pointRule ??
      defaultPointRuleForMode(room.pubgGameMode ?? "BATTLE_ROYALE");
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
        teams.length < 2 ||
        teams.some((team) => team.members.length !== teamSize)
      ) {
        throw new BadRequestException(
          `모든 팀을 ${teamSize}명으로 편성한 뒤 시작해주세요.`,
        );
      }
      const roster: KillMatchCollectionState["roster"] = [];
      // 막는 사람을 한 명씩 알려주면 방장이 고치고 다시 누르기를 반복한다.
      // 걸리는 참가자를 전부 모아 이름까지 한 번에 알려준다.
      const blocked: string[] = [];
      for (const team of teams)
        for (const member of team.members) {
          const account = member.user.pubgAccounts[0];
          if (
            !account?.playerId ||
            !account.lastMatchShard ||
            account.lastMatchShard !== room.pubgPlatform
          ) {
            blocked.push(member.user.username);
            continue;
          }
          roster.push({
            teamId: team.id,
            teamName: team.name,
            playerId: account.playerId,
            platform: account.lastMatchShard,
          });
        }
      if (blocked.length > 0)
        throw new BadRequestException(
          `대표 배그 계정이 없거나 방 플랫폼과 다른 참가자가 있습니다: ${blocked.join(", ")}`,
        );
      if (new Set(roster.map((p) => p.playerId)).size !== roster.length)
        throw new BadRequestException("참가 계정이 중복됩니다.");
      collection = { roster, cursor: 0, pending: [], seen: [] };
      // 시작 전에 기존 경기 ID를 제외해 첫 집계가 과거 기록 탐색으로 밀리지 않게 한다.
      // 각 스쿼드의 네 계정은 같은 경기에 참가하므로 팀당 한 계정의 목록을 조회한다.
      for (const teamId of new Set(roster.map((p) => p.teamId))) {
        const anchor = roster.find((p) => p.teamId === teamId)!;
        collection.seen.push(
          ...(await this.pubgApi!.getPlayerMatchIds(
            anchor.platform,
            anchor.playerId,
            false,
          )),
        );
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
          // 방이 사라진 뒤에도 전적에 보일 정보
          roomName: room.name,
          gameMode: room.pubgGameMode,
          pubgPlatform: room.pubgPlatform,
          totalRounds,
          // 시간제(킬내기)는 팀장이 전원 준비하기 전까지 시계를 돌리지 않는다.
          // 만들자마자 시작하면 아무도 안 모인 채로 제한시간이 흘러간다.
          startsAt: timed ? null : startsAt,
          cutoffAt: null,
          // 목표 점수는 시작할 때 방에서 옮겨 둔다. 방 설정이 나중에 바뀌어도 이 판은 그대로다.
          targetScore: timed ? (room.killMatchTargetScore ?? null) : null,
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
      // 시작 시점의 팀·선수를 남긴다 — 팀이 지워져도 개인 전적이 남게
      await snapshotScrimTeams(tx, scrim.id, roomId);
      return scrim;
    });
    // 준비 상태는 방 기준 메모리라, 중단된 지난 판의 준비가 새 판에 남지 않게 비운다
    this.readyCaptains.delete(roomId);
    return { ...created, collectorState: undefined };
  }

  /** 방 기준 스크림 조회 + 누적 리더보드 */
  async getScrimByRoom(roomId: string) {
    const scrim = await this.prisma.scrim.findFirst({
      ...currentScrimQuery(roomId),
      include: {
        rounds: {
          orderBy: { roundNumber: "asc" },
          include: {
            results: { orderBy: { placement: "asc" } },
          },
        },
        teams: { orderBy: { slot: "asc" } },
        room: { select: { status: true } },
      },
    });
    if (!scrim) return null;
    // 방을 다시 쓰려고 대기실로 돌아왔으면 확정된 지난 스크림은 "기록"이다.
    // 그걸 현재 스크림으로 돌려주면 스크림 화면이 지난 결과에 머물러 새 판을 만들 수 없다.
    // 대기실(WAITING)뿐 아니라 다시 편성을 마친 상태(DRAFT_COMPLETED)도 마찬가지다 —
    // 같은 팀으로 이어가거나 새로 편성한 뒤에 지난 결과가 뜨면 새 판을 시작할 수 없다.
    // 스크림이 확정되면 방도 같이 COMPLETED 가 되므로, 방이 COMPLETED 가 아니면 지난 판이다.
    if (
      scrim.status === ScrimStatus.COMPLETED &&
      scrim.room &&
      scrim.room.status !== RoomStatus.COMPLETED
    ) {
      return null;
    }

    // 리더보드 팀은 스냅샷에서 읽는다. 방 팀을 읽으면 방을 다시 쓴 뒤에
    // 지난 스크림 결과가 새 팀 이름으로 보인다. 스냅샷이 없는 예전 스크림만 방 팀으로.
    const teams =
      scrim.teams.length > 0
        ? scrim.teams.map((t) => ({
            id: t.teamId ?? `snapshot:${t.id}`,
            name: t.name,
            color: t.color,
            scrimTeamId: t.id,
          }))
        : (
            await this.prisma.team.findMany({
              where: { roomId },
              select: { id: true, name: true, color: true },
              orderBy: { createdAt: "asc" },
            })
          ).map((t) => ({ ...t, scrimTeamId: null }));

    // 목표 점수 선착: 판이 끝난 시각 순으로 다시 쌓아 승자를 고르고,
    // 그 뒤에 끝난 판은 점수에서 뺀다(화면에는 "목표 달성 뒤"로 남긴다).
    const goal = this.resolveGoal(scrim, teams);
    const rounds = scrim.rounds.map((round) => ({
      ...round,
      afterGoal: goal.excluded.has(round.id),
    }));

    return {
      ...scrim,
      rounds,
      collectorState: undefined,
      pointRule: this.readPointRule(scrim.pointRule),
      teams: undefined,
      room: undefined,
      goal: goal.winner,
      leaderboard: this.buildLeaderboard(
        {
          ...scrim,
          rounds: scrim.rounds.map((round) =>
            goal.excluded.has(round.id) ? { ...round, results: [] } : round,
          ),
        },
        teams,
      ),
      // 시작 전에는 누가 준비했는지가 화면의 전부다.
      ready:
        scrim.status === ScrimStatus.PENDING
          ? await this.getReadyState(roomId)
          : null,
    };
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

  /** 준비 현황. 화면이 누가 남았는지 보여준다. */
  async getReadyState(roomId: string) {
    const captains = await this.loadCaptains(roomId);
    const ready = this.readyCaptains.get(roomId) ?? new Set<string>();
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
    const scrim = await this.prisma.scrim.findFirst({
      ...currentScrimQuery(roomId),
      select: { id: true, status: true, cutoffAt: true },
    });
    if (!scrim) throw new NotFoundException("시작된 스크림이 없습니다.");
    if (scrim.status !== ScrimStatus.PENDING) {
      throw new BadRequestException("이미 시작한 경기입니다.");
    }

    const captains = await this.loadCaptains(roomId);
    const isCaptain = captains.some((team) => team.captainId === userId);
    if (!isCaptain) {
      throw new ForbiddenException("팀장만 준비할 수 있습니다.");
    }

    const ready = this.readyCaptains.get(roomId) ?? new Set<string>();
    if (ready.has(userId)) ready.delete(userId);
    else ready.add(userId);
    this.readyCaptains.set(roomId, ready);

    const allReady =
      captains.length > 0 &&
      captains.every((team) => ready.has(team.captainId));

    if (!allReady) {
      return { started: false as const, ...(await this.getReadyState(roomId)) };
    }

    // 마지막 팀장이 누른 순간이 시작이다.
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { killMatchDurationMinutes: true },
    });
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
        cutoffAt: new Date(
          startsAt.getTime() +
            (room?.killMatchDurationMinutes ??
              KILL_MATCH_DURATION_MINUTES.default) *
              60_000,
        ),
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

    const rule = this.readPointRule(scrim.pointRule);

    await this.prisma.$transaction(async (tx) => {
      const snapshotIds = await scrimTeamIdMap(tx, scrim.id);
      // 다시 입력하면 통째로 갈아끼운다. 부분 수정은 합계가 어긋나기 쉽다.
      await tx.scrimTeamResult.deleteMany({ where: { roundId: round.id } });
      await tx.scrimTeamResult.createMany({
        data: dto.results.map((row) => ({
          roundId: round.id,
          teamId: row.teamId,
          scrimTeamId: snapshotIds.get(row.teamId) ?? null,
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

    // 목표를 먼저 넘긴 팀이 나온 뒤에 끝난 판은 이 킬내기의 판이 아니다.
    // 남겨 두면 확정 뒤 전적·랭킹에 승부와 상관없는 킬이 섞이므로 확정할 때 지운다.
    if (scrim.targetScore) {
      const recorded = await this.prisma.scrimRound.findMany({
        where: { scrimId: scrim.id, status: ScrimRoundStatus.COMPLETED },
        include: { results: true },
      });
      const goal = this.resolveGoal(
        { targetScore: scrim.targetScore, rounds: recorded },
        [],
      );
      if (goal.excluded.size > 0)
        await this.prisma.scrimRound.deleteMany({
          where: { id: { in: [...goal.excluded] } },
        });
    }

    const completed = await this.prisma.scrimRound.count({
      where: { scrimId: scrim.id, status: ScrimRoundStatus.COMPLETED },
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
      this.prisma.scrim.update({
        where: { id: scrim.id },
        data: { status: ScrimStatus.COMPLETED, completedAt: new Date() },
      }),
      this.prisma.room.update({
        where: { id: roomId },
        data: { status: RoomStatus.COMPLETED },
      }),
    ]);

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
   * 진행 중인 킬내기 연장 (방장).
   *
   * 접속이 늦은 사람이 있거나 판이 길어질 때 방장이 시간을 늘린다. 종료 시각만
   * 미루면 수집기가 그만큼 더 본다. 끝난 뒤에는 늘릴 수 없다 — 그 사이에 돈
   * 다른 판이 내전 기록으로 섞인다.
   */
  async extendKillMatch(hostId: string, roomId: string, minutes: number) {
    const { scrim } = await this.findOwnedScrim(hostId, roomId);
    if (
      scrim.status !== ScrimStatus.IN_PROGRESS ||
      !scrim.cutoffAt ||
      !scrim.startsAt
    ) {
      throw new BadRequestException("진행 중인 킬내기만 연장할 수 있습니다.");
    }
    if (Date.now() >= scrim.cutoffAt.getTime()) {
      throw new BadRequestException("이미 끝난 경기는 연장할 수 없습니다.");
    }
    const nextCutoff = new Date(scrim.cutoffAt.getTime() + minutes * 60_000);
    const totalMinutes = Math.round(
      (nextCutoff.getTime() - scrim.startsAt.getTime()) / 60_000,
    );
    if (totalMinutes > KILL_MATCH_DURATION_MINUTES.max) {
      throw new BadRequestException(
        `전체 진행시간은 ${formatKillMatchDuration(KILL_MATCH_DURATION_MINUTES.max)}을 넘을 수 없습니다.`,
      );
    }
    // 동시에 두 번 눌려도 한 번만 늘어나게 이전 종료 시각을 조건으로 건다
    const updated = await this.prisma.scrim.updateMany({
      where: {
        id: scrim.id,
        status: ScrimStatus.IN_PROGRESS,
        cutoffAt: scrim.cutoffAt,
      },
      data: { cutoffAt: nextCutoff },
    });
    if (!updated.count) {
      throw new BadRequestException(
        "경기 상태가 바뀌었습니다. 다시 시도해주세요.",
      );
    }
    void this.discordBot?.updateRoomNotification(roomId).catch(() => undefined);
    return this.getScrimByRoom(roomId);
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
        teams: { select: { id: true, name: true } },
      },
    });
    if (!room) throw new NotFoundException("방을 찾을 수 없습니다.");
    if (room.hostId !== hostId) {
      throw new ForbiddenException("방장만 스크림을 조작할 수 있습니다.");
    }
    const scrim = await this.prisma.scrim.findFirst(currentScrimQuery(roomId));
    if (!scrim) throw new NotFoundException("시작된 스크림이 없습니다.");
    if (scrim.status === ScrimStatus.COMPLETED) {
      throw new BadRequestException("이미 확정된 스크림입니다.");
    }
    return { room, scrim, teams: room.teams };
  }

  /** 저장된 규칙이 깨져 있으면 기본표로 떨어뜨린다. 화면이 비는 것보다 낫다. */
  private readPointRule(value: unknown): PubgPointRule {
    if (isValidPointRule(value)) return value;
    this.logger.warn("스크림 포인트 규칙이 올바르지 않아 기본표를 씁니다.");
    return DEFAULT_PUBG_POINT_RULE;
  }

  /**
   * 목표 점수 선착 판정 + 점수에서 뺄 판.
   *
   * 승자가 목표를 넘긴 시각보다 **늦게 끝난** 판은 뺀다. 끝난 시각을 모르는 판
   * (직접 입력 등)은 승자가 정해진 뒤라면 함께 빠진다.
   */
  private resolveGoal(
    scrim: {
      targetScore?: number | null;
      rounds: {
        id: string;
        roundNumber: number;
        endedAt: Date | null;
        results: {
          teamId: string | null;
          scrimTeamId?: string | null;
          teamName: string;
          points: number;
        }[];
      }[];
    },
    teams: { id: string; name: string; scrimTeamId?: string | null }[],
  ) {
    const excluded = new Set<string>();
    const idBySnapshot = new Map(
      teams
        .filter((t) => t.scrimTeamId)
        .map((t) => [t.scrimTeamId as string, t.id]),
    );
    const winner = findKillMatchGoalWinner(
      scrim.rounds
        .filter((round) => round.results.length > 0)
        .map((round) => ({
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
    if (!winner) return { winner: null, excluded };
    const limit = winner.reachedAt?.getTime() ?? Number.POSITIVE_INFINITY;
    for (const round of scrim.rounds) {
      const ended = round.endedAt?.getTime() ?? Number.POSITIVE_INFINITY;
      if (round.results.length > 0 && ended > limit) excluded.add(round.id);
    }
    return {
      winner: {
        // 화면의 리더보드 줄과 맞출 수 있게 방 팀 id 로 돌려준다(없으면 null)
        teamId:
          idBySnapshot.get(winner.teamKey) ??
          (teams.some((t) => t.id === winner.teamKey) ? winner.teamKey : null),
        teamName: winner.teamName,
        reachedAt: winner.reachedAt,
        roundNumber: winner.roundNumber,
        total: winner.total,
      },
      excluded,
    };
  }

  /**
   * 누적 리더보드.
   *
   * 결과가 없는 라운드는 0점이 아니라 null 로 둔다. "아직 안 한 판"과
   * "0점을 받은 판"은 다르고, 합계에도 다르게 들어가야 한다.
   */
  private buildLeaderboard(
    scrim: {
      cutoffAt?: Date | null;
      pointRule?: unknown;
      rounds: {
        roundNumber: number;
        results: {
          teamId: string | null;
          scrimTeamId?: string | null;
          teamName: string;
          placement: number;
          kills: number;
          deaths: number;
          damage?: number;
          points: number;
        }[];
      }[];
    },
    teams: { id: string; name: string; scrimTeamId?: string | null }[],
  ): ScrimLeaderboardRow[] {
    // 결과 행 → 리더보드 줄 키. 스냅샷 팀이 있으면 그걸로 묶는다 — 방 팀이
    // 지워져 teamId 가 비어도 같은 줄에 모인다.
    const keyBySnapshot = new Map(
      teams
        .filter((t) => t.scrimTeamId)
        .map((t) => [t.scrimTeamId as string, t.id]),
    );
    const roundCount = scrim.rounds.length;
    const rows = new Map<string, ScrimLeaderboardRow>();

    // 결과가 아직 없는 팀도 리더보드에 나와야 한다. 빠져 있으면 누가 몇 팀인지 안 보인다.
    for (const team of teams) {
      rows.set(team.id, {
        // 방 팀이 이미 지워진 스냅샷 팀은 teamId 가 없다(결과 입력 대상이 아니다)
        teamId: team.id.startsWith("snapshot:") ? null : team.id,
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
        const key =
          (result.scrimTeamId && keyBySnapshot.get(result.scrimTeamId)) ??
          result.teamId ??
          `removed:${result.teamName}`;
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
        row.placementSum += result.placement;
        row.bestPlacement =
          row.bestPlacement === null
            ? result.placement
            : Math.min(row.bestPlacement, result.placement);
        if (result.placement === 1) row.wins += 1;
      }
    });

    return sortScrimLeaderboard([...rows.values()]);
  }
}
