import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
  Inject,
  OnModuleInit,
} from "@nestjs/common";
import { randomInt } from "crypto";
import { PrismaService } from "../prisma/prisma.service";
import { RedisService } from "../redis/redis.service";
import { startBlocked } from "./start-blocked";
import { RoomStatus, TeamMode, TeamCaptainSelection } from "@nexus/database";
import { Prisma } from "@nexus/database";
import {
  calculateCaptainScore,
  calculateTierScore,
} from "../common/tier-score.util";
import {
  DEFAULT_GAME,
  buildLadderDraw,
  getGame,
  minDraftParticipants,
  resolveLadderOrder,
  teamCountForRoster,
  teamSizeForRoom,
  type LadderDraw,
} from "@nexus/types";
import { recordRoomOutcome } from "../common/room-outcome.util";

export interface SnakeDraftState {
  roomId: string;
  numTeams: number;
  /**
   * 픽 순서 추첨 사다리.
   *
   * 순서 자체는 아래 `pickOrder` 가 이미 정한 값이고, 이건 그 결과를 화면에서
   * 보여주기 위한 연출이다. 서버가 만들어 모두에게 같은 사다리를 보낸다 —
   * 화면에서 각자 뽑으면 사람마다 다른 결과를 본다.
   */
  ladder?: LadderDraw;
  currentTeamIndex: number;
  currentRound: number;
  pickOrder: string[]; // Team IDs in pick order
  isReversing: boolean;
  availablePlayers: string[]; // User IDs not yet picked
  timerEnd: number;
  /**
   * 티어 드래프트에서만 있다 — 묶음별 선수 id (점수 높은 묶음부터).
   *
   * 한 묶음은 팀 수만큼이고 `pickOrder` 도 묶음마다 팀 수만큼 이어진다.
   * 묶음의 마지막 차례 팀장은 고르지 않고 남은 한 명을 자동으로 받는다.
   * 제한 시간이 없어 `timerEnd` 는 0 이다.
   */
  tierGroups?: string[][];
}

/** 점수순으로 줄 세운 선수를 팀 수만큼씩 묶는다 (티어 드래프트) */
export function splitTierGroups(
  sortedPlayerIds: string[],
  numTeams: number,
): string[][] {
  const groups: string[][] = [];
  for (let i = 0; i < sortedPlayerIds.length; i += numTeams) {
    groups.push(sortedPlayerIds.slice(i, i + numTeams));
  }
  return groups;
}

/**
 * 티어 드래프트 지명 순서 — 묶음마다 시작을 한 칸씩 민다.
 * 4팀이면 1234 → 2341 → 3412. 각 묶음의 마지막 칸은 자동 배정이다.
 */
export function tierDraftPickOrder(
  drawnOrder: string[],
  groupCount: number,
): string[] {
  const n = drawnOrder.length;
  const order: string[] = [];
  for (let g = 0; g < groupCount; g++) {
    for (let i = 0; i < n; i++) order.push(drawnOrder[(g + i) % n]);
  }
  return order;
}

/**
 * 팀장 선정 단계(방장 직접 지명 · 자원 모집).
 *
 * 무작위·점수 기준은 시작과 동시에 팀장이 정해지지만, 이 두 방식은 사람이 고르는
 * 시간이 필요하다. 그동안 방은 DRAFT 상태로 두고 픽 상태(`SnakeDraftState`)는
 * 아직 만들지 않는다. 팀장이 확정되면 그때 팀을 만들고 픽을 연다.
 */
export interface DraftCaptainPhase {
  mode: "MANUAL" | "VOLUNTEER";
  /** 뽑아야 하는 팀장 수(= 팀 수) */
  requiredCount: number;
  /** 자원한 사람(userId). 직접 지명에서는 늘 비어 있다 */
  volunteers: string[];
  /** 자원 모집 마감 시각(ms). 직접 지명은 마감이 없다 */
  timerEnd: number | null;
  hostId: string;
}

/** 자원 모집 시간. 경매와 같게 둔다 */
const VOLUNTEER_WINDOW_MS = 30_000;

/** Redis 키 — 진행 중인 드래프트 상태 */
const DRAFT_STATE_KEY = (roomId: string) => `snake-draft:state:${roomId}`;
/** Redis 키 — 팀장 선정 단계 */
const CAPTAIN_PHASE_KEY = (roomId: string) =>
  `snake-draft:captain-phase:${roomId}`;
/** 진행 중인 드래프트 최대 지속 시간. 경매(4시간)와 같게 둔다 */
const DRAFT_STATE_TTL_SECONDS = 4 * 60 * 60;
/**
 * 재시작 직후 복원한 드래프트의 최소 남은 시간(ms).
 * 배포로 끊긴 동안 마감이 지났다고 팀장이 막 재접속하는 순간 자동 픽이 나가면
 * 억울하다. 복원 시점부터 이만큼은 보장한다.
 */
const RESTORE_MIN_REMAINING_MS = 15_000;

/**
 * DB 에 남은 픽 기록을 기준으로 저장된 드래프트 상태를 바로잡는다.
 *
 * 상태는 픽마다 Redis 에 저장하지만, DB 트랜잭션과 Redis 저장 사이에서 죽으면
 * Redis 가 한 픽 뒤처진다. 픽 기록(DB)이 사실이므로 차례·라운드·남은 선수를
 * 거기서 다시 계산한다(executePick 의 갱신 규칙과 같다).
 */
