import { create } from "zustand";
import { ROOM_DISBANDED_MESSAGE } from "@/lib/room-disband-notice";
import type { Socket } from "socket.io-client";
import { roomApi } from "@/lib/api-client";
import { createAuthenticatedSocket } from "@/lib/socket-client";

// Placeholder Types - should eventually come from @nexus/types
interface ChampionPreference {
  id: string;
  championId: string;
  role: string;
  order: number;
}

interface RiotAccount {
  gameName: string;
  tagLine: string;
  tier: string | null;
  rank: string | null;
  mainRole: string | null;
  subRole: string | null;
  championPreferences?: ChampionPreference[];
}

interface Participant {
  id: string;
  userId: string;
  username: string;
  avatar?: string | null;
  isHost: boolean;
  isReady: boolean;
  isCaptain?: boolean;
  teamId?: string | null;
  role?: "PLAYER" | "SPECTATOR";
  riotAccount?: RiotAccount | null;
  /**
   * 배그 대표 계정 (배그 방에서만 온다). 편성 점수가 없으면 자동 밸런스가
   * 참가자 평균으로 계산하므로 nexusScore 로 그 여부를 가린다.
   */
  pubgAccount?: {
    playerName: string;
    nexusTier?: string | null;
    nexusScore?: number | null;
  } | null;
  /** 자동 밸런스가 배정한 라인 (편성 후에만 존재) */
  assignedRole?: string | null;
  /** 라인별 밸런스 점수 — 편성 확인 화면과 참가자 카드에서 쓴다 */
  balanceScores?: Record<string, number> | null;
  balanceScore?: number | null;
  balanceScoreRole?: string | null;
  // Discord 음성채널 참가 여부 (Lobby 채널 기준)
  // undefined = 방에 Discord 채널이 없음 (검증 불필요)
  inVoice?: boolean;
}

export interface Room {
  id: string;
  name: string;
  /** 자동 밸런스를 다시 돌린 횟수 (참가자 전원에게 노출) */
  autoBalanceRerollCount?: number;
  /** 남은 되감기 단계 수 */
  undoDepth?: number;
  hostId: string;
  maxParticipants: number;
  isPrivate: boolean;
  status:
    | "WAITING"
    | "IN_PROGRESS"
    | "COMPLETED"
    | "DRAFT"
    | "DRAFT_COMPLETED"
    | "TEAM_SELECTION"
    | "ROLE_SELECTION";
  teamMode: "AUCTION" | "SNAKE_DRAFT" | "AUTO_BALANCE" | "MANUAL_TEAM";
  participants: Participant[];
  teams?: { id: string; name: string; color?: string | null }[];
  // Extended settings
  allowSpectators?: boolean;
  /** 대기실에서 방장이 나가면 방을 해산한다 */
  closeOnHostLeave?: boolean;
  /** 스트리머 모드 — 경기 승패를 방장만 입력한다 */
  streamerMode?: boolean;
  startingPoints?: number;
  minBidIncrement?: number;
  bidTimeLimit?: number;
  pickTimeLimit?: number;
  captainSelection?: "RANDOM" | "TIER" | "MANUAL" | "VOLUNTEER";
  bracketFormat?: string;
  // 다전제 프리셋 (@nexus/types의 SeriesPreset 키)
  seriesPreset?: string | null;
  killMatchDurationMinutes?: number;
  /** 킬내기 팀 인원(2·3·4). 없으면 4인 스쿼드. */
  pubgSquadSize?: number | null;
  /** 킬내기 목표 점수. null 이면 시간제. */
  killMatchTargetScore?: number | null;
  battleRoyaleRounds?: number;
  /** 방이 속한 게임. 로비 링크·팀 인원·표시 항목이 여기서 갈린다. */
  gameTitle?: "LOL" | "PUBG";
  /** 방 Discord 대기실 음성 채널 링크. 채널이 아직 없으면 null */
  discordLobbyUrl?: string | null;
  /** 배그 방에서만 채워진다 — 스팀(스배) / 카카오(카배) */
  pubgPlatform?: "STEAM" | "KAKAO" | null;
  /** 배그 방에서만 — 편성 뒤에 대진표로 갈지 스크림으로 갈지가 여기서 갈린다 */
  pubgGameMode?: "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH" | null;
}

