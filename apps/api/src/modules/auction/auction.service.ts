import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
  Inject,
  OnModuleInit,
  Logger,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { startBlocked } from "../room/start-blocked";
import { RedisService } from "../redis/redis.service";
import { Prisma } from "@nexus/database";
import { RoomStatus, TeamCaptainSelection, TeamMode } from "@nexus/database";
import {
  calculateCaptainScore,
  calculateTierScore,
} from "../common/tier-score.util";
import {
  DEFAULT_GAME,
  getGame,
  teamCountForRoster,
  teamSizeForRoom,
} from "@nexus/types";
import { recordRoomOutcome } from "../common/room-outcome.util";

const BONUS_GOLD = 500;
const DEFAULT_BID_TIME_SECONDS = 30;
const BID_EXTENSION_SECONDS = 10;
const MAX_EXTENDED_BID_TIME_SECONDS = 30;
const MIN_BID_TIME_SECONDS = 5;
const MAX_BID_TIME_SECONDS = 120;
const DEFAULT_BID_INCREMENT = 50;
/** 경매를 돌릴 수 있는 최소 인원. 정원 미달 테스트 로비를 허용하는 하한값. */
const MIN_AUCTION_PLAYERS = 4;
/**
 * 편성 점수가 없는 배그 참가자에게 매기는 중간값.
 * 배그 편성 점수는 선택 항목이라 비어 있는 사람이 많다.
 */
const NEUTRAL_PUBG_SCORE = 50;

/**
 * 매물 카드를 그리는 데 필요한 라이엇 계정 조회 모양.
 *
 * 카드에는 대표 티어 말고도 라인별 티어와 주 역할 선호 픽이 올라간다.
 * 두 관계를 빼먹으면 카드가 조회 경로마다 다르게 그려지므로,
 * 매물 페이로드를 만드는 모든 조회가 이 상수를 함께 쓴다.
 */
const AUCTION_RIOT_ACCOUNT_INCLUDE = {
  where: { isPrimary: true },
  include: {
    roleTiers: true,
    /** order 오름차순 = 본인이 매긴 선호 순서. 카드는 앞에서부터 자른다. */
    championPreferences: { orderBy: { order: "asc" } },
  },
} satisfies Prisma.User$riotAccountsArgs;

export interface AuctionState {
  roomId: string;
  hostId?: string;
  currentPlayerIndex: number;
  currentHighestBid: number;
  currentHighestBidder: string | null; // teamId of the current leading bidder
  currentHighestBidderName?: string | null;
  timerEnd: number;
  yuchalCount: number;
  maxYuchalCycles: number;
  deferredPlayerIds?: string[];
  yuchalCountsByPlayer?: Record<string, number>;
  // 입찰 포기(fold): 포기한 팀은 이번 매물에 입찰할 수 없다. 매물이 바뀌면 초기화.
  // 입찰자가 있는 상태에서 나머지 전원이 포기하면 현재가로 즉시 낙찰,
  // 아무도 입찰하지 않은 채 전원이 포기하면 유찰. (필드명은 wire 호환을 위해 skip 유지)
  skipVotePlayerId?: string | null;
  skipTeamIds?: string[];
  skipVotesRequired?: number;
  bidIncrement: number;
  // 팀당 인원 — 킬내기 방은 방장이 고른 인원(듀오 2·3인·스쿼드 4). 화면의 빈 칸 수에 쓴다.
  teamSize?: number;
  botCaptainIds: string[]; // captain userIds whose usernames match testbot_*
}

export interface CaptainSelectionPhase {
  mode: TeamCaptainSelection;
  requiredCount: number;
  volunteers: string[]; // userId[]
  timerEnd: number | null;
  timerHandle: ReturnType<typeof setTimeout> | null;
  hostId: string; // 재연결 시 방장 식별용 (직렬화 포함)
}

@Injectable()
export class AuctionService implements OnModuleInit {
  private readonly logger = new Logger(AuctionService.name);
  /** 인메모리 경매 상태 (빠른 동기 접근용) — Redis와 동기화됨 */
  private auctionStates = new Map<string, AuctionState>();
  /** 인메모리 주장 선정 단계 (빠른 동기 접근용) — Redis와 동기화됨 */
  private captainPhases = new Map<string, CaptainSelectionPhase>();
  /** setTimeout 핸들 — 직렬화 불가로 인메모리 전용 유지 */
  private captainTimerHandles = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private discordVoiceService: any; // DiscordVoiceService (optional dependency)
  private discordBotService: any; // DiscordBotService (optional dependency) — 공지 해산용

