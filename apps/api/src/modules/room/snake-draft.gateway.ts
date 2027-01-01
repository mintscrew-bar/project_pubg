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
import { Inject, forwardRef, Optional, OnModuleDestroy } from "@nestjs/common";
import { Server, Socket } from "socket.io";
import { AuthService } from "../auth/auth.service";
import { PrismaService } from "../prisma/prisma.service";
import { SnakeDraftService } from "./snake-draft.service";
import { RoleSelectionService } from "../role-selection/role-selection.service";
import { RoleSelectionGateway } from "../role-selection/role-selection.gateway";
import { RedisService } from "../redis/redis.service";
import { resolveBroadcastRoomId } from "../broadcast/broadcast-resolve.util";

interface AuthenticatedSocket extends Socket {
  userId?: string;
  username?: string;
  // 방송 오버레이(read-only) 연결. 액션 불가(userId 없음), 자기 방 구독만.
  isBroadcast?: boolean;
  broadcastRoomId?: string;
}

@WebSocketGateway({
  namespace: "/snake-draft",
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
export class SnakeDraftGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  @WebSocketServer()
  server: Server;

  private connectedUsers = new Map<
    string,
    { userId: string; roomId: string }
  >();
  // Pick timer per room: auto-picks when captain doesn't pick in time
  private pickTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Guard against concurrent autoPick calls
  private autoPickingRooms = new Set<string>();
  // Guard against concurrent manual pick calls
  private manualPickingRooms = new Set<string>();
  // Guard against double completeDraft (manual + autoPick can both detect isComplete simultaneously)
  private completingDrafts = new Set<string>();
  // 자원 모집 마감 타이머 (팀장 선정 단계)
  private volunteerTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
    private readonly snakeDraftService: SnakeDraftService,
    @Inject(forwardRef(() => RoleSelectionService))
    private readonly roleSelectionService: RoleSelectionService,
    @Inject(forwardRef(() => RoleSelectionGateway))
    private readonly roleSelectionGateway: RoleSelectionGateway,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  onModuleDestroy() {
    for (const timer of this.pickTimers.values()) {
      clearTimeout(timer);
    }
    this.pickTimers.clear();
    for (const timer of this.volunteerTimers.values()) {
      clearTimeout(timer);
    }
    this.volunteerTimers.clear();
    this.autoPickingRooms.clear();
    this.manualPickingRooms.clear();
    this.completingDrafts.clear();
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
      // 경매 게이트웨이와 같은 이유로 유예를 둔다 — 새로고침한 방장이
      // 돌아오기 전에 방이 지워지면 안 된다. 그 사이 다시 붙었으면 그대로 둔다.
      const timer = setTimeout(async () => {
        for (const tracked of this.connectedUsers.values()) {
          if (tracked.userId === userId && tracked.roomId === roomId) return;
        }
        try {
          await this.snakeDraftService.cleanupBotOnlyRoomOnHostDisconnect(
            userId,
            roomId,
          );
        } catch {
          // Best-effort cleanup only
        }
      }, 30_000);
      timer.unref?.();
    }
  }

  @SubscribeMessage("join-draft-room")
  async handleJoinDraftRoom(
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

      client.join(`draft:${data.roomId}`);

      if (client.userId) {
        this.connectedUsers.set(client.id, {
          userId: client.userId,
          roomId: data.roomId,
        });
      }

      // Use getClientDraftState for rich state with team/player details
      const state = await this.snakeDraftService.getClientDraftState(
        data.roomId,
      );

      // 픽이 아직 안 열렸으면 팀장 선정 단계일 수 있다(직접 지명 · 자원 모집).
      // 로비에서 넘어온 화면은 이 응답으로 선정 단계를 처음 받는다.
      const captainSelectionPhase = state
        ? null
        : await this.snakeDraftService.getCaptainSelectionPayload(data.roomId);

      // 재시작으로 복원된 드래프트면 픽 타이머가 없다 — 첫 재접속이 다시 건다(H2).
      // 방송(read-only) 연결은 부작용을 일으키면 안 된다.
      if (!client.isBroadcast) {
        this._ensurePickTimer(data.roomId);
        this._ensureVolunteerTimer(data.roomId);
      }

      return {
        success: true,
        state,
        captainSelectionPhase,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error?.message || "Failed to join draft room",
      };
    }
  }

  @SubscribeMessage("leave-draft-room")
  handleLeaveDraftRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    client.leave(`draft:${data.roomId}`);
    this.connectedUsers.delete(client.id);
  }

  @SubscribeMessage("make-pick")
  async handleMakePick(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id(), targetPlayerId: f.id() }))
    data: {
      roomId: string;
      targetPlayerId: string;
    },
  ) {
    if (!client.userId) {
      return { error: "Unauthorized" };
    }

    // Payload validation
    if (!data.roomId || !data.targetPlayerId) {
      return { error: "Invalid pick data" };
    }

    // Rate limiting: max 3 picks per 2 seconds per user
    if (this.redisService) {
      try {
        const rateLimit = await this.redisService.checkRateLimit(
          `draft:pick:${client.userId}`,
          3,
          2,
        );
        if (!rateLimit.allowed) {
          return {
            error: `Too many picks. Try again in ${rateLimit.resetIn}s`,
          };
        }
      } catch {
        // Redis unavailable — allow pick to proceed
      }
    }

    // Race condition guard: reject if auto-pick or another manual pick is in progress
    if (
      this.autoPickingRooms.has(data.roomId) ||
      this.manualPickingRooms.has(data.roomId)
    ) {
      return { error: "A pick is already in progress, please wait" };
    }

    this.manualPickingRooms.add(data.roomId);

    // 픽 검증 전에 현재 상태의 timerEnd를 저장 (실패 시 타이머 복구용)
    const prePickState = this.snakeDraftService.getDraftState(data.roomId);
    const savedTimerEnd = prePickState?.timerEnd;

    // Cancel timer BEFORE making pick to prevent race condition
    this._cancelPickTimer(data.roomId);

    try {
      // 현재 턴 팀을 서버 상태에서 조회하여, 요청 유저가 해당 팀 캡틴인지
      // 게이트웨이 레이어에서 선제 검증 (서비스 레이어에서도 재검증함)
      const pickingTeamId = this.snakeDraftService.getCurrentPickingTeam(
        data.roomId,
      );

      if (!pickingTeamId) {
        this.manualPickingRooms.delete(data.roomId);
        return { error: "드래프트 상태를 찾을 수 없습니다." };
      }

      const isCurrentCaptain = await this.snakeDraftService.isTeamCaptain(
        pickingTeamId,
        client.userId,
      );
      if (!isCurrentCaptain) {
        this.manualPickingRooms.delete(data.roomId);
        return { error: "현재 당신의 픽 차례가 아닙니다." };
      }

      const state = await this.snakeDraftService.makePick(
        client.userId,
        data.roomId,
        data.targetPlayerId,
      );

      // Get enriched state for player details
      const clientState = await this.snakeDraftService.getClientDraftState(
        data.roomId,
      );
      const pickingTeam = clientState?.teams?.find(
        (t: any) => t.id === pickingTeamId,
      );
      const pickedPlayer = pickingTeam?.members?.find(
        (m: any) => m.id === data.targetPlayerId,
      );
      const nextTeamId = state.pickOrder[state.currentTeamIndex] ?? null;

      // Broadcast with frontend-expected shape
      this.server.to(`draft:${data.roomId}`).emit("pick-made", {
        teamId: pickingTeamId,
        player: pickedPlayer ?? {
          id: data.targetPlayerId,
          username: client.username,
        },
        nextTeamId,
        timerEnd: state.timerEnd,
      });

      // 티어 드래프트는 한 번 고르면 마지막 팀장의 자동 배정까지 함께 끝난다.
      // pick-made 는 한 명만 알리므로 전체 상태를 한 번 더 보내 맞춘다.
      if (clientState?.tierGroups) {
        this.server.to(`draft:${data.roomId}`).emit("draft-state", clientState);
      }

      // Check if draft is complete
      const isComplete = await this.snakeDraftService.checkDraftComplete(
        data.roomId,
      );

      if (isComplete) {
        // Guard against double completeDraft (race between manual pick and auto-pick timer)
        if (this.completingDrafts.has(data.roomId)) return { success: true };
        this.completingDrafts.add(data.roomId);
        try {
          // Get final teams BEFORE completeDraft (which deletes in-memory state)
          const finalState = await this.snakeDraftService.getClientDraftState(
            data.roomId,
          );
          await this.snakeDraftService.completeDraft(data.roomId);
          this.server.to(`draft:${data.roomId}`).emit("draft-complete", {
            teams: finalState?.teams ?? [],
          });

          // 다음 단계 — 롤은 역할 선택, 배그는 곧바로 경기로.
          await this.roleSelectionGateway.advanceAfterTeams(data.roomId);
        } finally {
          this.completingDrafts.delete(data.roomId);
        }
      } else {
        // Schedule auto-pick timer for next turn
        this._schedulePickTimer(data.roomId, state.timerEnd);

        // Emit next pick turn
        this.server.to(`draft:${data.roomId}`).emit("next-pick", {
          currentTeamId: nextTeamId,
          currentPickIndex: state.currentTeamIndex,
          timerEnd: state.timerEnd,
        });
      }

      return { success: true, state: clientState };
    } catch (error: any) {
      // 픽 실패 시 취소했던 타이머를 복구 (autoPick이 계속 동작하도록)
      if (savedTimerEnd && savedTimerEnd > Date.now()) {
        this._schedulePickTimer(data.roomId, savedTimerEnd);
      }
      return { error: error.message };
    } finally {
      this.manualPickingRooms.delete(data.roomId);
    }
  }

  // ========================================
  // 팀장 선정 단계 (방장 직접 지명 · 자원 모집)
  // ========================================

  /** 선정 단계 요청의 공통 한도 — 자원 버튼 연타로 방 전체 방송이 쏟아지지 않게 한다 */
  private async _captainActionLimited(userId: string): Promise<string | null> {
    if (!this.redisService) return null;
    try {
      const rateLimit = await this.redisService.checkRateLimit(
        `draft:captain:${userId}`,
        6,
        3,
      );
      return rateLimit.allowed
        ? null
        : `요청이 너무 잦습니다. ${rateLimit.resetIn}초 뒤에 다시 시도해주세요.`;
    } catch {
      return null; // Redis 가 죽어도 진행은 막지 않는다
    }
  }

  @SubscribeMessage("volunteer-captain")
  async handleVolunteerCaptain(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    if (!client.userId) return { error: "Unauthorized" };
    const limited = await this._captainActionLimited(client.userId);
    if (limited) return { error: limited };
    try {
      const result = await this.snakeDraftService.toggleVolunteer(
        client.userId,
        data.roomId,
      );
      this.server
        .to(`draft:${data.roomId}`)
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
    if (!client.userId) return { error: "Unauthorized" };
    const limited = await this._captainActionLimited(client.userId);
    if (limited) return { error: limited };
    try {
      await this.snakeDraftService.finalizeVolunteers(
        client.userId,
        data.roomId,
        data.selectedUserIds,
      );
      await this._startAfterCaptains(data.roomId);
      return { success: true };
    } catch (error: any) {
      // 마감 타이머와 겹쳐 이미 넘어간 경우 — 드래프트는 열렸으니 성공으로 본다
      if (this.snakeDraftService.getDraftState(data.roomId)) {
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
    if (!client.userId) return { error: "Unauthorized" };
    const limited = await this._captainActionLimited(client.userId);
    if (limited) return { error: limited };
    try {
      await this.snakeDraftService.selectManualCaptains(
        client.userId,
        data.roomId,
        data.userIds,
      );
      await this._startAfterCaptains(data.roomId);
      return { success: true };
    } catch (error: any) {
      return { error: error.message };
    }
  }

  /** 선정 단계를 알리고, 자원 모집이면 마감 타이머를 건다 (방 시작 때 호출) */
  emitCaptainSelectionPhase(roomId: string, phase: any) {
    this.server.to(`draft:${roomId}`).emit("captain-selection-phase", phase);
    if (phase?.mode === "VOLUNTEER" && phase.timerEnd) {
      this._scheduleVolunteerTimer(roomId, phase.timerEnd);
    }
  }

  /** 팀장이 확정된 뒤 — 드래프트 시작을 알리고 첫 픽 타이머를 건다 */
  private async _startAfterCaptains(roomId: string) {
    this._cancelVolunteerTimer(roomId);
    const clientState =
      await this.snakeDraftService.getClientDraftState(roomId);
    if (clientState) {
      this.emitDraftStarted(roomId, clientState);
    }
  }

  private _cancelVolunteerTimer(roomId: string) {
    const timer = this.volunteerTimers.get(roomId);
    if (timer) clearTimeout(timer);
    this.volunteerTimers.delete(roomId);
  }

  private _scheduleVolunteerTimer(roomId: string, timerEnd: number) {
    this._cancelVolunteerTimer(roomId);
    const timer = setTimeout(
      async () => {
        this.volunteerTimers.delete(roomId);
        try {
          // 자원자가 넘치면 여기서 예외가 난다 — 방장이 고를 때까지 기다린다.
          await this.snakeDraftService.finalizeVolunteers(null, roomId);
          await this._startAfterCaptains(roomId);
        } catch {
          // 이미 마감됐거나, 방이 없어졌거나, 방장의 선택을 기다리는 경우
        }
      },
      Math.max(0, timerEnd - Date.now()),
    );
    timer.unref?.();
    this.volunteerTimers.set(roomId, timer);
  }

  /**
   * 재시작으로 복원된 자원 모집에 마감 타이머가 없으면 다시 건다.
   *
   * 마감이 이미 지났는데 단계가 남아 있다면 자원자가 넘쳐 방장의 선택을
   * 기다리는 중이다. 그때는 다시 걸지 않는다 — 걸어 봐야 같은 이유로 실패한다.
   */
  private _ensureVolunteerTimer(roomId: string) {
    if (this.volunteerTimers.has(roomId)) return;
    const phase = this.snakeDraftService.getCaptainPhase(roomId);
    if (!phase || phase.mode !== "VOLUNTEER" || !phase.timerEnd) return;
    if (phase.timerEnd <= Date.now()) return;
    this._scheduleVolunteerTimer(roomId, phase.timerEnd);
  }

  @SubscribeMessage("get-draft-state")
  async handleGetDraftState(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(wsPayload({ roomId: f.id() })) data: { roomId: string },
  ) {
    const state = await this.snakeDraftService.getClientDraftState(data.roomId);

    if (!state) {
      return { error: "Draft not found" };
    }

    return { success: true, state };
  }

  // Emit draft state updates (called from service or controller)
  emitDraftUpdate(roomId: string, event: string, data: any) {
    this.server.to(`draft:${roomId}`).emit(event, data);
  }

  emitDraftStarted(roomId: string, data: any) {
    this.server.to(`draft:${roomId}`).emit("draft-started", data);

    // Start auto-pick timer for the first pick
    const timerEnd = data?.timerEnd ?? data?.draftState?.timerEnd;
    if (timerEnd) {
      this._schedulePickTimer(roomId, timerEnd);
    }
  }

  emitTimerExpired(roomId: string) {
    this.server.to(`draft:${roomId}`).emit("timer-expired");
  }

  emitAutoPickMade(
    roomId: string,
    data: { teamId: string; playerId: string; username: string },
  ) {
    this.server.to(`draft:${roomId}`).emit("auto-pick-made", data);
  }

  cleanupRoom(roomId: string): void {
    this._cancelPickTimer(roomId);
    this._cancelVolunteerTimer(roomId);
    this.autoPickingRooms.delete(roomId);
    this.manualPickingRooms.delete(roomId);
    this.completingDrafts.delete(roomId);
  }

  emitSessionAborted(roomId: string, data: any) {
    this.cleanupRoom(roomId);
    this.server.to(`draft:${roomId}`).emit("session-aborted", data);
  }

  /**
   * 진행 중인 드래프트에 픽 타이머가 없으면 `timerEnd` 로 다시 건다.
   *
   * 서비스는 재시작 때 상태를 복원하지만 setTimeout 은 복원할 수 없다. 마감이 이미
   * 지났으면 `_schedulePickTimer` 가 지연 0 으로 걸어 곧바로 자동 픽이 나간다
   * (복원 때 서비스가 최소 남은 시간을 보장해 둔다). 이미 걸려 있거나 픽을
   * 처리 중이면 건드리지 않는다 — 합류가 정상 진행 중인 타이머를 갈아엎으면 안 된다.
   */
  private _ensurePickTimer(roomId: string) {
    if (this.pickTimers.has(roomId)) return;
    if (
      this.autoPickingRooms.has(roomId) ||
      this.manualPickingRooms.has(roomId) ||
      this.completingDrafts.has(roomId)
    )
      return;

    const state = this.snakeDraftService.getDraftState(roomId);
    if (!state) return;

    // 마지막 픽 직후 완료 처리 전에 죽은 경우: 고를 선수가 없다.
    if (state.availablePlayers.length === 0) {
      void this._completeRecoveredDraft(roomId);
      return;
    }
    this._schedulePickTimer(roomId, state.timerEnd);
  }

  /** 복원된 상태가 이미 모든 픽을 마쳤을 때 완료 처리를 이어서 한다 */
  private async _completeRecoveredDraft(roomId: string) {
    if (this.completingDrafts.has(roomId)) return;
    this.completingDrafts.add(roomId);
    try {
      const finalState =
        await this.snakeDraftService.getClientDraftState(roomId);
      await this.snakeDraftService.completeDraft(roomId);
      this.server.to(`draft:${roomId}`).emit("draft-complete", {
        teams: finalState?.teams ?? [],
      });
      await this.roleSelectionGateway.advanceAfterTeams(roomId);
    } catch (error) {
      console.error(
        "[SnakeDraft] Recovered draft completion error for room %s:",
        roomId,
        error,
      );
    } finally {
      this.completingDrafts.delete(roomId);
    }
  }

  private _cancelPickTimer(roomId: string) {
    const timer = this.pickTimers.get(roomId);
    if (timer) {
      clearTimeout(timer);
      this.pickTimers.delete(roomId);
    }
  }

  private _schedulePickTimer(roomId: string, timerEnd: number) {
    this._cancelPickTimer(roomId);
    // 티어 드래프트는 제한 시간이 없다 — 자동 픽 타이머를 걸지 않는다
    if (this.snakeDraftService.getDraftState(roomId)?.tierGroups) return;

    const delay = Math.max(0, timerEnd - Date.now());
    const timer = setTimeout(async () => {
      this.pickTimers.delete(roomId);

      // 중복 autoPick 방지 + 수동 픽 진행 중이면 스킵 (race condition 방지)
      if (
        this.autoPickingRooms.has(roomId) ||
        this.manualPickingRooms.has(roomId)
      )
        return;
      this.autoPickingRooms.add(roomId);

      try {
        // 수동 픽이 진행 중이면 auto-pick 스킵 (이벤트 루프 지연으로 인한 race)
        if (this.manualPickingRooms.has(roomId)) return;

        // autoPick 전 현재 팀 정보 저장
        const preState = this.snakeDraftService.getDraftState(roomId);
        if (!preState) return;
        const pickingTeamId = preState.pickOrder[preState.currentTeamIndex];

        const state = await this.snakeDraftService.autoPick(roomId);

        this.emitTimerExpired(roomId);

        // Get enriched state for player details
        const clientState =
          await this.snakeDraftService.getClientDraftState(roomId);
        const pickingTeam = clientState?.teams?.find(
          (t: any) => t.id === pickingTeamId,
        );
        const lastMember =
          pickingTeam?.members?.[pickingTeam.members.length - 1];
        const nextTeamId = state.pickOrder[state.currentTeamIndex] ?? null;

        // Emit pick-made with same shape as manual pick
        this.server.to(`draft:${roomId}`).emit("pick-made", {
          teamId: pickingTeamId,
          player: lastMember ?? { id: "unknown", username: "Auto-pick" },
          nextTeamId,
          timerEnd: state.timerEnd,
        });

        // Also emit auto-pick-made for UI notification
        this.emitAutoPickMade(roomId, {
          teamId: pickingTeamId,
          playerId: lastMember?.id ?? "unknown",
          username: lastMember?.username ?? "Auto-pick",
        });

        const isComplete =
          await this.snakeDraftService.checkDraftComplete(roomId);
        if (isComplete) {
          // Guard against double completeDraft (race between auto-pick and manual pick)
          if (this.completingDrafts.has(roomId)) return;
          this.completingDrafts.add(roomId);
          try {
            // Get final teams BEFORE completeDraft (which deletes in-memory state)
            const finalState =
              await this.snakeDraftService.getClientDraftState(roomId);
            await this.snakeDraftService.completeDraft(roomId);
            this.server.to(`draft:${roomId}`).emit("draft-complete", {
              teams: finalState?.teams ?? [],
            });

            await this.roleSelectionGateway.advanceAfterTeams(roomId);
          } finally {
            this.completingDrafts.delete(roomId);
          }
        } else {
          if (state?.timerEnd) {
            this._schedulePickTimer(roomId, state.timerEnd);
          }
          this.server.to(`draft:${roomId}`).emit("next-pick", {
            currentTeamId: nextTeamId,
            currentPickIndex: state.currentTeamIndex,
            timerEnd: state.timerEnd,
          });
        }
      } catch (error) {
        console.error(
          "[SnakeDraft] Auto-pick error for room %s:",
          roomId,
          error,
        );
      } finally {
        this.autoPickingRooms.delete(roomId);
      }
    }, delay);

    this.pickTimers.set(roomId, timer);
  }
}