interface ChatMessage {
  id: string;
  userId: string;
  username: string;
  message: string;
  createdAt: string;
  avatar?: string;
}

export interface RoomSettingsDto {
  name?: string;
  password?: string | null;
  maxParticipants?: number;
  teamMode?: "AUCTION" | "SNAKE_DRAFT" | "AUTO_BALANCE" | "MANUAL_TEAM";
  allowSpectators?: boolean;
  closeOnHostLeave?: boolean;
  streamerMode?: boolean;
  // Auction settings
  startingPoints?: number;
  minBidIncrement?: number;
  bidTimeLimit?: number;
  // Snake draft settings
  pickTimeLimit?: number;
  captainSelection?: "RANDOM" | "TIER" | "MANUAL" | "VOLUNTEER";
  // Bracket format
  bracketFormat?: string;
  // 다전제 프리셋
  seriesPreset?: string;
  killMatchDurationMinutes?: number;
  /** 킬내기 팀 인원(2·3·4). 없으면 4인 스쿼드. */
  pubgSquadSize?: number | null;
  /** 킬내기 목표 점수. null 이면 시간제. */
  killMatchTargetScore?: number | null;
  battleRoyaleRounds?: number;
}

// 게임 시작 실패 시 서버에서 내려오는 에러 응답 타입
/**
 * 방장이 시작하려는데 내가 막고 있을 때 서버가 보내는 확인 모달 내용
 * (api room-nudge.service RoomStartAlertPayload). 확인을 눌러야 사라진다.
 */
export interface RoomStartAlert {
  roomId: string;
  roomName: string;
  hostName: string;
  lobbyPath: string;
  voiceUrl: string | null;
  items: ("READY" | "VOICE")[];
}

export interface StartGameError {
  message: string;
  // 음성채널 미참가 유저 목록 (Discord 채널 있는 방에서만 존재)
  missingVoiceUsers?: string[];
  /**
   * 시작 조건 미충족 사유(서버 start-blocked.ts). 있으면 "오류"가 아니라
   * 로비에서 풀어야 하는 조건이다 — 화면은 토스트 대신 시작 조건 모달을 띄운다.
   */
  reason?: "READY" | "ROSTER" | "TEAMS" | "VOICE";
  /** 막고 있는 사람 이름 */
  missingUsers?: string[];
}

interface LobbyStoreState {
  socket: Socket | null;
  room: Room | null;
  isConnected: boolean;
  error: string | null;
  gameStarting: boolean;
  messages: ChatMessage[];

  connect: (roomId: string, password?: string) => void;
  disconnect: (options?: { skipLeave?: boolean }) => void;
  /**
   * 게임 단계(대진표·경매 등)로 넘어간 뒤 로비 소켓을 잠시 두었다가 끊는다.
   * 그 사이 같은 방 로비로 돌아와 다시 연결하면(내전 종료 등) 예약을 취소한다 —
   * 안 그러면 예약된 끊기가 새로 연 로비 연결까지 끊어 「로비에 연결하는 중」에 멈췄다.
   */
  scheduleHandoffCleanup: (delayMs: number) => void;
  setReady: (isReady?: boolean, onError?: (msg: string) => void) => void;
  startGame: (onError?: (err: StartGameError) => void) => void;
  /** 받은 시작 확인 모달. 사이트 공통 화면(RoomStartAlertModal)이 띄운다. */
  startAlert: RoomStartAlert | null;
  dismissStartAlert: () => void;
  sendMessage: (content: string) => void;
  updateRoomSettings: (
    roomId: string,
    settings: RoomSettingsDto,
  ) => Promise<void>;
  kickParticipant: (roomId: string, participantId: string) => Promise<void>;
  toggleSpectator: (onError?: (msg: string) => void) => void;
  /** targetUserId: 방장이 다른 참가자를 옮길 때 그 참가자의 userId */
  selectTeam: (
    teamId: string | null,
    onError?: (msg: string) => void,
    onSuccess?: () => void,
    targetUserId?: string,
  ) => void;
  /** 방장이 참가자를 다른 팀으로 옮긴 마지막 기록. 옮겨진 본인의 로비 화면이 읽고 비운다. */
  hostMoveNotice: { userId: string; teamId: string | null; at: number } | null;
  clearHostMoveNotice: () => void;
  /**
   * 로비 소켓으로 이벤트를 보내고 서버 응답(ACK)을 기다린다.
   * 자동 밸런스 편성(주사위·되감기·자리 교체·확정)이 쓴다.
   */
  emitWithAck: (
    event: string,
    payload: Record<string, unknown>,
  ) => Promise<{ success: boolean; error?: string }>;
}

