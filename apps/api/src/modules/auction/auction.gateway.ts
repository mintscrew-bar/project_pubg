import { guardAction } from "../../common/utils/chat-rate-limit";
import { wsPayload, f } from "../../common/ws/ws-payload.pipe";
import { WsAckExceptionFilter } from "../../common/ws/ws-ack-exception.filter";
import { UseFilters } from "@nestjs/common";
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  ConnectedSocket,
  MessageBody,
} from "@nestjs/websockets";
import { Inject, forwardRef, OnModuleDestroy, Optional } from "@nestjs/common";
import { Server, Socket } from "socket.io";
import { AuthService } from "../auth/auth.service";
import { AuctionService } from "./auction.service";
import { RoleSelectionService } from "../role-selection/role-selection.service";
import { RoleSelectionGateway } from "../role-selection/role-selection.gateway";
import { RedisService } from "../redis/redis.service";
import { PrismaService } from "../prisma/prisma.service";
import { RoomStatus } from "@nexus/database";
import { resolveBroadcastRoomId } from "../broadcast/broadcast-resolve.util";

interface AuthenticatedSocket extends Socket {
  userId?: string;
  username?: string;
  // 방송 오버레이(read-only) 연결. 액션 불가(userId 없음), 자기 방 구독만.
  isBroadcast?: boolean;
  broadcastRoomId?: string;
}

