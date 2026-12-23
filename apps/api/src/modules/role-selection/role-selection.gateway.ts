import { RedisService } from "../redis/redis.service";
import { guardAction } from "../../common/utils/chat-rate-limit";
import { wsPayload, f } from "../../common/ws/ws-payload.pipe";
import { WsAckExceptionFilter } from "../../common/ws/ws-ack-exception.filter";
import { UseFilters, Optional } from "@nestjs/common";
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  ConnectedSocket,
  MessageBody,
} from "@nestjs/websockets";
import { OnModuleDestroy, Inject, forwardRef } from "@nestjs/common";
import { Server, Socket } from "socket.io";
import { AuthService } from "../auth/auth.service";
import { PrismaService } from "../prisma/prisma.service";
import { RoleSelectionService } from "./role-selection.service";
import { MatchGateway } from "../match/match.gateway";
import { MatchService } from "../match/match.service";
import { resolveBroadcastRoomId } from "../broadcast/broadcast-resolve.util";
import { Role } from "@nexus/database";
import {
  DEFAULT_GAME,
  GAMES,
  afterTeamsPath,
  getGame,
  getRoomStagePath,
} from "@nexus/types";

/** select-role 에서 받을 수 있는 역할 값 */
const ROLES = Object.values(Role);

interface AuthenticatedSocket extends Socket {
  userId?: string;
  username?: string;
  // 방송 오버레이(read-only) 연결. 액션 불가(userId 없음), 자기 방 구독만.
  isBroadcast?: boolean;
  broadcastRoomId?: string;
}

