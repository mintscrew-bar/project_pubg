import { guardAction } from "../../common/utils/chat-rate-limit";
import { wsPayload, f } from "../../common/ws/ws-payload.pipe";
import { WsAckExceptionFilter } from "../../common/ws/ws-ack-exception.filter";
import { UseFilters } from "@nestjs/common";
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from "@nestjs/websockets";
import { Inject, forwardRef, OnModuleDestroy } from "@nestjs/common";
import { ShutdownService } from "../common/shutdown.service";
import { OnEvent } from "@nestjs/event-emitter";
import { Namespace, Server, Socket } from "socket.io";
import { RoomService } from "./room.service";
import { SnakeDraftService } from "./snake-draft.service";
import { SnakeDraftGateway } from "./snake-draft.gateway";
import { AuthService } from "../auth/auth.service";
import { AuctionService } from "../auction/auction.service";
import { AuctionGateway } from "../auction/auction.gateway";
import { RoleSelectionService } from "../role-selection/role-selection.service";
import { RoleSelectionGateway } from "../role-selection/role-selection.gateway";
import { MatchGateway } from "../match/match.gateway";
import { DiscordVoiceService } from "../discord/discord-voice.service";
import { RoomStatus, TeamMode } from "@nexus/database";
import { RedisService } from "../redis/redis.service";
import {
  checkChatRateLimit,
  checkTypingRateLimit,
  chatRateLimitMessage,
} from "../../common/utils/chat-rate-limit";

interface AuthenticatedSocket extends Socket {
  userId?: string;
  username?: string;
}