/** 단계 이동 뒤 로비 소켓 정리 예약(scheduleHandoffCleanup) — 하나만 둔다 */
let handoffCleanupTimer: ReturnType<typeof setTimeout> | null = null;
const cancelHandoffCleanup = () => {
  if (!handoffCleanupTimer) return;
  clearTimeout(handoffCleanupTimer);
  handoffCleanupTimer = null;
};

/** 서버가 응답하지 않을 때 버튼이 영영 멈추지 않도록 끊는 시간 */
const ACK_TIMEOUT_MS = 10_000;

export const useLobbyStore = create<LobbyStoreState>((set, get) => ({
  startAlert: null,
  dismissStartAlert: () => set({ startAlert: null }),
  socket: null,
  room: null,
  isConnected: false,
  error: null,
  gameStarting: false,
  messages: [],

  connect: (roomId, password?) => {
    // 로비로 돌아와 다시 연결한다 — 앞서 예약한 정리가 이 연결을 끊지 않게
    cancelHandoffCleanup();
    const existingSocket = get().socket;
    const existingRoomId = get().room?.id;
    // 같은 방의 reconnect 시도 중이거나 이미 연결된 경우 중복 연결 방지
    if (
      existingRoomId === roomId &&
      (existingSocket?.connected ||
        existingSocket?.active ||
        (existingSocket as any)?.__nexusPreparing)
    )
      return;
    // 다른 방으로 이동하면 이전 소켓만 정리한다. 참가 기록 전환은 새 방 입장을
    // 처리하는 서버 트랜잭션이 담당하므로, 여기서 먼저 leave를 보내지 않는다.
    if (existingSocket && existingRoomId && existingRoomId !== roomId) {
      existingSocket.removeAllListeners();
      existingSocket.disconnect();
      set({
        socket: null,
        room: null,
        messages: [],
        gameStarting: false,
        error: null,
        isConnected: false,
      });
    }
    if (existingSocket && !existingRoomId) {
      existingSocket.removeAllListeners();
      existingSocket.disconnect();
      set({ socket: null, isConnected: false });
    }
    // Clean up stale disconnected socket
    if (existingSocket && existingRoomId === roomId) {
      existingSocket.removeAllListeners();
      existingSocket.disconnect();
      set({ socket: null });
    }

    const socket = createAuthenticatedSocket("/room", "Lobby Room");

    socket.on("connect", () => {
      set({ isConnected: true, error: null });
      socket.emit("join-room", { roomId, password }, (response: any) => {
        if (response.success) {
          set({ room: response.room, error: null, isConnected: true });
        } else {
          // reconnect 실패 시 명확하게 에러 상태로 전환
          // (방이 삭제되었거나, 이미 시작되었거나, 비밀번호 오류 등)
          set({
            room: null,
            error: response.error || "Failed to join room.",
            isConnected: false,
          });
        }
      });
    });

    socket.on("disconnect", () => {
      // room 데이터는 유지 — 재연결 시 connect 핸들러에서 자동 rejoin
      set({ isConnected: false });
    });

    socket.on("connect_error", (err) => {
      set({ error: err.message, isConnected: false });
    });

    socket.on("room-updated", (updatedRoom: Room) => {
      set((state) => ({
        room: updatedRoom,
        gameStarting:
          updatedRoom.teamMode === "AUTO_BALANCE" &&
          updatedRoom.status !== "IN_PROGRESS"
            ? false
            : state.gameStarting,
      }));
    });

    // 방장이 나가 방이 해산됐다. 방은 DB 에서 이미 지워졌으므로 재입장(rejoin)하지
    // 않게 소켓을 끊는다. 로비 화면은 이 에러 코드를 보고 토스트를 띄우고 목록으로 보낸다.
    socket.on("room-disbanded", () => {
      get().disconnect({ skipLeave: true });
      set({ error: `ROOM_DISBANDED::${ROOM_DISBANDED_MESSAGE}` });
    });

    socket.on("participant-kicked", (data: { participantId: string }) => {
      const currentRoom = get().room;
      if (currentRoom) {
        set({
          room: {
            ...currentRoom,
            participants: currentRoom.participants.filter(
              (p) => p.id !== data.participantId,
            ),
          },
        });
      }
    });

    // Listen for user join/leave events to update participant list
    socket.on(
      "user-joined",
      (data: {
        userId: string;
        username: string;
        isReady?: boolean;
        participant?: Participant;
      }) => {
        const currentRoom = get().room;
        if (
          currentRoom &&
          !currentRoom.participants.some((p) => p.userId === data.userId)
        ) {
          const participant = data.participant ?? {
            id: data.userId,
            userId: data.userId,
            username: data.username,
            isHost: false,
            isReady: data.isReady ?? false,
          };
          set({
            room: {
              ...currentRoom,
              participants: [...currentRoom.participants, participant],
            },
          });
        }
      },
    );

    socket.on("user-left", (data: { userId: string }) => {
      const currentRoom = get().room;
      if (currentRoom) {
        set({
          room: {
            ...currentRoom,
            participants: currentRoom.participants.filter(
              (p) => p.userId !== data.userId,
            ),
          },
        });
      }
    });

    socket.on(
      "ready-status-changed",
      (data: { userId: string; isReady: boolean }) => {
        const currentRoom = get().room;
        if (currentRoom) {
          const updatedParticipants = currentRoom.participants.map((p) =>
            p.userId === data.userId ? { ...p, isReady: data.isReady } : p,
          );
          set({ room: { ...currentRoom, participants: updatedParticipants } });
        }
      },
    );

    // 방장이 시작하려는데 내가 막고 있다(준비 안 함·대기실 없음).
    // 이 소켓은 로비를 직접 나갈 때만 끊겨서, 다른 페이지에 있어도 받는다.
    socket.on("room-start-alert", (alert: RoomStartAlert) => {
      set({ startAlert: alert });
    });

    socket.on("all-ready", () => {
      // 모든 플레이어 준비 완료 이벤트 수신
    });

    socket.on("game-starting", (data: { roomId: string; teamMode: string }) => {
      set({ gameStarting: true });
    });

    // Discord 음성채널 상태 변경 수신
    // 서버에서 discordUserId → nexusUserId 변환 후 브로드캐스트
    // 관전자 ↔ 플레이어 역할 전환 수신
    socket.on(
      "participant-role-changed",
      (data: { userId: string; newRole: "PLAYER" | "SPECTATOR" }) => {
        const currentRoom = get().room;
        if (currentRoom) {
          const updatedParticipants = currentRoom.participants.map((p) =>
            p.userId === data.userId
              ? { ...p, role: data.newRole, isReady: false }
              : p,
          );
          set({ room: { ...currentRoom, participants: updatedParticipants } });
        }
      },
    );

    socket.on(
      "participant-team-changed",
      (data: {
        userId: string;
        teamId: string | null;
        movedBy?: string;
      }) => {
        const currentRoom = get().room;
        if (currentRoom) {
          const updatedParticipants = currentRoom.participants.map((p) =>
            p.userId === data.userId
              ? { ...p, teamId: data.teamId, isReady: false }
              : p,
          );
          set({ room: { ...currentRoom, participants: updatedParticipants } });
        }
        // 방장이 누군가를 옮겼다 — 옮겨진 본인 화면이 읽어 안내를 띄운다(준비가 풀리므로)
        if (data.movedBy) {
          set({
            hostMoveNotice: {
              userId: data.userId,
              teamId: data.teamId,
              at: Date.now(),
            },
          });
        }
      },
    );

    socket.on(
      "voice-status-changed",
      (data: { userId: string; inVoice: boolean }) => {
        const currentRoom = get().room;
        if (currentRoom) {
          const updatedParticipants = currentRoom.participants.map((p) =>
            p.userId === data.userId ? { ...p, inVoice: data.inVoice } : p,
          );
          set({ room: { ...currentRoom, participants: updatedParticipants } });
        }
      },
    );

    socket.on("room-left", () => {
      socket.removeAllListeners();
      socket.disconnect();
      set({
        socket: null,
        room: null,
        messages: [],
        error: "로비에서 나갔습니다.",
        isConnected: false,
      });
    });

    socket.on("new-message", (message: ChatMessage) => {
      set((state) => ({
        messages: [...state.messages, message],
      }));
    });

    set({ socket });
  },

  scheduleHandoffCleanup: (delayMs) => {
    cancelHandoffCleanup();
    handoffCleanupTimer = setTimeout(() => {
      handoffCleanupTimer = null;
      get().disconnect({ skipLeave: true });
    }, delayMs);
  },

  disconnect: (options) => {
    cancelHandoffCleanup();
    const { socket, room } = get();
    if (socket) {
      // roomId를 먼저 캡처 (room이 null이 되기 전에)
      const roomId = room?.id;

      // Emit leave-room for explicit exits. Active games preserve the DB participant slot,
      // but still need immediate host transfer/socket cleanup instead of waiting for grace timeout.
      if (roomId && !options?.skipLeave) {
        socket.emit("leave-room", { roomId });
      }
      socket.removeAllListeners();
      socket.disconnect();
      set({
        socket: null,
        messages: [],
        room: null,
        gameStarting: false,
        error: null,
        isConnected: false,
      });
    }
  },

  setReady: (_isReady?: boolean, onError?: (msg: string) => void) => {
    const { socket, room } = get();
    if (socket && room) {
      socket.emit("toggle-ready", { roomId: room.id }, (response: any) => {
        if (response && !response.success && onError) {
          onError(response.error || "레디 상태 변경에 실패했습니다.");
        }
      });
    }
  },

  startGame: (onError?: (err: StartGameError) => void) => {
    const { socket, room } = get();
    if (socket && room) {
      socket.emit("start-game", { roomId: room.id }, (response: any) => {
        if (response && !response.success && onError) {
          onError({
            message: response.error || "게임 시작에 실패했습니다.",
            missingVoiceUsers: response.missingVoiceUsers,
            reason: response.reason,
            missingUsers: response.missingUsers,
          });
        }
      });
    }
  },

  sendMessage: (content: string) => {
    const { socket, room } = get();
    if (socket && room) {
      socket.emit("send-message", { roomId: room.id, content });
    }
  },

  updateRoomSettings: async (roomId: string, settings: RoomSettingsDto) => {
    try {
      const updatedRoom = await roomApi.update(roomId, settings);
      set({ room: updatedRoom });
    } catch (error) {
      console.error("Failed to update room settings", error);
      throw error; // Re-throw to be caught in the component
    }
  },

  kickParticipant: async (roomId: string, participantId: string) => {
    try {
      await roomApi.kick(roomId, participantId);
      // State will be updated by 'participant-kicked' websocket event
    } catch (error) {
      console.error("Failed to kick participant", error);
      throw error;
    }
  },

  toggleSpectator: (onError?: (msg: string) => void) => {
    const { socket, room } = get();
    if (socket && room) {
      socket.emit("toggle-spectator", { roomId: room.id }, (response: any) => {
        if (response && response.error && onError) {
          onError(response.error);
        }
      });
    }
  },

  hostMoveNotice: null,
  clearHostMoveNotice: () => set({ hostMoveNotice: null }),

  selectTeam: (teamId, onError, onSuccess, targetUserId) => {
    const { socket, room } = get();
    if (socket && room) {
      socket.emit(
        "select-team",
        targetUserId
          ? { roomId: room.id, teamId, userId: targetUserId }
          : { roomId: room.id, teamId },
        (response: any) => {
          if (response && response.error && onError) {
            onError(response.error);
          } else if (response?.success) {
            onSuccess?.();
          }
        },
      );
    }
  },

  emitWithAck: (event, payload) =>
    new Promise((resolve) => {
      // 로비는 이 스토어가 만든 소켓으로만 접속한다.
      // (socket-client 의 전역 roomSocket 은 로비에서 비어 있다 — 그걸 쓰면 항상 "연결 안 됨")
      const { socket } = get();
      if (!socket?.connected) {
        resolve({ success: false, error: "서버에 연결되어 있지 않습니다." });
        return;
      }
      socket
        .timeout(ACK_TIMEOUT_MS)
        .emit(event, payload, (err: Error | null, response: any) => {
          if (err) {
            resolve({
              success: false,
              error: "서버 응답이 없습니다. 잠시 후 다시 시도해 주세요.",
            });
            return;
          }
          resolve(response ?? { success: false });
        });
    }),
}));