  // Redis 키 상수
  private static readonly AUCTION_STATE_KEY = (roomId: string) =>
    `auction:state:${roomId}`;
  private static readonly CAPTAIN_PHASE_KEY = (roomId: string) =>
    `auction:captain-phase:${roomId}`;
  private static readonly AUCTION_TTL = 4 * 60 * 60; // 4시간 (진행 중인 경매 최대 지속 시간)
  private static readonly CAPTAIN_TTL = 120; // 2분 (팀장 선정은 단기 세션)

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() @Inject("DISCORD_VOICE_SERVICE") discordVoice?: any,
    @Optional() @Inject("DISCORD_BOT_SERVICE") discordBot?: any,
  ) {
    this.discordVoiceService = discordVoice;
    this.discordBotService = discordBot;
  }

  /**
   * 서버 시작 시 Redis에 남아있는 경매/팀장 선정 상태 복원
   * (서버 재시작 내구성 확보)
   */
  async onModuleInit() {
    try {
      await this._restoreStatesFromRedis();
    } catch (error) {
      console.warn(
        "[AuctionService] Redis 상태 복원 실패 (정상 시작으로 계속):",
        error,
      );
    }
  }

  /**
   * 서버 시작 시 DB의 진행 중 경매 방 목록을 조회 후
   * 각 방의 상태를 Redis에서 복원 (KEYS 명령 없이 안전하게 복원)
   */
  private async _restoreStatesFromRedis() {
    // DRAFT / TEAM_SELECTION 상태인 방만 조회 (경매가 진행 중일 수 있는 상태)
    const activeRooms = await this.prisma.room.findMany({
      where: { status: { in: [RoomStatus.DRAFT, RoomStatus.TEAM_SELECTION] } },
      select: { id: true },
    });

    if (activeRooms.length === 0) return;

    let restoredCount = 0;
    await Promise.all(
      activeRooms.map(async ({ id: roomId }) => {
        const [stateStr, phaseStr] = await Promise.all([
          this.redis.get(AuctionService.AUCTION_STATE_KEY(roomId)),
          this.redis.get(AuctionService.CAPTAIN_PHASE_KEY(roomId)),
        ]);

        if (stateStr) {
          try {
            this.auctionStates.set(
              roomId,
              JSON.parse(stateStr) as AuctionState,
            );
            restoredCount++;
          } catch {
            // 손상된 값 무시
          }
        }

        if (phaseStr) {
          try {
            const phase = JSON.parse(phaseStr) as CaptainSelectionPhase;
            // timerHandle은 직렬화 불가 — null로 복원
            phase.timerHandle = null;
            this.captainPhases.set(roomId, phase);
          } catch {
            // 손상된 값 무시
          }
        }
      }),
    );

    if (restoredCount > 0) {
      console.log(
        `[AuctionService] 경매 상태 ${restoredCount}건 Redis에서 복원됨`,
      );
    }
  }

  /** 경매 상태를 인메모리 + Redis에 저장 */
  private _setAuctionState(roomId: string, state: AuctionState): void {
    this.auctionStates.set(roomId, state);
    this.redis
      .set(
        AuctionService.AUCTION_STATE_KEY(roomId),
        JSON.stringify(state),
        AuctionService.AUCTION_TTL,
      )
      .catch((e) =>
        console.warn(
          "[AuctionService] Redis 경매 상태 저장 실패 (%s):",
          roomId,
          e,
        ),
      );
  }

  /** 경매 상태를 인메모리 + Redis에서 삭제 */
  private _deleteAuctionState(roomId: string): void {
    this.auctionStates.delete(roomId);
    this.redis
      .del(AuctionService.AUCTION_STATE_KEY(roomId))
      .catch((e) =>
        console.warn(
          "[AuctionService] Redis 경매 상태 삭제 실패 (%s):",
          roomId,
          e,
        ),
      );
  }

  /**
   * 경매 매물 카드에 실을 값.
   *
   * 롤은 라이엇 티어가 실력 지표지만 배그에는 그런 게 없다. 롤 계정만 보면
   * 배그 방에서는 전원이 "UNRANKED"로 뜨고 점수가 전부 같아진다.
   * 배그는 NEXUS 편성 등급·점수를 싣고, 라인 관련 값은 아예 비운다.
   */
  private _mapAuctionParticipant(participant: any, gameTitle?: string) {
    const acc = participant?.user?.riotAccounts?.[0];
    const pubg = participant?.user?.pubgAccounts?.[0];
    const base = {
      id: participant?.userId ?? participant?.user?.id ?? participant?.id,
      participantId: participant?.id,
      userId: participant?.userId ?? participant?.user?.id,
      username:
        participant?.user?.username ?? participant?.username ?? "Unknown",
      avatar: participant?.user?.avatar ?? participant?.avatar,
    };

    if (gameTitle === "PUBG") {
      return {
        ...base,
        // 롤 티어 배지를 그리지 않도록 비운다.
        tier: null,
        rank: null,
        mainRole: null,
        subRole: null,
        /** 인게임 닉네임 — 배그는 이걸로 서로를 알아본다. */
        pubgName: pubg?.playerName ?? null,
        /** NEXUS 편성 등급(1~5). 없으면 "산정 전"이다. */
        nexusTier: pubg?.nexusTier ?? null,
        mmr: pubg?.nexusScore ?? NEUTRAL_PUBG_SCORE,
        position: null,
      };
    }

    const mainRole = acc?.mainRole ?? null;

    return {
      ...base,
      tier: acc?.tier ?? "UNRANKED",
      rank: acc?.rank,
      mainRole: acc?.mainRole,
      subRole: acc?.subRole,
      mmr: calculateTierScore(
        acc?.tier || "UNRANKED",
        acc?.rank || "",
        acc?.lp || 0,
      ),
      position: participant?.assignedRole ?? acc?.mainRole ?? "FLEX",
      /**
       * 라인별 티어. 계정 등록 때 본인이 직접 적는 선택 항목이라 대부분 비어 있다.
       * 비어 있으면 카드는 기존처럼 대표 티어 하나만 그린다 — 없는 값을 추정해서
       * 채우면 입찰자가 그걸 실측으로 오해한다.
       */
      roleTiers: (acc?.roleTiers ?? []).map((entry: any) => ({
        role: entry.role,
        tier: entry.tier,
        rank: entry.rank,
        lp: entry.lp,
      })),
      /**
       * 주 역할 선호 픽. 경매는 30초 안에 판단해야 해서 전 라인을 다 펼치지 않고
       * 어느 라인으로 쓸지가 이미 정해진 주 역할만 보여준다.
       */
      champions: mainRole
        ? (acc?.championPreferences ?? [])
            .filter((pref: any) => pref.role === mainRole)
            .map((pref: any) => pref.championId)
        : [],
    };
  }

  private _getParticipantScore(participant: any, gameTitle?: string): number {
    if (gameTitle === "PUBG") {
      // 편성 점수가 없는 사람은 중간값으로 둔다. 0으로 두면 점수를 안 넣은
      // 사람이 전부 매물 끝으로 밀린다.
      return (
        participant?.user?.pubgAccounts?.[0]?.nexusScore ?? NEUTRAL_PUBG_SCORE
      );
    }
    const acc = participant?.user?.riotAccounts?.[0];
    return calculateCaptainScore(acc);
  }

  private _sortAuctionParticipants<
    T extends { joinedAt?: Date | string | null },
  >(participants: T[], gameTitle?: string): T[] {
    return [...participants].sort((a: any, b: any) => {
      const scoreDiff =
        this._getParticipantScore(b, gameTitle) -
        this._getParticipantScore(a, gameTitle);
      if (scoreDiff !== 0) return scoreDiff;

      const aJoined = a.joinedAt ? new Date(a.joinedAt).getTime() : 0;
      const bJoined = b.joinedAt ? new Date(b.joinedAt).getTime() : 0;
      return aJoined - bJoined;
    });
  }

  private _syncCurrentAuctionPlayer<T extends { id: string }>(
    state: AuctionState,
    participants: T[],
  ): T | undefined {
    const isLegacyState = !Array.isArray(state.deferredPlayerIds);
    const availableIds = new Set(
      participants.map((participant) => participant.id),
    );
    const counts = state.yuchalCountsByPlayer ?? {};

    if (isLegacyState) {
      const legacyCurrent = participants[state.currentPlayerIndex];
      if (legacyCurrent && state.yuchalCount > 0) {
        counts[legacyCurrent.id] = state.yuchalCount;
      }
      state.deferredPlayerIds = participants
        .slice(0, state.currentPlayerIndex)
        .map((participant) => participant.id);
    }

    state.deferredPlayerIds = [
      ...new Set(
        (state.deferredPlayerIds ?? []).filter((id) => availableIds.has(id)),
      ),
    ];
    state.yuchalCountsByPlayer = Object.fromEntries(
      Object.entries(counts).filter(([id]) => availableIds.has(id)),
    );

    const deferred = new Set(state.deferredPlayerIds);
    let nextIndex = participants.findIndex(
      (participant) => !deferred.has(participant.id),
    );

    // Every remaining player has appeared once. Start the next unsold cycle.
    if (nextIndex === -1 && participants.length > 0) {
      state.deferredPlayerIds = [];
      nextIndex = 0;
    }

    state.currentPlayerIndex = Math.max(0, nextIndex);
    const currentPlayer = participants[nextIndex];
    if (state.skipVotePlayerId !== (currentPlayer?.id ?? null)) {
      state.skipVotePlayerId = currentPlayer?.id ?? null;
      state.skipTeamIds = [];
    }
    state.yuchalCount = currentPlayer
      ? (state.yuchalCountsByPlayer[currentPlayer.id] ?? 0)
      : 0;
    return currentPlayer;
  }

  /** 팀장 선정 단계를 인메모리 + Redis에 저장 (timerHandle 제외) */
  private _setCaptainPhase(roomId: string, phase: CaptainSelectionPhase): void {
    this.captainPhases.set(roomId, phase);
    const { timerHandle: _, ...serializable } = phase; // timerHandle 제외
    this.redis
      .set(
        AuctionService.CAPTAIN_PHASE_KEY(roomId),
        JSON.stringify(serializable),
        AuctionService.CAPTAIN_TTL,
      )
      .catch((e) =>
        console.warn(
          "[AuctionService] Redis 팀장 단계 저장 실패 (%s):",
          roomId,
          e,
        ),
      );
  }

  /** 팀장 선정 단계를 인메모리 + Redis에서 삭제 */
  private _deleteCaptainPhase(roomId: string): void {
    const handle = this.captainTimerHandles.get(roomId);
    if (handle) {
      clearTimeout(handle);
      this.captainTimerHandles.delete(roomId);
    }
    this.captainPhases.delete(roomId);
    this.redis
      .del(AuctionService.CAPTAIN_PHASE_KEY(roomId))
      .catch((e) =>
        console.warn(
          "[AuctionService] Redis 팀장 단계 삭제 실패 (%s):",
          roomId,
          e,
        ),
      );
  }

  private getBidTimeLimitSeconds(room?: {
    bidTimeLimit?: number | null;
  }): number {
    const configured =
      typeof room?.bidTimeLimit === "number"
        ? room.bidTimeLimit
        : DEFAULT_BID_TIME_SECONDS;

    return Math.min(
      MAX_BID_TIME_SECONDS,
      Math.max(MIN_BID_TIME_SECONDS, configured),
    );
  }

  private getBaseBidTimerMs(room?: { bidTimeLimit?: number | null }): number {
    return this.getBidTimeLimitSeconds(room) * 1000;
  }

  private getExtendedBidTimerEnd(currentTimerEnd: number): number {
    const maxExtendedTimerEnd =
      Date.now() + MAX_EXTENDED_BID_TIME_SECONDS * 1000;
    if (currentTimerEnd >= maxExtendedTimerEnd) return currentTimerEnd;

    return Math.min(
      currentTimerEnd + BID_EXTENSION_SECONDS * 1000,
      maxExtendedTimerEnd,
    );
  }

  // ========================================
  // Auction Initialization
  // ========================================

  async startAuction(hostId: string, roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER" },
          include: {
            user: {
              include: {
                riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                pubgAccounts: {
                  where: { isPrimary: true },
                },
              },
            },
          },
        },
        teams: true,
      },
    });

    if (!room) {
      throw new NotFoundException("Room not found");
    }

    if (room.hostId !== hostId) {
      throw new ForbiddenException("Only host can start auction");
    }

    // startGame()이 WAITING → DRAFT로 원자 전환 후 호출되므로 DRAFT도 수용
    if (
      room.status !== RoomStatus.WAITING &&
      room.status !== RoomStatus.DRAFT
    ) {
      throw new BadRequestException("Room already started");
    }

    if (room.teamMode !== TeamMode.AUCTION) {
      throw new BadRequestException("Room is not in auction mode");
    }

    // 팀 수는 게임별 팀 인원으로 나눈다(롤 5인, 배그 4인).
    // 최소 인원은 게임과 무관한 하한값 — 정원이 덜 차도 돌려볼 수 있게 둔다.
    if (room.participants.length < MIN_AUCTION_PLAYERS) {
      // 화면 토스트가 영어 문구를 기술 오류로 보고 덮어써서 한국어로 바꿨다.
      throw new BadRequestException(
        startBlocked(
          "ROSTER",
          `경매는 최소 ${MIN_AUCTION_PLAYERS}명이 있어야 시작할 수 있습니다. (현재 ${room.participants.length}명)`,
        ),
      );
    }
    // 배그는 정원이 차야 편성을 시작한다. 자동 밸런스·자유 팀 선택과 같은 규칙이다.
    // 덜 찬 채로 경매를 돌리면 팀이 실제 인원으로 만들어져 스크림 생성에서
    // 막히는데, 그 시점엔 편성이 이미 끝나 되돌릴 수도 없다.
    if (
      getGame(room.gameTitle ?? DEFAULT_GAME).requiresFullRoomForTeams &&
      room.participants.length !== room.maxParticipants
    ) {
      throw new BadRequestException(
        startBlocked(
          "ROSTER",
          `모든 팀 자리가 채워져야 경매를 시작할 수 있습니다. (현재 ${room.participants.length}/${room.maxParticipants}명)`,
        ),
      );
    }
    const numTeams = teamCountForRoster(
      {
        gameTitle: room.gameTitle,
        pubgGameMode: room.pubgGameMode,
        pubgSquadSize: room.pubgSquadSize,
      },
      room.participants.length,
    );

    const captainMode = room.captainSelection ?? TeamCaptainSelection.TIER;

    // MANUAL / VOLUNTEER enter captain selection first and defer auction start.
    if (captainMode === TeamCaptainSelection.MANUAL) {
      await this.prisma.room.update({
        where: { id: roomId },
        data: { status: RoomStatus.DRAFT },
      });

      // MANUAL 모드도 Redis에 저장해야 재연결 시 복원 가능
      const manualPhase: CaptainSelectionPhase = {
        mode: TeamCaptainSelection.MANUAL,
        requiredCount: numTeams,
        volunteers: [],
        timerEnd: null,
        timerHandle: null,
        hostId,
      };
      this._setCaptainPhase(roomId, manualPhase);

      return {
        captainSelectionPhase: {
          mode: TeamCaptainSelection.MANUAL,
          requiredCount: numTeams,
          volunteers: [],
          timerEnd: null,
        },
        participants: room.participants.map((p) =>
          this._mapAuctionParticipant(p, room.gameTitle),
        ),
      };
    }

    if (captainMode === TeamCaptainSelection.VOLUNTEER) {
      const timerEnd = Date.now() + 30_000;

      await this.prisma.room.update({
        where: { id: roomId },
        data: { status: RoomStatus.DRAFT },
      });

      const phase: CaptainSelectionPhase = {
        mode: TeamCaptainSelection.VOLUNTEER,
        requiredCount: numTeams,
        volunteers: [],
        timerEnd,
        timerHandle: null,
        hostId,
      };
      this._setCaptainPhase(roomId, phase);

      return {
        captainSelectionPhase: {
          mode: TeamCaptainSelection.VOLUNTEER,
          requiredCount: numTeams,
          volunteers: [],
          timerEnd,
        },
        participants: room.participants.map((p) =>
          this._mapAuctionParticipant(p, room.gameTitle),
        ),
      };
    }

    // TIER (default): choose captains automatically by MMR.
    return this._startAuctionWithCaptains(hostId, roomId, room);
  }

  // ========================================
  // Captain Selection Helpers
  // ========================================

  private async _startAuctionWithCaptains(
    _hostId: string,
    roomId: string,
    room: any,
  ) {
    const numTeams = teamCountForRoster(
      {
        gameTitle: room.gameTitle,
        pubgGameMode: room.pubgGameMode,
        pubgSquadSize: room.pubgSquadSize,
      },
      room.participants.length,
    );

    const sortedPlayers = this._sortAuctionParticipants(
      room.participants,
      room.gameTitle,
    );

    const captains = sortedPlayers.slice(0, numTeams);
    const players = sortedPlayers.slice(numTeams);

    const captainUserIds = captains.map((c: any) => c.userId);
    const { teams } = await this._applySelectedCaptains(
      roomId,
      room,
      captainUserIds,
    );

    const botCaptainIds = await this._filterBotCaptains(
      captainUserIds,
      room.participants,
    );

    const auctionState: AuctionState = {
      roomId,
      hostId: room.hostId,
      currentPlayerIndex: 0,
      currentHighestBid: 0,
      currentHighestBidder: null,
      currentHighestBidderName: null,
      timerEnd: Date.now() + this.getBaseBidTimerMs(room),
      yuchalCount: 0,
      maxYuchalCycles: numTeams,
      deferredPlayerIds: [],
      yuchalCountsByPlayer: {},
      skipVotePlayerId: (players[0] as any)?.id ?? null,
      skipTeamIds: [],
      skipVotesRequired: teams.length,
      bidIncrement: room.minBidIncrement || DEFAULT_BID_INCREMENT,
      teamSize: teamSizeForRoom(room),
      botCaptainIds,
    };

    this._setAuctionState(roomId, auctionState);

    return {
      teams: await this._teamsForClient(roomId),
      players: players.map((player: any) =>
        this._mapAuctionParticipant(player, room.gameTitle),
      ),
      auctionState,
    };
  }

  async _applySelectedCaptains(
    roomId: string,
    room: any,
    captainUserIds: string[],
  ) {
    const captainParticipants = room.participants.filter((p: any) =>
      captainUserIds.includes(p.userId),
    );

    // 팀 생성 + 상태 전환 + 캡틴 배정을 원자적으로 처리
    const teams = await this.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const createdTeams = await Promise.all(
          captainParticipants.map(async (captain: any, index: number) => {
            const initialBudget = room.startingPoints || 1000;
            return tx.team.create({
              data: {
                roomId,
                name: `${captain.user.username} 팀`,
                captainId: captain.userId,
                color: this.getTeamColor(index),
                initialBudget,
                remainingBudget: initialBudget,
                members: {
                  create: {
                    userId: captain.userId,
                    // 배그에는 라인이 없다
                    assignedRole:
                      room.gameTitle === "PUBG"
                        ? null
                        : captain.user.riotAccounts[0]?.mainRole,
                  },
                },
              },
            });
          }),
        );

        await tx.room.update({
          where: { id: roomId },
          data: { status: RoomStatus.DRAFT },
        });

        await Promise.all(
          captainParticipants.map((captain: any) =>
            tx.roomParticipant.update({
              where: { id: captain.id },
              data: {
                isCaptain: true,
                teamId: createdTeams.find((t) => t.captainId === captain.userId)
                  ?.id,
              },
            }),
          ),
        );

        return createdTeams;
      },
    );

    try {
      if (this.discordVoiceService) {
        // 캡틴 역할 배정
        await Promise.all(
          captainParticipants.map(async (captain: any) => {
            const discordProvider = await this.prisma.authProvider.findFirst({
              where: { userId: captain.userId, provider: "DISCORD" },
            });
            if (discordProvider) {
              await this.discordVoiceService.assignCaptainRole(
                roomId,
                discordProvider.providerId,
              );
            }
          }),
        );

        // 팀장명 기준으로 음성채널 이름 일괄 갱신
        await this.discordVoiceService.renameTeamChannels(
          roomId,
          teams.map((t) => ({ id: t.id, name: t.name })),
        );
      }
    } catch (error) {
      console.warn("Failed to assign Discord captain roles:", error);
    }

    return { teams };
  }

  async handleVolunteer(
    userId: string,
    roomId: string,
  ): Promise<{ volunteers: string[] }> {
    const phase = this.captainPhases.get(roomId);
    if (!phase || phase.mode !== TeamCaptainSelection.VOLUNTEER) {
      throw new BadRequestException("Not in volunteer phase");
    }

    // 방 참여자 검증
    const isParticipant = await this.isRoomParticipant(userId, roomId);
    if (!isParticipant) {
      throw new ForbiddenException("방 참여자만 자원할 수 있습니다.");
    }

    const idx = phase.volunteers.indexOf(userId);
    if (idx === -1) {
      phase.volunteers.push(userId);
    } else {
      phase.volunteers.splice(idx, 1);
    }

    // volunteers 변경사항을 Redis에 동기화
    this._setCaptainPhase(roomId, phase);

    return { volunteers: phase.volunteers };
  }

  async finalizeVolunteers(
    hostId: string,
    roomId: string,
    selectedUserIds?: string[],
    /** 자원 시간 만료로 서버가 부른 것 — 자원자가 넘쳐도 멈추지 않고 점수로 정한다 */
    auto = false,
  ) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER" },
          include: {
            user: {
              include: {
                riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                pubgAccounts: { where: { isPrimary: true } },
              },
            },
          },
        },
      },
    });
    if (!room) throw new NotFoundException("Room not found");
    if (room.hostId !== hostId)
      throw new ForbiddenException("Only host can finalize");

    const phase = this.captainPhases.get(roomId);
    if (!phase || phase.mode !== TeamCaptainSelection.VOLUNTEER) {
      throw new BadRequestException("Not in volunteer phase");
    }

    if (phase.timerHandle) {
      clearTimeout(phase.timerHandle);
    }

    const numTeams = phase.requiredCount;
    let captainUserIds: string[];

    // 자동 선정·보충 기준: 배그는 NEXUS 편성 점수, 롤은 티어 점수.
    // 전에는 배그 방에서도 롤 티어로 골라 롤 계정이 있는 사람이 팀장이 됐다.
    const byScore = (list: typeof room.participants) =>
      this._sortAuctionParticipants(list, room.gameTitle ?? undefined);

    if (phase.volunteers.length === 0) {
      // 자원자가 없으면 점수 상위 N명
      captainUserIds = byScore(room.participants)
        .slice(0, numTeams)
        .map((p) => p.userId);
    } else if (phase.volunteers.length <= numTeams) {
      // 자원자가 같거나 모자라면 자원자 전원 + 모자란 만큼 점수 상위에서 채운다
      const remaining = numTeams - phase.volunteers.length;
      captainUserIds = [...phase.volunteers];
      if (remaining > 0) {
        const nonVolunteers = byScore(
          room.participants.filter((p) => !phase.volunteers.includes(p.userId)),
        );
        captainUserIds.push(
          ...nonVolunteers.slice(0, remaining).map((p) => p.userId),
        );
      }
    } else if (auto && !selectedUserIds) {
      // 자원자가 넘친 채 시간이 끝났다 — 방장을 기다리지 않고 점수 상위 자원자로 정한다.
      // 전에는 여기서 예외가 나 경매가 시작되지 않고 멈춰 있었다.
      captainUserIds = byScore(
        room.participants.filter((p) => phase.volunteers.includes(p.userId)),
      )
        .slice(0, numTeams)
        .map((p) => p.userId);
    } else {
      // Too many volunteers: host must pick the final captain set.
      if (!selectedUserIds || selectedUserIds.length !== numTeams) {
        throw new BadRequestException(
          `Select exactly ${numTeams} captains from volunteers`,
        );
      }
      const invalidIds = selectedUserIds.filter(
        (id) => !phase.volunteers.includes(id),
      );
      if (invalidIds.length > 0) {
        throw new BadRequestException("Selected users must be volunteers");
      }
      captainUserIds = selectedUserIds;
    }

    this._deleteCaptainPhase(roomId);

    const { teams } = await this._applySelectedCaptains(
      roomId,
      room,
      captainUserIds,
    );

    const nonCaptains = this._sortAuctionParticipants(
      room.participants.filter((p) => !captainUserIds.includes(p.userId)),
      room.gameTitle,
    );
    const numTeamsFinal = teams.length;
    const botCaptainIds = await this._filterBotCaptains(
      captainUserIds,
      room.participants,
    );

    const auctionState: AuctionState = {
      roomId,
      hostId: room.hostId,
      currentPlayerIndex: 0,
      currentHighestBid: 0,
      currentHighestBidder: null,
      currentHighestBidderName: null,
      timerEnd: Date.now() + this.getBaseBidTimerMs(room),
      yuchalCount: 0,
      maxYuchalCycles: numTeamsFinal,
      deferredPlayerIds: [],
      yuchalCountsByPlayer: {},
      skipVotePlayerId: nonCaptains[0]?.id ?? null,
      skipTeamIds: [],
      skipVotesRequired: teams.length,
      bidIncrement: room.minBidIncrement || DEFAULT_BID_INCREMENT,
      teamSize: teamSizeForRoom(room),
      botCaptainIds,
    };

    this._setAuctionState(roomId, auctionState);

    return {
      teams: await this._teamsForClient(roomId),
      players: nonCaptains.map((player) =>
        this._mapAuctionParticipant(player, room.gameTitle),
      ),
      auctionState,
      captainUserIds,
    };
  }

  async selectManualCaptains(
    hostId: string,
    roomId: string,
    userIds: string[],
  ) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER" },
          include: {
            user: {
              include: {
                riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                pubgAccounts: { where: { isPrimary: true } },
              },
            },
          },
        },
      },
    });
    if (!room) throw new NotFoundException("Room not found");
    if (room.hostId !== hostId)
      throw new ForbiddenException("Only host can select captains");

    const numTeams = teamCountForRoster(
      {
        gameTitle: room.gameTitle,
        pubgGameMode: room.pubgGameMode,
        pubgSquadSize: room.pubgSquadSize,
      },
      room.participants.length,
    );
    if (userIds.length !== numTeams) {
      throw new BadRequestException(`Need exactly ${numTeams} captains`);
    }

    const participantIds = room.participants.map((p) => p.userId);
    const invalid = userIds.filter((id) => !participantIds.includes(id));
    if (invalid.length > 0) {
      throw new BadRequestException("Selected users must be participants");
    }

    const { teams } = await this._applySelectedCaptains(roomId, room, userIds);
    const nonCaptains = this._sortAuctionParticipants(
      room.participants.filter((p: any) => !userIds.includes(p.userId)),
      room.gameTitle,
    );
    const botCaptainIds = await this._filterBotCaptains(
      userIds,
      room.participants,
    );

    const auctionState: AuctionState = {
      roomId,
      hostId: room.hostId,
      currentPlayerIndex: 0,
      currentHighestBid: 0,
      currentHighestBidder: null,
      currentHighestBidderName: null,
      timerEnd: Date.now() + this.getBaseBidTimerMs(room),
      yuchalCount: 0,
      maxYuchalCycles: numTeams,
      deferredPlayerIds: [],
      yuchalCountsByPlayer: {},
      skipVotePlayerId: nonCaptains[0]?.id ?? null,
      skipTeamIds: [],
      skipVotesRequired: teams.length,
      bidIncrement: room.minBidIncrement || DEFAULT_BID_INCREMENT,
      teamSize: teamSizeForRoom(room),
      botCaptainIds,
    };

    this._setAuctionState(roomId, auctionState);

    return {
      teams: await this._teamsForClient(roomId),
      players: nonCaptains.map((player: any) =>
        this._mapAuctionParticipant(player, room.gameTitle),
      ),
      auctionState,
      captainUserIds: userIds,
    };
  }

  getCaptainPhase(roomId: string): CaptainSelectionPhase | undefined {
    return this.captainPhases.get(roomId);
  }

  /**
   * 재연결 시 팀장 선정 단계 복원에 필요한 전체 페이로드를 반환한다.
   * (mode, requiredCount, volunteers, timerEnd, participants, hostId)
   */
  async getCaptainSelectionPayload(roomId: string) {
    const phase = this.captainPhases.get(roomId);
    if (!phase) return null;

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER" },
          include: {
            user: {
              include: {
                riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                pubgAccounts: { where: { isPrimary: true } },
              },
            },
          },
        },
      },
    });
    if (!room) return null;

    // 화면 카드는 경매 매물과 같은 모양(배그는 배그 닉네임·편성 등급)으로, 점수 순으로 준다
    const participants = this._sortAuctionParticipants(
      room.participants,
      room.gameTitle ?? undefined,
    ).map((p) => this._mapAuctionParticipant(p, room.gameTitle ?? undefined));

    return {
      mode: phase.mode,
      requiredCount: phase.requiredCount,
      volunteers: phase.volunteers,
      timerEnd: phase.timerEnd,
      participants,
      hostId: room.hostId,
    };
  }

  setCaptainPhaseTimerHandle(
    roomId: string,
    handle: ReturnType<typeof setTimeout>,
  ) {
    const phase = this.captainPhases.get(roomId);
    if (phase) {
      // timerHandle은 인메모리 전용 — Redis 동기화 불필요
      phase.timerHandle = handle;
      this.captainTimerHandles.set(roomId, handle);
    }
  }

  // ========================================
  // Bidding Logic
  // ========================================

  async placeBid(
    userId: string,
    roomId: string,
    amount: number,
  ): Promise<AuctionState> {
    const state = this.auctionStates.get(roomId);
    if (!state) {
      throw new BadRequestException("Auction not started");
    }

    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    if (!room) throw new NotFoundException("Room not found");

    const bidIncrement = room.minBidIncrement || DEFAULT_BID_INCREMENT;
    if (!state.bidIncrement) {
      state.bidIncrement = bidIncrement;
    }

    // Get team
    const team = await this.prisma.team.findFirst({
      where: { roomId, captainId: userId },
      include: {
        captain: {
          select: {
            username: true,
          },
        },
        _count: {
          select: {
            members: true,
          },
        },
      },
    });

    if (!team) {
      throw new ForbiddenException("Only captains can bid");
    }

    // Timer expiration check based on server-side timerEnd.
    if (Date.now() > state.timerEnd) {
      throw new BadRequestException("Bidding time has expired");
    }

    // currentHighestBidder stores a teamId, so compare with this captain's team id.
    if (state.currentHighestBidder === team.id) {
      throw new BadRequestException("You are already the highest bidder");
    }

    // 이번 매물 입찰을 포기한 팀은 다시 참여할 수 없다 (다음 매물에서 초기화)
    if ((state.skipTeamIds ?? []).includes(team.id)) {
      throw new BadRequestException(
        "이번 매물 입찰을 포기했습니다. 다음 매물부터 다시 참여할 수 있습니다.",
      );
    }

    // Validate bid
    if (amount < state.currentHighestBid + bidIncrement) {
      throw new BadRequestException(
        `Bid must be at least ${state.currentHighestBid + bidIncrement}`,
      );
    }

    // 팀 정원은 게임마다 다르다(롤 5인 / 배그 4인 스쿼드). 5로 박아 두면
    // 배그는 있지도 않은 다섯 번째 자리 몫까지 예비금으로 잡아, 화면이 계산한
    // 입찰 가능액을 서버가 예산 부족으로 거부한다.
    const maxTeamSize = teamSizeForRoom(room);

    // Keep reserve budget for remaining roster slots.
    const slotsNeeded = Math.max(0, maxTeamSize - team._count.members);
    const reserveAmount = Math.max(0, (slotsNeeded - 1) * bidIncrement);
    const availableToBid = Math.max(0, team.remainingBudget - reserveAmount);
    if (amount > availableToBid) {
      throw new BadRequestException(
        `Insufficient available budget (reserve ${reserveAmount} required)`,
      );
    }

    if (team._count.members >= maxTeamSize) {
      throw new BadRequestException("Team is already full");
    }

    if (amount % bidIncrement !== 0) {
      throw new BadRequestException(`Bid must be multiple of ${bidIncrement}`);
    }

    // Get current player being auctioned
    const roomWithParticipants = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER", isCaptain: false, teamId: null },
          include: {
            user: {
              include: {
                riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                pubgAccounts: { where: { isPrimary: true } },
              },
            },
          },
          orderBy: { joinedAt: "asc" },
        },
      },
    });

    const availableParticipants = this._sortAuctionParticipants(
      roomWithParticipants?.participants ?? [],
      roomWithParticipants?.gameTitle,
    );
    const currentPlayer = this._syncCurrentAuctionPlayer(
      state,
      availableParticipants,
    );
    if (!currentPlayer) {
      throw new BadRequestException("No player to bid on");
    }

    // 예산 검증과 입찰 기록을 트랜잭션으로 묶어 원자성 보장.
    // RepeatableRead: 트랜잭션 내에서 동일 행을 다시 읽을 때 다른 트랜잭션의
    // 커밋이 보이지 않으므로, 동시 입찰 시 예산 이중 검증 방지.
    await this.prisma.$transaction(
      async (tx) => {
        // 트랜잭션 내에서 최신 예산 재확인
        const freshTeam = await tx.team.findUnique({
          where: { id: team.id },
          select: { remainingBudget: true },
        });
        if (!freshTeam)
          throw new BadRequestException("팀 정보를 찾을 수 없습니다.");

        const freshMemberCount = await tx.teamMember.count({
          where: { teamId: team.id },
        });
        const freshSlots = Math.max(0, maxTeamSize - freshMemberCount);
        const freshReserve = Math.max(0, (freshSlots - 1) * bidIncrement);
        const freshAvailable = Math.max(
          0,
          freshTeam.remainingBudget - freshReserve,
        );
        if (amount > freshAvailable) {
          throw new BadRequestException(
            `예산 부족 (가용 예산: ${freshAvailable}, 필요 적립금: ${freshReserve})`,
          );
        }

        // 트랜잭션 내에서 경매 대상 플레이어가 아직 미배정 상태인지 재검증.
        // 외부 쿼리와 트랜잭션 사이에 낙찰이 완료되면 다른 플레이어를 가리킬 수 있다.
        const stillUnassigned = await tx.roomParticipant.findFirst({
          where: {
            id: currentPlayer.id,
            teamId: null,
            isCaptain: false,
          },
        });
        if (!stillUnassigned) {
          throw new BadRequestException(
            "경매 대상이 변경되었습니다. 다시 시도해주세요.",
          );
        }

        await tx.auctionBid.create({
          data: {
            roomId,
            teamId: team.id,
            targetUserId: currentPlayer.userId,
            amount,
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    state.currentHighestBid = amount;
    state.currentHighestBidder = team.id;
    state.currentHighestBidderName = team.captain.username;
    state.timerEnd = this.getExtendedBidTimerEnd(state.timerEnd);
    state.yuchalCount = 0;

    // 입찰 상태 변경을 Redis에 동기화
    this._setAuctionState(roomId, state);

    return state;
  }

  /**
   * 포기 정족수에 드는 팀. 만석 팀은 입찰 불가라 뺀다. 만석 기준은 게임별 팀 정원이다 —
   * 5로 두면 이미 찬 배그 팀이 정족수에 남아 마감이 오지 않는다.
   */
  private _foldEligibleTeamIds(room: any): Set<string> {
    const teamSize = teamSizeForRoom(room);
    return new Set(
      room.teams
        .filter((team: any) => (team._count?.members ?? 0) < teamSize)
        .map((team: any) => team.id),
    );
  }

  /**
   * 포기로 이번 매물이 끝났는가. 포기할 때와 입찰할 때 **같은 규칙**으로 판단한다.
   *  - 입찰자가 있으면: 입찰자를 뺀 나머지가 전부 포기
   *  - 입찰자가 없으면: 전원 포기 (유찰)
   */
  private _isClosedByFolds(
    state: AuctionState,
    eligibleTeamIds: Set<string>,
  ): boolean {
    const folded = new Set(state.skipTeamIds ?? []);
    const remaining = [...eligibleTeamIds].filter((id) => !folded.has(id));
    return state.currentHighestBidder
      ? remaining.every((id) => id === state.currentHighestBidder)
      : remaining.length === 0;
  }

  /**
   * 입찰 직후, 다른 팀이 모두 이미 포기한 상태인지 본다.
   *
   * 포기할 때만 마감을 판정하면 순서에 따라 결과가 달라진다. "상대가 먼저 포기 → 내가
   * 입찰" 이면 남은 경쟁자가 없는데도 판정이 돌지 않아, 입찰로 연장된 타이머가 끝날
   * 때까지 기다렸다(2026-10-06 제보). 마감이면 타이머를 지금으로 당기고 true 를 돌려준다
   * — 게이트웨이가 포기 때와 같은 방식으로 즉시 낙찰 처리한다.
   */
  async closeIfOthersFolded(roomId: string): Promise<boolean> {
    const state = this.auctionStates.get(roomId);
    // 포기한 팀이 없거나 입찰자가 없으면 볼 것이 없다 (일반 입찰 경로)
    if (!state?.currentHighestBidder || !(state.skipTeamIds ?? []).length) {
      return false;
    }

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          select: {
            id: true,
            captainId: true,
            _count: { select: { members: true } },
          },
        },
      },
    });
    if (!room) return false;

    if (!this._isClosedByFolds(state, this._foldEligibleTeamIds(room))) {
      return false;
    }
    state.timerEnd = Date.now();
    this._setAuctionState(roomId, state);
    return true;
  }

  /**
   * 현재 매물 입찰 포기(fold).
   *
   * 포기한 팀은 이번 매물에 입찰할 수 없고(placeBid에서 차단), 매물이 바뀌면
   * 초기화된다. 마감 조건:
   *  - 입찰자가 있는 상태에서 나머지 전원이 포기 → 현재 최고가로 즉시 낙찰
   *  - 아무도 입찰하지 않은 채 전원이 포기 → 유찰
   * 만석(5인) 팀은 입찰 자체가 불가하므로 포기 정족수에서 제외한다.
   */
  async foldCurrentItem(userId: string, roomId: string) {
    const state = this.auctionStates.get(roomId);
    if (!state) {
      throw new BadRequestException("경매가 진행 중이 아닙니다.");
    }

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER", isCaptain: false, teamId: null },
          include: {
            user: {
              include: {
                riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                pubgAccounts: { where: { isPrimary: true } },
              },
            },
          },
          orderBy: { joinedAt: "asc" },
        },
        teams: {
          select: {
            id: true,
            captainId: true,
            _count: { select: { members: true } },
          },
        },
      },
    });
    if (!room) throw new NotFoundException("Room not found");

    const captainTeam = room.teams.find(
      (team: any) => team.captainId === userId,
    );
    if (!captainTeam) {
      throw new ForbiddenException("팀장만 입찰을 포기할 수 있습니다.");
    }

    const participants = this._sortAuctionParticipants(
      room.participants,
      room.gameTitle,
    );
    const currentPlayer = this._syncCurrentAuctionPlayer(state, participants);
    if (!currentPlayer) {
      throw new BadRequestException("포기할 경매 매물이 없습니다.");
    }

    // 최고 입찰자는 포기할 수 없다 — 나머지가 다 포기하면 그가 낙찰자가 된다.
    if (state.currentHighestBidder === captainTeam.id) {
      throw new BadRequestException("현재 최고 입찰자는 포기할 수 없습니다.");
    }

    const eligibleTeamIds = this._foldEligibleTeamIds(room);

    const folded = new Set(state.skipTeamIds ?? []);
    folded.add(captainTeam.id);
    state.skipVotePlayerId = currentPlayer.id;
    state.skipTeamIds = [...folded].filter((id) => eligibleTeamIds.has(id));

    const highestBidderTeamId = state.currentHighestBidder;

    // 표시용 정족수: 입찰자가 있으면 그 팀은 포기 대상이 아니므로 뺀다.
    state.skipVotesRequired = highestBidderTeamId
      ? Math.max(eligibleTeamIds.size - 1, 0)
      : eligibleTeamIds.size;

    const shouldResolve = this._isClosedByFolds(state, eligibleTeamIds);

    if (shouldResolve) {
      state.timerEnd = Date.now();
    }
    this._setAuctionState(roomId, state);

    return {
      playerId: currentPlayer.id,
      teamIds: state.skipTeamIds,
      voteCount: state.skipTeamIds.length,
      requiredVotes: state.skipVotesRequired,
      // wire 호환 필드명 — true면 게이트웨이가 즉시 마감(낙찰 또는 유찰)한다
      allCaptainsAgreed: shouldResolve,
    };
  }

  // ========================================
  // Auction Resolution
  // ========================================

  async resolveCurrentBid(roomId: string): Promise<{
    sold: boolean;
    player?: any;
    team?: any;
    price?: number;
    yuchalCount?: number;
  }> {
    const state = this.auctionStates.get(roomId);
    if (!state) {
      throw new BadRequestException("Auction not started");
    }

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER", isCaptain: false, teamId: null },
          include: {
            user: {
              include: {
                riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                pubgAccounts: { where: { isPrimary: true } },
              },
            },
          },
          orderBy: { joinedAt: "asc" },
        },
        teams: {
          include: {
            captain: true,
            _count: {
              select: {
                members: true,
              },
            },
          },
          orderBy: { remainingBudget: "desc" },
        },
      },
    });

    if (!room) {
      throw new NotFoundException("Room not found");
    }

    const availableParticipants = this._sortAuctionParticipants(
      room.participants,
      room.gameTitle,
    );
    const currentPlayer = this._syncCurrentAuctionPlayer(
      state,
      availableParticipants,
    );
    if (!currentPlayer) {
      throw new BadRequestException("No player to resolve");
    }

    // Check if there was a bid
    if (state.currentHighestBidder) {
      // Sold!
      const team = await this.prisma.team.findUnique({
        where: { id: state.currentHighestBidder },
      });

      if (!team) {
        throw new NotFoundException("Team not found");
      }

      const soldPrice = state.currentHighestBid;

      // Atomic update: deduct budget, assign player, update participant
      // 트랜잭션 내부에서 remainingBudget을 재조회해 stale read 방지
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const freshTeam = await tx.team.findUniqueOrThrow({
          where: { id: team.id },
          select: { remainingBudget: true },
        });
        await tx.team.update({
          where: { id: team.id },
          data: {
            remainingBudget: freshTeam.remainingBudget - soldPrice,
          },
        });

        await tx.teamMember.create({
          data: {
            teamId: team.id,
            userId: currentPlayer.userId,
            soldPrice,
          },
        });

        // teamId: null 조건 — 동시 낙찰 처리 중복 배정 방지 (P2025 → 트랜잭션 롤백)
        await tx.roomParticipant.update({
          where: { id: currentPlayer.id, teamId: null },
          data: { teamId: team.id },
        });
      });

      const remainingParticipants = availableParticipants.filter(
        (participant) => participant.id !== currentPlayer.id,
      );
      state.deferredPlayerIds = (state.deferredPlayerIds ?? []).filter(
        (id) => id !== currentPlayer.id,
      );
      if (state.yuchalCountsByPlayer) {
        delete state.yuchalCountsByPlayer[currentPlayer.id];
      }
      this._syncCurrentAuctionPlayer(state, remainingParticipants);
      state.currentHighestBid = 0;
      state.currentHighestBidder = null;
      state.currentHighestBidderName = null;
      state.timerEnd = 0;

      // 낙찰 후 초기화된 상태를 Redis에 동기화
      this._setAuctionState(roomId, state);

      return {
        sold: true,
        player: this._mapAuctionParticipant(currentPlayer, room?.gameTitle),
        team,
        price: soldPrice,
      };
    } else {
      // Yuchal (no sale)
      const prevYuchalCount =
        state.yuchalCountsByPlayer?.[currentPlayer.id] ?? state.yuchalCount;
      const nextYuchalCount = prevYuchalCount + 1;
      const bidIncrement = room.minBidIncrement || DEFAULT_BID_INCREMENT;
      // 만석 기준은 게임별 팀 정원이다. 5로 두면 이미 찬 배그 팀이 계속
      // "입찰 가능"으로 세어져 유찰 처리가 매물을 무한히 미룬다.
      const maxTeamSize = teamSizeForRoom(room);
      const incompleteTeams = room.teams.filter(
        (t: any) => t._count.members < maxTeamSize,
      );
      const anyCanBid = incompleteTeams.some(
        (t: any) => t.remainingBudget >= bidIncrement,
      );

      // If multiple teams can still compete, defer this player until every
      // other remaining player has appeared once in the current cycle.
      if (incompleteTeams.length > 1 && anyCanBid) {
        state.yuchalCountsByPlayer = {
          ...(state.yuchalCountsByPlayer ?? {}),
          [currentPlayer.id]: nextYuchalCount,
        };
        const deferredPlayerIds = new Set(state.deferredPlayerIds ?? []);
        deferredPlayerIds.add(currentPlayer.id);
        state.deferredPlayerIds = [...deferredPlayerIds];
        this._syncCurrentAuctionPlayer(state, availableParticipants);
        state.currentHighestBid = 0;
        state.currentHighestBidder = null;
        state.currentHighestBidderName = null;
        state.timerEnd = 0;
        // 유찰 상태 변경을 Redis에 동기화
        this._setAuctionState(roomId, state);
        return {
          sold: false,
          player: this._mapAuctionParticipant(currentPlayer, room?.gameTitle),
          yuchalCount: nextYuchalCount,
        };
      }

      // Otherwise force-assign to the incomplete team with the highest budget.
      // This is only used when there is no remaining competition: one team is
      // incomplete, or no incomplete team can afford the minimum bid.
      const targetTeamPool =
        incompleteTeams.length > 0 ? incompleteTeams : room.teams;
      const targetTeam = [...targetTeamPool].sort(
        (a, b) => b.remainingBudget - a.remainingBudget,
      )[0];

      // 방어: 배정할 팀이 하나도 없으면(teams 비어있는 비정상 상태) 크래시 대신 유찰 처리.
      // 팀이 0개인 경매는 정상 진행 불가 → 타이머 만료 시 throw로 전체가 멈추던 버그 방지.
      if (!targetTeam) {
        this.logger.error(
          `[Auction] resolveCurrentBid: 배정 가능한 팀이 없음(teams 비어있음) room=${roomId} — 유찰 처리`,
        );
        return {
          sold: false,
          player: this._mapAuctionParticipant(currentPlayer, room?.gameTitle),
        };
      }

      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        if (targetTeam.remainingBudget === 0 && !targetTeam.hasReceivedBonus) {
          await tx.team.update({
            where: { id: targetTeam.id },
            data: {
              remainingBudget: BONUS_GOLD,
              hasReceivedBonus: true,
            },
          });
        }

        await tx.teamMember.create({
          data: {
            teamId: targetTeam.id,
            userId: currentPlayer.userId,
            soldPrice: 0,
          },
        });

        // teamId: null 조건 — 유찰 자동배정 중 동시 처리 방지
        await tx.roomParticipant.update({
          where: { id: currentPlayer.id, teamId: null },
          data: { teamId: targetTeam.id },
        });

        await tx.auctionBid.create({
          data: {
            roomId,
            teamId: targetTeam.id,
            targetUserId: currentPlayer.userId,
            amount: 0,
            isYuchal: true,
          },
        });
      });

      const remainingParticipants = availableParticipants.filter(
        (participant) => participant.id !== currentPlayer.id,
      );
      state.deferredPlayerIds = (state.deferredPlayerIds ?? []).filter(
        (id) => id !== currentPlayer.id,
      );
      if (state.yuchalCountsByPlayer) {
        delete state.yuchalCountsByPlayer[currentPlayer.id];
      }
      this._syncCurrentAuctionPlayer(state, remainingParticipants);
      state.currentHighestBid = 0;
      state.currentHighestBidder = null;
      state.currentHighestBidderName = null;
      state.timerEnd = 0;

      // 강제배정 후 초기화된 상태를 Redis에 동기화
      this._setAuctionState(roomId, state);

      return {
        sold: true,
        player: this._mapAuctionParticipant(currentPlayer, room?.gameTitle),
        team: targetTeam,
        price: 0,
      };
    }
  }

  /**
   * 미완성 팀(팀장 포함 5명 미만)이 정확히 하나만 남았을 때,
   * 남은 미배정 플레이어 전원을 그 팀에 0원으로 자동 배정한다.
   *
   * 경쟁 상대가 없으면 경매를 더 진행할 이유가 없으므로(마지막 한 팀이 다 받아감),
   * 한 명씩 최소입찰/유찰을 반복하지 않고 한 번에 채운다.
   * 게이트웨이가 player-sold 를 순차 emit 할 수 있도록 배정 내역을 반환한다.
   * 미완성 팀이 둘 이상이면(=아직 경쟁 가능) 빈 배열을 반환해 경매를 계속한다.
   */
  async autoAssignToLastTeam(
    roomId: string,
  ): Promise<{ player: any; team: any; price: number }[]> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER", isCaptain: false, teamId: null },
          include: {
            user: {
              include: {
                riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                pubgAccounts: { where: { isPrimary: true } },
              },
            },
          },
          orderBy: { joinedAt: "asc" },
        },
        teams: {
          include: {
            _count: { select: { members: true } },
          },
        },
      },
    });
    if (!room) return [];

    // 만석 기준은 게임별 팀 정원이다. 5로 두면 다 찬 배그 팀도 미완성으로
    // 세어져 잔여 인원 자동 배정이 영영 돌지 않는다.
    const maxTeamSize = teamSizeForRoom(room);
    const incompleteTeams = room.teams.filter(
      (t: any) => t._count.members < maxTeamSize,
    );
    // 미완성 팀이 정확히 하나일 때만 자동 배정 (둘 이상이면 경매 계속)
    if (incompleteTeams.length !== 1) return [];
    const remainingParticipants = this._sortAuctionParticipants(
      room.participants,
      room.gameTitle,
    );
    if (remainingParticipants.length === 0) return [];

    const targetTeam = incompleteTeams[0];

    // 남은 플레이어 전원을 한 트랜잭션으로 배정 (부분 배정 방지)
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      for (const participant of remainingParticipants) {
        await tx.teamMember.create({
          data: {
            teamId: targetTeam.id,
            userId: participant.userId,
            soldPrice: 0,
          },
        });
        // teamId: null 조건 — 마무리 배정 중 이미 배정된 참가자 중복 방지
        await tx.roomParticipant.update({
          where: { id: participant.id, teamId: null },
          data: { teamId: targetTeam.id },
        });
        await tx.auctionBid.create({
          data: {
            roomId,
            teamId: targetTeam.id,
            targetUserId: participant.userId,
            amount: 0,
            isYuchal: true,
          },
        });
      }
    });

    return remainingParticipants.map((participant: any) => ({
      player: this._mapAuctionParticipant(participant, room?.gameTitle),
      team: targetTeam,
      price: 0,
    }));
  }

  // ========================================
  // Auction Completion
  // ========================================

  async checkAuctionComplete(roomId: string): Promise<boolean> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER", teamId: null },
        },
      },
    });

    // All players assigned (except captains who are already assigned)
    const state = this.auctionStates.get(roomId);
    if (!state) return false;

    return room!.participants.length === 0;
  }

  async completeAuction(roomId: string) {
    await this.prisma.room.update({
      where: { id: roomId },
      data: { status: RoomStatus.DRAFT_COMPLETED },
    });

    // 디스코드 봇: 팀 구성이 끝나면 팀별 음성 채널로 옮긴다.
    // 기다리지 않는다 — 기다리면 auction-complete 알림과 역할 선택이 디스코드가
    // 느린 만큼 늦는다. 이동은 방별 줄에서 뒤로 돌고 실패는 경고 로그로 남는다.
    this.discordVoiceService?.queueTeamAssignment(roomId);

    this._deleteAuctionState(roomId);

    return { message: "Auction completed" };
  }

  // ========================================
  // Utility
  // ========================================

  getAuctionState(roomId: string): AuctionState | undefined {
    return this.auctionStates.get(roomId);
  }

  async restartBidTimer(roomId: string): Promise<AuctionState | null> {
    const state = this.auctionStates.get(roomId);
    if (!state) return null;

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { bidTimeLimit: true },
    });

    state.timerEnd = Date.now() + this.getBaseBidTimerMs(room ?? undefined);
    this._setAuctionState(roomId, state);
    return state;
  }

  /** 해당 유저가 방의 호스트인지 확인 */
  async isRoomHost(userId: string, roomId: string): Promise<boolean> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { hostId: true },
    });
    return room?.hostId === userId;
  }

  /** 방 참여자 여부 확인 */
  async isRoomParticipant(userId: string, roomId: string): Promise<boolean> {
    const participant = await this.prisma.roomParticipant.findFirst({
      where: { userId, roomId },
      select: { id: true },
    });
    return !!participant;
  }

  /** 관전자 여부 확인 — SPECTATOR 역할이면 입찰 불가 */
  async isSpectator(userId: string, roomId: string): Promise<boolean> {
    const participant = await this.prisma.roomParticipant.findFirst({
      where: { userId, roomId },
      select: { role: true },
    });
    return participant?.role === "SPECTATOR";
  }

  clearAuctionState(roomId: string): void {
    this._deleteCaptainPhase(roomId); // timerHandle clearTimeout + Redis 삭제 포함
    this._deleteAuctionState(roomId);
  }

  async cleanupBotOnlyRoomOnHostDisconnect(
    userId: string,
    roomId: string,
  ): Promise<boolean> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        discordChannels: {
          select: {
            channelId: true,
            teamName: true,
          },
        },
        participants: {
          include: {
            user: {
              select: {
                username: true,
              },
            },
          },
        },
      },
    });

    if (!room || room.hostId !== userId) {
      return false;
    }

    // 경매가 진행 중일 때만 정리한다.
    // - 대진 이후 단계(DRAFT_COMPLETED, ROLE_SELECTION, IN_PROGRESS)는 지울 대상이 아니다.
    // - WAITING 도 뺀다. 경매 소켓은 내전 종료로 방이 로비로 돌아간 뒤 화면이
    //   로비로 넘어갈 때도 끊기는데, 그때 지우면 방장이 로비에 도착하기도 전에
    //   방이 사라진다(2026-09-30 운영 실측: 종료 3초 뒤 "Room not found").
    //   로비 상태의 방은 방 게이트웨이의 유예 정리(90초)가 맡는다.
    const deletableStatuses: RoomStatus[] = [
      RoomStatus.DRAFT,
      RoomStatus.TEAM_SELECTION,
    ];
    if (!deletableStatuses.includes(room.status as RoomStatus)) {
      return false;
    }

    const remainingParticipants = room.participants.filter(
      (p: any) => p.userId !== userId,
    );
    const shouldDelete =
      remainingParticipants.length === 0 ||
      remainingParticipants.every((p: any) =>
        this.isBotUsername(p.user?.username ?? ""),
      );

    if (!shouldDelete) {
      return false;
    }

    if (this.discordVoiceService) {
      await this.discordVoiceService.deleteRoomChannels(roomId, false, {
        discordCategoryId: room.discordCategoryId,
        discordChannels: room.discordChannels,
      });
    }

    await recordRoomOutcome(this.prisma, roomId);
    await this.prisma.room.delete({ where: { id: roomId } });
    this.clearAuctionState(roomId);
    // 공지를 "해산"으로 닫는다. 캐시만 남겨 두면 사라진 방의 공지가
    // 참가 버튼을 단 채 모집 중으로 남는다. 공지 실패로 삭제가 막히면 안 된다.
    void this.discordBotService
      ?.dissolveRoomNotification?.(roomId)
      .catch((error: unknown) =>
        this.logger.warn(
          `Discord room notification dissolve failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    return true;
  }

  /**
   * 경매 시작 응답에 실을 팀 목록 — 팀장이 멤버로 들어간 모양.
   *
   * 시작 경로는 팀을 막 만든 `tx.team.create` 결과를 그대로 내보냈는데,
   * 거기엔 members 가 없다. 팀장은 DB 에서 이미 팀원인데도 첫 화면이
   * 0/5 · 빈 슬롯 다섯으로 그려지고, 나중에 상태를 다시 받아올 때야
   * 첫 칸에 팀장이 나타났다. 페이지 첫 로드와 같은 조회를 써서 모양을 맞춘다.
   */
  private async _teamsForClient(roomId: string): Promise<any[]> {
    const { teams } = await this.getFullAuctionData(roomId);
    return teams;
  }

  /** Return current teams and remaining players for initial auction page load. */
  async getFullAuctionData(
    roomId: string,
  ): Promise<{ teams: any[]; players: any[] }> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: {
            captain: {
              select: {
                username: true,
              },
            },
            members: {
              include: {
                user: {
                  include: {
                    riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                    pubgAccounts: { where: { isPrimary: true } },
                  },
                },
              },
            },
          },
        },
        participants: {
          /*
           * role: "PLAYER" 필수. 관전자도 teamId=null·isCaptain=false 라서
           * 빠지면 "남은 매물"로 섞인다. 게이트웨이는 이 목록이 비어야 경매를
           * 완료 처리하므로, 관전자가 한 명만 있어도 마지막 매물 뒤에 완료가
           * 안 되고 "No player to resolve" 로 멈춘다(2026-09-30 리허설 실측).
           * 매물을 실제로 고르는 resolveCurrentBid 쿼리와 같은 조건이다.
           */
          where: { role: "PLAYER", isCaptain: false, teamId: null },
          include: {
            user: {
              include: {
                riotAccounts: AUCTION_RIOT_ACCOUNT_INCLUDE,
                pubgAccounts: { where: { isPrimary: true } },
              },
            },
          },
          orderBy: { joinedAt: "asc" },
        },
      },
    });
    if (!room) return { teams: [], players: [] };

    const sortedParticipants = this._sortAuctionParticipants(
      room.participants,
      room.gameTitle,
    );
    const state = this.auctionStates.get(roomId);
    if (state) {
      this._syncCurrentAuctionPlayer(state, sortedParticipants);
      state.skipVotesRequired = room.teams.length;
      this._setAuctionState(roomId, state);
    }

    const players = sortedParticipants.map((player: any) =>
      this._mapAuctionParticipant(player, room.gameTitle),
    );

    const teams = room.teams.map((t: any) => ({
      id: t.id,
      name: t.name,
      captainId: t.captainId,
      captainName: t.captain?.username ?? null,
      color: t.color,
      remainingBudget: t.remainingBudget,
      remainingGold: t.remainingBudget,
      // 팀원도 매물과 같은 모양으로 — 배그 방에서 팀원 카드가 UNRANKED 로 나오던 문제
      members: t.members.map((m: any) => {
        const mapped = this._mapAuctionParticipant(
          { userId: m.userId, user: m.user, assignedRole: m.assignedRole },
          room.gameTitle,
        );
        return {
          id: m.userId,
          username: mapped.username,
          avatar: mapped.avatar,
          tier: mapped.tier,
          rank: mapped.rank,
          mainRole: mapped.mainRole,
          subRole: mapped.subRole,
          mmr: mapped.mmr,
          position: mapped.position,
          ...("pubgName" in mapped
            ? { pubgName: mapped.pubgName, nexusTier: mapped.nexusTier }
            : {}),
        };
      }),
    }));

    return { teams, players };
  }

  /** Detect bot users by the testbot_NN username pattern. */
  isBotUsername(username: string): boolean {
    return /^testbot_\d+$/.test(username);
  }

  /** Filter bot captain userIds, fetching usernames if participants were not hydrated. */
  private async _filterBotCaptains(
    captainUserIds: string[],
    participants: any[],
  ): Promise<string[]> {
    const knownBotIds = captainUserIds.filter((id) => {
      const p = participants.find((p: any) => p.userId === id);
      return p && this.isBotUsername(p.user?.username ?? p.username ?? "");
    });

    const unresolvedIds = captainUserIds.filter((id) => {
      const p = participants.find((p: any) => p.userId === id);
      return !p?.user?.username && !p?.username;
    });

    if (unresolvedIds.length === 0) {
      return knownBotIds;
    }

    const users = await this.prisma.user.findMany({
      where: { id: { in: unresolvedIds } },
      select: { id: true, username: true },
    });
    const fetchedBotIds = users
      .filter((user) => this.isBotUsername(user.username))
      .map((user) => user.id);

    return [...new Set([...knownBotIds, ...fetchedBotIds])];
  }

  /**
   * Return bot bidding candidates for the gateway auto-bid loop.
   */
  async getBotBidCandidates(roomId: string): Promise<
    {
      captainId: string;
      username: string;
      teamId: string;
      remainingBudget: number;
      memberCount: number;
      availableToBid: number;
      /** 이 방의 팀 정원. 봇이 만석 팀에 더 입찰하지 않도록 게이트웨이가 쓴다. */
      teamSize: number;
    }[]
  > {
    const state = this.auctionStates.get(roomId);
    if (!state || state.botCaptainIds.length === 0) return [];

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      // 팀 정원이 게임별로 갈리므로 게임도 함께 읽는다.
      select: {
        minBidIncrement: true,
        gameTitle: true,
        pubgGameMode: true,
        pubgSquadSize: true,
        maxParticipants: true,
      },
    });
    const bidIncrement = room?.minBidIncrement || DEFAULT_BID_INCREMENT;
    const maxTeamSize = teamSizeForRoom(room ?? { pubgSquadSize: null });

    const teams = await this.prisma.team.findMany({
      where: { roomId, captainId: { in: state.botCaptainIds } },
      include: {
        captain: { select: { username: true } },
        _count: {
          select: {
            members: true,
          },
        },
      },
    });

    return teams.map((t: any) => {
      const memberCount = t._count.members;
      const slotsNeeded = Math.max(0, maxTeamSize - memberCount);
      const reserveAmount = Math.max(0, (slotsNeeded - 1) * bidIncrement);
      const availableToBid = Math.max(0, t.remainingBudget - reserveAmount);
      return {
        captainId: t.captainId,
        username: t.captain.username,
        teamId: t.id,
        remainingBudget: t.remainingBudget,
        memberCount,
        availableToBid,
        teamSize: maxTeamSize,
      };
    });
  }

  private getTeamColor(index: number): string {
    // 인디고+골드 다크 테마에 맞춘 부드러운 모던 팔레트 (Tailwind 400 톤)
    const colors = [
      "#60A5FA", // Blue
      "#F87171", // Coral
      "#34D399", // Emerald
      "#FBBF24", // Amber
      "#A78BFA", // Violet
      "#F472B6", // Pink
    ];
    return colors[index % colors.length];
  }
}