@WebSocketGateway({
  cors: {
    origin: process.env.APP_URL || "http://localhost:3000",
    credentials: true,
  },
  namespace: "/room",
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e4,
  transports: ["websocket", "polling"],
})
@UseFilters(new WsAckExceptionFilter())
export class RoomGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  @WebSocketServer()
  server: Server | Namespace;

  private userSockets = new Map<string, Set<string>>(); // userId -> Set<socketId>
  private socketRooms = new Map<string, string>(); // socketId -> roomId
  private roomUserSockets = new Map<string, Set<string>>(); // `${roomId}:${userId}` -> Set<socketId>
  private readonly ROOM_LIST_CHANNEL = "room-list"; // Channel for room list updates
  private typingUsers = new Map<string, Map<string, NodeJS.Timeout>>(); // roomId -> Map<userId, Timeout>
  private readonly TYPING_TIMEOUT_MS = 3000; // 3 seconds
  private roomListDeltaTimers = new Map<string, NodeJS.Timeout>();
  private readonly ROOM_LIST_DELTA_DEBOUNCE_MS = 250;
  private disconnectCleanupTimers = new Map<string, NodeJS.Timeout>();
  private readonly DISCONNECT_CLEANUP_GRACE_MS = 90_000;
  // Guard against concurrent start-game calls (double-click, race)
  private startingRooms = new Set<string>();

  constructor(
    private readonly roomService: RoomService,
    private readonly authService: AuthService,
    private readonly snakeDraftService: SnakeDraftService,
    private readonly snakeDraftGateway: SnakeDraftGateway,
    private readonly shutdownService: ShutdownService,
    @Inject(forwardRef(() => AuctionService))
    private readonly auctionService: AuctionService,
    @Inject(forwardRef(() => AuctionGateway))
    private readonly auctionGateway: AuctionGateway,
    @Inject(forwardRef(() => RoleSelectionService))
    private readonly roleSelectionService: RoleSelectionService,
    @Inject(forwardRef(() => RoleSelectionGateway))
    private readonly roleSelectionGateway: RoleSelectionGateway,
    private readonly matchGateway: MatchGateway,
    @Inject("DISCORD_VOICE_SERVICE")
    private readonly discordVoiceService: DiscordVoiceService,
    private readonly redisService: RedisService,
  ) {}

  onModuleDestroy() {
    // 타이핑 타이머 정리
    for (const roomTyping of this.typingUsers.values()) {
      for (const timeout of roomTyping.values()) {
        clearTimeout(timeout);
      }
    }
    this.typingUsers.clear();
    for (const timer of this.roomListDeltaTimers.values()) {
      clearTimeout(timer);
    }
    this.roomListDeltaTimers.clear();
    for (const timer of this.disconnectCleanupTimers.values()) {
      clearTimeout(timer);
    }
    this.disconnectCleanupTimers.clear();
    this.userSockets.clear();
    this.socketRooms.clear();
    this.roomUserSockets.clear();
    this.startingRooms.clear();
  }

  private getRoomUserSocketKey(roomId: string, userId: string) {
    return `${roomId}:${userId}`;
  }

  private getSocketById(socketId: string): AuthenticatedSocket | undefined {
    const sockets = (this.server as any)?.sockets;

    if (sockets instanceof Map) {
      return sockets.get(socketId) as AuthenticatedSocket | undefined;
    }

    return sockets?.sockets?.get?.(socketId) as AuthenticatedSocket | undefined;
  }

  private getAdapterRooms(): Map<string, Set<string>> | undefined {
    const namespaceAdapterRooms = (this.server as any)?.adapter?.rooms;
    if (namespaceAdapterRooms) return namespaceAdapterRooms;

    return (this.server as any)?.sockets?.adapter?.rooms;
  }

  private trackRoomSocket(roomId: string, userId: string, socketId: string) {
    const key = this.getRoomUserSocketKey(roomId, userId);
    const pendingCleanup = this.disconnectCleanupTimers.get(key);
    if (pendingCleanup) {
      clearTimeout(pendingCleanup);
      this.disconnectCleanupTimers.delete(key);
    }
    if (!this.roomUserSockets.has(key)) {
      this.roomUserSockets.set(key, new Set());
    }
    this.roomUserSockets.get(key)!.add(socketId);
  }

  private untrackRoomSocket(roomId: string, userId: string, socketId: string) {
    const key = this.getRoomUserSocketKey(roomId, userId);
    const sockets = this.roomUserSockets.get(key);
    if (!sockets) return;

    sockets.delete(socketId);
    if (sockets.size === 0) {
      this.roomUserSockets.delete(key);
    }
  }

  private getTrackedRoomIdsForUser(userId: string) {
    const suffix = `:${userId}`;
    return [...this.roomUserSockets.keys()]
      .filter((key) => key.endsWith(suffix))
      .map((key) => key.slice(0, -suffix.length));
  }

  detachUserFromRoom(
    roomId: string,
    userId: string,
    options?: { skipRoomLeftForSocketId?: string },
  ) {
    const key = this.getRoomUserSocketKey(roomId, userId);
    const pendingCleanup = this.disconnectCleanupTimers.get(key);
    if (pendingCleanup) {
      clearTimeout(pendingCleanup);
      this.disconnectCleanupTimers.delete(key);
    }
    const sockets = this.roomUserSockets.get(key);
    if (!sockets) return;

    for (const socketId of [...sockets]) {
      const socket = this.getSocketById(socketId);
      if (socketId !== options?.skipRoomLeftForSocketId) {
        socket?.emit("room-left", { roomId });
      }
      socket?.leave(roomId);
      this.socketRooms.delete(socketId);
    }
    this.roomUserSockets.delete(key);
    this.stopTyping(roomId, userId);
  }

  /**
   * 소켓 밖(REST·디스코드 참가 버튼)에서 참가 처리된 사람을 로비에 알린다.
   *
   * 소켓 join-room 은 "처음 들어온 사람"일 때만 user-joined 를 보낸다. 디스코드 버튼으로
   * 먼저 DB 참가가 된 사람은 나중에 로비를 열어도 이미 참가자라 재접속으로 처리돼,
   * 다른 사람 화면엔 새로고침 전까지 보이지 않았다. 참가 직후 여기서 알린다.
   * (클라는 이미 있는 userId 면 무시하므로 중복으로 와도 안전하다)
   */
  announceExternalJoin(userId: string, room: any) {
    const roomId: string | undefined = room?.id;
    if (!roomId) return;
    const participant = room.participants?.find(
      (p: any) => p.userId === userId,
    );
    if (!participant) return;
    this.server.to(roomId).emit("user-joined", {
      userId,
      username: participant.username,
      isReady: participant.isReady ?? false,
      participant,
    });
    // 방 목록의 인원 수도 갱신한다
    this.broadcastRoomDelta("update", roomId);
  }

  async finalizeAtomicRoomSwitch(
    userId: string,
    username: string | undefined,
    previousRoomIds: string[],
  ) {
    for (const previousRoomId of previousRoomIds) {
      this.detachUserFromRoom(previousRoomId, userId);
      this.server.to(previousRoomId).emit("user-left", { userId, username });
      try {
        await this.roomService.getRoomStatus(previousRoomId);
        this.broadcastRoomDelta("update", previousRoomId);
      } catch {
        // 방이 사라졌다. 사람이 남아 있었다면 방장 퇴장 해산뿐이고,
        // 빈 방·봇만 남은 방이었다면 받을 소켓이 없어 알림은 그냥 흘려진다.
        this.notifyRoomDisbanded(previousRoomId);
      }
    }
  }

  private async leaveOtherWaitingRooms(
    client: AuthenticatedSocket,
    targetRoomId: string,
    atomicallyRemovedRoomIds: string[] = [],
    switchHandledInTransaction = false,
  ) {
    if (!client.userId) return;

    // 신규 입장은 서비스 트랜잭션이 DB의 이전 참가 기록까지 모두 정리한다.
    // 재접속 경로만 레거시/비정상 중복 기록을 확인한다. 신규 입장 커밋 뒤에
    // 별도 DB 조회를 두지 않아 "응답은 실패했지만 참가는 완료"되는 상태를 막는다.
    const persistedRoomIds = switchHandledInTransaction
      ? []
      : await this.roomService.getOtherWaitingRoomIdsForUser(
          client.userId,
          targetRoomId,
        );
    const previousRoomIds = [
      ...new Set([
        ...this.getTrackedRoomIdsForUser(client.userId),
        ...persistedRoomIds,
        ...atomicallyRemovedRoomIds,
      ]),
    ].filter((roomId) => roomId !== targetRoomId);

    for (const previousRoomId of previousRoomIds) {
      try {
        const prevStatus = await this.roomService.getRoomStatus(previousRoomId);
        if (prevStatus === RoomStatus.WAITING) {
          let leaveResult: any = null;
          if (!atomicallyRemovedRoomIds.includes(previousRoomId)) {
            leaveResult = await this.roomService.leaveRoom(
              client.userId,
              previousRoomId,
            );
          }
          const isCurrentSocketInPreviousRoom =
            this.socketRooms.get(client.id) === previousRoomId;
          this.detachUserFromRoom(previousRoomId, client.userId, {
            skipRoomLeftForSocketId: isCurrentSocketInPreviousRoom
              ? client.id
              : undefined,
          });
          if (leaveResult?.disbanded) {
            this.notifyRoomDisbanded(previousRoomId);
            continue;
          }
          this.server.to(previousRoomId).emit("user-left", {
            userId: client.userId,
            username: client.username,
          });
          this.broadcastRoomDelta("update", previousRoomId);
        }
      } catch (error) {
        if (atomicallyRemovedRoomIds.includes(previousRoomId)) {
          this.detachUserFromRoom(previousRoomId, client.userId);
          this.broadcastRoomDelta("remove", previousRoomId);
          continue;
        }
        throw error;
      }
    }
  }

  private scheduleDisconnectedWaitingRoomCleanup(
    roomId: string,
    userId: string,
    username?: string,
  ) {
    const key = this.getRoomUserSocketKey(roomId, userId);
    if (this.roomUserSockets.has(key)) return;

    const previousTimer = this.disconnectCleanupTimers.get(key);
    if (previousTimer) clearTimeout(previousTimer);

    const timer = setTimeout(async () => {
      this.disconnectCleanupTimers.delete(key);
      if (this.roomUserSockets.has(key)) return;

      try {
        const status = await this.roomService.getRoomStatus(roomId);
        if (status !== RoomStatus.WAITING) return;

        const result: any = await this.roomService.leaveRoom(userId, roomId);
        if (result?.disbanded) {
          this.notifyRoomDisbanded(roomId);
          return;
        }
        this.server.to(roomId).emit("user-left", { userId, username });
        this.broadcastRoomDelta(
          result?.roomDeleted ? "remove" : "update",
          roomId,
        );
      } catch {
        // 이미 명시적으로 퇴장했거나 방이 삭제된 경우에는 할 일이 없다.
      }
    }, this.DISCONNECT_CLEANUP_GRACE_MS);

    this.disconnectCleanupTimers.set(key, timer);
  }

  async handleConnection(client: AuthenticatedSocket) {
    try {
      // Extract token from handshake
      const token =
        client.handshake.auth?.token ||
        client.handshake.headers?.authorization?.replace("Bearer ", "");

      if (!token) {
        client.disconnect();
        return;
      }

      // Validate token
      const payload = await this.authService.validateToken(token);
      if (!payload) {
        client.disconnect();
        return;
      }

      // Attach user info to socket
      client.userId = payload.sub;
      client.username = payload.username;

      if (!this.userSockets.has(payload.sub)) {
        this.userSockets.set(payload.sub, new Set());
      }
      this.userSockets.get(payload.sub)!.add(client.id);
    } catch {
      // 연결 실패 시 조용히 연결 해제
      client.disconnect();
    }
  }

  /**
   * 방장이 시작하려는데 막고 있는 참가자에게 확인 모달을 띄운다(room-start-alert).
   *
   * 알림 소켓(/notification)이 아니라 이 소켓으로 보낸다. 방에 참가한 사람은
   * 다른 페이지로 옮겨도 이 소켓이 유지되고(로비를 직접 나갈 때만 끊긴다),
   * 알림 소켓은 지금 사이트에서 연결하는 곳이 없다.
   *
   * @returns 받은 소켓 수. 0 이면 지금 사이트에 없는 사람이다.
   */
  sendStartAlert(userId: string, payload: unknown): number {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return 0;
    for (const socketId of sockets) {
      this.server.to(socketId).emit("room-start-alert", payload);
    }
    return sockets.size;
  }

  async handleDisconnect(client: AuthenticatedSocket) {
    if (!client.userId) return;

    const userId = client.userId;
    const sockets = this.userSockets.get(userId);
    if (sockets) {
      sockets.delete(client.id);
      if (sockets.size === 0) {
        this.userSockets.delete(userId);
      }
    }

    const roomId = this.socketRooms.get(client.id);
    if (!roomId) return;

    // 소켓 단위 정리는 즉시 (이미 끊긴 소켓이라 leave는 의미상 noop이지만 안전)
    client.leave(roomId);
    this.socketRooms.delete(client.id);
    this.untrackRoomSocket(roomId, userId, client.id);
    // 타이핑 상태도 즉시 해제 (재연결 시 알아서 다시 emit)
    this.stopTyping(roomId, userId);
    this.scheduleDisconnectedWaitingRoomCleanup(
      roomId,
      userId,
      client.username,
    );
  }

  // ========================================
  // Room List Subscription
  // ========================================

  @SubscribeMessage("subscribe-room-list")
  async handleSubscribeRoomList(
    @ConnectedSocket() client: AuthenticatedSocket,
  ) {
    client.join(this.ROOM_LIST_CHANNEL);

    // Send current room list immediately
    const rooms = await this.roomService.listRooms();
    return { success: true, rooms };
  }

  @SubscribeMessage("unsubscribe-room-list")
  handleUnsubscribeRoomList(@ConnectedSocket() client: AuthenticatedSocket) {
    client.leave(this.ROOM_LIST_CHANNEL);
    return { success: true };
  }

  /**
   * 방 목록 delta update 브로드캐스트
   * - type: 'add' | 'update' | 'remove'
   * - 생성/수정 시 해당 방 요약 데이터만 조회해 전송 (전체 목록 재조회 불필요)
   * - 삭제 시에는 roomId만 전송
   */
  async broadcastRoomDelta(type: "add" | "update" | "remove", roomId: string) {
    if (type === "update") {
      const previous = this.roomListDeltaTimers.get(roomId);
      if (previous) clearTimeout(previous);

      const timer = setTimeout(() => {
        this.roomListDeltaTimers.delete(roomId);
        void this.emitRoomDelta(type, roomId);
      }, this.ROOM_LIST_DELTA_DEBOUNCE_MS);

      this.roomListDeltaTimers.set(roomId, timer);
      return;
    }

    await this.emitRoomDelta(type, roomId);
  }

  private async emitRoomDelta(
    type: "add" | "update" | "remove",
    roomId: string,
  ) {
    try {
      const adapterRooms = this.getAdapterRooms();
      if (!adapterRooms?.get(this.ROOM_LIST_CHANNEL)?.size) {
        return;
      }

      if (type === "remove") {
        const previous = this.roomListDeltaTimers.get(roomId);
        if (previous) {
          clearTimeout(previous);
          this.roomListDeltaTimers.delete(roomId);
        }
        // 삭제된 방: roomId만 전송
        this.server.to(this.ROOM_LIST_CHANNEL).emit("room-list-updated", {
          type: "remove",
          roomId,
        });
        return;
      }

      // 생성/수정된 방: 요약 데이터만 조회해 전송
      const room = await this.roomService.getRoomSummary(roomId);
      if (!room) {
        // 조회 타이밍에 방이 이미 삭제됐으면 remove delta 전송
        this.server.to(this.ROOM_LIST_CHANNEL).emit("room-list-updated", {
          type: "remove",
          roomId,
        });
        return;
      }

      this.server.to(this.ROOM_LIST_CHANNEL).emit("room-list-updated", {
        type,
        room,
      });
    } catch (error) {
      console.error("[Room] Failed to broadcast room list delta:", error);
    }
  }

  // ========================================
  // Room Events
  // ========================================

  @SubscribeMessage("join-room")
  async handleJoinRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(
      wsPayload({
        roomId: f.id(),
        password: f.str({ max: 200, optional: true }),
        asSpectator: f.bool({ optional: true }),
      }),
    )
    data: { roomId: string; password?: string; asSpectator?: boolean },
  ) {
    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }

      // First, check if user is already a participant
      let room = await this.roomService.getRoomById(data.roomId);
      const isAlreadyParticipant = room.participants.some(
        (p: any) => p.userId === client.userId,
      );

      let isNewJoin = false;

      // If not a participant, join the room (add to DB)
      if (!isAlreadyParticipant) {
        room = await this.roomService.joinRoom(client.userId!, {
          roomId: data.roomId,
          password: data.password,
          asSpectator: data.asSpectator,
        });
        isNewJoin = true;
      } else {
        // 재입장: 최신 방 데이터 재조회 (상태가 변경되었을 수 있음)
        room = await this.roomService.getRoomById(data.roomId);
      }

      // 대상 방 입장이 성공한 뒤 기존 대기방을 정리한다. 비밀번호 오류·정원 초과 등으로
      // 새 방 입장이 실패했을 때 기존 참가 상태까지 잃지 않게 순서가 중요하다.
      // 같은 방을 여러 탭으로 보는 것은 유지하고, 다른 방에 동시에 남는 것만 막는다.
      await this.leaveOtherWaitingRooms(
        client,
        data.roomId,
        (room as any).switchedFromRoomIds ?? [],
        isNewJoin,
      );

      // Join Socket.IO room
      client.join(data.roomId);
      this.socketRooms.set(client.id, data.roomId);
      this.trackRoomSocket(data.roomId, client.userId, client.id);

      // Notify others only for new joins (not for reconnects)
      if (isNewJoin) {
        const joinedParticipant = room.participants.find(
          (p: any) => p.userId === client.userId,
        );
        client.to(data.roomId).emit("user-joined", {
          userId: client.userId,
          username: client.username,
          isReady: joinedParticipant?.isReady ?? false,
          participant: joinedParticipant,
        });
      }

      // 신규 입장 시 참가자 수 변경 → 방 요약 delta 전송
      if (isNewJoin) {
        this.broadcastRoomDelta("update", data.roomId);
      }

      // 재접속 시 현재 진행 중인 게임 상태를 해당 클라이언트에게 복원
      if (!isNewJoin) {
        await this.emitCurrentGameStateToClient(client, data.roomId, room);
      }

      return {
        success: true,
        room,
      };
    } catch (error: any) {
      console.error(
        `[Room] join-room error for user ${client.userId}:`,
        error?.stack || error?.message || error,
      );
      return { error: error?.message || "Failed to join room." };
    }
  }

  @SubscribeMessage("leave-room")
  async handleLeaveRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }

      const leaveResult: any = await this.roomService.leaveRoom(
        client.userId!,
        data.roomId,
      ); // Assert client.userId is string

      // Leave Socket.IO room
      client.leave(data.roomId);
      this.socketRooms.delete(client.id);
      this.detachUserFromRoom(data.roomId, client.userId);

      // 방이 없어졌으면 user-left·update 대신 해산 알림·목록 제거로 끝낸다.
      if (leaveResult?.roomDeleted) {
        if (leaveResult.disbanded) {
          this.notifyRoomDisbanded(data.roomId);
        } else {
          this.broadcastRoomDelta("remove", data.roomId);
        }
        this.stopTyping(data.roomId, client.userId);
        return { success: true, roomDeleted: true };
      }

      // 참가자 슬롯이 보존된 경우(게임 진행 중)에는 다른 클라이언트에 user-left 알리지 않음.
      // user-left 를 받으면 클라 화면에서 해당 참가자가 사라져 실제 DB 상태(보존됨)와 어긋남.
      if (!leaveResult?.preserved) {
        this.server.to(data.roomId).emit("user-left", {
          userId: client.userId,
          username: client.username,
        });
      }

      // 호스트 이양이 발생했으면 변경된 방 데이터를 모두에게 푸시.
      // host-changed 만 발행하면 클라 currentRoom.hostId 가 갱신되지 않아 "방장" 표시가 어긋남.
      if (leaveResult?.newHostId) {
        this.server.to(data.roomId).emit("host-changed", {
          newHostId: leaveResult.newHostId,
        });
        try {
          const updatedRoom = await this.roomService.getRoomById(data.roomId);
          this.server.to(data.roomId).emit("room-updated", updatedRoom);
        } catch {
          // 방이 그 사이 삭제됐거나 조회 실패 — host-changed 만으로 fallback
        }
      }

      // Clear typing status when user explicitly leaves
      this.stopTyping(data.roomId, client.userId!); // Assert client.userId is string

      // 퇴장 시 참가자 수 변경 → 방 요약 delta 전송
      this.broadcastRoomDelta("update", data.roomId);

      return { success: true, preserved: !!leaveResult?.preserved };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  @SubscribeMessage("toggle-ready")
  async handleToggleReady(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "room",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }

      const participant = await this.roomService.toggleReady(
        client.userId!, // Assert client.userId is string
        data.roomId,
      );

      // Notify all in room
      this.server.to(data.roomId).emit("ready-status-changed", {
        userId: client.userId,
        isReady: participant.isReady,
      });

      // Check if all ready
      const allReady = await this.roomService.checkAllReady(data.roomId);
      if (allReady) {
        this.server.to(data.roomId).emit("all-ready");
      }

      return { success: true, isReady: participant.isReady };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  @SubscribeMessage("toggle-spectator")
  async handleToggleSpectator(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "room",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }

      const result = await this.roomService.toggleSpectator(
        client.userId,
        data.roomId,
      );

      // 방 안의 모든 유저에게 역할 변경 알림
      this.server.to(data.roomId).emit("participant-role-changed", {
        userId: client.userId,
        newRole: result.newRole,
      });

      // 관전자↔플레이어 전환 → 방 요약 delta 전송
      this.broadcastRoomDelta("update", data.roomId);

      return { success: true, newRole: result.newRole };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  @SubscribeMessage("select-team")
  async handleSelectTeam(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id(), teamId: f.idOpt() }))
    data: { roomId: string; teamId: string | null },
  ) {
    const limited = await guardAction(
      this.redisService,
      "room",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }
      await this.roomService.selectManualTeam(
        client.userId,
        data.roomId,
        data.teamId,
      );
      this.server.to(data.roomId).emit("participant-team-changed", {
        userId: client.userId,
        teamId: data.teamId,
      });
      return { success: true, teamId: data.teamId };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  @SubscribeMessage("start-game")
  async handleStartGame(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    // coreStartSucceeded: 팀 구성 단계(경매·드래프트·자동 밸런스·자유 팀 확정)의
    // 초기화까지 끝났는지. true 가 된 뒤의 실패(알림 전송 등)는 되돌리지 않는다.
    let coreStartSucceeded = false;
    // startClaimed: **이 호출이** roomService.startGame 으로 방을 WAITING → DRAFT 로
    // 바꾸는 데 성공했는지. 실패 시 되돌리기(rollbackToWaiting·인메모리 상태 정리)는
    // 이 값이 true 일 때만 한다.
    //
    // 예전에는 catch 가 "방이 WAITING 이 아니면 되돌린다"만 봤다. startGame 은 방장이
    // 아니면 ForbiddenException, 이미 시작했으면 BadRequestException 을 던지는데,
    // 그 예외도 같은 catch 로 떨어져서 — 방장이 아닌 아무 회원이 start-game 을
    // 보내거나 방장이 진행 중에 한 번 더 누르기만 해도 진행 중인 방의 팀·픽·입찰이
    // 지워지고 대기실로 돌아갔다 (2026-12 보안 점검 H3).
    let startClaimed = false;
    // lockAcquired: 이 호출이 startingRooms 잠금을 걸었는지. finally 는 자기가 건
    // 잠금만 푼다. 「이미 시작 처리 중」으로 돌려보낸 요청이 남의 잠금을 풀면
    // 그 틈에 세 번째 요청이 동시 시작 방지를 뚫고 들어온다.
    let lockAcquired = false;
    try {
      if (!client.userId) {
        return { error: "로그인이 필요합니다. 다시 로그인해주세요." };
      }

      // 서버 종료 진행 중이면 게임 시작 차단
      if (this.shutdownService.isShuttingDown()) {
        return { error: "서버가 점검 중입니다. 잠시 후 다시 시도해주세요." };
      }

      // Prevent concurrent start-game calls (double-click, race condition)
      if (this.startingRooms.has(data.roomId)) {
        return { error: "이미 시작 처리 중입니다. 잠시만 기다려주세요." };
      }
      this.startingRooms.add(data.roomId);
      lockAcquired = true;

      // 서비스 레이어의 호스트/레디/최소인원 검증을 반드시 거치도록 통합
      const startResult = await this.roomService.startGame(
        client.userId,
        data.roomId,
      );
      // 여기까지 왔다면 방장 확인·시작 조건을 모두 통과했고, startGame 안의
      // updateMany(WHERE status=WAITING) 가 이 호출 몫으로 방을 DRAFT 로 바꿨다.
      // 이 줄 위에서 던져진 예외(권한 없음·이미 시작됨·준비 안 됨·인원 부족 등)는
      // 방 상태를 건드리지 않았으므로 되돌릴 것도 없다.
      startClaimed = true;

      // Get room to check teamMode (latest)
      const room = await this.roomService.getRoomById(data.roomId);

      let result;
      if (room.teamMode === TeamMode.AUCTION) {
        // Start auction directly
        result = await this.auctionService.startAuction(
          client.userId!,
          data.roomId,
        ); // Assert client.userId is string

        // MANUAL/VOLUNTEER: 팀장 선정 단계 진입
        const auctionResult = result as any;
        if (auctionResult.captainSelectionPhase) {
          try {
            this.auctionGateway.emitCaptainSelectionPhase(
              data.roomId,
              auctionResult.captainSelectionPhase,
              auctionResult.participants,
              room.hostId,
            );
          } catch (emitError) {
            console.error(
              `[Room] Failed to emit captain-selection-phase for room ${data.roomId}:`,
              emitError,
            );
          }

          // VOLUNTEER: 30초 타이머 후 자동 처리
          if (auctionResult.captainSelectionPhase.mode === "VOLUNTEER") {
            const handle = setTimeout(async () => {
              try {
                const autoResult = await this.auctionService.finalizeVolunteers(
                  client.userId!,
                  data.roomId,
                );
                await this.auctionGateway.emitCaptainsConfirmedAndStart(
                  data.roomId,
                  autoResult,
                );
              } catch (_e) {
                /* 이미 마감됐거나 방 없어진 경우 무시 */
              }
            }, 30_000);
            this.auctionService.setCaptainPhaseTimerHandle(data.roomId, handle);
          }
        } else {
          // TIER: 기존처럼 바로 auction-started emit
          try {
            this.auctionGateway.emitAuctionStarted(data.roomId, result);
          } catch (emitError) {
            console.error(
              `[Room] Failed to emit auction-started for room ${data.roomId}:`,
              emitError,
            );
          }
        }
      } else if (room.teamMode === TeamMode.SNAKE_DRAFT) {
        // Start snake draft directly
        result = await this.snakeDraftService.startSnakeDraft(
          client.userId!,
          data.roomId,
        ); // Assert client.userId is string

        const captainPhase = (result as any).captainSelectionPhase;
        if (captainPhase) {
          // 방장 직접 지명 · 자원 모집: 픽은 아직 열리지 않았다. 선정 단계를
          // 알리고(자원 모집은 마감 타이머도 건다) 화면은 아래 game-starting 으로
          // 드래프트 화면에 보낸다. 드래프트 시작은 팀장이 확정될 때 알린다.
          try {
            this.snakeDraftGateway.emitCaptainSelectionPhase(
              data.roomId,
              captainPhase,
            );
          } catch (emitError) {
            console.error(
              `[Room] Failed to emit captain-selection-phase for room ${data.roomId}:`,
              emitError,
            );
          }
        } else {
          // Get client-friendly state with timerEnd at top level
          const clientState = await this.snakeDraftService.getClientDraftState(
            data.roomId,
          );
          const draftData = clientState ?? result;

          // Emit draft-started event to room (for lobby clients) and draft room (for draft page clients)
          try {
            this.server.to(data.roomId).emit("draft-started", draftData);
            this.snakeDraftGateway.emitDraftStarted(data.roomId, draftData);
          } catch (emitError) {
            console.error(
              `[Room] Failed to emit draft-started for room ${data.roomId}:`,
              emitError,
            );
          }
        }
      } else if (room.teamMode === TeamMode.AUTO_BALANCE) {
        // 팀과 라인을 함께 편성하고 DRAFT_COMPLETED 에서 멈춘다.
        // 편성이 항상 만족스러울 수는 없으므로(팀 점수 차·비선호 라인) 방장이
        // 결과를 확인하고 다시 돌리거나 확정하도록 대진표 생성은 미룬다.
        // 확정은 auto-balance-confirm 에서 처리한다.
        result = await this.roomService.createAutoBalancedTeams(
          client.userId!,
          data.roomId,
        );
      } else if (room.teamMode === TeamMode.MANUAL_TEAM) {
        result = await this.roomService.finalizeManualTeams(
          client.userId!,
          data.roomId,
        );
        // 역할 선택이 없는 게임(배그)은 이 안에서 곧바로 확정으로 간다.
        await this.roleSelectionGateway.advanceAfterTeams(data.roomId);
      }

      coreStartSucceeded = true;

      try {
        if (room.teamMode === TeamMode.AUTO_BALANCE) {
          // Auto balance must stay in the lobby for review. Navigation is emitted
          // only after auto-balance-confirm successfully generates the bracket.
          this.server.to(data.roomId).emit("room-updated", result);
          this.matchGateway.emitBroadcastControl(data.roomId, {
            reason: "auto-balance-updated",
          });
        } else {
          this.server.to(data.roomId).emit("game-starting", {
            roomId: data.roomId,
            teamMode: room.teamMode,
          });
        }
      } catch (emitError) {
        console.error(
          `[Room] Failed to emit game stage update for room ${data.roomId}:`,
          emitError,
        );
      }

      return {
        success: true,
        roomId: data.roomId,
        teamMode: startResult.teamMode,
      };
    } catch (error: any) {
      // 되돌리기는 "이 호출이 방을 DRAFT 로 바꿨는데(startClaimed) 그 뒤 경매·
      // 드래프트·팀 확정 초기화가 중간에 실패한(!coreStartSucceeded)" 경우에만 한다.
      // 방장이 다시 시도할 수 있게 WAITING 으로 돌려놓는 best-effort 처리다.
      //
      // startGame 자체가 거절한 요청(방장 아님·이미 시작됨·시작 조건 미충족)이나
      // 그보다 앞에서 실패한 요청은 방 상태를 바꾸지 않았으므로 절대 되돌리지 않는다.
      // 그런 요청이 되돌리기를 타면 남이 진행 중인 방을 지우게 된다 (H3).
      if (startClaimed && !coreStartSucceeded) {
        try {
          const currentRoom = await this.roomService.getRoomById(data.roomId);
          if (currentRoom && currentRoom.status !== RoomStatus.WAITING) {
            await this.roomService.rollbackToWaiting(data.roomId);
            console.warn(
              `[Room] Rolled back room ${data.roomId} to WAITING after startGame failure: ${error.message}`,
            );
          }
        } catch (rollbackError: any) {
          console.error(
            `[Room] Rollback to WAITING failed for room ${data.roomId}:`,
            rollbackError?.message ?? rollbackError,
          );
        }

        // 시작 실패 시 in-memory draft/auction state 정리.
        // 이것도 같은 조건 안에 둔다 — 밖에 두면 방장이 아닌 사람의 요청이
        // 진행 중인 드래프트·경매의 메모리 상태(현재 차례·입찰·타이머)를 날린다.
        this.snakeDraftService.clearDraftState(data.roomId);
        this.auctionService.clearAuctionState(data.roomId);
      }

      const errorResponse =
        typeof error?.getResponse === "function" ? error.getResponse() : null;
      const errorMessage =
        typeof errorResponse === "object" &&
        errorResponse !== null &&
        "message" in errorResponse
          ? Array.isArray(errorResponse.message)
            ? errorResponse.message.join(", ")
            : String(errorResponse.message)
          : error.message;
      const missingVoiceUsers =
        typeof errorResponse === "object" &&
        errorResponse !== null &&
        "missingVoiceUsers" in errorResponse
          ? errorResponse.missingVoiceUsers
          : undefined;
      // 시작 조건 미충족(start-blocked.ts). 로비는 이 코드로 "무엇이 막혔는지"를
      // 판단해 모달에 그대로 보여준다. 코드가 없으면 진짜 오류다.
      const startBlocked =
        typeof errorResponse === "object" &&
        errorResponse !== null &&
        "reason" in errorResponse
          ? {
              reason: (errorResponse as any).reason as string,
              missingUsers: Array.isArray((errorResponse as any).missingUsers)
                ? ((errorResponse as any).missingUsers as string[])
                : [],
            }
          : undefined;

      // 실패를 반드시 남긴다. 전에는 아무 기록도 없어서, 방장이 "시작이 안 된다"고
      // 해도 서버에서는 원인을 확인할 방법이 없었다 (2026-09-20).
      console.error(
        `[Room] start-game failed (room ${data.roomId}, user ${client.userId}): ${errorMessage}`,
        error?.stack ?? error,
      );

      return {
        error: errorMessage,
        ...(missingVoiceUsers ? { missingVoiceUsers } : {}),
        ...(startBlocked ?? {}),
      };
    } finally {
      // 자기가 건 잠금만 푼다(위 lockAcquired 설명 참고).
      if (lockAcquired) {
        this.startingRooms.delete(data.roomId);
      }
    }
  }

  // ========================================
  // Chat Events
  // ========================================

  /**
   * 자동 밸런스 재편성("주사위").
   * pinnedUserIds 로 지정한 인원은 현재 팀·라인을 유지하고 나머지만 다시 배치한다.
   */
  @SubscribeMessage("auto-balance-reroll")
  async handleAutoBalanceReroll(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(
      wsPayload({
        roomId: f.id(),
        pinnedUserIds: f.idList({ optional: true }),
      }),
    )
    data: { roomId: string; pinnedUserIds?: string[] },
  ) {
    const limited = await guardAction(
      this.redisService,
      "room",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      const room = await this.roomService.createAutoBalancedTeams(
        client.userId!,
        data.roomId,
        data.pinnedUserIds ?? [],
      );

      this.server.to(data.roomId).emit("room-updated", room);
      this.matchGateway.emitBroadcastControl(data.roomId, {
        reason: "auto-balance-updated",
      });
      return { success: true, room };
    } catch (error: any) {
      return {
        success: false,
        error: error?.message ?? "재편성에 실패했습니다.",
      };
    }
  }

  /** 자동 밸런스 편성에서 두 인원의 자리(팀·라인)를 맞바꾼다. */
  @SubscribeMessage("auto-balance-swap")
  async handleAutoBalanceSwap(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(
      wsPayload({ roomId: f.id(), userIdA: f.id(), userIdB: f.id() }),
    )
    data: { roomId: string; userIdA: string; userIdB: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "room",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      const room = await this.roomService.swapAutoBalanceMembers(
        client.userId!,
        data.roomId,
        data.userIdA,
        data.userIdB,
      );

      const undoDepth = await this.roomService.getAutoBalanceHistoryDepth(
        data.roomId,
      );
      this.server.to(data.roomId).emit("room-updated", { ...room, undoDepth });
      this.matchGateway.emitBroadcastControl(data.roomId, {
        reason: "auto-balance-updated",
      });
      return { success: true, room, undoDepth };
    } catch (error: any) {
      return {
        success: false,
        error: error?.message ?? "자리 교체에 실패했습니다.",
      };
    }
  }

  /** 자동 밸런스 편성을 한 단계 되감는다. */
  @SubscribeMessage("auto-balance-undo")
  async handleAutoBalanceUndo(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "room",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      const room = await this.roomService.undoAutoBalancedTeams(
        client.userId!,
        data.roomId,
      );

      const undoDepth = await this.roomService.getAutoBalanceHistoryDepth(
        data.roomId,
      );
      this.server.to(data.roomId).emit("room-updated", { ...room, undoDepth });
      this.matchGateway.emitBroadcastControl(data.roomId, {
        reason: "auto-balance-updated",
      });
      return { success: true, room, undoDepth };
    } catch (error: any) {
      return {
        success: false,
        error: error?.message ?? "편성 되감기에 실패했습니다.",
      };
    }
  }

  /** 자동 밸런스 편성 확정 — 여기서 비로소 대진표를 만든다. */
  @SubscribeMessage("auto-balance-confirm")
  async handleAutoBalanceConfirm(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "room",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    let confirmationClaimed = false;
    try {
      // 권한·상태 검증과 팀별 음성채널 이동을 함께 처리한다.
      // 음성 이동을 확정 시점으로 미룬 이유: 확인 단계에서 재편성·교체를 할 수
      // 있는데 그때마다 옮기면 통화가 계속 끊긴다.
      await this.roomService.confirmAutoBalancedTeams(
        client.userId!,
        data.roomId,
      );
      confirmationClaimed = true;

      await this.roleSelectionGateway.completeRoleSelection(data.roomId);
      this.server.to(data.roomId).emit("game-starting", {
        roomId: data.roomId,
        teamMode: TeamMode.AUTO_BALANCE,
      });
      return { success: true };
    } catch (error: any) {
      if (confirmationClaimed) {
        try {
          const restoredRoom = await this.roomService.restoreAutoBalanceReview(
            data.roomId,
          );
          if (restoredRoom) {
            this.server.to(data.roomId).emit("room-updated", restoredRoom);
            this.matchGateway.emitBroadcastControl(data.roomId, {
              reason: "auto-balance-restored",
            });
          }
        } catch (restoreError: any) {
          console.error(
            `[Room] Failed to restore auto-balance review for room ${data.roomId}:`,
            restoreError?.message ?? restoreError,
          );
        }
      }
      return {
        success: false,
        error: error?.message ?? "확정에 실패했습니다.",
      };
    }
  }

  @SubscribeMessage("send-message")
  async handleSendMessage(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id(), content: f.str() }))
    data: { roomId: string; content: string },
  ) {
    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }

      // 채팅은 전역 HTTP 스로틀러가 닿지 않는 경로다. 소켓 단에서 직접 제한한다.
      const rate = await checkChatRateLimit(
        this.redisService,
        `chat:room:${client.userId}`,
      );
      if (!rate.allowed) {
        return { error: chatRateLimitMessage(rate.retryIn) };
      }

      const message = await this.roomService.sendChatMessage(
        client.userId!, // Assert client.userId is string
        data.roomId,
        data.content,
      );

      // Broadcast to all in room
      this.server.to(data.roomId).emit("new-message", message);

      // Stop typing after sending message
      this.stopTyping(data.roomId, client.userId!); // Assert client.userId is string

      return { success: true, message };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  @SubscribeMessage("is-typing")
  async handleIsTyping(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id(), isTyping: f.bool() }))
    data: { roomId: string; isTyping: boolean },
  ) {
    if (!client.userId || !client.username) {
      return;
    }

    // 타이핑 표시는 상대/방 전체 브로드캐스트를 유발한다.
    // isTyping을 false↔true로 번갈아 보내 전환을 강제하면 무제한 팬아웃이 되므로
    // 메시지보다 느슨한 별도 한도로 막는다. 막혔을 때는 조용히 무시한다 —
    // 타이핑 표시는 장식이라 사용자에게 알릴 것이 없다.
    const typingRate = await checkTypingRateLimit(
      this.redisService,
      `typing:room:${client.userId}`,
    );
    if (!typingRate.allowed) return;

    const { roomId, isTyping } = data;

    // 이 방에 들어온 소켓만(join-room 이 roomId 룸에 넣는다). 예전엔 방에 없는 사람도
    // roomId 만 알면 남의 방 채팅창에 「입력 중」을 띄울 수 있었다(room-typing.gateway.spec).
    if (!client.rooms?.has(roomId)) return;

    if (!this.typingUsers.has(roomId)) {
      this.typingUsers.set(roomId, new Map());
    }
    const roomTypingUsers = this.typingUsers.get(roomId)!;

    if (isTyping) {
      // Clear any existing timeout for this user in this room
      if (roomTypingUsers.has(client.userId)) {
        clearTimeout(roomTypingUsers.get(client.userId)!); // Assert timeout is not undefined
      } else {
        // User just started typing, broadcast
        this.server.to(roomId).emit("user-typing", {
          userId: client.userId,
          username: client.username,
        });
      }

      // Set a new timeout to stop typing after TYPING_TIMEOUT_MS
      const timeout = setTimeout(() => {
        this.stopTyping(roomId, client.userId!); // Assert client.userId is string
      }, this.TYPING_TIMEOUT_MS);

      roomTypingUsers.set(client.userId, timeout);
    } else {
      // User explicitly stopped typing
      this.stopTyping(roomId, client.userId!); // Assert client.userId is string
    }
  }

  // 재접속한 클라이언트에게 현재 진행 중인 게임 상태를 개별 전송한다.
  // 새로고침/렉으로 끊겼다 돌아온 참가자가 현재 화면으로 복귀할 수 있도록 한다.
  private async emitCurrentGameStateToClient(
    client: AuthenticatedSocket,
    roomId: string,
    room: any,
  ): Promise<void> {
    try {
      const { status, teamMode } = room;

      if (status === RoomStatus.DRAFT) {
        // DRAFT 상태는 경매(AUCTION) 또는 스네이크 드래프트(SNAKE_DRAFT) 두 가지.
        // teamMode로 구분한다.
        if (teamMode === TeamMode.AUCTION) {
          const auctionState = this.auctionService.getAuctionState(roomId);
          if (auctionState) {
            client.emit("auction-started", {
              roomId,
              state: { ...auctionState, serverNow: Date.now() },
            });
          }
        } else {
          const draftState = this.snakeDraftService.getDraftState(roomId);
          if (draftState) {
            client.emit("snake-draft-started", { roomId, state: draftState });
          }
        }
      } else if (status === RoomStatus.ROLE_SELECTION) {
        const roleData =
          await this.roleSelectionService.getRoleSelectionData(roomId);
        if (roleData) {
          client.emit("role-selection-started", roleData);
        }
      }
    } catch {
      // 상태 복원 실패는 치명적이지 않으므로 조용히 무시
    }
  }

  private stopTyping(roomId: string, userId: string) {
    const roomTypingUsers = this.typingUsers.get(roomId);
    if (roomTypingUsers && roomTypingUsers.has(userId)) {
      clearTimeout(roomTypingUsers.get(userId)!); // Assert timeout is not undefined
      roomTypingUsers.delete(userId);
      this.server.to(roomId).emit("user-stopped-typing", { userId });

      // Clean up room entry if no one is typing in that room
      if (roomTypingUsers.size === 0) {
        this.typingUsers.delete(roomId);
      }
    }
  }

  // ========================================
  // Discord 음성채널 연동 이벤트 핸들러
  // ========================================

  /**
   * Discord 봇이 voiceStateUpdate를 감지하면 EventEmitter2를 통해 이 리스너로 전달됨
   * - discordUserId를 Nexus userId로 역변환 후 해당 방에 'voice-status-changed' 이벤트 브로드캐스트
   * @param payload { discordUserId, roomId, inVoice }
   */
  @OnEvent("discord.voice.update")
  async handleDiscordVoiceUpdate(payload: {
    discordUserId: string;
    roomId: string;
    inVoice: boolean;
  }) {
    try {
      const { discordUserId, roomId, inVoice } = payload;

      // Discord ID → Nexus userId 역방향 조회
      const nexusUserId =
        await this.discordVoiceService.getNexusUserIdByDiscordId(discordUserId);

      if (!nexusUserId) {
        // Discord 미연동 유저이면 무시
        return;
      }

      // 해당 방의 모든 클라이언트에게 음성 상태 변경 브로드캐스트
      this.server.to(roomId).emit("voice-status-changed", {
        userId: nexusUserId,
        inVoice,
      });
    } catch (error) {
      console.error(
        "[RoomGateway] Discord 음성 상태 업데이트 처리 오류:",
        error,
      );
    }
  }

  // ========================================
  // Utility Methods
  // ========================================

  notifyRoomUpdate(roomId: string, event: string, data: any) {
    this.server.to(roomId).emit(event, data);
  }

  /**
   * 방장 퇴장으로 해산된 방을 알린다.
   * DB 에서는 이미 지워졌지만 Socket.IO 룸은 메모리에 남아 있어 남은 참가자에게 닿는다.
   * 클라는 이 이벤트를 받으면 연결을 끊고 내전 목록으로 돌아간다.
   * departingUserId: 나간 방장. REST 퇴장은 방장 소켓이 아직 룸에 붙어 있을 때
   * 호출되므로, 방장에게 "방장이 나가서 해산" 안내가 가지 않게 그 소켓은 뺀다.
   */
  notifyRoomDisbanded(roomId: string, departingUserId?: string) {
    const departingSocketIds = departingUserId
      ? [
          ...(this.roomUserSockets.get(
            this.getRoomUserSocketKey(roomId, departingUserId),
          ) ?? []),
        ]
      : [];
    this.server
      .to(roomId)
      .except(departingSocketIds)
      .emit("room-disbanded", { roomId, reason: "HOST_LEFT" });
    this.broadcastRoomDelta("remove", roomId);
  }

  async getRoomParticipantCount(roomId: string): Promise<number> {
    const sockets = await this.server.in(roomId).fetchSockets();
    return sockets.length;
  }
}
