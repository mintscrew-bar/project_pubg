import { create } from "zustand";
import { snakeDraftApi, roomApi } from "@/lib/api-client";
import {
  connectSnakeDraftSocket,
  disconnectSnakeDraftSocket,
  snakeDraftSocketHelpers,
} from "@/lib/socket-client";
import { useLobbyStore } from "@/stores/lobby-store";
import type { LadderDraw } from "@nexus/types";
import type { CaptainSelectionPhaseView } from "@/components/domain/CaptainSelectionPanel";

interface Player {
  id: string;
  username: string;
  tier: string;
  rank?: string;
  mmr?: number;
  position: string;
}

interface Team {
  id: string;
  name: string;
  captainId: string;
  color?: string | null;
  members: Player[];
}

interface DraftState {
  roomId: string;
  teams: Team[];
  availablePlayers: Player[];
  pickOrder: string[];
  /**
   * 픽 순서 추첨 사다리.
   *
   * 서버가 만들어 모두에게 같은 사다리를 보낸다. 화면에서 다시 뽑으면
   * 사람마다 다른 결과를 보게 된다.
   */
  ladder?: LadderDraw;
  currentPickIndex: number;
  currentTeamId: string | null;
  timerEnd: number;
  status: "WAITING" | "IN_PROGRESS" | "COMPLETED";
  /** 티어 드래프트에서만 온다 — 묶음별 선수 id */
  tierGroups?: string[][];
}

interface SnakeDraftStoreState {
  draftState: DraftState | null;
  /**
   * 팀장 선정 단계(방장 직접 지명 · 자원 모집).
   * 픽이 열리기 전에만 있고, 드래프트가 시작되면 비운다.
   */
  captainSelectionPhase: CaptainSelectionPhaseView | null;
  isConnected: boolean;
  isLoading: boolean;
  error: string | null;
  /** 선정 단계 요청 실패 문구 — 잠깐 띄웠다가 지운다 */
  captainError: string | null;
  sessionAbortedAt: number | null;
  sessionAbortMessage: string | null;

  // REST API methods
  startDraft: (
    roomId: string,
    captainSelection: "RANDOM" | "TIER",
  ) => Promise<void>;
  makePick: (roomId: string, playerId: string) => Promise<void>;
  getDraftState: (roomId: string) => Promise<void>;

  // 팀장 선정 단계
  volunteerAsCaptain: (roomId: string) => Promise<void>;
  finalizeVolunteers: (
    roomId: string,
    selectedUserIds?: string[],
  ) => Promise<void>;
  selectManualCaptains: (roomId: string, userIds: string[]) => Promise<void>;

  // WebSocket methods
  connectToDraft: (roomId: string) => Promise<void>;
  disconnectFromDraft: () => void;
  clearSessionAbort: () => void;
}

/** 선정 단계 요청이 실패하면 잠깐 오류를 띄운다 (화면을 오류 화면으로 바꾸지는 않는다) */
const reportCaptainError = (
  set: (partial: Partial<SnakeDraftStoreState>) => void,
  get: () => SnakeDraftStoreState,
  response: any,
) => {
  if (!response?.error) return;
  const msg = String(response.error);
  set({ captainError: msg });
  setTimeout(() => {
    if (get().captainError === msg) set({ captainError: null });
  }, 3000);
};

