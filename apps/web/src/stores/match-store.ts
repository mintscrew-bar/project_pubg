import { create } from 'zustand';
import { matchApi } from '@/lib/api-client';
import {
  connectMatchSocket,
  disconnectMatchSocket,
  matchSocketHelpers,
} from '@/lib/socket-client';

interface Team {
  id: string;
  name: string;
  score?: number;
  captain?: { id: string; username: string };
  members?: Array<{
    id: string;
    assignedRole?: string | null;
    user: {
      id: string;
      username: string;
      riotAccounts?: Array<{
        championPreferences?: Array<{
          role: string;
          championId: string;
          order: number;
        }>;
      }>;
    };
  }>;
}

export interface Match {
  id: string;
  roomId: string;
  round: number;
  matchNumber: number;
  bracketRound?: string;
  teamA?: Team;
  teamB?: Team;
  teamAId?: string;
  teamBId?: string;
  winnerId?: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  tournamentCode?: string;
  scheduledTime?: string;
  /** 가위바위보로 정한 블루 진영 팀. 아직 안 정했으면 null */
  blueSideTeamId?: string | null;
  /**
   * 기록(Riot·방장 앱 결과창)의 승리 팀을 입력된 승패와 대조한 결과 — 달랐던 판에만 있다.
   * corrected: 기록에 맞춰 자동으로 고쳤다 · conflict: 대진이 이미 넘어가 못 고쳤다
   */
  resultCheck?: {
    state: 'corrected' | 'conflict';
    source: 'riot' | 'client';
    from: string | null;
    to: string | null;
  } | null;
  // 다전제: 이 매치가 속한 시리즈(대진 슬롯)와 세트 번호.
  // 시리즈 도입 이전 방과 외부 매치는 없다.
  seriesId?: string | null;
  gameNumber?: number;
  series?: {
    id: string;
    bestOf: number;
    status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
    winnerId?: string | null;
    teamAId?: string | null;
    teamBId?: string | null;
  } | null;
}

interface TeamStanding {
  teamId: string;
  teamName: string;
  wins: number;
  losses: number;
}

interface MatchStoreState {
  // State
  isConnected: boolean;
  isLoading: boolean;
  error: string | null;
  sessionAbortedAt: number | null;
  sessionAbortMessage: string | null;

  // Match data
  currentMatch: Match | null;
  roomMatches: Match[];
  /** 방장 앱 결과창으로 방금 자동 기록된 경기 — 대진 화면이 한 번 알리고 지운다 */
  autoResult: { matchId: string; winnerId: string } | null;
  clearAutoResult: () => void;
  roomId: string | null;
  totalRounds: number;

  // Tournament completion
  tournamentCompleted: boolean;
  finalStandings: TeamStanding[];

  // REST API methods
  fetchMatch: (matchId: string) => Promise<void>;
  fetchRoomMatches: (roomId: string) => Promise<void>;
  generateBracket: (roomId: string) => Promise<void>;
  startMatch: (matchId: string) => Promise<void>;
  reportResult: (matchId: string, winnerId: string) => Promise<void>;
  generateTournamentCode: (matchId: string) => Promise<void>;

  // WebSocket methods
  connectToBracket: (roomId: string) => void;
  connectToMatch: (matchId: string) => void;
  disconnect: () => void;

  // Internal methods
  reset: () => void;
  clearSessionAbort: () => void;
}