@WebSocketGateway({
  namespace: "/role-selection",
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
export class RoleSelectionGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  @WebSocketServer()
  server: Server;

  private roomTimers = new Map<string, NodeJS.Timeout>();
  // 정확한 타이머 만료 시점에 completeRoleSelection을 호출하는 setTimeout Map
  private roomResolveTimers = new Map<string, NodeJS.Timeout>();
  // Guard against duplicate completeRoleSelection calls (timer + all-roles-selected race)
  private completingRooms = new Set<string>();
  private connectedUsers = new Map<
    string,
    { userId: string; roomId: string }
  >();

  constructor(
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
    private readonly roleSelectionService: RoleSelectionService,
    @Inject(forwardRef(() => MatchGateway))
    private readonly matchGateway: MatchGateway,
    @Inject(forwardRef(() => MatchService))
    private readonly matchService: MatchService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  onModuleDestroy() {
    for (const timer of this.roomTimers.values()) {
      clearInterval(timer);
    }
    this.roomTimers.clear();
    // 정확한 완료 타이머도 함께 정리
    for (const timer of this.roomResolveTimers.values()) {
      clearTimeout(timer);
    }
    this.roomResolveTimers.clear();
    this.completingRooms.clear();
    this.connectedUsers.clear();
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

  handleDisconnect(client: AuthenticatedSocket) {
    this.connectedUsers.delete(client.id);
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

      // 방 참여자 검증
      if (client.userId) {
        const participant = await this.prisma.roomParticipant.findFirst({
          where: { userId: client.userId, roomId: data.roomId },
          select: { id: true },
        });
        if (!participant) {
          return { success: false, error: "방 참여자만 입장할 수 있습니다." };
        }
      }

      client.join(`room:${data.roomId}`);
      if (client.userId) {
        this.connectedUsers.set(client.id, {
          userId: client.userId,
          roomId: data.roomId,
        });
      }

      // 재시작으로 복원된 세션이면 타이머가 없다 — 첫 재접속이 다시 건다(H3).
      // 방송(read-only) 연결은 부작용을 일으키면 안 된다.
      if (!client.isBroadcast) {
        this.ensureTimerRunning(data.roomId);
      }

      const roleSelectionData =
        await this.roleSelectionService.getRoleSelectionData(data.roomId);

      return {
        success: true,
        ...roleSelectionData,
        // 연장 잔여 횟수는 유저별 값이라 방 단위 데이터에 담을 수 없다.
        // 새로고침·재연결로 다시 join 할 때 버튼 상태를 복원하려면 여기서 실어보내야 한다.
        remainingExtensions: client.userId
          ? this.roleSelectionService.getRemainingExtensions(
              client.userId,
              data.roomId,
            )
          : 0,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error?.message || "Failed to join role selection room",
      };
    }
  }

  @SubscribeMessage("cancel-role")
  async handleCancelRole(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "roleSelection",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }
      const result = await this.roleSelectionService.cancelRole(
        client.userId,
        data.roomId,
      );
      this.server.to(`room:${data.roomId}`).emit("role-cancelled", {
        userId: client.userId,
        teamId: result.teamId,
        memberId: result.memberId,
      });
      return { success: true };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  @SubscribeMessage("select-role")
  async handleSelectRole(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id(), role: f.oneOf(ROLES) }))
    data: { roomId: string; role: Role },
  ) {
    const limited = await guardAction(
      this.redisService,
      "roleSelection",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }

      const result = await this.roleSelectionService.selectRole(
        client.userId,
        data.roomId,
        data.role,
      );

      // Broadcast role selection to all in room
      this.server.to(`room:${data.roomId}`).emit("role-selected", {
        userId: client.userId,
        username: client.username,
        teamId: result.teamId,
        role: data.role,
        memberId: result.member.id,
      });

      // If all roles are selected, complete role selection
      if (result.allRolesSelected) {
        await this.completeRoleSelection(data.roomId);
      }

      // member.user 는 서비스가 id·이름·아바타만 골라 읽는다(H1).
      return { success: true, member: result.member };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  // ========================================
  // Timer Management
  // ========================================

  /**
   * 진행 중인 역할 선택에 타이머가 없으면 다시 건다.
   *
   * 서비스는 재시작 때 상태를 복원하지만 setTimeout/interval 은 복원할 수 없다.
   * 이미 걸려 있으면(정상 진행) 건드리지 않고, 완료 처리 중이어도 건드리지 않는다.
   * 마감이 이미 지났으면 `startTimer` 가 지연 0 으로 걸어 곧바로 자동 배정이 돈다
   * (복원 때 서비스가 최소 남은 시간을 보장해 둔다).
   */
  private ensureTimerRunning(roomId: string) {
    if (this.roomResolveTimers.has(roomId)) return;
    if (this.completingRooms.has(roomId)) return;
    if (!this.roleSelectionService.getRoleSelectionState(roomId)) return;
    this.startTimer(roomId);
  }

  startTimer(roomId: string) {
    // 기존 타이머(interval + resolve timeout) 모두 정리
    this.stopTimer(roomId);

    // ── 5초 interval: UI 동기화용 tick 전송 ──────────────────────────────
    const interval = setInterval(() => {
      try {
        const timeRemaining =
          this.roleSelectionService.getTimeRemaining(roomId);

        // 5초 간격으로 서버 시간 보정 값 전송 (클라이언트는 로컬 카운트다운 사용)
        // timeRemaining > 0 일 때만 tick 전송 (0 이하면 resolve timer가 처리)
        if (timeRemaining > 0) {
          const state = this.roleSelectionService.getRoleSelectionState(roomId);
          this.server.to(`room:${roomId}`).emit("timer-tick", {
            timeRemaining,
            timerEndAt: state?.timerEnd ?? null,
          });
        }
      } catch (error) {
        console.error(
          "[RoleSelection] Timer tick error for room %s:",
          roomId,
          error,
        );
        this.stopTimer(roomId);
      }
    }, 5000);

    this.roomTimers.set(roomId, interval);

    // ── 정확한 완료 시점 setTimeout: 게임 종료 지연 없이 즉시 트리거 ──────
    // 현재 남은 시간을 기반으로 정확한 만료 시각에 completeRoleSelection 호출
    const timeRemaining = this.roleSelectionService.getTimeRemaining(roomId);
    // 음수 방지: 이미 만료된 경우 즉시(0ms) 실행
    const delay = Math.max(0, timeRemaining);

    const resolveTimeout = setTimeout(() => {
      this.roomResolveTimers.delete(roomId);
      // interval tick도 더 이상 불필요하므로 정리
      const tickTimer = this.roomTimers.get(roomId);
      if (tickTimer) {
        clearInterval(tickTimer);
        this.roomTimers.delete(roomId);
      }

      this.completeRoleSelection(roomId).catch((error) => {
        console.error(
          "[RoleSelection] Resolve-timer completion failed for room %s:",
          roomId,
          error,
        );
      });
    }, delay);

    this.roomResolveTimers.set(roomId, resolveTimeout);
  }

  stopTimer(roomId: string) {
    // 5초 interval 정리
    const timer = this.roomTimers.get(roomId);
    if (timer) {
      clearInterval(timer);
      this.roomTimers.delete(roomId);
    }
    // 정확한 완료 setTimeout 정리
    const resolveTimer = this.roomResolveTimers.get(roomId);
    if (resolveTimer) {
      clearTimeout(resolveTimer);
      this.roomResolveTimers.delete(roomId);
    }
  }

  clearRoomTimer(roomId: string) {
    this.stopTimer(roomId);
  }

  // ========================================
  // Completion
  // ========================================

  /**
   * 팀 편성이 끝난 뒤 다음 단계로 보낸다.
   *
   * 롤은 역할 선택으로 가지만 배그에는 그 단계가 없다. 그런데 경매·드래프트·
   * 자유 팀 선택이 전부 `startRoleSelection` 을 직접 불렀고, 그 메서드는
   * 포지션 없는 게임이면 예외를 던진다 — 배그 방은 팀을 다 짜고도
   * "역할 선택 시작에 실패했습니다"로 끝났다(경매는 3번 재시도까지 했다).
   *
   * 다음 단계를 고르는 판단을 한 곳에 모은다.
   */
  async advanceAfterTeams(roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { gameTitle: true },
    });
    if (getGame(room?.gameTitle ?? DEFAULT_GAME).hasPositions) {
      const roleSelectionData =
        await this.roleSelectionService.startRoleSelection(roomId);
      this.emitRoleSelectionStarted(roomId, roleSelectionData);
      return;
    }
    // 역할 선택이 없는 게임은 곧바로 확정 단계로 간다.
    // (경기 화면으로 보내는 이동 경로도 여기서 함께 내보낸다.)
    await this.completeRoleSelection(roomId);
  }

  async completeRoleSelection(roomId: string) {
    // Prevent duplicate completion (timer expiry + all-roles-selected can race)
    if (this.completingRooms.has(roomId)) {
      return;
    }
    this.completingRooms.add(roomId);

    try {
      // Stop timer first to prevent further tick callbacks
      this.stopTimer(roomId);

      // Auto-assign any unselected roles before completing
      await this.roleSelectionService.autoAssignRemainingRoles(roomId);

      const room =
        await this.roleSelectionService.completeRoleSelection(roomId);

      // 이동 경로는 게임·모드에 따라 갈린다.
      // 프리픽스 없는 옛 경로를 보내면 클라이언트가 308 을 한 번 더 타고,
      // 배그 배틀로얄은 대진표가 아니라 스크림으로 가야 한다.
      const navRoom = await this.prisma.room.findUnique({
        where: { id: roomId },
        select: { gameTitle: true, pubgGameMode: true, teamMode: true },
      });
      const gameSlug = GAMES[navRoom?.gameTitle ?? DEFAULT_GAME].slug;
      //
      // afterTeamsPath 가 아니다. 그건 "팀 편성 다음 화면"이라 롤에서는 역할 선택
      // 자신을 가리킨다. 그 값을 보내면 클라이언트가 같은 주소로 이동하면서
      // "이미 이동함" 표시를 켜 버려, 이후 대진표 복구 확인까지 전부 무시하고
      // 역할 선택 화면에 갇혔다 (2026-09-06 b3543ac9 부터, 09-30 운영에서 확인).
      // 역할 선택이 끝난 방은 대진이 만들어진 IN_PROGRESS 상태다.
      const stageRoom = {
        id: roomId,
        gameTitle: navRoom?.gameTitle ?? DEFAULT_GAME,
        pubgGameMode: navRoom?.pubgGameMode,
        teamMode: navRoom?.teamMode ?? "MANUAL_TEAM",
      };
      const target =
        getRoomStagePath(
          { ...stageRoom, status: "IN_PROGRESS" },
          `/${gameSlug}`,
        ) ?? afterTeamsPath(stageRoom, `/${gameSlug}`);
      this.server.to(`room:${roomId}`).emit("role-selection-navigation", {
        target,
      });

      // Notify all clients
      // 방 데이터는 싣지 않고 roomId 만 보낸다. 받는 쪽(역할 선택 화면·방송
      // 오버레이)은 이 이벤트를 "끝났다 / 다시 조회하라" 신호로만 쓰고 내용은
      // 읽지 않는다. 예전에는 팀원 User 행 전체(이메일·비밀번호 해시 등)가 든
      // room 을 통째로 방송했다 (2026-12 보안 점검 H1).
      this.server.to(`room:${roomId}`).emit("role-selection-completed", {
        roomId,
      });

      // Emit bracket-generated so bracket page clients receive the data
      // 실패해도 bracket은 이미 DB에 생성되었으므로, bracket 페이지에서 재조회 가능
      try {
        const matches = await this.matchService.getRoomMatches(roomId);
        this.matchGateway.emitBracketGenerated(roomId, { bracket: matches });
      } catch (bracketError) {
        console.error(
          "[RoleSelection] Failed to emit bracket-generated for room %s:",
          roomId,
          bracketError,
        );
        // bracket 페이지로 이동 후 클라이언트가 직접 조회하므로 치명적이지 않음
      }

      return room;
    } catch (error: any) {
      console.error("Error completing role selection:", error);

      // Send error message to clients
      const errorMessage = error?.message || "Role selection completion failed";
      this.server.to(`room:${roomId}`).emit("role-selection-error", {
        message: errorMessage,
        error: error?.response?.message || errorMessage,
      });

      // Also emit timeout event for backward compatibility
      this.server.to(`room:${roomId}`).emit("role-selection-timeout", {
        message: errorMessage,
      });

      throw error; // Re-throw to let caller handle it
    } finally {
      this.completingRooms.delete(roomId);
    }
  }

  // ========================================
  // External Methods (called by other gateways)
  // ========================================

  async emitRoleSelectionStarted(roomId: string, _data: any) {
    const data = await this.roleSelectionService.getRoleSelectionData(roomId);
    this.server.to(`room:${roomId}`).emit("role-selection-started", data);
    this.startTimer(roomId);
  }

  @SubscribeMessage("extend-timer")
  async handleExtendTimer(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "roleSelection",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }

      const { timerEnd: newTimerEnd, remainingExtensions } =
        this.roleSelectionService.extendTimer(client.userId, data.roomId);

      // 기존 resolve 타이머 재설정
      this.stopTimer(data.roomId);
      const timeRemaining = this.roleSelectionService.getTimeRemaining(
        data.roomId,
      );

      const interval = setInterval(() => {
        try {
          const remaining = this.roleSelectionService.getTimeRemaining(
            data.roomId,
          );
          if (remaining > 0) {
            const state = this.roleSelectionService.getRoleSelectionState(
              data.roomId,
            );
            this.server.to(`room:${data.roomId}`).emit("timer-tick", {
              timeRemaining: remaining,
              timerEndAt: state?.timerEnd ?? null,
            });
          }
        } catch {
          this.stopTimer(data.roomId);
        }
      }, 5000);
      this.roomTimers.set(data.roomId, interval);

      const resolveTimeout = setTimeout(
        () => {
          this.roomResolveTimers.delete(data.roomId);
          const tickTimer = this.roomTimers.get(data.roomId);
          if (tickTimer) {
            clearInterval(tickTimer);
            this.roomTimers.delete(data.roomId);
          }
          this.completeRoleSelection(data.roomId).catch(console.error);
        },
        Math.max(0, timeRemaining),
      );
      this.roomResolveTimers.set(data.roomId, resolveTimeout);

      this.server.to(`room:${data.roomId}`).emit("timer-extended", {
        timerEndAt: newTimerEnd,
        timeRemaining,
        extendedBy: client.username,
      });

      // 잔여 횟수는 요청한 본인에게만 의미가 있으므로 ack로만 돌려준다.
      return { success: true, timerEndAt: newTimerEnd, remainingExtensions };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  @SubscribeMessage("mark-captain-ready")
  async handleMarkCaptainReady(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const limited = await guardAction(
      this.redisService,
      "roleSelection",
      client.userId ?? client.id,
    );
    if (limited) return { error: limited };

    try {
      if (!client.userId) {
        return { error: "Unauthorized" };
      }

      const captainReady = await this.roleSelectionService.markCaptainReady(
        client.userId,
        data.roomId,
      );
      this.server
        .to(`room:${data.roomId}`)
        .emit("captain-ready-updated", captainReady);

      if (captainReady.allReady) {
        this.completeRoleSelection(data.roomId).catch((error) => {
          console.error(
            "Failed to complete role selection after all captains were ready:",
            error,
          );
        });
      }

      return { success: true, captainReady };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  emitRoleSelectionError(
    roomId: string,
    data: { message: string; error?: string; retryable?: boolean },
  ) {
    this.server.to(`room:${roomId}`).emit("role-selection-error", data);
  }

  emitSessionAborted(roomId: string, data: any) {
    this.stopTimer(roomId);
    this.completingRooms.delete(roomId);
    this.server.to(`room:${roomId}`).emit("session-aborted", data);
  }
}