export const useSnakeDraftStore = create<SnakeDraftStoreState>((set, get) => ({
  draftState: null,
  captainSelectionPhase: null,
  captainError: null,

  volunteerAsCaptain: async (roomId) => {
    reportCaptainError(
      set,
      get,
      await snakeDraftSocketHelpers.captainAction("volunteer-captain", {
        roomId,
      }),
    );
  },

  finalizeVolunteers: async (roomId, selectedUserIds) => {
    reportCaptainError(
      set,
      get,
      await snakeDraftSocketHelpers.captainAction("finalize-volunteers", {
        roomId,
        selectedUserIds,
      }),
    );
  },

  selectManualCaptains: async (roomId, userIds) => {
    reportCaptainError(
      set,
      get,
      await snakeDraftSocketHelpers.captainAction("select-manual-captains", {
        roomId,
        userIds,
      }),
    );
  },
  isConnected: false,
  isLoading: false,
  error: null,
  sessionAbortedAt: null,
  sessionAbortMessage: null,

  startDraft: async (roomId: string, captainSelection: "RANDOM" | "TIER") => {
    set({ isLoading: true, error: null });
    try {
      await snakeDraftApi.startDraft(roomId, captainSelection);
      set({ isLoading: false });
    } catch (err: any) {
      set({
        error:
          err.response?.data?.message ||
          err.message ||
          "Failed to start draft.",
        isLoading: false,
      });
    }
  },

  makePick: async (roomId: string, playerId: string) => {
    set({ isLoading: true, error: null });
    try {
      const response = await snakeDraftSocketHelpers.makePick(roomId, playerId);
      if (response?.error) {
        const msg =
          response.error === "pick_timeout"
            ? "픽 요청 시간이 초과되었습니다."
            : response.error;
        set({ error: msg, isLoading: false });
        setTimeout(() => {
          if (get().error === msg) set({ error: null });
        }, 3000);
        return;
      }
      set({ isLoading: false });
    } catch (err: any) {
      set({
        error: err.message || "Failed to make pick.",
        isLoading: false,
      });
    }
  },

  getDraftState: async (roomId: string) => {
    set({ isLoading: true, error: null });
    try {
      // 응답은 `{ state }` 로 감싸져 온다. 여기만 래퍼를 안 벗겨서
      // `draftState.teams` 가 undefined 였다 — 같은 API 를 쓰는 다른 두
      // 호출부(폴백)는 `.state` 로 풀고 있었다.
      const response = await snakeDraftApi.getDraftState(roomId);
      set({ draftState: response?.state ?? null, isLoading: false });
    } catch (err: any) {
      set({
        error:
          err.response?.data?.message ||
          err.message ||
          "Failed to get draft state.",
        isLoading: false,
      });
    }
  },

  connectToDraft: async (roomId: string) => {
    const socket = connectSnakeDraftSocket();
    // Clear existing listeners (game events + raw socket events) to prevent duplication
    snakeDraftSocketHelpers.offAllListeners();
    socket?.off("connect");
    socket?.off("disconnect");
    set({
      isLoading: true,
      error: null,
      sessionAbortedAt: null,
      sessionAbortMessage: null,
    });

    let isRefetchingDraftState = false;
    const refetchDraftState = async () => {
      if (isRefetchingDraftState) return;
      isRefetchingDraftState = true;
      try {
        const fallback = await snakeDraftApi.getDraftState(roomId);
        if (fallback?.state) {
          set({ draftState: fallback.state, error: null });
        }
      } catch (err: any) {
        set({
          error:
            err.response?.data?.message ||
            err.message ||
            "Failed to sync draft state.",
        });
      } finally {
        isRefetchingDraftState = false;
      }
    };

    snakeDraftSocketHelpers.onDraftStarted((data: DraftState) => {
      // 팀장이 확정돼 픽이 열렸다 — 선정 단계는 끝났다
      set({ draftState: data, captainSelectionPhase: null });
    });

    snakeDraftSocketHelpers.onCaptainSelectionPhase(
      (data: CaptainSelectionPhaseView) => {
        set({ captainSelectionPhase: data });
      },
    );

    snakeDraftSocketHelpers.onVolunteerListUpdated(
      (data: { volunteers: string[] }) => {
        set((state) => ({
          captainSelectionPhase: state.captainSelectionPhase
            ? { ...state.captainSelectionPhase, volunteers: data.volunteers }
            : null,
        }));
      },
    );

    snakeDraftSocketHelpers.onPickMade(
      (data: {
        teamId: string;
        player: Player;
        nextTeamId: string;
        timerEnd: number;
      }) => {
        set((state) => {
          if (!state.draftState) {
            void refetchDraftState();
            return state;
          }

          const targetTeam = state.draftState.teams.find(
            (team) => team.id === data.teamId,
          );
          if (!targetTeam || !data.player?.id) {
            void refetchDraftState();
            return state;
          }

          const updatedTeams = state.draftState.teams.map((team) =>
            team.id === data.teamId
              ? { ...team, members: [...team.members, data.player] }
              : team,
          );

          const updatedPlayers = state.draftState.availablePlayers.filter(
            (p) => p.id !== data.player.id,
          );

          return {
            draftState: {
              ...state.draftState,
              teams: updatedTeams,
              availablePlayers: updatedPlayers,
              currentTeamId: data.nextTeamId,
              currentPickIndex: state.draftState.currentPickIndex + 1,
              timerEnd: data.timerEnd,
            },
          };
        });
      },
    );

    snakeDraftSocketHelpers.onDraftComplete((data?: { teams: Team[] }) => {
      set((state) => ({
        draftState: state.draftState
          ? {
              ...state.draftState,
              ...(data?.teams ? { teams: data.teams } : {}),
              status: "COMPLETED" as const,
            }
          : null,
      }));
    });

    // timer-update는 무시 — timerEnd는 next-pick/initial state에서 절대값으로 설정됨.
    // 정수 timeLeft 재계산 시 최대 1초 drift로 표시가 오락가락하는 문제 있음.
    snakeDraftSocketHelpers.onTimerUpdate((_data: { timeLeft: number }) => {
      /* no-op */
    });

    snakeDraftSocketHelpers.onDraftState((data: DraftState) => {
      set({ draftState: data });
    });

    snakeDraftSocketHelpers.onNextPick(
      (data: {
        currentTeamId: string;
        currentPickIndex?: number;
        timerEnd: number;
      }) => {
        set((state) => {
          if (!state.draftState) return state;
          return {
            draftState: {
              ...state.draftState,
              currentTeamId: data.currentTeamId,
              currentPickIndex:
                data.currentPickIndex ?? state.draftState.currentPickIndex,
              timerEnd: data.timerEnd,
            },
          };
        });
      },
    );

    snakeDraftSocketHelpers.onAutoPickMade(() => {
      // Auto-pick notification — state already updated via pick-made event
    });

    snakeDraftSocketHelpers.onTimerExpired(() => {
      // Timer expired — auto-pick will follow via pick-made event
    });

    snakeDraftSocketHelpers.onSessionAborted((data: { message?: string }) => {
      set({
        sessionAbortedAt: Date.now(),
        sessionAbortMessage:
          data?.message ?? "Session aborted. Returning to lobby.",
      });
    });

    // 재연결 핸들러를 초기 join 전에 등록 (join 성공/실패 모두에서 reconnect 가능)
    socket?.on("connect", async () => {
      set({ isConnected: true });
      const response = await snakeDraftSocketHelpers.joinDraft(roomId);
      if (response?.success && response.state) {
        useLobbyStore.getState().disconnect({ skipLeave: true });
        set({
          draftState: response.state,
          captainSelectionPhase: null,
          isLoading: false,
          error: null,
        });
      } else if (response?.success) {
        useLobbyStore.getState().disconnect({ skipLeave: true });
        set({
          isConnected: true,
          isLoading: false,
          error: null,
          // 픽이 아직 안 열렸으면 선정 단계일 수 있다
          captainSelectionPhase: response.captainSelectionPhase ?? null,
        });
      } else {
        set({
          draftState: null,
          isConnected: false,
          error: response?.error || "Failed to rejoin draft after reconnect.",
        });
      }
    });
    socket?.on("disconnect", () => set({ isConnected: false }));

    let joinResponse = await snakeDraftSocketHelpers.joinDraft(roomId);

    // On timeout, retry once if we have no existing state
    if (
      !joinResponse?.success &&
      (joinResponse?.error === "join_timeout" ||
        joinResponse?.error === "connect_timeout")
    ) {
      if (get().draftState && socket?.connected) {
        set({ isConnected: true, isLoading: false, error: null });
        return;
      }
      joinResponse = await snakeDraftSocketHelpers.joinDraft(roomId);
    }

    if (joinResponse?.state) {
      set({ draftState: joinResponse.state, captainSelectionPhase: null });
    } else if (joinResponse?.success && joinResponse?.captainSelectionPhase) {
      // 팀장 선정 단계 — 픽 상태는 아직 없다
      set({ captainSelectionPhase: joinResponse.captainSelectionPhase });
    } else if (joinResponse?.success && !joinResponse?.state) {
      try {
        const fallback = await snakeDraftApi.getDraftState(roomId);
        if (fallback?.state) {
          set({ draftState: fallback.state });
        }
      } catch {
        // 폴백 실패는 무시
      }
    }

    if (!joinResponse?.success && joinResponse?.error) {
      set({
        isConnected: false,
        isLoading: false,
        error:
          joinResponse.error === "join_timeout" ||
          joinResponse.error === "connect_timeout"
            ? "서버 연결에 실패했습니다. 새로고침 해주세요."
            : joinResponse.error,
      });
      return;
    }

    set({ isConnected: true, isLoading: false });
    useLobbyStore.getState().disconnect({ skipLeave: true });
  },

  disconnectFromDraft: () => {
    snakeDraftSocketHelpers.offAllListeners();
    disconnectSnakeDraftSocket();
    set({
      isConnected: false,
      isLoading: false,
      draftState: null,
      captainSelectionPhase: null,
      captainError: null,
      error: null,
      sessionAbortedAt: null,
      sessionAbortMessage: null,
    });
  },

  clearSessionAbort: () => {
    set({ sessionAbortedAt: null, sessionAbortMessage: null });
  },
}));