export const useMatchStore = create<MatchStoreState>((set, get) => ({
  // Initial state
  isConnected: false,
  isLoading: false,
  error: null,
  sessionAbortedAt: null,
  sessionAbortMessage: null,
  currentMatch: null,
  roomMatches: [],
  autoResult: null,
  clearAutoResult: () => set({ autoResult: null }),
  roomId: null,
  totalRounds: 0,
  tournamentCompleted: false,
  finalStandings: [],

  // ========================================
  // REST API Methods
  // ========================================

  fetchMatch: async (matchId: string) => {
    set({ isLoading: true, error: null });
    try {
      const match = await matchApi.getMatch(matchId);
      set({ currentMatch: match, isLoading: false });
    } catch (error: any) {
      set({
        error: error.response?.data?.message || '매치 정보를 불러올 수 없습니다',
        isLoading: false
      });
    }
  },

  fetchRoomMatches: async (roomId: string) => {
    set({ isLoading: true, error: null, roomId });
    try {
      const matches = await matchApi.getBracket(roomId);
      const totalRounds = Math.max(...matches.map((m: Match) => m.round), 0);
      set({
        roomMatches: matches,
        totalRounds,
        isLoading: false
      });
    } catch (error: any) {
      set({
        error: error.response?.data?.message || '대진표를 불러올 수 없습니다',
        isLoading: false
      });
    }
  },

  generateBracket: async (roomId: string) => {
    set({ isLoading: true, error: null });
    try {
      const bracket = await matchApi.generateBracket(roomId);
      const totalRounds = Math.max(...bracket.map((m: Match) => m.round), 0);
      set({
        roomMatches: bracket,
        roomId,
        totalRounds,
        isLoading: false
      });
    } catch (error: any) {
      set({
        error: error.response?.data?.message || '대진표 생성에 실패했습니다',
        isLoading: false
      });
    }
  },

  startMatch: async (matchId: string) => {
    set({ isLoading: true, error: null });
    try {
      const result = await matchApi.startMatch(matchId);
      set({ currentMatch: result, isLoading: false });
    } catch (error: any) {
      set({
        error: error.response?.data?.message || '매치 시작에 실패했습니다',
        isLoading: false,
      });
      throw error; // bracket 페이지의 catch 블록이 toast를 표시할 수 있도록 재전파
    }
  },

  reportResult: async (matchId: string, winnerId: string) => {
    try {
      await matchApi.reportResult(matchId, { winnerId });
      const roomId = get().roomId;
      if (roomId) {
        const matches = await matchApi.getBracket(roomId);
        const totalRounds = Math.max(...matches.map((m: Match) => m.round), 0);
        set({ roomMatches: matches, totalRounds });
        return;
      }

      set(state => ({
        roomMatches: state.roomMatches.map(m =>
          m.id === matchId
            ? { ...m, status: 'COMPLETED' as const, winnerId }
            : m
        ),
      }));
    } catch (error: any) {
      console.error('Failed to report result:', error);
      throw error;
    }
  },

  generateTournamentCode: async (matchId: string) => {
    try {
      const result = await matchApi.generateTournamentCode?.(matchId);
      if (result) {
        set(state => ({
          roomMatches: state.roomMatches.map(m =>
            m.id === matchId ? { ...m, tournamentCode: result.tournamentCode } : m
          ),
        }));
      }
    } catch (error: any) {
      console.error('Failed to generate tournament code:', error);
      throw error;
    }
  },

  // ========================================
  // WebSocket Methods
  // ========================================

  connectToBracket: (roomId: string) => {
    // Clean up existing connection
    get().disconnect();

    const socket = connectMatchSocket();
    if (!socket) return;

    // Clear existing listeners to prevent duplication
    matchSocketHelpers.offAllListeners();
    socket.off('connect');
    socket.off('disconnect');
    socket.off('connect_error');
    // offAllListeners는 helper로 등록한 것만 정리하므로 직접 등록한 건 따로 뗀다.
    socket.off('series-updated');

    const joinBracket = () => {
      matchSocketHelpers.joinBracket(roomId).then((response: any) => {
        if (response?.success && response?.matches) {
          const totalRounds = Math.max(...response.matches.map((m: Match) => m.round), 0);
          set({ roomMatches: response.matches, totalRounds });
        } else if (response && !response.success) {
          set({ error: response.error || '대진표 참가에 실패했습니다' });
        }
      });
    };

    socket.on('connect', () => {
      set({ isConnected: true, error: null, roomId });
      joinBracket();
    });

    socket.on('connect_error', (error: any) => {
      console.error('Match socket connection error:', error);
      set({ isConnected: false, error: '대진표 서버에 연결할 수 없습니다' });
    });

    socket.on('disconnect', () => {
      set({ isConnected: false });
    });

    // Listen to bracket events
    matchSocketHelpers.onBracketGenerated((data: { bracket: Match[] }) => {
      const totalRounds = Math.max(...data.bracket.map(m => m.round), 0);
      set({ roomMatches: data.bracket, totalRounds });
    });

    matchSocketHelpers.onBracketUpdated((data: { matches: Match[] }) => {
      const totalRounds = Math.max(...data.matches.map((m: Match) => m.round), 0);
      set({ roomMatches: data.matches, totalRounds });
    });

    matchSocketHelpers.onTournamentCodeGenerated((data: { matchId: string; code: string }) => {
      set(state => ({
        roomMatches: state.roomMatches.map(m =>
          m.id === data.matchId ? { ...m, tournamentCode: data.code } : m
        ),
      }));
    });

    // 매치 시작 이벤트 — 서버가 bracket 룸에도 브로드캐스트하므로 여기서 수신 가능
    matchSocketHelpers.onMatchStarted((data: { matchId: string; tournamentCode?: string }) => {
      if (!data.matchId) return; // connectToMatch 쪽 payload는 matchId 없음
      set(state => {
        // 서버는 세트를 시작할 때 시리즈도 진행 중으로 올린다(markInProgress).
        // 시리즈 사본은 세트(Match)마다 따로 들고 있고 대진표는 1세트 쪽 사본을
        // 슬롯 상태로 읽으므로, 같은 시리즈에 속한 모든 세트의 사본을 함께 갱신해야
        // 2세트를 시작했을 때도 슬롯 배지가 "대기 중"에 머물지 않는다.
        const startedSeriesId = state.roomMatches.find(
          m => m.id === data.matchId
        )?.seriesId;

        return {
          roomMatches: state.roomMatches.map(m => {
            // 이미 끝난 시리즈는 되돌리지 않는다.
            const series =
              startedSeriesId &&
              m.seriesId === startedSeriesId &&
              m.series?.status === 'PENDING'
                ? { ...m.series, status: 'IN_PROGRESS' as const }
                : m.series;

            if (m.id !== data.matchId) return series === m.series ? m : { ...m, series };

            return {
              ...m,
              status: 'IN_PROGRESS' as const,
              tournamentCode: data.tournamentCode ?? m.tournamentCode,
              series,
            };
          }),
        };
      });
    });

    matchSocketHelpers.onMatchResult((data: { matchId: string; winnerId: string; auto?: 'client' }) => {
      set(state => ({
        roomMatches: state.roomMatches.map(m =>
          m.id === data.matchId ? { ...m, status: 'COMPLETED' as const, winnerId: data.winnerId } : m
        ),
        // 손으로 입력하지 않았는데 경기가 끝난다 — 왜 끝났는지 화면이 알려 주게 남긴다
        ...(data.auto ? { autoResult: { matchId: data.matchId, winnerId: data.winnerId } } : {}),
      }));
    });

    // 다전제 진행 알림 — 다음 세트가 생겼으면 bracket-updated가 뒤따르지만,
    // 스코어만 바뀐 경우(클린치)에는 이 이벤트로 대진표를 다시 읽는다.
    socket.on('series-updated', () => {
      void get().fetchRoomMatches(roomId);
    });

    matchSocketHelpers.onBracketComplete(() => {
      // 토너먼트 완료 이벤트 수신
    });

    matchSocketHelpers.onTournamentCompleted((data: { standings: TeamStanding[]; completedAt: string }) => {
      set({ tournamentCompleted: true, finalStandings: data.standings });
    });

    matchSocketHelpers.onSessionAborted((data: { message?: string }) => {
      set({
        sessionAbortedAt: Date.now(),
        sessionAbortMessage: data?.message ?? 'Session aborted. Returning to lobby.',
      });
    });

    // If already connected, join immediately
    if (socket.connected) {
      set({ isConnected: true, roomId });
      joinBracket();
    }

    set({ sessionAbortedAt: null, sessionAbortMessage: null });
  },

  connectToMatch: (matchId: string) => {
    // Clean up existing connection
    get().disconnect();

    const socket = connectMatchSocket();
    if (!socket) return;

    matchSocketHelpers.offAllListeners();
    socket.off('connect');
    socket.off('disconnect');
    socket.off('connect_error');

    const joinMatch = () => {
      const ackTimeout = setTimeout(() => {
        console.warn('[Match] join-match ACK timeout');
      }, 15000);

      socket.emit('join-match', { matchId }, (response: any) => {
        clearTimeout(ackTimeout);
        if (response?.success && response?.match) {
          set({ currentMatch: response.match });
        } else if (response && !response.success) {
          set({ error: response.error || '매치 참가에 실패했습니다' });
        }
      });
    };

    socket.on('connect', () => {
      set({ isConnected: true, error: null });
      joinMatch();
    });

    socket.on('connect_error', (error: any) => {
      console.error('Match socket connection error:', error);
      set({ isConnected: false, error: '매치 서버에 연결할 수 없습니다' });
    });

    socket.on('disconnect', () => {
      set({ isConnected: false });
    });

    matchSocketHelpers.onMatchStarted((data: { tournamentCode?: string }) => {
      const current = get().currentMatch;
      if (current) {
        set({
          currentMatch: { ...current, status: 'IN_PROGRESS', tournamentCode: data.tournamentCode }
        });
      }
    });

    matchSocketHelpers.onMatchResult((data: { winnerId: string }) => {
      const current = get().currentMatch;
      if (current) {
        set({
          currentMatch: { ...current, status: 'COMPLETED', winnerId: data.winnerId }
        });
      }
    });

    matchSocketHelpers.onTournamentCodeGenerated((data: { code: string }) => {
      const current = get().currentMatch;
      if (current) {
        set({
          currentMatch: { ...current, tournamentCode: data.code }
        });
      }
    });

    matchSocketHelpers.onSessionAborted((data: { message?: string }) => {
      set({
        sessionAbortedAt: Date.now(),
        sessionAbortMessage: data?.message ?? 'Session aborted. Returning to lobby.',
      });
    });

    // If already connected, join immediately
    if (socket.connected) {
      set({ isConnected: true });
      joinMatch();
    }

    set({ sessionAbortedAt: null, sessionAbortMessage: null });
  },

  disconnect: () => {
    const roomId = get().roomId;
    const matchId = get().currentMatch?.id;

    if (roomId) {
      matchSocketHelpers.leaveBracket(roomId);
    }
    if (matchId) {
      matchSocketHelpers.leaveMatch(matchId);
    }

    matchSocketHelpers.offAllListeners();
    disconnectMatchSocket();

    set({
      isConnected: false,
      error: null,
    });
  },

  // ========================================
  // Internal Methods
  // ========================================

  reset: () => {
    get().disconnect();
    set({
      currentMatch: null,
      roomMatches: [],
      roomId: null,
      totalRounds: 0,
      error: null,
      isLoading: false,
      sessionAbortedAt: null,
      sessionAbortMessage: null,
      tournamentCompleted: false,
      finalStandings: [],
    });
  },

  clearSessionAbort: () => {
    set({ sessionAbortedAt: null, sessionAbortMessage: null });
  },
}));