@WebSocketGateway({
  namespace: "/auction",
  cors: {
    origin: process.env.APP_URL || "http://localhost:3000",
    credentials: true,
  },
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e4,
  transports: ["websocket", "polling"],
})
@UseFilters(new WsAckExceptionFilter())
export class AuctionGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  @WebSocketServer()
  server: Server;

  // Track connected users per room for disconnect handling
  private connectedUsers = new Map<
    string,
    { userId: string; roomId: string }
  >();

  // Bot auto-bid timers: key = `${roomId}_${botCaptainId}`
  private botBidTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private bidResolveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // 타이머 진행 상황 브로드캐스트용 인터벌 (500ms마다 timeLeft emit)
  private timerUpdateIntervals = new Map<
    string,
    ReturnType<typeof setInterval>
  >();
  // Guard against concurrent _resolveCurrentBidAndAdvance calls
  private resolvingRooms = new Set<string>();
  // In-memory rate limit fallback when Redis is unavailable
  private bidRateLimits = new Map<string, number[]>();
  private rateLimitCleanupTimer: ReturnType<typeof setInterval> | null = null;
  // 방별 입찰 mutex — in-memory 폴백 (Redis 불가 시)
  private bidLocks = new Map<string, Promise<void>>();
  // Redis 분산 락 TTL: 입찰 처리는 통상 100ms 이내이므로 5초면 충분
  private readonly BID_LOCK_TTL_MS = 5000;
  private readonly BID_LOCK_RETRY_DELAY_MS = 50;
  private readonly NEXT_ITEM_DELAY_MS = 900;
  /**
   * 방장이 끊긴 봇 방을 지우기 전 기다리는 시간.
   * 새로고침·잠깐의 네트워크 끊김은 이 안에 다시 붙는다. 기다리지 않으면
   * 방장이 새로고침하는 순간 방이 지워져 돌아올 곳이 없어진다(2026-09-30 실측).
   */
  private readonly HOST_ABANDON_GRACE_MS = 30_000;

  constructor(
    private readonly authService: AuthService,
    private readonly auctionService: AuctionService,
    @Inject(forwardRef(() => RoleSelectionService))
    private readonly roleSelectionService: RoleSelectionService,
    @Inject(forwardRef(() => RoleSelectionGateway))
    private readonly roleSelectionGateway: RoleSelectionGateway,
    private readonly prisma: PrismaService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  private withServerNow<T extends Record<string, any> | null | undefined>(
    state: T,
  ): T {
    if (!state) return state;
    return { ...state, serverNow: Date.now() } as T;
  }

  private withCurrentPlayer<T extends Record<string, any> | null | undefined>(
    state: T,
    players: any[],
  ): T {
    if (!state) return state;
    const currentPlayer =
      players.find((player) => player.id === state.currentPlayer?.id) ??
      players[state.currentPlayerIndex ?? 0] ??
      null;
    return { ...state, currentPlayer } as T;
  }

  private async waitForNextItemDelay(): Promise<void> {
    await new Promise((resolve) =>
      setTimeout(resolve, this.NEXT_ITEM_DELAY_MS),
    );
  }

  onModuleDestroy() {
    // 서버 종료 시 모든 타이머 정리
    for (const timer of this.botBidTimers.values()) {
      clearTimeout(timer);
    }
    this.botBidTimers.clear();

    for (const timer of this.bidResolveTimers.values()) {
      clearTimeout(timer);
    }
    this.bidResolveTimers.clear();

    for (const interval of this.timerUpdateIntervals.values()) {
      clearInterval(interval);
    }
    this.timerUpdateIntervals.clear();

    this.resolvingRooms.clear();

    if (this.rateLimitCleanupTimer) {
      clearInterval(this.rateLimitCleanupTimer);
      this.rateLimitCleanupTimer = null;
    }
    this.bidRateLimits.clear();
    this.bidLocks.clear();
  }

  async handleConnection(client: AuthenticatedSocket) {
    try {
      const token =
        client.handshake.auth?.token ||
        client.handshake.headers?.authorization?.replace("Bearer ", "");

      if (!token) {
        client.disconnect();
        return;
      }

      const payload = await this.authService
        .validateToken(token)
        .catch(() => null);

      if (payload) {
        client.userId = payload.sub;
        client.username = payload.username;
        return;
      }

      // JWT가 아니면 방송 토큰(read-only) 경로 — 자기 방 라이브 구독만 허용
      const broadcastRoomId = await resolveBroadcastRoomId(this.prisma, token);
      if (broadcastRoomId) {
        client.isBroadcast = true;
        client.broadcastRoomId = broadcastRoomId;
        return;
      }

      client.disconnect();
    } catch (_error) {
      client.disconnect();
    }
  }

  async handleDisconnect(client: AuthenticatedSocket) {
    const trackedUser = this.connectedUsers.get(client.id);
    this.connectedUsers.delete(client.id);

    if (trackedUser) {
      const { userId, roomId } = trackedUser;
      // 바로 지우지 않고 유예를 둔다. 그 사이 같은 사람이 이 방에 다시
      // 붙었으면(새로고침) 방을 버린 게 아니므로 아무것도 하지 않는다.
      const timer = setTimeout(async () => {
        if (this._isUserInRoom(userId, roomId)) return;
        try {
          const deleted =
            await this.auctionService.cleanupBotOnlyRoomOnHostDisconnect(
              userId,
              roomId,
            );
          if (deleted) {
            this.cleanupRoom(roomId);
          }
        } catch {
          // Best-effort cleanup only
        }
      }, this.HOST_ABANDON_GRACE_MS);
      // 이 타이머 때문에 프로세스 종료가 늦어지지 않게 한다.
      timer.unref?.();
    }

    // Note: Auction continues even if a captain disconnects.
    // The timer will still expire and resolve normally (yuchal or auto-assign).
  }

  /** 이 사람이 지금 이 방의 경매 소켓에 하나라도 붙어 있는가. */
  private _isUserInRoom(userId: string, roomId: string): boolean {
    for (const tracked of this.connectedUsers.values()) {
      if (tracked.userId === userId && tracked.roomId === roomId) return true;
    }
    return false;
  }

  @SubscribeMessage("join-room")
  async handleJoinRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    try {
      // 방송(read-only) 연결은 자기 방만 구독 가능
      if (client.isBroadcast && data.roomId !== client.broadcastRoomId) {
        return { success: false, error: "Forbidden" };
      }

      // 방 참여자 검증 — 비참여자의 실시간 이벤트 구독 차단
      if (client.userId) {
        const isParticipant = await this.auctionService.isRoomParticipant(
          client.userId,
          data.roomId,
        );
        if (!isParticipant) {
          return { success: false, error: "방 참여자만 입장할 수 있습니다." };
        }
      }

      client.join(`room:${data.roomId}`);

      // Track user connection for disconnect handling
      if (client.userId) {
        this.connectedUsers.set(client.id, {
          userId: client.userId,
          roomId: data.roomId,
        });
      }

      const state = this.auctionService.getAuctionState(data.roomId);
      // 팀장 선정 단계 중일 수 있으므로 captainPhase도 포함 (재연결 시 복원용)
      const captainPhase = this.auctionService.getCaptainPhase(data.roomId);

      if (!state && !captainPhase) {
        return {
          success: true,
          state: null,
          teams: [],
          players: [],
          captainSelectionPhase: null,
        };
      }

      if (captainPhase && !state) {
        // 팀장 선정 단계: 경매 아직 시작 안 됨
        // 재연결 시에도 participants + hostId가 필요 (본인 식별 / 방장 식별 / UI 렌더)
        const captainPayload = await this.auctionService
          .getCaptainSelectionPayload(data.roomId)
          .catch(() => null);
        return {
          success: true,
          state: null,
          teams: [],
          players: [],
          captainSelectionPhase: captainPayload ?? {
            mode: captainPhase.mode,
            requiredCount: captainPhase.requiredCount,
            volunteers: captainPhase.volunteers,
            timerEnd: captainPhase.timerEnd,
            participants: [],
            // DB 조회 실패 시에도 인메모리 phase의 hostId로 방장 식별 가능
            hostId: captainPhase.hostId ?? null,
          },
        };
      }

      this._ensureBidResolveScheduled(data.roomId, state);

      try {
        const { teams, players } = await this.auctionService.getFullAuctionData(
          data.roomId,
        );
        return {
          success: true,
          state: this.withServerNow(this.withCurrentPlayer(state, players)),
          teams,
          players,
          captainSelectionPhase: null,
        };
      } catch (error) {
        console.warn(
          `[Auction] Failed to load full join payload for room ${data.roomId}:`,
          error,
        );
        return {
          success: true,
          state: this.withServerNow(this.withCurrentPlayer(state, [])),
          teams: [],
          players: [],
          captainSelectionPhase: null,
        };
      }
    } catch (error: any) {
      return {
        success: false,
        error: error?.message || "Failed to join auction room",
      };
    }
  }

  @SubscribeMessage("leave-room")
  handleLeaveRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    client.leave(`room:${data.roomId}`);
    this.connectedUsers.delete(client.id);
  }

  // ========================================
  // Captain Selection Events
  // ========================================

  @SubscribeMessage("volunteer-captain")
  async handleVolunteerCaptain(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "auctionAction",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    if (!client.userId) return { error: "Unauthorized" };
    try {
      const result = await this.auctionService.handleVolunteer(
        client.userId,
        data.roomId,
      );
      this.server
        .to(`room:${data.roomId}`)
        .emit("volunteer-list-updated", result);
      return { success: true };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  @SubscribeMessage("finalize-volunteers")
  async handleFinalizeVolunteers(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(
      wsPayload({
        roomId: f.id(),
        selectedUserIds: f.idList({ optional: true }),
      }),
    )
    data: { roomId: string; selectedUserIds?: string[] },
  ) {
    const limited = await guardAction(
      this.redisService,
      "auctionAction",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    if (!client.userId) return { error: "Unauthorized" };
    try {
      const result = await this.auctionService.finalizeVolunteers(
        client.userId,
        data.roomId,
        data.selectedUserIds,
      );
      await this.emitCaptainsConfirmedAndStart(data.roomId, result);
      return { success: true };
    } catch (error: any) {
      // 이미 finalize된 경우 (타이머와 수동 호출 동시) → 이미 진행 중이므로 OK 반환
      if (error.message?.includes("Not in volunteer phase")) {
        return { success: true, alreadyFinalized: true };
      }
      return { error: error.message };
    }
  }

  @SubscribeMessage("select-manual-captains")
  async handleSelectManualCaptains(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id(), userIds: f.idList() }))
    data: { roomId: string; userIds: string[] },
  ) {
    const limited = await guardAction(
      this.redisService,
      "auctionAction",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    if (!client.userId) return { error: "Unauthorized" };
    try {
      const result = await this.auctionService.selectManualCaptains(
        client.userId,
        data.roomId,
        data.userIds,
      );
      await this.emitCaptainsConfirmedAndStart(data.roomId, result);
      return { success: true };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  emitCaptainSelectionPhase(
    roomId: string,
    phase: any,
    participants: any[],
    hostId: string,
  ) {
    this.server
      .to(`room:${roomId}`)
      .emit("captain-selection-phase", { ...phase, participants, hostId });
  }

  /** 팀장 확정 후 경매 시작 이벤트 발행 (room.gateway에서도 호출) */
  async emitCaptainsConfirmedAndStart(roomId: string, result: any) {
    this.server.to(`room:${roomId}`).emit("volunteer-finalized", {
      captainUserIds: result.captainUserIds,
      teams: result.teams,
    });
    this.server.to(`room:${roomId}`).emit("captains-confirmed", {
      captainUserIds: result.captainUserIds,
      teams: result.teams,
    });
    this.server.to(`room:${roomId}`).emit("auction-started", {
      teams: result.teams,
      players: result.players,
      auctionState: this.withServerNow(
        this.withCurrentPlayer(result.auctionState, result.players ?? []),
      ),
    });
    if (result.auctionState?.timerEnd) {
      this._scheduleBidResolve(roomId, result.auctionState.timerEnd);
    }
    // 봇 자동입찰 스케줄링
    this._scheduleBotBids(roomId).catch((e) => {
      console.warn(
        `[Auction] _scheduleBotBids failed for room ${roomId}:`,
        e?.message,
      );
    });
  }

  @SubscribeMessage("place-bid")
  async handleBid(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id(), amount: f.int({ min: 1 }) }))
    data: {
      roomId: string;
      amount: number;
    },
  ) {
    if (!client.userId) {
      return { error: "Unauthorized" };
    }

    // Payload validation
    if (!data.roomId || typeof data.amount !== "number" || data.amount <= 0) {
      return { error: "Invalid bid data" };
    }

    // Rate limiting: max 5 bids per 3 seconds per user
    if (this.redisService) {
      try {
        const rateLimit = await this.redisService.checkRateLimit(
          `auction:bid:${client.userId}`,
          5,
          3,
        );
        if (!rateLimit.allowed) {
          return {
            error: `Too many bids. Try again in ${rateLimit.resetIn}s`,
          };
        }
      } catch {
        // Redis unavailable — use in-memory fallback
        const key = `bid:${client.userId}`;
        const now = Date.now();
        const timestamps = (this.bidRateLimits.get(key) ?? []).filter(
          (t) => now - t < 3000,
        );
        if (timestamps.length >= 5) {
          return { error: "Too many bids. Try again shortly." };
        }
        timestamps.push(now);
        this.bidRateLimits.set(key, timestamps);

        // Schedule periodic cleanup if not already running
        if (!this.rateLimitCleanupTimer) {
          this.rateLimitCleanupTimer = setInterval(() => {
            const cleanupNow = Date.now();
            for (const [k, v] of this.bidRateLimits.entries()) {
              const valid = v.filter((t) => cleanupNow - t < 3000);
              if (valid.length === 0) {
                this.bidRateLimits.delete(k);
              } else {
                this.bidRateLimits.set(k, valid);
              }
            }
            if (this.bidRateLimits.size === 0) {
              clearInterval(this.rateLimitCleanupTimer!);
              this.rateLimitCleanupTimer = null;
            }
          }, 10_000);
        }
      }
    }

    // 관전자는 입찰 불가 — 서비스 레이어 도달 전 게이트웨이에서 선제 차단
    const isSpectator = await this.auctionService.isSpectator(
      client.userId,
      data.roomId,
    );
    if (isSpectator) {
      return { error: "관전자는 입찰할 수 없습니다." };
    }

    try {
      const result = await this._withRoomBidLock(data.roomId, async () => {
        if (this.resolvingRooms.has(data.roomId)) {
          throw new Error(
            "현재 낙찰 처리 중입니다. 잠시 후 다시 시도해주세요.",
          );
        }
        const placed = await this.auctionService.placeBid(
          client.userId!,
          data.roomId,
          data.amount,
        );
        // 다른 팀이 모두 이미 포기했으면 이 입찰로 낙찰이 확정된다 (같은 락 안에서 판정)
        const closed = await this.auctionService.closeIfOthersFolded(
          data.roomId,
        );
        return { placed, closed };
      });
      const state = result.placed;

      // Broadcast to all clients in the room
      this.server.to(`room:${data.roomId}`).emit("bid-placed", {
        userId: client.userId,
        teamId: state.currentHighestBidder,
        username: client.username,
        amount: data.amount,
        timerEnd: state.timerEnd,
        serverNow: Date.now(),
        timestamp: new Date().toISOString(),
      });
      if (result.closed) this._closeFoldedItem(data.roomId);
      else this._scheduleBidResolve(data.roomId, state.timerEnd);

      return { success: true, state };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  // 입찰 포기(fold). 이벤트명은 기존 클라이언트와의 호환을 위해 유지한다.
  @SubscribeMessage("vote-item-skip")
  async handleVoteItemSkip(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "auctionAction",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    if (!client.userId) return { error: "Unauthorized" };

    try {
      const foldResult = await this._withRoomBidLock(
        data.roomId,
        () => this.auctionService.foldCurrentItem(client.userId!, data.roomId),
        { wait: true },
      );

      this.server.to(`room:${data.roomId}`).emit("item-skip-vote-updated", {
        ...foldResult,
        serverNow: Date.now(),
      });

      // 입찰자만 남았거나 전원이 포기 → 즉시 마감 (낙찰 또는 유찰)
      if (foldResult.allCaptainsAgreed) {
        this._closeFoldedItem(data.roomId);
      }

      return { success: true, skipVote: foldResult };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  // ========================================
  // Emit Methods (called from service or external)
  // ========================================

  emitAuctionStarted(roomId: string, data: any) {
    this.server.to(`room:${roomId}`).emit("auction-started", {
      ...data,
      auctionState: this.withServerNow(
        this.withCurrentPlayer(
          data?.auctionState ?? data?.state,
          data?.players ?? [],
        ),
      ),
    });
    if (data?.auctionState?.timerEnd) {
      this._scheduleBidResolve(roomId, data.auctionState.timerEnd);
    }
    // 봇 자동입찰 스케줄링
    this._scheduleBotBids(roomId).catch((e) => {
      console.warn(
        `[Auction] _scheduleBotBids failed for room ${roomId}:`,
        e?.message,
      );
    });
  }

  emitAuctionItemStarted(
    roomId: string,
    data: { state: any; teams: any[]; players: any[] },
  ) {
    this.server.to(`room:${roomId}`).emit("auction-item-started", {
      ...data,
      state: this.withServerNow(
        this.withCurrentPlayer(data.state, data.players ?? []),
      ),
    });
  }

  emitPlayerSold(
    roomId: string,
    data: {
      player: any;
      team: any;
      price: number;
    },
  ) {
    this.server.to(`room:${roomId}`).emit("player-sold", data);
  }

  emitPlayerUnsold(
    roomId: string,
    data: { player: any; yuchalCount?: number },
  ) {
    this.server.to(`room:${roomId}`).emit("player-unsold", data);
  }

  emitTimerUpdate(roomId: string, timeLeft: number) {
    this.server.to(`room:${roomId}`).emit("timer-update", { timeLeft });
  }

  emitTimerExpired(roomId: string) {
    this.server.to(`room:${roomId}`).emit("timer-expired");
  }

  emitAuctionUpdate(roomId: string, event: string, data: any) {
    this.server.to(`room:${roomId}`).emit(event, data);
  }

  /**
   * 역할 선택 시작 (최대 2회 재시도, 500ms 간격).
   * @returns 시작에 성공했는가. 호출자(수동 재시도 핸들러)가 응답에 반영한다 —
   *          예전엔 항상 resolve 라서 재시도가 또 실패해도 `success: true` 가 나갔다.
   */
  private async _startRoleSelectionWithRetry(
    roomId: string,
    attempt = 1,
  ): Promise<boolean> {
    try {
      await this.roleSelectionGateway.advanceAfterTeams(roomId);
      return true;
    } catch (error) {
      console.error(
        `[Auction] Failed to start role selection for room ${roomId} (attempt ${attempt}):`,
        error,
      );
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return this._startRoleSelectionWithRetry(roomId, attempt + 1);
      }
      // 모든 재시도 실패 → 호스트에게 수동 시작 안내
      const message =
        "다음 단계(역할 선택 또는 경기 확정)를 시작하지 못했습니다. 방장이 다시 시작해 주세요.";
      this.server.to(`room:${roomId}`).emit("auction-error", {
        error: message,
        retryable: true,
      });
      this.roleSelectionGateway.emitRoleSelectionError(roomId, {
        message,
        error: message,
        retryable: true,
      });
      return false;
    }
  }

  /**
   * 역할 선택 수동 재시작 요청.
   * 상태 가드: roleSelectionService.startRoleSelection이 DRAFT_COMPLETED 상태만 허용하므로
   * 잘못된 상태에서의 호출은 자동으로 거부됨.
   */
  @SubscribeMessage("retry-role-selection")
  async handleRetryRoleSelection(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "auctionAction",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    if (!client.userId) return { error: "Unauthorized" };

    // 호스트만 역할 선택 재시작 가능
    const isHost = await this.auctionService.isRoomHost(
      client.userId,
      data.roomId,
    );
    if (!isHost) {
      return {
        error: "호스트만 역할 선택을 재시작할 수 있습니다.",
        retryable: false,
      };
    }

    try {
      // 이미 다음 단계로 넘어갔는지 먼저 본다. startRoleSelection 은 DRAFT_COMPLETED 만
      // 받으므로, 더블클릭·오래된 버튼·유실된 응답으로 이미 시작된 뒤에 재시도하면 3번 다
      // 실패해 "넘어가지 못했습니다"가 전원에게 다시 방송되는데 실제로는 진행 중이었다.
      const room = await this.prisma.room.findUnique({
        where: { id: data.roomId },
        select: { status: true },
      });
      if (!room) {
        return { error: "방을 찾을 수 없습니다.", retryable: false };
      }
      if (room.status !== RoomStatus.DRAFT_COMPLETED) {
        const notReachedYet: RoomStatus[] = [
          RoomStatus.WAITING,
          RoomStatus.TEAM_SELECTION,
          RoomStatus.DRAFT,
        ];
        if (notReachedYet.includes(room.status)) {
          return {
            error: "역할 선택을 시작할 수 있는 단계가 아닙니다.",
            retryable: false,
          };
        }
        // 이미 시작됨 — 오류 화면에 남은 사람들도 풀어 준다.
        this._emitAuctionErrorCleared(data.roomId);
        return { success: true, alreadyStarted: true };
      }

      const started = await this._startRoleSelectionWithRetry(data.roomId);
      if (!started) {
        return {
          error: "역할 선택을 시작하지 못했습니다. 잠시 후 다시 시도해주세요.",
          retryable: true,
        };
      }
      this._emitAuctionErrorCleared(data.roomId);
      return { success: true };
    } catch (error: any) {
      return { error: error.message, retryable: false };
    }
  }

  /**
   * 경매 단계 오류가 해소됐음을 방 전체에 알린다. 오류 배너가 떠 있는 모든 참가자가
   * 경매 화면의 자동 이동을 다시 시작한다 — 호스트의 재시도 성공을 다른 사람은 알 길이 없었다.
   */
  private _emitAuctionErrorCleared(roomId: string): void {
    this.server.to(`room:${roomId}`).emit("auction-error-cleared", { roomId });
  }

  cleanupRoom(roomId: string): void {
    this._cancelBotTimers(roomId);
    this._cancelBidResolve(roomId);
    // resolvingRooms guard도 정리 (abort 후 재진입 시 블로킹 방지)
    this.resolvingRooms.delete(roomId);
  }

  emitSessionAborted(roomId: string, data: any): void {
    this.cleanupRoom(roomId);
    this.server.to(`room:${roomId}`).emit("session-aborted", data);
  }

  // ========================================
  // Bot Auto-Bid
  // ========================================

  /** 봇 자동입찰 타이머 스케줄링 */
  private async _scheduleBotBids(roomId: string): Promise<void> {
    const state = this.auctionService.getAuctionState(roomId);
    if (!state || state.botCaptainIds.length === 0) return;

    this._cancelBotTimers(roomId);

    const candidates = await this.auctionService.getBotBidCandidates(roomId);
    const minBid = state.currentHighestBid + state.bidIncrement;

    for (const bot of candidates) {
      // 만석 기준은 방의 팀 정원이다(롤 5인 / 배그 4인 스쿼드).
      if (bot.memberCount >= bot.teamSize) continue;
      // Skip if this bot team is already leading.
      if (state.currentHighestBidder === bot.teamId) continue;
      if (minBid > bot.availableToBid) continue;

      const delay = 2000 + Math.random() * 6000;
      const timerId = setTimeout(() => {
        this._autoBotBid(roomId, bot.captainId, bot.username)
          .then(() => this._scheduleBotBids(roomId))
          .catch((e) => {
            console.warn(
              `[Auction] Bot bid/reschedule failed for room ${roomId}:`,
              e?.message,
            );
          });
      }, delay);

      this.botBidTimers.set(`${roomId}_${bot.captainId}`, timerId);
    }
  }

  /** 봇 자동입찰 실행 (최소 입찰 단위로 입찰, 방별 mutex 사용) */
  private async _autoBotBid(
    roomId: string,
    botCaptainId: string,
    botUsername: string,
  ): Promise<void> {
    const state = this.auctionService.getAuctionState(roomId);
    if (!state) return;

    // Ignore if timer already expired; resolver will handle progression.
    if (Date.now() > state.timerEnd) return;

    // 60% chance to bid, 40% chance to pass.
    if (Math.random() > 0.6) return;

    const candidates = await this.auctionService.getBotBidCandidates(roomId);
    const bot = candidates.find((c) => c.captainId === botCaptainId);
    if (!bot) return;

    // Avoid self-outbidding current highest bid.
    if (state.currentHighestBidder === bot.teamId) return;

    const bidIncrement = state.bidIncrement;
    const minBid = state.currentHighestBid + bidIncrement;

    if (bot.memberCount >= bot.teamSize) return;
    if (minBid > bot.availableToBid) return;

    try {
      const result = await this._withRoomBidLock(roomId, async () => {
        if (this.resolvingRooms.has(roomId)) {
          throw new Error("Resolving bid");
        }
        const placed = await this.auctionService.placeBid(
          botCaptainId,
          roomId,
          minBid,
        );
        const closed = await this.auctionService.closeIfOthersFolded(roomId);
        return { placed, closed };
      });
      const newState = result.placed;

      this.server.to(`room:${roomId}`).emit("bid-placed", {
        userId: botCaptainId,
        teamId: newState.currentHighestBidder,
        username: botUsername,
        amount: minBid,
        timerEnd: newState.timerEnd,
        serverNow: Date.now(),
        timestamp: new Date().toISOString(),
      });
      if (result.closed) this._closeFoldedItem(roomId);
      else this._scheduleBidResolve(roomId, newState.timerEnd);
    } catch {
      // Ignore races such as timer expiry or stale state.
    }
  }

  private _cancelBotTimers(roomId: string): void {
    for (const [key, timerId] of this.botBidTimers.entries()) {
      if (key.startsWith(`${roomId}_`)) {
        clearTimeout(timerId);
        this.botBidTimers.delete(key);
      }
    }
  }

  /**
   * 포기로 끝난 매물을 즉시 마감한다 (낙찰 또는 유찰). 포기 직후와, 다른 팀이 모두 포기한
   * 뒤의 입찰 직후 두 경로가 같이 쓴다.
   */
  private _closeFoldedItem(roomId: string): void {
    this._cancelBidResolve(roomId);
    this.emitTimerExpired(roomId);
    this._resolveCurrentBidAndAdvance(roomId).catch((error) => {
      console.error(
        `[Auction] Failed to resolve folded item in room ${roomId}:`,
        error,
      );
    });
  }

  private _cancelBidResolve(roomId: string): void {
    const timer = this.bidResolveTimers.get(roomId);
    if (timer) {
      clearTimeout(timer);
      this.bidResolveTimers.delete(roomId);
    }

    // 타이머 업데이트 인터벌도 함께 정리
    const interval = this.timerUpdateIntervals.get(roomId);
    if (interval) {
      clearInterval(interval);
      this.timerUpdateIntervals.delete(roomId);
    }
  }

  private _scheduleBidResolve(roomId: string, timerEnd: number): void {
    this._cancelBidResolve(roomId);

    const delayMs = Math.max(0, timerEnd - Date.now());
    const timer = setTimeout(() => {
      this._handleBidTimerExpired(roomId).catch((error) => {
        console.error(
          `[Auction] Failed to handle timer expiry for room ${roomId}:`,
          error,
        );
      });
    }, delayMs);

    this.bidResolveTimers.set(roomId, timer);

    // 500ms 간격으로 남은 시간 브로드캐스트 (타이머 UI 업데이트)
    const updateInterval = setInterval(() => {
      const timeLeft = Math.max(0, Math.ceil((timerEnd - Date.now()) / 1000));
      this.emitTimerUpdate(roomId, timeLeft);
      if (timeLeft <= 0) {
        clearInterval(updateInterval);
        this.timerUpdateIntervals.delete(roomId);
      }
    }, 500);
    this.timerUpdateIntervals.set(roomId, updateInterval);
  }

  private _ensureBidResolveScheduled(
    roomId: string,
    state: { timerEnd?: number | null } | null | undefined,
  ): void {
    if (!state?.timerEnd) return;

    if (state.timerEnd > Date.now()) {
      this._scheduleBidResolve(roomId, state.timerEnd);
      return;
    }

    void this._handleBidTimerExpired(roomId).catch((error) => {
      console.error(
        `[Auction] Failed to recover expired timer for room ${roomId}:`,
        error,
      );
    });
  }

  private async _handleBidTimerExpired(roomId: string): Promise<void> {
    const state = this.auctionService.getAuctionState(roomId);
    if (!state) {
      this._cancelBidResolve(roomId);
      return;
    }

    const remainingMs = state.timerEnd - Date.now();
    if (remainingMs > 50) {
      this._scheduleBidResolve(roomId, state.timerEnd);
      return;
    }

    this._cancelBidResolve(roomId);
    this.emitTimerExpired(roomId);
    await this._resolveCurrentBidAndAdvance(roomId);
  }

  private async _resolveCurrentBidAndAdvance(roomId: string): Promise<any> {
    // Prevent concurrent scheduled resolve calls.
    if (this.resolvingRooms.has(roomId)) {
      return null;
    }
    this.resolvingRooms.add(roomId);
    try {
      return await this._withRoomBidLock(
        roomId,
        async () => {
          const latestState = this.auctionService.getAuctionState(roomId);
          if (latestState) {
            const remainingMs = latestState.timerEnd - Date.now();
            if (remainingMs > 50) {
              this._scheduleBidResolve(roomId, latestState.timerEnd);
              return null;
            }
          }

          this._cancelBidResolve(roomId);

          const result = await this.auctionService.resolveCurrentBid(roomId);

          // 미완성 팀이 하나만 남으면 남은 인원을 그 팀에 자동 배정
          // (경쟁이 없으므로 마지막 한 팀이 전부 받아감 → 경매 조기 종료)
          const autoAssigned =
            await this.auctionService.autoAssignToLastTeam(roomId);
          if (autoAssigned.length > 0) {
            this._cancelBotTimers(roomId);
          }

          const { teams, players } =
            await this.auctionService.getFullAuctionData(roomId);
          const isComplete = players.length === 0;
          const payload = {
            ...result,
            teams,
            players,
            nextItemPending: !isComplete,
          };

          this.server.to(`room:${roomId}`).emit("bid-resolved", payload);

          if (result.sold && result.player && result.team) {
            this.emitPlayerSold(roomId, {
              player: result.player,
              team: result.team,
              price: result.price ?? 0,
            });
          } else if (!result.sold && result.player) {
            const latestState = this.auctionService.getAuctionState(roomId);
            this.emitPlayerUnsold(roomId, {
              player: result.player,
              yuchalCount: result.yuchalCount ?? latestState?.yuchalCount ?? 0,
            });
          }

          for (const assigned of autoAssigned) {
            this.emitPlayerSold(roomId, {
              player: assigned.player,
              team: assigned.team,
              price: assigned.price,
            });
          }

          if (isComplete) {
            this._cancelBotTimers(roomId);
            this._cancelBidResolve(roomId);

            try {
              await this.auctionService.completeAuction(roomId);
            } catch (error) {
              console.error(
                `[Auction] Failed to complete auction for room ${roomId}:`,
                error,
              );
              this.server.to(`room:${roomId}`).emit("auction-error", {
                error: "경매 완료 처리 중 오류가 발생했습니다.",
              });
              return payload;
            }

            this.server.to(`room:${roomId}`).emit("auction-complete", {
              teams,
            });

            await this._startRoleSelectionWithRetry(roomId);

            return payload;
          }

          await this.waitForNextItemDelay();
          const nextState = await this.auctionService.restartBidTimer(roomId);

          if (nextState) {
            this.emitAuctionItemStarted(roomId, {
              state: nextState,
              teams,
              players,
            });
            this._scheduleBidResolve(roomId, nextState.timerEnd);
            this._scheduleBotBids(roomId).catch((e) => {
              console.warn(
                `[Auction] _scheduleBotBids failed for room ${roomId}:`,
                e?.message,
              );
            });
          }

          return payload;
        },
        { wait: true },
      );
    } finally {
      this.resolvingRooms.delete(roomId);
    }
  }

  private async _withRoomBidLock<T>(
    roomId: string,
    work: () => Promise<T>,
    options: { wait?: boolean } = {},
  ): Promise<T> {
    const lockKey = `bid:lock:${roomId}`;
    let redisLockToken: string | null = null;
    let inMemoryRelease: (() => void) | null = null;
    let lockPromise: Promise<void> | null = null;

    try {
      if (this.redisService) {
        for (;;) {
          redisLockToken = await this.redisService.acquireLock(
            lockKey,
            this.BID_LOCK_TTL_MS,
          );
          if (redisLockToken) break;
          if (!options.wait) {
            throw new Error("입찰 처리 중입니다. 잠시 후 다시 시도해주세요.");
          }
          await new Promise((resolve) =>
            setTimeout(resolve, this.BID_LOCK_RETRY_DELAY_MS),
          );
        }
      } else {
        const prevLock = this.bidLocks.get(roomId) ?? Promise.resolve();
        let releaseLock!: () => void;
        lockPromise = new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
        this.bidLocks.set(roomId, lockPromise);
        inMemoryRelease = releaseLock;
        await prevLock;
      }

      return await work();
    } finally {
      if (redisLockToken) {
        await this.redisService!.releaseLock(lockKey, redisLockToken);
      } else if (inMemoryRelease) {
        inMemoryRelease();
        if (this.bidLocks.get(roomId) === lockPromise) {
          this.bidLocks.delete(roomId);
        }
      }
    }
  }
}