export function reconcileDraftState(
  state: SnakeDraftState,
  pickedUserIds: string[],
): SnakeDraftState {
  const picked = new Set(pickedUserIds);
  const currentTeamIndex = pickedUserIds.length;
  const currentRound = Math.floor(currentTeamIndex / state.numTeams) + 1;
  return {
    ...state,
    availablePlayers: state.availablePlayers.filter((id) => !picked.has(id)),
    currentTeamIndex,
    currentRound,
    // 라운드 경계마다 뒤집히므로 지나간 경계 수의 홀짝이다.
    isReversing: (currentRound - 1) % 2 === 1,
  };
}

@Injectable()
export class SnakeDraftService implements OnModuleInit {
  private readonly logger = new Logger(SnakeDraftService.name);

  private draftStates = new Map<string, SnakeDraftState>();
  /** 팀장 선정 단계에 있는 방. 팀장이 확정되면 지우고 draftStates 로 넘어간다 */
  private captainPhases = new Map<string, DraftCaptainPhase>();
  private discordVoiceService: any; // DiscordVoiceService (optional dependency)
  private discordBotService: any; // DiscordBotService (optional dependency) — 공지 해산용

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject("DISCORD_VOICE_SERVICE") discordVoice?: any,
    @Optional() @Inject("DISCORD_BOT_SERVICE") discordBot?: any,
    @Optional() private readonly redis?: RedisService,
  ) {
    this.discordVoiceService = discordVoice;
    this.discordBotService = discordBot;
  }

  // ========================================
  // 재시작 복구 (소켓 점검 H2)
  //
  // 상태가 인메모리 Map 뿐이라 재시작하면 차례·마감이 사라지고 방이 DRAFT 에 걸렸다.
  // 경매와 같은 방식으로 Redis 에 저장하고 부팅 때 복원한다. 픽 결과는 DB 가 사실이다.
  // 타이머(setTimeout)는 게이트웨이가 첫 재접속 때 timerEnd 로 다시 건다.
  // ========================================

  async onModuleInit() {
    try {
      await this.restoreStates();
    } catch (error) {
      this.logger.warn(
        `드래프트 상태 복원 실패 (정상 시작으로 계속): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** 진행 중인 스네이크 드래프트 방의 상태를 Redis → 메모리로 복원 */
  private async restoreStates() {
    if (!this.redis) return;
    const rooms = await this.prisma.room.findMany({
      where: { status: RoomStatus.DRAFT, teamMode: TeamMode.SNAKE_DRAFT },
      select: { id: true },
    });

    let restored = 0;
    for (const { id: roomId } of rooms) {
      const raw = await this.redis.get(DRAFT_STATE_KEY(roomId));
      if (!raw) {
        // 픽 상태가 없으면 팀장 선정 단계에서 끊긴 방일 수 있다.
        // 자원 모집 타이머는 게이트웨이가 첫 재접속 때 다시 건다.
        const phaseRaw = await this.redis.get(CAPTAIN_PHASE_KEY(roomId));
        if (phaseRaw) {
          try {
            const phase = JSON.parse(phaseRaw) as DraftCaptainPhase;
            if (phase.timerEnd !== null) {
              phase.timerEnd = Math.max(
                phase.timerEnd,
                Date.now() + RESTORE_MIN_REMAINING_MS,
              );
            }
            this.setCaptainPhase(roomId, phase);
            restored++;
            continue;
          } catch {
            // 손상된 값은 아래 경고로 넘긴다
          }
        }
        // 이 배포 이전에 시작된 드래프트는 저장된 상태가 없다 — 호스트가 "내전 종료"로 빠져나온다.
        this.logger.warn(`방 ${roomId}: 저장된 드래프트 상태 없음 — 복원 불가`);
        continue;
      }
      try {
        const saved = JSON.parse(raw) as SnakeDraftState;
        const picks = await this.prisma.snakeDraftPick.findMany({
          where: { roomId },
          orderBy: { pickNumber: "asc" },
          select: { userId: true },
        });
        const state = reconcileDraftState(
          saved,
          picks.map((p: { userId: string }) => p.userId),
        );
        // 티어 드래프트는 제한 시간이 없어 마감을 다시 잡지 않는다
        if (!state.tierGroups) {
          state.timerEnd = Math.max(
            state.timerEnd,
            Date.now() + RESTORE_MIN_REMAINING_MS,
          );
        }
        this.draftStates.set(roomId, state);
        this.persistState(state);
        restored++;
      } catch (error) {
        this.logger.warn(
          `방 ${roomId}: 드래프트 상태 손상 — 무시 (${
            error instanceof Error ? error.message : String(error)
          })`,
        );
      }
    }
    if (restored > 0) {
      this.logger.log(`드래프트 상태 ${restored}건 복원됨`);
    }
  }

  /** 현재 상태를 Redis 에 저장 (실패해도 진행은 막지 않는다) */
  private persistState(state: SnakeDraftState): void {
    if (!this.redis) return;
    this.redis
      .set(
        DRAFT_STATE_KEY(state.roomId),
        JSON.stringify(state),
        DRAFT_STATE_TTL_SECONDS,
      )
      .catch((error: unknown) =>
        this.logger.warn(
          `드래프트 상태 저장 실패 (${state.roomId}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
  }

  /**
   * 메모리와 Redis 에서 상태를 지운다.
   *
   * 팀장 선정 단계도 함께 지운다 — 내전 종료·시작 실패·방 삭제가 전부 이 길을
   * 타므로, 여기서 빠지면 끝난 방의 선정 단계가 남아 재시작 때 되살아난다.
   */
  private deleteState(roomId: string): void {
    this.draftStates.delete(roomId);
    this.redis?.del(DRAFT_STATE_KEY(roomId)).catch(() => undefined);
    this.deleteCaptainPhase(roomId);
  }

  /** 팀장 선정 단계를 메모리와 Redis 에 저장한다 */
  private setCaptainPhase(roomId: string, phase: DraftCaptainPhase): void {
    this.captainPhases.set(roomId, phase);
    this.redis
      ?.set(
        CAPTAIN_PHASE_KEY(roomId),
        JSON.stringify(phase),
        DRAFT_STATE_TTL_SECONDS,
      )
      .catch((error: unknown) =>
        this.logger.warn(
          `팀장 선정 단계 저장 실패 (${roomId}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
  }

  private deleteCaptainPhase(roomId: string): void {
    this.captainPhases.delete(roomId);
    this.redis?.del(CAPTAIN_PHASE_KEY(roomId)).catch(() => undefined);
  }

  /** 드래프트에 필요한 방 정보(선수와 그 계정, 팀)를 읽는다 */
  private loadDraftRoom(roomId: string) {
    return this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          where: { role: "PLAYER" },
          include: {
            user: {
              include: {
                riotAccounts: {
                  where: { isPrimary: true },
                },
                // 배그 방은 편성 점수·등급으로 팀장을 뽑고 선수 정보를 보인다
                pubgAccounts: { where: { isPrimary: true }, take: 1 },
              },
            },
          },
        },
        teams: true,
      },
    });
  }

  // ========================================
  // Draft Initialization
  // ========================================

  async startSnakeDraft(hostId: string, roomId: string) {
    const room = await this.loadDraftRoom(roomId);

    if (!room) {
      throw new NotFoundException("Room not found");
    }

    if (room.hostId !== hostId) {
      throw new ForbiddenException("Only host can start draft");
    }

    // startGame()이 WAITING → DRAFT로 원자 전환 후 호출되므로 DRAFT도 수용
    if (
      room.status !== RoomStatus.WAITING &&
      room.status !== RoomStatus.DRAFT
    ) {
      throw new BadRequestException("Room already started");
    }

    if (room.teamMode !== TeamMode.SNAKE_DRAFT) {
      throw new BadRequestException("Room is not in snake draft mode");
    }

    // 팀 인원은 게임별로 다르다(롤 5인, 배그 4인). 2팀이 안 나오면 드래프트를 못 연다.
    const minPlayers = minDraftParticipants(room.gameTitle);
    if (room.participants.length < minPlayers) {
      throw new BadRequestException(
        startBlocked(
          "ROSTER",
          `스네이크 드래프트는 최소 ${minPlayers}명이 있어야 시작할 수 있습니다. (현재 ${room.participants.length}명)`,
        ),
      );
    }
    // 배그는 정원이 차야 편성을 시작한다. 자동 밸런스·자유 팀 선택과 같은 규칙이다.
    // 덜 찬 채로 드래프트를 돌리면 팀이 실제 인원으로 만들어져 스크림 생성에서
    // 막히는데, 그 시점엔 편성이 이미 끝나 되돌릴 수도 없다.
    if (
      getGame(room.gameTitle ?? DEFAULT_GAME).requiresFullRoomForTeams &&
      room.participants.length !== room.maxParticipants
    ) {
      throw new BadRequestException(
        startBlocked(
          "ROSTER",
          `모든 팀 자리가 채워져야 드래프트를 시작할 수 있습니다. (현재 ${room.participants.length}/${room.maxParticipants}명)`,
        ),
      );
    }
    const numTeams = teamCountForRoster(
      { gameTitle: room.gameTitle, pubgGameMode: room.pubgGameMode },
      room.participants.length,
    );

    // 방장 직접 지명 · 자원 모집은 팀장을 사람이 고른다. 선정 단계를 열어 두고
    // 팀 생성과 픽은 확정된 뒤(`beginDraft`)로 미룬다.
    if (
      room.captainSelection === TeamCaptainSelection.MANUAL ||
      room.captainSelection === TeamCaptainSelection.VOLUNTEER
    ) {
      await this.prisma.room.update({
        where: { id: roomId },
        data: { status: RoomStatus.DRAFT },
      });
      const phase: DraftCaptainPhase = {
        mode: room.captainSelection,
        requiredCount: numTeams,
        volunteers: [],
        timerEnd:
          room.captainSelection === TeamCaptainSelection.VOLUNTEER
            ? Date.now() + VOLUNTEER_WINDOW_MS
            : null,
        hostId: room.hostId,
      };
      this.setCaptainPhase(roomId, phase);
      return {
        captainSelectionPhase: this.buildCaptainPayload(room, phase),
      };
    }

    const captains = await this.selectCaptains(
      room.participants,
      numTeams,
      room.captainSelection,
      room.gameTitle,
    );
    return this.beginDraft(room, captains);
  }

  /**
   * 정해진 팀장으로 팀을 만들고 픽을 연다.
   *
   * 시작과 동시에 팀장이 정해지는 방식(무작위·점수 기준)과 선정 단계를 거친
   * 방식(직접 지명·자원 모집)이 여기서 만난다.
   */
  private async beginDraft(
    room: NonNullable<Awaited<ReturnType<SnakeDraftService["loadDraftRoom"]>>>,
    captains: NonNullable<
      Awaited<ReturnType<SnakeDraftService["loadDraftRoom"]>>
    >["participants"],
  ) {
    const roomId = room.id;
    const numTeams = captains.length;
    const players = room.participants.filter(
      (p: (typeof room.participants)[number]) =>
        !captains.find(
          (c: (typeof room.participants)[number]) => c.id === p.id,
        ),
    );

    // 팀 생성 + 상태 전환 + 캡틴 배정을 원자적으로 처리
    const teams = await this.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const createdTeams = await Promise.all(
          captains.map(async (captain, index) => {
            return tx.team.create({
              data: {
                roomId,
                // 경매·자동밸런스와 동일하게 팀장명 기준 네이밍 (v1.2.0 일관성)
                name: `${captain.user.username} 팀`,
                captainId: captain.userId,
                color: this.getTeamColor(index),
                members: {
                  create: {
                    userId: captain.userId,
                    // 배그에는 라인이 없다
                    assignedRole:
                      room.gameTitle === "PUBG"
                        ? null
                        : captain.user.riotAccounts[0]?.mainRole,
                    pickOrder: 0,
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
          captains.map((captain) =>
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

    // Discord 봇: 팀장에게 역할 부여
    try {
      if (this.discordVoiceService) {
        await Promise.all(
          captains.map(async (captain) => {
            const discordProvider = await this.prisma.authProvider.findFirst({
              where: {
                userId: captain.userId,
                provider: "DISCORD",
              },
            });

            if (discordProvider) {
              await this.discordVoiceService.assignCaptainRole(
                roomId,
                discordProvider.providerId,
              );
            }
          }),
        );

        // 팀 채널은 방 생성 시 Team 1, Team 2 이름으로 저장된다.
        // 스네이크 팀 이름과 매칭되도록 경매와 동일하게 즉시 동기화한다.
        await this.discordVoiceService.renameTeamChannels(
          roomId,
          teams.map((team) => ({ id: team.id, name: team.name })),
        );
      }
    } catch (error) {
      console.warn("Failed to assign Discord captain roles:", error);
    }

    // 픽 순서는 주장 선발과 **따로** 뽑는다.
    //
    // 팀 목록은 주장이 정해진 순서 그대로다. 티어 우선으로 주장을 뽑으면
    // 가장 센 주장이 첫 픽까지 가져가 이점이 두 번 쌓인다.
    const teamIds = teams.map((t: (typeof teams)[number]) => t.id);
    const drawnOrder = this.shuffle(teamIds);

    // 추첨 결과를 사다리로 옮긴다. 사다리로 순서를 뽑는 게 아니라,
    // 이미 뽑힌 순서가 나오도록 사다리를 구성한다 — 사다리 모양으로 뽑으면
    // 가로줄 개수에 따라 분포가 쏠려 균등하지 않다.
    const ladder = buildLadderDraw(teamIds, drawnOrder, (max) =>
      randomInt(max),
    );
    // 연출이 결과와 어긋나면 "사다리는 3번인데 실제로는 1번 픽"이 된다.
    // 내보내기 전에 한 번 검증하고, 어긋나면 사다리 없이 진행한다.
    const ladderMatches =
      resolveLadderOrder(ladder).join(",") === drawnOrder.join(",");
    if (!ladderMatches) {
      this.logger.error(
        `사다리 추첨이 실제 순서와 달라 연출을 생략합니다 (room ${roomId})`,
      );
    }

    // 티어 드래프트 — 남은 선수를 점수순으로 줄 세워 팀 수만큼씩 묶는다.
    // 점수 없는 사람은 맨 뒤 묶음으로 간다(captainScoreOf 가 -1 을 준다).
    const isTierDraft = room.draftStyle === "TIER";
    const tierGroups = isTierDraft
      ? splitTierGroups(
          [...players]
            .sort(
              (a, b) =>
                this.captainScoreOf(b, room.gameTitle) -
                this.captainScoreOf(a, room.gameTitle),
            )
            .map((p) => p.userId),
          numTeams,
        )
      : undefined;

    const pickOrder = tierGroups
      ? tierDraftPickOrder(drawnOrder, tierGroups.length)
      : this.generatePickOrder(
          drawnOrder,
          numTeams,
          teamSizeForRoom({
            gameTitle: room.gameTitle,
            pubgGameMode: room.pubgGameMode,
            maxParticipants: room.maxParticipants,
          }),
        );

    const draftState: SnakeDraftState = {
      roomId,
      numTeams: teams.length,
      ladder: ladderMatches ? ladder : undefined,
      currentTeamIndex: 0,
      currentRound: 1,
      pickOrder,
      isReversing: false,
      availablePlayers: players.map((p: (typeof players)[number]) => p.userId),
      // 티어 드래프트는 제한 시간이 없다
      timerEnd: tierGroups ? 0 : Date.now() + (room.pickTimeLimit || 60) * 1000,
      ...(tierGroups ? { tierGroups } : {}),
    };

    this.draftStates.set(roomId, draftState);
    this.persistState(draftState);

    return {
      teams,
      players: players.map((p: (typeof players)[number]) => {
        if (room.gameTitle === "PUBG") {
          return {
            avatar: p.user.avatar,
            ...this.mapDraftPlayer(p.userId, p.user, room.gameTitle),
          };
        }
        const acc = p.user.riotAccounts[0];
        return {
          id: p.userId,
          username: p.user.username,
          avatar: p.user.avatar,
          tier: acc?.tier,
          rank: acc?.rank,
          lp: acc?.lp,
          mmr: calculateTierScore(
            acc?.tier || "UNRANKED",
            acc?.rank || "",
            acc?.lp || 0,
          ),
          mainRole: acc?.mainRole,
          subRole: acc?.subRole,
        };
      }),
      draftState,
      pickOrder,
    };
  }

  // ========================================
  // Captain Selection Methods
  // ========================================

  /**
   * 드래프트 화면에 싣는 선수 한 명.
   *
   * 예전에는 게임을 가리지 않고 롤 계정만 읽었다. 배그 방에서는 전원이 "UNRANKED"·
   * "FLEX"·같은 점수로 나가 지명할 때 볼 정보가 하나도 없었다. 배그는 편성 등급과
   * 편성 점수, 인게임 닉네임을 싣고 롤 티어·라인은 비운다(경매 쪽과 같은 모양).
   */
  private mapDraftPlayer(
    userId: string,
    user: any,
    gameTitle: string | null | undefined,
    assignedRole?: string | null,
  ) {
    const base = { id: userId, username: user?.username ?? "Unknown" };
    if (gameTitle === "PUBG") {
      const pubg = user?.pubgAccounts?.[0];
      return {
        ...base,
        tier: null,
        rank: null,
        position: null,
        pubgName: pubg?.playerName ?? null,
        nexusTier: pubg?.nexusTier ?? null,
        // 편성 점수는 운영진만 본다. 방 전체에 뿌리는 값이라 싣지 않는다.
        mmr: null,
      };
    }
    const acc = user?.riotAccounts?.[0];
    return {
      ...base,
      tier: acc?.tier ?? "UNRANKED",
      rank: acc?.rank,
      mmr: calculateTierScore(
        acc?.tier || "UNRANKED",
        acc?.rank || "",
        acc?.lp || 0,
      ),
      position: assignedRole ?? acc?.mainRole ?? "FLEX",
    };
  }

  /** 팀장 후보를 고를 때 쓰는 점수. 배그는 편성 점수, 롤은 티어 점수 */
  private captainScoreOf(p: any, gameTitle: string | null | undefined) {
    if (gameTitle === "PUBG") {
      // 점수 없는 사람은 뒤로 민다 (selectCaptains 의 TIER 와 같은 규칙)
      return p.user?.pubgAccounts?.[0]?.nexusScore ?? -1;
    }
    return calculateCaptainScore(p.user?.riotAccounts?.[0]);
  }

  /** 선정 화면에 싣는 내용 — 단계 정보와 고를 수 있는 선수 목록 */
  private buildCaptainPayload(
    room: {
      hostId: string;
      gameTitle: string | null;
      participants: any[];
    },
    phase: DraftCaptainPhase,
  ) {
    return {
      mode: phase.mode,
      requiredCount: phase.requiredCount,
      volunteers: phase.volunteers,
      timerEnd: phase.timerEnd,
      hostId: room.hostId,
      participants: room.participants.map((p: any) => ({
        avatar: p.user?.avatar ?? null,
        ...this.mapDraftPlayer(p.userId, p.user, room.gameTitle),
      })),
    };
  }

  getCaptainPhase(roomId: string): DraftCaptainPhase | undefined {
    return this.captainPhases.get(roomId);
  }

  /** 재접속한 화면이 선정 단계를 다시 그릴 수 있게 전체 내용을 돌려준다 */
  async getCaptainSelectionPayload(roomId: string) {
    const phase = this.captainPhases.get(roomId);
    if (!phase) return null;
    const room = await this.loadDraftRoom(roomId);
    if (!room) return null;
    return this.buildCaptainPayload(room, phase);
  }

  /** 팀장 자원 / 자원 취소 (한 번 더 누르면 취소) */
  async toggleVolunteer(
    userId: string,
    roomId: string,
  ): Promise<{ volunteers: string[] }> {
    const phase = this.captainPhases.get(roomId);
    if (!phase || phase.mode !== "VOLUNTEER") {
      throw new BadRequestException("Not in volunteer phase");
    }
    // 관전자는 팀장이 될 수 없다 — 선수로 들어온 사람만 받는다
    const participant = await this.prisma.roomParticipant.findFirst({
      where: { roomId, userId, role: "PLAYER" },
      select: { id: true },
    });
    if (!participant) {
      throw new ForbiddenException("방에 참가한 선수만 자원할 수 있습니다.");
    }
    // 조회하는 사이 마감됐을 수 있다
    if (this.captainPhases.get(roomId) !== phase) {
      throw new BadRequestException("Not in volunteer phase");
    }
    const idx = phase.volunteers.indexOf(userId);
    if (idx === -1) phase.volunteers.push(userId);
    else phase.volunteers.splice(idx, 1);
    this.setCaptainPhase(roomId, phase);
    return { volunteers: [...phase.volunteers] };
  }

  /**
   * 자원 모집을 마감하고 드래프트를 연다.
   *
   * - 자원자가 없으면 점수 상위로 뽑는다.
   * - 모자라면 자원자는 그대로 두고 남은 자리를 점수 상위로 채운다.
   * - 넘치면 방장이 그중에서 골라야 한다(`selectedUserIds`).
   *
   * `hostId` 가 null 이면 마감 타이머가 부른 것이다. 넘친 경우에는 타이머가
   * 대신 정하지 않고 방장의 선택을 기다린다.
   */
  async finalizeVolunteers(
    hostId: string | null,
    roomId: string,
    selectedUserIds?: string[],
  ) {
    const phase = this.captainPhases.get(roomId);
    if (!phase || phase.mode !== "VOLUNTEER") {
      throw new BadRequestException("Not in volunteer phase");
    }
    const room = await this.loadDraftRoom(roomId);
    if (!room) throw new NotFoundException("Room not found");
    if (hostId !== null && room.hostId !== hostId) {
      throw new ForbiddenException("방장만 마감할 수 있습니다.");
    }

    const numTeams = phase.requiredCount;
    // 그 사이 방을 나간 사람은 뺀다
    const present = new Set(room.participants.map((p) => p.userId));
    const volunteers = phase.volunteers.filter((id) => present.has(id));
    const byScore = [...room.participants].sort(
      (a, b) =>
        this.captainScoreOf(b, room.gameTitle) -
        this.captainScoreOf(a, room.gameTitle),
    );

    let captainUserIds: string[];
    if (volunteers.length <= numTeams) {
      captainUserIds = [
        ...volunteers,
        ...byScore
          .filter((p) => !volunteers.includes(p.userId))
          .slice(0, numTeams - volunteers.length)
          .map((p) => p.userId),
      ];
    } else {
      const picked = [...new Set(selectedUserIds ?? [])];
      if (picked.length !== numTeams) {
        throw new BadRequestException(
          `자원자 중 ${numTeams}명을 골라야 합니다.`,
        );
      }
      if (picked.some((id) => !volunteers.includes(id))) {
        throw new BadRequestException("자원한 사람 중에서만 고를 수 있습니다.");
      }
      captainUserIds = picked;
    }

    return this.confirmCaptains(room, phase, captainUserIds);
  }

  /** 방장이 팀장을 직접 지명하고 드래프트를 연다 */
  async selectManualCaptains(
    hostId: string,
    roomId: string,
    userIds: string[],
  ) {
    const phase = this.captainPhases.get(roomId);
    if (!phase || phase.mode !== "MANUAL") {
      throw new BadRequestException("Not in manual captain phase");
    }
    const room = await this.loadDraftRoom(roomId);
    if (!room) throw new NotFoundException("Room not found");
    if (room.hostId !== hostId) {
      throw new ForbiddenException("방장만 팀장을 지명할 수 있습니다.");
    }
    const picked = [...new Set(userIds)];
    if (picked.length !== phase.requiredCount) {
      throw new BadRequestException(
        `팀장 ${phase.requiredCount}명을 골라야 합니다.`,
      );
    }
    const present = new Set(room.participants.map((p) => p.userId));
    if (picked.some((id) => !present.has(id))) {
      throw new BadRequestException(
        "방에 있는 선수 중에서만 고를 수 있습니다.",
      );
    }
    return this.confirmCaptains(room, phase, picked);
  }

  /**
   * 선정 단계를 닫고 픽을 연다.
   *
   * 마감 타이머와 방장의 확정이 겹칠 수 있다. 단계를 먼저 지워 한쪽만
   * 통과시키고, 팀 생성이 실패하면 되살려 다시 시도할 수 있게 한다.
   */
  private async confirmCaptains(
    room: NonNullable<Awaited<ReturnType<SnakeDraftService["loadDraftRoom"]>>>,
    phase: DraftCaptainPhase,
    captainUserIds: string[],
  ) {
    if (this.captainPhases.get(room.id) !== phase) {
      throw new BadRequestException("Not in captain selection phase");
    }
    this.captainPhases.delete(room.id);
    try {
      // 고른 순서대로 팀을 만든다
      const captains = captainUserIds.map((id) =>
        room.participants.find((p) => p.userId === id)!,
      );
      const result = await this.beginDraft(room, captains);
      this.redis?.del(CAPTAIN_PHASE_KEY(room.id)).catch(() => undefined);
      return result;
    } catch (error) {
      this.captainPhases.set(room.id, phase);
      throw error;
    }
  }

  private async selectCaptains(
    participants: any[],
    numTeams: number,
    selectionMethod: TeamCaptainSelection | null,
    gameTitle?: string | null,
  ) {
    if (selectionMethod === "TIER" && gameTitle === "PUBG") {
      // 배그는 편성 점수 상위 순. 점수가 없는 사람은 팀장 후보에서 뒤로 민다 —
      // 점수 없는 사람이 "최상위"로 뽑히면 등록 점수 기준이라는 말이 틀린다.
      // 동점은 먼저 들어온 순서(안정 정렬)로 가른다.
      const scoreOf = (p: any) => p.user?.pubgAccounts?.[0]?.nexusScore ?? -1;
      return [...participants]
        .sort((a, b) => scoreOf(b) - scoreOf(a))
        .slice(0, numTeams);
    }
    if (selectionMethod === "TIER") {
      return participants
        .sort((a, b) => {
          // Tier + Rank + LP 통합 점수 기준 정렬
          const aAcc = a.user.riotAccounts[0];
          const bAcc = b.user.riotAccounts[0];
          const aScore = calculateCaptainScore(aAcc);
          const bScore = calculateCaptainScore(bAcc);
          return bScore - aScore;
        })
        .slice(0, numTeams);
    }

    // Default to RANDOM — 암호학적 난수로 Fisher-Yates 셔플(예측 불가능성 보장)
    return this.shuffle(participants).slice(0, numTeams);
  }

  // ========================================
  // Snake Draft Pick Order
  // ========================================

  // ... (rest of the file is unchanged)

  /** 암호학적 난수 Fisher-Yates. 픽 순서 추첨과 랜덤 주장 선발이 같이 쓴다. */
  private shuffle<T>(items: T[]): T[] {
    const shuffled = [...items];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }

  private generatePickOrder(
    teamIds: string[],
    numTeams: number,
    playersPerTeam: number,
  ): string[] {
    const order: string[] = [];
    // 팀 인원은 게임마다 다르다(롤 5인 / 배그 4인 스쿼드).
    const picksNeededPerTeam = playersPerTeam - 1; // 캡틴 제외
    const totalPicksNeeded = picksNeededPerTeam * numTeams;

    // 공정성 강화: 순환형 스네이크(Rotating Snake)
    // 매 라운드가 끝날 때 마지막 팀이 다음 라운드의 첫 팀이 되도록 순번을 회전시킵니다.
    // 3팀 예시 (12픽):
    // R1: [T1, T2, T3] (3번팀 끝)
    // R2: [T3, T1, T2] (T3 연속 픽, 2번팀 끝)
    // R3: [T2, T3, T1] (T2 연속 픽, 1번팀 끝)
    // R4: [T1, T2, T3] (T1 연속 픽)

    for (let round = 0; round < picksNeededPerTeam; round++) {
      // 라운드별 시작 오프셋 계산: (numTeams - (round % numTeams)) % numTeams
      // R0: 0, R1: 2, R2: 1, R3: 0 (3팀 기준)
      const startingOffset = (numTeams - (round % numTeams)) % numTeams;

      for (let i = 0; i < numTeams; i++) {
        const teamIndex = (startingOffset + i) % numTeams;
        order.push(teamIds[teamIndex]);
      }
    }

    return order.slice(0, totalPicksNeeded);
  }
  // ... (rest of the file is unchanged)

  async makePick(
    userId: string,
    roomId: string,
    targetPlayerId: string,
  ): Promise<SnakeDraftState> {
    const state = this.draftStates.get(roomId);
    if (!state) {
      throw new BadRequestException("Draft not started");
    }

    const currentTeamId = state.pickOrder[state.currentTeamIndex];
    const team = await this.prisma.team.findUnique({
      where: { id: currentTeamId },
    });

    if (!team) {
      throw new NotFoundException("Team not found");
    }

    // Timer expiration check — 2초 grace period로 네트워크 지연 허용
    const TIMER_GRACE_MS = 2000;
    if (!state.tierGroups && Date.now() > state.timerEnd + TIMER_GRACE_MS) {
      throw new BadRequestException("Pick time has expired");
    }

    if (team.captainId !== userId) {
      throw new ForbiddenException("Not your turn to pick");
    }

    if (!state.availablePlayers.includes(targetPlayerId)) {
      throw new BadRequestException("Player not available");
    }

    // 티어 드래프트는 지금 묶음 안에서만 고를 수 있다
    if (state.tierGroups) {
      const group =
        state.tierGroups[Math.floor(state.currentTeamIndex / state.numTeams)];
      if (!group?.includes(targetPlayerId)) {
        throw new BadRequestException(
          "지금 묶음에 있는 선수만 고를 수 있어요.",
        );
      }
    }

    return this.executePick(state, roomId, team.id, targetPlayerId);
  }

  async autoPick(roomId: string): Promise<SnakeDraftState> {
    const state = this.draftStates.get(roomId);
    if (!state) {
      throw new BadRequestException("Draft not started");
    }

    if (state.availablePlayers.length === 0) {
      throw new BadRequestException("No players available");
    }

    // 자동 픽 대상도 암호학적 난수로 선택(예측 불가능성 보장)
    const randomIndex = randomInt(state.availablePlayers.length);
    const targetPlayerId = state.availablePlayers[randomIndex];

    const currentTeamId = state.pickOrder[state.currentTeamIndex];
    const team = await this.prisma.team.findUnique({
      where: { id: currentTeamId },
    });

    if (!team) {
      throw new NotFoundException("Team not found");
    }

    return this.executePick(state, roomId, team.id, targetPlayerId);
  }

  /** 공통 픽 실행: DB 트랜잭션 + 인메모리 상태 업데이트 */
  private async executePick(
    state: SnakeDraftState,
    roomId: string,
    teamId: string,
    targetPlayerId: string,
  ): Promise<SnakeDraftState> {
    const participant = await this.prisma.roomParticipant.findFirst({
      where: { roomId, userId: targetPlayerId },
    });

    if (!participant) {
      throw new NotFoundException("Player not found");
    }

    const pickNumber = state.currentTeamIndex + 1;

    const roomSettings = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { pickTimeLimit: true },
    });

    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // teamId: null 조건 — 트랜잭션 안에서 재검증해 동시 픽/자동픽 중복 배정 방지
      // 이미 배정된 경우 Prisma P2025(RecordNotFound)를 던져 트랜잭션 롤백
      await tx.roomParticipant.update({
        where: { id: participant.id, teamId: null },
        data: { teamId },
      });

      await tx.teamMember.create({
        data: { teamId, userId: targetPlayerId, pickOrder: pickNumber },
      });

      await tx.snakeDraftPick.create({
        data: { roomId, teamId, userId: targetPlayerId, pickNumber },
      });
    });

    // Update in-memory state
    state.availablePlayers = state.availablePlayers.filter(
      (id) => id !== targetPlayerId,
    );
    state.currentTeamIndex++;
    state.timerEnd = state.tierGroups
      ? 0
      : Date.now() + (roomSettings?.pickTimeLimit ?? 60) * 1000;

    if (state.currentTeamIndex % state.numTeams === 0) {
      state.currentRound++;
      // The generated pickOrder already encodes the rotating snake order.
      // isReversing is kept as a round-boundary signal for clients/debugging.
      state.isReversing = !state.isReversing;
    }

    this.persistState(state);

    // 티어 드래프트 — 묶음의 마지막 차례는 고르지 않는다. 남은 한 명을 바로 넣는다.
    if (
      state.tierGroups &&
      state.currentTeamIndex % state.numTeams === state.numTeams - 1
    ) {
      const group =
        state.tierGroups[Math.floor(state.currentTeamIndex / state.numTeams)] ??
        [];
      const left = group.filter((id) => state.availablePlayers.includes(id));
      const lastTeamId = state.pickOrder[state.currentTeamIndex];
      if (left.length === 1 && lastTeamId) {
        return this.executePick(state, roomId, lastTeamId, left[0]);
      }
    }
    return state;
  }

  async checkDraftComplete(roomId: string): Promise<boolean> {
    const state = this.draftStates.get(roomId);
    if (!state) return false;

    return state.availablePlayers.length === 0;
  }

  async completeDraft(roomId: string) {
    await this.prisma.room.update({
      where: { id: roomId },
      data: { status: RoomStatus.DRAFT_COMPLETED },
    });

    // Discord 봇: 팀 구성 완료 시 팀별 음성채널 배치.
    // 기다리지 않는다 — 기다리면 draft-complete 알림과 역할 선택이 디스코드가
    // 느린 만큼 늦는다. 이동은 방별 줄에서 뒤로 돌고 실패는 경고 로그로 남는다.
    this.discordVoiceService?.queueTeamAssignment(roomId);

    this.deleteState(roomId);

    return { message: "Draft completed" };
  }

  getDraftState(roomId: string): SnakeDraftState | undefined {
    return this.draftStates.get(roomId);
  }

  async getClientDraftState(roomId: string): Promise<any | null> {
    const state = this.draftStates.get(roomId);
    if (!state) return null;

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: {
            members: {
              include: {
                user: {
                  include: {
                    riotAccounts: { where: { isPrimary: true } },
                    pubgAccounts: { where: { isPrimary: true }, take: 1 },
                  },
                },
              },
            },
          },
        },
        participants: {
          where: { role: "PLAYER", teamId: null, isCaptain: false },
          include: {
            user: {
              include: {
                riotAccounts: { where: { isPrimary: true } },
                pubgAccounts: { where: { isPrimary: true }, take: 1 },
              },
            },
          },
          orderBy: { joinedAt: "asc" },
        },
      },
    });

    if (!room) return null;

    const teams = room.teams.map((t: any) => ({
      id: t.id,
      name: t.name,
      captainId: t.captainId,
      color: t.color,
      members: t.members.map((m: any) =>
        this.mapDraftPlayer(m.userId, m.user, room.gameTitle, m.assignedRole),
      ),
    }));

    const availablePlayers = room.participants.map((p: any) =>
      this.mapDraftPlayer(p.userId, p.user, room.gameTitle),
    );

    return {
      roomId,
      teams,
      availablePlayers,
      // 사다리 연출. 전에는 서버가 만들어 검증까지 해놓고 이 응답에 담지
      // 않아서, 화면의 `draftState.ladder` 가 늘 undefined 였다 —
      // `LadderDrawBoard` 는 한 번도 그려진 적이 없다. 클라이언트가 상태를
      // 받는 경로(소켓 draft-started·draft-state, REST)가 전부 이 함수를
      // 거치므로 여기서 빠지면 어디에도 안 나간다.
      ladder: state.ladder,
      pickOrder: state.pickOrder,
      currentPickIndex: state.currentTeamIndex,
      currentTeamId: state.pickOrder[state.currentTeamIndex] ?? null,
      timerEnd: state.tierGroups ? 0 : state.timerEnd,
      status: "IN_PROGRESS",
      ...(state.tierGroups ? { tierGroups: state.tierGroups } : {}),
    };
  }

  clearDraftState(roomId: string): void {
    this.deleteState(roomId);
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

    // 드래프트가 진행 중일 때만 정리한다. 드래프트 소켓이 끊기는 건
    // 방장이 방을 버린 경우만이 아니다 — 내전 종료로 방이 로비(WAITING)로
    // 돌아간 뒤 화면이 로비로 넘어갈 때도 끊긴다. 그때 지우면 방장이
    // 로비에 도착하기도 전에 방이 사라진다. 로비 상태의 방은 방 게이트웨이의
    // 유예 정리(90초)가 맡고, 대진 이후 단계는 애초에 지울 대상이 아니다.
    if (room.status !== RoomStatus.DRAFT) {
      return false;
    }

    const remainingParticipants = room.participants.filter(
      (p: (typeof room.participants)[number]) => p.userId !== userId,
    );
    const shouldDelete =
      remainingParticipants.length === 0 ||
      remainingParticipants.every((p: (typeof remainingParticipants)[number]) =>
        /^testbot_\d+$/.test(p.user?.username ?? ""),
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
    this.clearDraftState(roomId);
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

  getCurrentPickingTeam(roomId: string): string | null {
    const state = this.draftStates.get(roomId);
    if (!state) return null;

    return state.pickOrder[state.currentTeamIndex] || null;
  }

  /**
   * 특정 팀의 캡틴이 해당 userId인지 확인한다.
   * 게이트웨이 레이어에서 현재 턴 픽 권한을 선제 검증할 때 사용.
   */
  async isTeamCaptain(teamId: string, userId: string): Promise<boolean> {
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: { captainId: true },
    });
    return team?.captainId === userId;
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
