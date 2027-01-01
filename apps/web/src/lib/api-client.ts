import axios, { AxiosError, InternalAxiosRequestConfig } from "axios";
import type { CommendationSummary } from "@/lib/commendation";
import { getDdragonVersion } from "./ddragon";
import type {
  BroadcastSettings,
  CosmeticMedia,
  CosmeticSlot,
  GameTitle,
  NameTint,
  ShopCatalogEntry,
} from "@nexus/types";

// 보이지 않는 유니코드 문자 제거 (복사-붙여넣기 시 포함되는 bidirectional formatting 등)
const stripInvisibleChars = (str: string): string =>
  str.replace(/[\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, "");

// Next.js rewrites를 사용하므로 상대 경로 사용
const API_BASE_URL = "/api";

// 토큰 저장소 (메모리 기반, 필요시 localStorage로 변경 가능)
let accessToken: string | null = null;
let refreshPromise: Promise<string> | null = null;
let refreshRetryBlockedUntil = 0;

const REFRESH_RETRY_COOLDOWN_MS = 30_000;
const AUTH_USER_STORAGE_KEY = "nexus_auth_user";
const AUTH_HINT_KEY = "nexus_session";

const isRefreshRetryBlocked = () => Date.now() < refreshRetryBlockedUntil;

const blockRefreshRetry = () => {
  refreshRetryBlockedUntil = Date.now() + REFRESH_RETRY_COOLDOWN_MS;
};

const createRefreshBlockedError = () => {
  const error = new Error("Token refresh is temporarily blocked") as Error & {
    response: { status: number };
  };
  error.response = { status: 429 };
  return error;
};

const shouldBlockRefreshRetry = (error: unknown) => {
  if (!axios.isAxiosError(error)) return true;
  const status = error.response?.status;
  return !status || status === 401 || status === 403 || status === 429;
};

// 리프레시 토큰까지 거부(401/403) = 현재 토큰으로는 인증 불가.
// 단, 게임 룸 재연결처럼 화면의 로그인 상태는 유지하고 네트워크 연결만 정리한다.
const isAuthUnavailableError = (error: unknown) => {
  if (!axios.isAxiosError(error)) return false;
  const status = error.response?.status;
  return status === 401 || status === 403;
};

function clearCachedAuthState() {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem(AUTH_USER_STORAGE_KEY);
    localStorage.removeItem(AUTH_USER_STORAGE_KEY);
    localStorage.removeItem(AUTH_HINT_KEY);
  } catch {
    // best-effort
  }
}

// 회로차단기: refresh token이 401/403으로 거부되면 세션이 무효한 상태다.
// cached user와 상시 소켓을 같이 정리해 refresh/presence/socket 재시도 루프를 끊는다.
let authUnavailableHandled = false;
async function handleAuthUnavailable() {
  if (authUnavailableHandled) return;
  authUnavailableHandled = true;
  setAccessToken(null); // 토큰 정리 + proactive 예약 해제
  refreshPromise = null;
  clearCachedAuthState();

  try {
    const { disconnectAllSockets } = await import("./socket-client");
    disconnectAllSockets();
  } catch {
    // best-effort
  }

  try {
    const { useAuthStore } = await import("@/stores/auth-store");
    useAuthStore.setState({
      user: null,
      isAuthenticated: false,
      isLoading: false,
    });
  } catch {
    // best-effort
  }
}

// ── Proactive refresh ──────────────────────────────────────
// access token(기본 15분)이 만료되기 전에 백그라운드에서 미리 갱신해
// 메모리 토큰이 항상 살아있게 한다.
// 단계 전환(로비 → 경매/드래프트 등)에서 새 namespace 소켓이 인증할 때
// 네트워크 왕복 없이 즉시 유효 토큰을 받게 되어 "전환 직후 연결 끊김"이 사라진다.
let proactiveRefreshTimer: ReturnType<typeof setTimeout> | null = null;
const PROACTIVE_REFRESH_LEAD_MS = 60_000; // 만료 1분 전 갱신

const clearProactiveRefresh = () => {
  if (proactiveRefreshTimer) {
    clearTimeout(proactiveRefreshTimer);
    proactiveRefreshTimer = null;
  }
};

// 토큰 exp를 디코드해 "만료 1분 전" 갱신을 예약한다.
const scheduleProactiveRefresh = (token: string) => {
  clearProactiveRefresh();
  if (typeof window === "undefined") return; // SSR에서는 예약하지 않음

  let delay: number;
  try {
    const payload = JSON.parse(atob(token.split(".")[1]));
    delay = payload.exp * 1000 - Date.now() - PROACTIVE_REFRESH_LEAD_MS;
  } catch {
    return; // 디코드 실패 시 예약 생략 (reactive refresh가 처리)
  }
  // 이미 만료 1분 이내면 거의 즉시 갱신
  if (delay < 1_000) delay = 1_000;

  proactiveRefreshTimer = setTimeout(() => void proactiveRefresh(), delay);
};

// 예약된 백그라운드 갱신 실행. 성공 시 setAccessToken이 다음 주기를 자동 재예약한다.
async function proactiveRefresh() {
  if (!accessToken) return; // 로그아웃됨 — 중단
  if (isRefreshRetryBlocked()) {
    // 쿨다운 중 — 쿨다운이 끝난 뒤 다시 시도
    proactiveRefreshTimer = setTimeout(
      () => void proactiveRefresh(),
      REFRESH_RETRY_COOLDOWN_MS,
    );
    return;
  }

  try {
    let newToken: string;
    if (refreshPromise) {
      newToken = await refreshPromise;
    } else {
      refreshPromise = refreshAccessToken();
      try {
        newToken = await refreshPromise;
      } finally {
        refreshPromise = null;
      }
    }
    setAccessToken(newToken); // 메모리 갱신 + 다음 주기 재예약
  } catch {
    // 인증 불가(401/403)는 refreshAccessToken 내부 회로차단기가 토큰만 정리한다.
    // 일시 오류면 쿨다운 후 재시도 (토큰이 아직 남아있을 때만).
    if (accessToken) {
      proactiveRefreshTimer = setTimeout(
        () => void proactiveRefresh(),
        REFRESH_RETRY_COOLDOWN_MS,
      );
    }
  }
}

export const setAccessToken = (token: string | null) => {
  accessToken = token;
  if (token) {
    refreshRetryBlockedUntil = 0;
    authUnavailableHandled = false; // 재인증 성공 시 회로차단기 리셋
    scheduleProactiveRefresh(token); // 만료 전 자동 갱신 예약
  } else {
    clearProactiveRefresh(); // 로그아웃 — 예약 정리
  }
};

export const getAccessToken = () => accessToken;

// 백그라운드 탭에서는 브라우저가 setTimeout을 throttle/freeze하므로 proactive 타이머가
// 늦게 뜰 수 있다. 탭이 다시 보이는 순간 토큰을 즉시 보충해, 오래 기다린 로비에서
// 돌아와 바로 "내전 시작"을 눌러도 세션이 항상 살아있도록 한다.
// (ensureValidToken은 만료 임박 시에만 갱신하고, 갱신되면 proactive 타이머도 재예약된다.)
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && accessToken) {
      void ensureValidToken();
    }
  });
}

// Axios 인스턴스 생성
export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true, // 쿠키 전송 (refresh token)
  timeout: 15000, // 15초 — 연결 자체가 끊겼을 때 무한 hang 방지
  headers: {
    "Content-Type": "application/json",
  },
});

// 공개 API는 인증 토큰 주입/refresh 재시도와 분리한다.
// 비로그인 방 목록처럼 누구나 볼 수 있는 데이터가 세션 복구 실패에 휘말리지 않게 한다.
const publicApiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: false,
  timeout: 15000,
  headers: {
    "Content-Type": "application/json",
  },
});

// 요청 인터셉터: Access Token 추가
apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    if (accessToken) {
      config.headers.Authorization = `Bearer ${accessToken}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  },
);

// 응답 인터셉터: 토큰 갱신 처리
apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & {
      _retry?: boolean;
    };

    const requestUrl = originalRequest.url ?? "";

    // 401 에러이고, 아직 재시도하지 않은 경우
    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      !requestUrl.includes("/auth/refresh") &&
      !isRefreshRetryBlocked()
    ) {
      originalRequest._retry = true;

      try {
        // 이미 갱신 중인 요청이 있으면 대기
        if (refreshPromise) {
          const newToken = await refreshPromise;
          setAccessToken(newToken);
          originalRequest.headers.Authorization = `Bearer ${newToken}`;
          return apiClient(originalRequest);
        }

        // 토큰 갱신
        refreshPromise = refreshAccessToken();
        const newToken = await refreshPromise;
        refreshPromise = null;

        setAccessToken(newToken);
        originalRequest.headers.Authorization = `Bearer ${newToken}`;

        return apiClient(originalRequest);
      } catch (refreshError) {
        // 갱신 실패 — 인증 상태만 초기화하고 리다이렉트는 하지 않음
        // (protected pages가 useAuthStore를 통해 자체적으로 /auth/login으로 리다이렉트함)
        setAccessToken(null);
        refreshPromise = null;
        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(error);
  },
);

// Access Token 갱신 함수
async function refreshAccessToken(): Promise<string> {
  if (isRefreshRetryBlocked()) {
    throw createRefreshBlockedError();
  }

  try {
    const response = await axios.post(
      `${API_BASE_URL}/auth/refresh`,
      {},
      {
        withCredentials: true,
      },
    );

    const { accessToken: newToken } = response.data;
    if (!newToken) {
      throw new Error("No access token in refresh response");
    }

    return newToken;
  } catch (error) {
    if (shouldBlockRefreshRetry(error)) {
      blockRefreshRetry();
    }
    // 리프레시 토큰 거부(401/403) → 연결만 정리하고 UI 로그인 상태는 유지
    if (isAuthUnavailableError(error)) {
      void handleAuthUnavailable();
    }
    throw error;
  }
}

// 소켓 인증용: JWT 만료 여부 확인 후 필요 시 갱신하여 유효한 토큰 반환
export async function ensureValidToken(
  minValidityMs = 30_000,
): Promise<string | null> {
  if (!accessToken) {
    if (authUnavailableHandled || isRefreshRetryBlocked()) return null;

    if (refreshPromise) {
      try {
        const newToken = await refreshPromise;
        setAccessToken(newToken);
        return newToken;
      } catch {
        return null;
      }
    }

    refreshPromise = refreshAccessToken();
    try {
      const newToken = await refreshPromise;
      setAccessToken(newToken);
      refreshPromise = null;
      return newToken;
    } catch {
      setAccessToken(null);
      refreshPromise = null;
      return null;
    }
  }

  try {
    // JWT payload 디코드 (서명 검증 없이 만료 시간만 확인)
    const payload = JSON.parse(atob(accessToken.split(".")[1]));
    const expiresAt = payload.exp * 1000;
    // 필요한 최소 유효시간을 만족하면 기존 토큰 사용
    if (Date.now() < expiresAt - minValidityMs) {
      return accessToken;
    }
  } catch {
    // 디코드 실패 시 갱신 시도
  }

  // 토큰이 만료됐거나 곧 만료되므로 갱신
  if (refreshPromise) {
    try {
      const newToken = await refreshPromise;
      setAccessToken(newToken);
      return newToken;
    } catch {
      return null;
    }
  }

  refreshPromise = refreshAccessToken();
  try {
    const newToken = await refreshPromise;
    setAccessToken(newToken);
    refreshPromise = null;
    return newToken;
  } catch {
    setAccessToken(null);
    refreshPromise = null;
    return null;
  }
}

// 인증 관련 API
export const authApi = {
  login: () => {
    // 동일 오리진 /api 경유 (next.config rewrites 통해 백엔드로 전달)
    // 환경변수 오설정으로 다른 도메인/포트로 튀는 문제를 방지
    // OAuth 로그인 — Next 페이지가 아니라 API 주소라 브라우저가 실제로 이동해야 한다
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/api/auth/discord";
  },

  logout: async () => {
    try {
      await apiClient.post("/auth/logout");
    } catch (error) {
      console.error("Logout error:", error);
    } finally {
      // 순환 참조 방지: 동적 import로 socket-client 접근
      import("./socket-client")
        .then(({ disconnectAllSockets }) => disconnectAllSockets())
        .catch(() => {});
      setAccessToken(null);
      // 리다이렉트는 호출자(auth-store)에서 처리 — 상태 정리가 먼저 완료되도록
    }
  },

  getMe: async () => {
    const response = await apiClient.get("/auth/me");
    return response.data;
  },

  // 세션 초기화: refresh token으로 access token을 먼저 얻은 뒤 /auth/me 조회
  // 이렇게 하면 /auth/me 호출 시 401이 발생하지 않음
  initSession: async () => {
    if (!refreshPromise) {
      refreshPromise = refreshAccessToken();
    }
    const newToken = await refreshPromise.finally(() => {
      refreshPromise = null;
    });
    setAccessToken(newToken);
    const meResponse = await apiClient.get("/auth/me");
    return meResponse.data;
  },

  signup: async (data: {
    email: string;
    password: string;
    username: string;
    agreedToTerms: boolean;
    agreedToPrivacy: boolean;
  }) => {
    const response = await apiClient.post("/auth/signup", data);
    return response.data;
  },

  emailLogin: async (data: { email: string; password: string }) => {
    const response = await apiClient.post("/auth/login", data);
    return response.data;
  },

  googleLogin: () => {
    // OAuth 로그인 — Next 페이지가 아니라 API 주소라 브라우저가 실제로 이동해야 한다
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/api/auth/google";
  },

  /**
   * 신규 OAuth 가입자 약관 동의 처리
   * @param token - /auth/agree?token=... 쿼리 파라미터의 임시 토큰
   */
  agreeToTerms: async (
    token: string,
    dto: {
      termsOfService: boolean;
      privacyPolicy: boolean;
      ageVerification: boolean;
      marketingConsent?: boolean;
    },
  ): Promise<{ accessToken: string }> => {
    const response = await apiClient.post(`/auth/agree?token=${token}`, dto);
    return response.data;
  },
};

// 유저 관련 API
export type StreamerPlatform = "CHZZK" | "SOOP" | "YOUTUBE";

export interface StreamerProfile {
  id?: string;
  userId?: string;
  platform: StreamerPlatform;
  games?: GameTitle[];
  channelUrl: string;
  channelName: string | null;
  isActive?: boolean;
  /** 채널 소유권 인증 시각. null이면 미인증이라 LIVE 뱃지가 붙지 않는다. */
  verifiedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface StreamerLink {
  id: string;
  userId?: string;
  label: string;
  url: string;
  imageUrl: string | null;
  order: number;
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export const userApi = {
  getProfile: async (userId: string) => {
    const response = await apiClient.get(`/users/${userId}`);
    return response.data;
  },

  /** 프로필 능력치 — 맞라이너(같은 실력대 같은 라인) 대비 다섯 지표. 롤 계정을 숨긴 남이면 null */
  getLaneAbilities: async (userId: string): Promise<LaneAbilities | null> => {
    const response = await apiClient.get(`/users/${userId}/abilities`);
    return response.data ?? null;
  },

  updateProfile: async (data: { username?: string; bio?: string }) => {
    const response = await apiClient.patch("/users/me", data);
    return response.data;
  },

  uploadAvatar: async (file: File) => {
    const formData = new FormData();
    formData.append("avatar", file);
    const response = await apiClient.post("/users/me/avatar", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return response.data;
  },

  uploadProfileBanner: async (file: File) => {
    const formData = new FormData();
    formData.append("banner", file);
    const response = await apiClient.post(
      "/users/me/profile-banner",
      formData,
      {
        headers: { "Content-Type": "multipart/form-data" },
      },
    );
    return response.data as { profileBannerUrl: string };
  },

  syncDiscordAvatar: async () => {
    const response = await apiClient.post("/users/me/avatar/sync-discord");
    return response.data as { avatarUrl: string };
  },

  getStreamerProfiles: async () => {
    const response = await apiClient.get("/users/me/streamer-profiles");
    return response.data as StreamerProfile[];
  },

  upsertStreamerProfile: async (data: {
    platform: StreamerPlatform;
    channelUrl: string;
    channelName?: string;
    games?: GameTitle[];
  }) => {
    const response = await apiClient.put("/users/me/streamer-profile", data);
    return response.data as StreamerProfile;
  },

  deleteStreamerProfile: async (platform: StreamerPlatform) => {
    const response = await apiClient.delete(
      `/users/me/streamer-profile/${platform}`,
    );
    return response.data as { success: boolean };
  },

  updateStreamerGames: async (
    platform: StreamerPlatform,
    games: GameTitle[],
  ) => {
    const response = await apiClient.patch(
      `/users/me/streamer-profile/${platform}/games`,
      { games },
    );
    return response.data as StreamerProfile;
  },

  getStreamerLinks: async () => {
    const response = await apiClient.get("/users/me/streamer-links");
    return response.data as StreamerLink[];
  },

  createStreamerLink: async (data: {
    label: string;
    url: string;
    order?: number;
  }) => {
    const response = await apiClient.post("/users/me/streamer-links", data);
    return response.data as StreamerLink;
  },

  updateStreamerLink: async (
    linkId: string,
    data: { label: string; url: string; order?: number },
  ) => {
    const response = await apiClient.patch(
      `/users/me/streamer-links/${linkId}`,
      data,
    );
    return response.data as StreamerLink;
  },

  uploadStreamerLinkImage: async (linkId: string, file: File) => {
    const formData = new FormData();
    formData.append("image", file);
    const response = await apiClient.post(
      `/users/me/streamer-links/${linkId}/image`,
      formData,
      { headers: { "Content-Type": "multipart/form-data" } },
    );
    return response.data as StreamerLink;
  },

  deleteStreamerLink: async (linkId: string) => {
    const response = await apiClient.delete(
      `/users/me/streamer-links/${linkId}`,
    );
    return response.data as { success: boolean };
  },

  getStats: async () => {
    const response = await apiClient.get("/users/stats");
    return response.data;
  },

  getUserStats: async (userId: string) => {
    const response = await apiClient.get(`/users/${userId}/stats`);
    return response.data;
  },

  /**
   * 호버 프로필.
   *
   * `game` 은 보고 있는 화면의 게임이다. 배그 로비에서 이름 위에 올렸는데
   * 솔로랭크 티어·라인·챔피언이 뜨면 안 되므로 서버가 해당 게임 데이터만 준다.
   */
  getHoverProfile: async (
    userId: string,
    game: "LOL" | "PUBG" = "LOL",
  ): Promise<{
    username: string;
    avatar: string | null;
    riotAccount: {
      gameName: string;
      tagLine: string;
      tier: string;
      rank: string;
      lp: number;
      peakTier: string | null;
      peakRank: string | null;
      peakLp: number | null;
      mainRole: string | null;
      subRole: string | null;
      roleTiers: {
        role: string;
        tier: string;
        rank: string;
        lp: number;
      }[];
      balanceScores: Record<string, number> | null;
      championPreferences: {
        role: string;
        championId: string;
        order: number;
      }[];
    } | null;
    pubgAccount: {
      playerName: string;
      lastMatchShard: "STEAM" | "KAKAO" | null;
      pubgTier: string | null;
      nexusTier: string | null;
      /** 등급 안 상·중·하. 배린이·산정 전은 null */
      nexusBand?: import("@nexus/types").PubgTierBand | null;
      /** 판수가 모자라 보수적으로 잡은 등급 */
      provisional?: boolean;
      /** 편성 점수 — 운영자(관리자·부운영자)에게만 온다 */
      nexusScore: number | null;
      nexusTierSource: "NONE" | "SELF" | "ADMIN" | "AUTO";
    } | null;
    clan: { name: string; tag: string | null } | null;
    streamerProfiles: Pick<
      StreamerProfile,
      "platform" | "channelUrl" | "channelName" | "isActive"
    >[];
    streamerLinks: Pick<
      StreamerLink,
      "id" | "label" | "url" | "imageUrl" | "order" | "isActive"
    >[];
    stats: { wins: number; losses: number; winRate: number };
    kda: {
      kills: number;
      deaths: number;
      assists: number;
      games: number;
      /** 내전 판당 평균 챔피언 피해량 */
      damage?: number;
      /** 내전 판당 평균 CS (미니언 + 정글) */
      cs?: number;
      /** 내전 판당 평균 시야 점수 */
      vision?: number;
      /** 내전 판당 평균 획득 골드 */
      gold?: number;
      /** 내전 평균 킬관여율(%). 수집된 값이 없으면 null */
      killParticipation?: number | null;
    } | null;
    reputation: {
      overallAverage: number;
      totalRatings: number;
      commendations?: CommendationSummary;
    };
  }> => {
    const response = await apiClient.get(`/users/${userId}/hover-profile`, {
      params: { game },
    });
    return response.data;
  },

  getSettings: async () => {
    const response = await apiClient.get("/users/settings");
    return response.data;
  },

  updateSettings: async (data: {
    notifyFriendRequest?: boolean;
    notifyFriendAccepted?: boolean;
    notifyMatchStart?: boolean;
    notifyMatchResult?: boolean;
    notifyTeamInvite?: boolean;
    notifyMention?: boolean;
    notifyComment?: boolean;
    notifyClanActivity?: boolean;
    notifySystem?: boolean;
    showOnlineStatus?: boolean;
    showRiotAccounts?: boolean;
    showChampionStats?: boolean;
    allowFriendRequests?: boolean;
    highlightChampionId?: string | null;
    highlightStatType?: string | null;
    theme?: string;
    /** 온보딩 안내 확인 여부 — 서버가 확인 시각을 기록한다 */
    onboardingSeen?: boolean;
  }) => {
    const response = await apiClient.patch("/users/settings", data);
    return response.data;
  },

  /**
   * 회원 탈퇴: DELETE /users/me 호출
   * 성공 시 서버에서 204 No Content 반환
   */
  deleteAccount: async () => {
    await apiClient.delete("/users/me");
  },
};

// 방송 오버레이 (OBS)
// - 토큰은 스트리머(유저)당 1개. OBS에 한 번 등록하면 활성 방을 자동 추종.
// - 스냅샷은 공개(토큰 인증), 토큰 관리는 로그인 본인, 송출 제어는 방 호스트.
/** 데스크톱 앱이 깔린 PC (연결된 PC 목록 한 줄) */
export interface DesktopDeviceSummary {
  id: string;
  name: string;
  appVersion: string | null;
  createdAt: string;
  lastSeenAt: string | null;
}

/** 데스크톱 앱 홈의 「참가 중인 방」 */
export interface DesktopActiveRoom {
  id: string;
  name: string;
  status: string;
  gameTitle: "LOL" | "PUBG";
  teamMode: string;
  currentPlayers: number;
  maxParticipants: number;
  streamerMode: boolean;
  hostName: string | null;
}

/** 데스크톱 앱 게임 종료 결과 — result 는 방송 결과 장면과 같은 모양(임시면 provisional) */
export interface DesktopLastResult {
  matchId: string;
  roomName: string | null;
  completedAt: string | null;
  winnerSide: "blue" | "red" | null;
  blueName: string | null;
  redName: string | null;
  result: any;
}

/** 넥서스 데스크톱 앱 PC 열쇠 — 발급(앱 안 로그인 시)·목록·끊기 */
export const desktopApi = {
  issueDevice: async (input: {
    name: string;
    appVersion: string;
  }): Promise<{ id: string; key: string; name: string; createdAt: string }> => {
    const response = await apiClient.post("/desktop/devices", input);
    return response.data;
  },
  listDevices: async (): Promise<DesktopDeviceSummary[]> => {
    const response = await apiClient.get("/desktop/devices");
    return response.data;
  },
  /** 앱 진단 측정값(2026-12-11, 게임 중 느려짐 조사용) — 서버 로그에만 남는다 */
  diag: async (
    samples: Record<string, number | boolean | string | null>[],
  ): Promise<void> => {
    await apiClient.post("/desktop/diag/web", { samples });
  },
  /** 데스크톱 앱 홈 — 내가 지금 참가 중인 방 */
  home: async (): Promise<{ activeRoom: DesktopActiveRoom | null }> => {
    const response = await apiClient.get("/desktop/home");
    return response.data;
  },
  /** 게임 종료 결과 화면 — 내 가장 최근 판 결과(없으면 null) */
  lastResult: async (): Promise<DesktopLastResult | null> => {
    const response = await apiClient.get("/desktop/last-result");
    return response.data || null;
  },
  revokeDevice: async (id: string): Promise<{ ok: true }> => {
    const response = await apiClient.delete(
      `/desktop/devices/${encodeURIComponent(id)}`,
    );
    return response.data;
  },
};

export const broadcastApi = {
  /** 경매 매물 카드용 선수 프로필 — 송출 중인 방의 참가자만 (로그인 불필요, 토큰 인증) */
  getPlayerProfile: async (token: string, userId: string) => {
    const response = await publicApiClient.get(
      `/broadcast/${token}/players/${encodeURIComponent(userId)}`,
    );
    return response.data as Awaited<ReturnType<typeof userApi.getHoverProfile>>;
  },
  /** 방송 커스터마이징 — 내 설정 */
  getSettings: async (): Promise<BroadcastSettings> => {
    const response = await apiClient.get("/broadcast/settings");
    return response.data;
  },
  /** 방송 커스터마이징 저장 — 전체 설정을 보내고, 서버가 정규화한 값을 돌려받는다 */
  updateSettings: async (
    settings: BroadcastSettings,
  ): Promise<BroadcastSettings> => {
    const response = await apiClient.put("/broadcast/settings", { settings });
    return response.data;
  },
  /** 방송 로고 업로드 — 주소만 받고, 저장은 설정 저장 때 */
  uploadLogo: async (file: File): Promise<{ url: string }> => {
    const formData = new FormData();
    formData.append("logo", file);
    const response = await apiClient.post(
      "/broadcast/settings/logo",
      formData,
      {
        headers: { "Content-Type": "multipart/form-data" },
      },
    );
    return response.data;
  },
  uploadBackground: async (file: File): Promise<{ url: string }> => {
    const formData = new FormData();
    formData.append("background", file);
    const response = await apiClient.post(
      "/broadcast/settings/background",
      formData,
      {
        headers: { "Content-Type": "multipart/form-data" },
      },
    );
    return response.data;
  },
  uploadTransition: async (file: File): Promise<{ url: string }> => {
    const formData = new FormData();
    formData.append("transition", file);
    const response = await apiClient.post(
      "/broadcast/settings/transition",
      formData,
      { headers: { "Content-Type": "multipart/form-data" } },
    );
    return response.data;
  },
  // OBS 브라우저 소스용 읽기전용 스냅샷
  getSnapshot: async (
    token: string,
    params?: { scene?: string; matchId?: string },
  ) => {
    const response = await publicApiClient.get(`/broadcast/${token}/snapshot`, {
      params,
    });
    return response.data;
  },
  // 내 방송 토큰 상태(존재 여부/발급 시각) — 원문은 노출 안 됨
  getToken: async () => {
    const response = await apiClient.get(`/broadcast/token`);
    return response.data as {
      exists: boolean;
      createdAt: string | null;
      controlExists: boolean;
      controlCreatedAt: string | null;
    };
  },
  // 토큰 발급(없을 때만 원문 반환)
  createToken: async () => {
    const response = await apiClient.post(`/broadcast/token`);
    return response.data as {
      exists: boolean;
      createdAt: string | null;
      token: string | null;
    };
  },
  // 토큰 재생성(기존 무효화 후 새 원문 반환)
  rotateToken: async () => {
    const response = await apiClient.post(`/broadcast/token/rotate`);
    return response.data as {
      exists: boolean;
      createdAt: string;
      token: string;
    };
  },
  // 토큰 비활성화
  revokeToken: async () => {
    const response = await apiClient.delete(`/broadcast/token`);
    return response.data as { ok: boolean };
  },
  createControlToken: async () => {
    const response = await apiClient.post(`/broadcast/control-token`);
    return response.data as {
      exists: boolean;
      createdAt: string | null;
      token: string | null;
    };
  },
  rotateControlToken: async () => {
    const response = await apiClient.post(`/broadcast/control-token/rotate`);
    return response.data as {
      exists: boolean;
      createdAt: string;
      token: string;
    };
  },
  revokeControlToken: async () => {
    const response = await apiClient.delete(`/broadcast/control-token`);
    return response.data as { ok: boolean };
  },
  getControl: async () => {
    const response = await apiClient.get(`/broadcast/control`);
    return response.data as BroadcastControlState & {
      roomId: string | null;
      room: BroadcastControlRoom | null;
      focusMatchId: string | null;
    };
  },
  updateControl: async (body: BroadcastControlPatch) => {
    const response = await apiClient.patch(`/broadcast/control`, body);
    return response.data as BroadcastControlState & {
      roomId: string | null;
      room: BroadcastControlRoom | null;
      focusMatchId: string | null;
    };
  },
  /** 조작 패널 송출 미리보기용 단기 토큰 (본인 화면만, 12시간) */
  getPreviewToken: async () => {
    const response = await apiClient.get(`/broadcast/control/preview-token`);
    return response.data as { token: string; expiresAt: string };
  },
  /** 즉석 연출 — 결과 다시 보기 · 선수 카드 띄우기/내리기 */
  sendCue: async (
    body:
      | { type: "replay-result" }
      | { type: "player"; userId: string }
      | { type: "clear-player" },
  ) => {
    const response = await apiClient.post(`/broadcast/control/cue`, body);
    return response.data as { ok: boolean };
  },
  // 로비 방송 상태: 토큰 발급 여부 + 이 방 고정 송출 여부 (호스트)
  getLiveState: async (roomId: string) => {
    const response = await apiClient.get(`/rooms/${roomId}/broadcast-live`);
    return response.data as { hasToken: boolean; pinned: boolean };
  },
  // "이 방 고정 송출" 토글 (호스트)
  setLive: async (roomId: string, live: boolean) => {
    const response = await apiClient.patch(`/rooms/${roomId}/broadcast-live`, {
      live,
    });
    return response.data as { pinned: boolean };
  },
  // 호스트: 중계 중인 경기(focus) 설정/해제
  setFocus: async (roomId: string, matchId: string | null) => {
    const response = await apiClient.patch(`/rooms/${roomId}/broadcast-focus`, {
      matchId,
    });
    return response.data as { focusMatchId: string | null };
  },
};

export type BroadcastControlScene =
  | "auto"
  | "idle"
  | "room"
  | "auction"
  | "role-selection"
  | "bracket"
  | "match-intro"
  | "lineup"
  | "match"
  | "result"
  | "summary"
  | "break"
  // 롤 밴픽(데스크톱 앱) — 자동 전환을 꺼 둬도 직접 띄운다
  | "champ-select";

export type BroadcastControlState = {
  scene: BroadcastControlScene;
  lowerThirdVisible: boolean;
  announcement: string | null;
  /** 휴식 카운트다운 종료 시각(ISO). 없으면 카운트다운 없음 */
  breakEndsAt: string | null;
  /** 데스크톱 앱이 마지막으로 롤 밴픽을 보낸 시각(epoch ms) — 조회 응답에만 */
  draftSeenAt?: number | null;
};

/** PATCH /broadcast/control 본문 — breakMinutes 는 저장 시 종료 시각으로 바뀐다 */
export type BroadcastControlPatch = Partial<
  Omit<BroadcastControlState, "breakEndsAt" | "draftSeenAt">
> & { breakMinutes?: number | null };

export type BroadcastControlRoom = {
  id: string;
  name: string;
  status: string;
  focusMatchId?: string | null;
};

// 방 관련 API
export const roomApi = {
  getRooms: async (params?: {
    gameTitle?: "LOL" | "PUBG";
    pubgPlatform?: "STEAM" | "KAKAO";
    pubgGameMode?: "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH";
    status?: string;
    teamMode?: string;
    search?: string;
    includePrivate?: boolean;
    sort?: "newest" | "oldest" | "mostPlayers" | "leastPlayers";
    cursor?: string;
    limit?: number;
  }) => {
    const response = await publicApiClient.get("/rooms", { params });
    return response.data;
  },

  getRoom: async (roomId: string) => {
    const response = await publicApiClient.get(`/rooms/${roomId}`);
    return response.data;
  },

  createRoom: async (data: {
    gameTitle?: "LOL" | "PUBG";
    name: string;
    maxParticipants: number;
    teamMode: "AUCTION" | "SNAKE_DRAFT" | "AUTO_BALANCE" | "MANUAL_TEAM";
    password?: string;
    allowSpectators?: boolean;
    closeOnHostLeave?: boolean;
    /** 스트리머 모드 — 경기 승패를 방장만 보고한다(인증된 스트리머만) */
    streamerMode?: boolean;
    hostAsSpectator?: boolean;
    discordGuildId?: string;
    startingPoints?: number;
    minBidIncrement?: number;
    bidTimeLimit?: number;
    pickTimeLimit?: number;
    captainSelection?: "RANDOM" | "TIER" | "MANUAL" | "VOLUNTEER";
    /** 드래프트 지명 방식 — 스네이크 / 티어 드래프트 */
    draftStyle?: "SNAKE" | "TIER";
    bracketFormat?: string;
    // 다전제 프리셋 (@nexus/types의 SeriesPreset 키)
    seriesPreset?: string;
  }) => {
    const response = await apiClient.post("/rooms", data);
    return response.data;
  },

  update: async (roomId: string, data: any) => {
    const response = await apiClient.put(`/rooms/${roomId}`, data);
    return response.data;
  },

  joinRoom: async (
    roomId: string,
    password?: string,
    asSpectator?: boolean,
  ) => {
    const response = await apiClient.post(`/rooms/${roomId}/join`, {
      password,
      asSpectator,
    });
    return response.data;
  },

  leaveRoom: async (roomId: string) => {
    const response = await apiClient.post(`/rooms/${roomId}/leave`);
    return response.data;
  },

  toggleSpectator: async (roomId: string) => {
    const response = await apiClient.post(`/rooms/${roomId}/toggle-spectator`);
    return response.data;
  },

  toggleReady: async (roomId: string) => {
    const response = await apiClient.post(`/rooms/${roomId}/ready`);
    return response.data;
  },

  /**
   * 조건이 남은 채로 방장이 시작을 눌렀다 — 막고 있는 참가자 화면에 확인 모달.
   * 같은 사람에게는 60초에 한 번만 뜬다(서버가 막는다).
   */
  startAlert: async (
    roomId: string,
  ): Promise<{
    alerted: string[];
    offline: string[];
    recentlyAlerted: string[];
  }> => {
    const response = await apiClient.post(`/rooms/${roomId}/start-alert`);
    return response.data;
  },

  /**
   * 방장 모달의 요청 버튼 — 막고 있는 참가자에게 디스코드 DM.
   * 같은 사유는 방당 60초에 한 번만 된다(서버가 막는다).
   */
  nudge: async (
    roomId: string,
    reason: "READY" | "VOICE",
  ): Promise<{
    targets: number;
    dmDelivered: number;
    cooldownSeconds: number;
    /** 방장 본인도 이 조건을 막고 있다(방장은 DM 대상이 아니다) */
    hostBlocking?: boolean;
  }> => {
    const response = await apiClient.post(`/rooms/${roomId}/nudge`, {
      reason,
    });
    return response.data;
  },

  kick: async (roomId: string, participantId: string) => {
    const response = await apiClient.delete(
      `/rooms/${roomId}/participants/${participantId}`,
    );
    return response.data;
  },

  deleteRoom: async (roomId: string) => {
    const response = await apiClient.delete(`/rooms/${roomId}`);
    return response.data;
  },

  abortToLobby: async (roomId: string) => {
    const response = await apiClient.post(`/rooms/${roomId}/abort-to-lobby`);
    return response.data;
  },

  // 토너먼트 완료 후 로비 복귀 (COMPLETED -> WAITING 리셋)
  returnToLobby: async (roomId: string) => {
    const response = await apiClient.post(`/rooms/${roomId}/return-to-lobby`);
    return response.data;
  },

  getChatMessages: async (roomId: string, limit = 50, offset = 0) => {
    const response = await apiClient.get(`/rooms/${roomId}/messages`, {
      params: { limit, offset },
    });
    return response.data;
  },
};

// 경매 관련 API
export const auctionApi = {
  startAuction: async (roomId: string) => {
    const response = await apiClient.post(`/auctions/${roomId}/start`);
    return response.data;
  },

  getAuctionState: async (roomId: string) => {
    const response = await apiClient.get(`/auctions/${roomId}/state`);
    return response.data;
  },
};

// Snake Draft 관련 API
export const snakeDraftApi = {
  startDraft: async (roomId: string, captainSelection: "RANDOM" | "TIER") => {
    const response = await apiClient.post(
      `/rooms/${roomId}/snake-draft/start`,
      {
        captainSelection,
      },
    );
    return response.data;
  },

  makePick: async (roomId: string, targetPlayerId: string) => {
    const response = await apiClient.post(`/rooms/${roomId}/snake-draft/pick`, {
      targetPlayerId,
    });
    return response.data;
  },

  getDraftState: async (roomId: string) => {
    const response = await apiClient.get(`/rooms/${roomId}/snake-draft/state`);
    return response.data;
  },
};

// 매치/토너먼트 관련 API
export const matchApi = {
  getUserMatches: async (params?: {
    status?: string;
    limit?: number;
    offset?: number;
  }) => {
    const response = await apiClient.get("/matches/my", { params });
    return response.data;
  },

  generateBracket: async (roomId: string) => {
    const response = await apiClient.post(`/matches/bracket/${roomId}`);
    return response.data;
  },

  getBracket: async (roomId: string) => {
    const response = await apiClient.get(`/matches/bracket/${roomId}`);
    return response.data;
  },

  /**
   * 공개 완료 내전 상세 — 로그인 없이 열린다(공개 방 경기만).
   * 응답 모양은 getMatch 와 같다(공개 경기 상세 페이지가 같은 화면을 그린다).
   */
  getPublicMatch: async (matchId: string) => {
    const response = await apiClient.get(
      `/public/matches/${encodeURIComponent(matchId)}`,
    );
    return response.data;
  },

  getMatch: async (matchId: string) => {
    const response = await apiClient.get(`/matches/${matchId}/details`);
    return response.data;
  },

  startMatch: async (matchId: string) => {
    const response = await apiClient.post(`/matches/${matchId}/start`);
    return response.data;
  },

  generateTournamentCode: async (matchId: string) => {
    const response = await apiClient.post(
      `/matches/${matchId}/tournament-code`,
    );
    return response.data;
  },

  reportResult: async (matchId: string, data: { winnerId: string }) => {
    const response = await apiClient.post(`/matches/${matchId}/result`, data);
    return response.data;
  },

  getUserMatchHistory: async (
    userId: string,
    limit: number = 20,
    offset: number = 0,
    /**
     * true 면 Riot 전적이 수집되지 않은(결과만 있는) 판도 받는다 — participant 가 null 일 수 있다.
     * participant 를 바로 읽는 화면은 켜지 않는다(프로필 내전 기록 목록만 쓴다).
     */
    includeUncollected = false,
  ) => {
    const response = await apiClient.get(`/matches/user/${userId}/history`, {
      params: {
        limit,
        offset,
        ...(includeUncollected ? { includeUncollected: "true" } : {}),
      },
    });
    return response.data;
  },

  // Riot 전적 목록의 내전 판 → 넥서스 경기 ID (펼치면 내전 상세를 보여 주려고)
  getUserInternalRiotMatches: async (
    userId: string,
  ): Promise<{ riotMatchId: string; matchId: string }[]> => {
    const response = await apiClient.get(
      `/matches/user/${userId}/internal-riot-matches`,
    );
    return response.data;
  },

  // Riot 전적 목록에서 Nexus 내전을 식별하기 위한 riotMatchId 전체 목록
  getUserRiotMatchIds: async (userId: string): Promise<string[]> => {
    const response = await apiClient.get(
      `/matches/user/${userId}/riot-match-ids`,
    );
    return response.data;
  },

  submitVote: async (
    matchId: string,
    data: { votedForId: string; voteType: "MVP" | "ACE" },
  ) => {
    const response = await apiClient.post(`/matches/${matchId}/vote`, data);
    return response.data;
  },

  getMatchVotes: async (matchId: string) => {
    const response = await apiClient.get(`/matches/${matchId}/votes`);
    return response.data;
  },
};

// Riot API 관련 API
export const discordApi = {
  // "내 디스코드 서버에 봇 추가" OAuth 설치 URL 발급
  getGuildInstallUrl: async (): Promise<{ url: string }> => {
    const response = await apiClient.get("/discord/guild-link/install-url");
    return response.data;
  },

  getMyGuildLinks: async (): Promise<{
    home: { guildId: string | null; guildName: string };
    guilds: Array<{
      guildId: string;
      guildName: string | null;
      status: "PENDING" | "ACTIVE" | "DISABLED";
      activatedAt: string | null;
      createdAt: string;
    }>;
  }> => {
    const response = await apiClient.get("/discord/guild-links/me");
    return response.data;
  },
};

export const riotApi = {
  // 챔피언 목록 조회 (Data Dragon) — 백엔드 /stats/ddragon-version 으로 최신 패치 자동 추적
  getChampions: async () => {
    const version = await getDdragonVersion();
    const response = await fetch(
      `https://ddragon.leagueoflegends.com/cdn/${version}/data/ko_KR/champion.json`,
    );
    const data = await response.json();
    return { data: data.data, version: data.version };
  },

  getItems: async (locale: string = "ko_KR") => {
    const response = await apiClient.get("/riot/ddragon/items", {
      params: { locale },
    });
    return response.data;
  },

  // 인증 시작
  startVerification: async (gameName: string, tagLine: string) => {
    const response = await apiClient.post("/riot/verify/start", {
      gameName,
      tagLine,
    });
    return response.data;
  },

  // 인증 확인
  checkVerification: async () => {
    const response = await apiClient.get("/riot/verify/check");
    return response.data;
  },

  // 계정 등록
  registerAccount: async (data: any) => {
    const response = await apiClient.post("/riot/register", data);
    return response.data;
  },

  // 계정 목록 조회
  getAccounts: async () => {
    const response = await apiClient.get("/riot/accounts");
    return response.data;
  },

  // 티어 동기화
  syncAccount: async (accountId: string) => {
    const response = await apiClient.post(`/riot/accounts/${accountId}/sync`);
    return response.data;
  },

  // 대표 계정 설정
  setPrimaryAccount: async (accountId: string) => {
    const response = await apiClient.put(`/riot/accounts/${accountId}/primary`);
    return response.data;
  },

  // 챔피언 선호도 업데이트
  updateChampions: async (
    accountId: string,
    role: string,
    championIds: string[],
  ) => {
    const response = await apiClient.put(
      `/riot/accounts/${accountId}/champions/${role}`,
      {
        championIds,
      },
    );
    return response.data;
  },

  // 계정 정보 수정 (역할, 챔피언)
  updateAccount: async (
    accountId: string,
    data: {
      mainRole: string;
      subRole: string;
      championsByRole?: Record<string, string[]>;
      peakTier?: string;
      peakRank?: string;
      peakLp?: number;
      roleTiers?: Record<string, { tier?: string; rank?: string; lp?: number }>;
    },
  ) => {
    const response = await apiClient.put(`/riot/accounts/${accountId}`, data);
    return response.data;
  },

  // 계정 삭제
  deleteAccount: async (accountId: string) => {
    await apiClient.delete(`/riot/accounts/${accountId}`);
  },

  // 소환사 정보 조회
  getSummoner: async (gameName: string, tagLine: string) => {
    const response = await apiClient.get(
      `/riot/summoner/${encodeURIComponent(stripInvisibleChars(gameName))}/${encodeURIComponent(stripInvisibleChars(tagLine))}`,
    );
    return response.data;
  },

  // 라이브 게임 조회 (Spectator-V5)
  getLiveGame: async (gameName: string, tagLine: string) => {
    const response = await apiClient.get(
      `/riot/summoner/${encodeURIComponent(stripInvisibleChars(gameName))}/${encodeURIComponent(stripInvisibleChars(tagLine))}/live`,
    );
    return response.data as { isLive: boolean; gameInfo?: any };
  },

  // 챔피언 숙련도 조회 (champion-mastery-v4)
  getSummonerMastery: async (gameName: string, tagLine: string) => {
    const response = await apiClient.get(
      `/riot/summoner/${encodeURIComponent(stripInvisibleChars(gameName))}/${encodeURIComponent(stripInvisibleChars(tagLine))}/mastery`,
    );
    return response.data as Array<{
      championId: number;
      championPoints: number;
      championLevel: number;
    }>;
  },
};

/** 닉네임 조회 결과. 못 찾았을 때와 찾았을 때의 모양이 다르다. */
export type PubgPlayerLookupResult =
  | { found: false; message: string }
  | {
      found: true;
      playerId: string;
      playerName: string;
      /** 매치가 나온 샤드. null 이면 최근 2주 매치가 없어 확인되지 않았다. */
      matchShard: "STEAM" | "KAKAO" | null;
      recentMatchCount: number;
      alreadyRegistered: boolean;
      /** PUBG API 에는 소유권 인증이 없다. 항상 false 다. */
      ownershipVerified: false;
    };

export interface PubgHistoryItem {
  /** 배틀로얄인지 킬내기인지. 같은 스크림 모델을 쓰지만 읽는 법이 다르다. */
  mode: "BATTLE_ROYALE" | "KILL_MATCH" | "FREE_MATCH";
  /** 스크림 ID — 방이 지워진 뒤에도 남는 고유 값 */
  scrimId: string;
  /** 방이 지워졌으면 null. 방 화면으로 이어 줄 수 없다 */
  roomId: string | null;
  roomName: string;
  pubgPlatform: "STEAM" | "KAKAO" | null;
  teamName: string;
  finalRank: number | null;
  totalTeams: number;
  totalPoints: number;
  totalKills: number;
  totalDeaths: number;
  rounds: number;
  completedAt: string | null;
  /** 킬내기 승부 방식. `COOP` 이면 벽킬내기(협동)다. */
  killMatchWinRule?: string | null;
  /** 벽킬내기 결과 — 목표 달성 SUCCESS, 미달 FAIL, 진행 중이면 null */
  coopOutcome?: "SUCCESS" | "FAIL" | null;
  /** 벽킬내기 — 모든 스쿼드 합산 점수 */
  coopTotalPoints?: number;
  /** 벽킬내기 — 목표 점수 */
  coopTargetPoints?: number | null;
}

/** 전적 요약을 나누는 모드 */
export type PubgStatsMode = "ALL" | "BATTLE_ROYALE" | "KILL_MATCH" | "COOP";

/** 한 사람의 판 기록을 모은 요약. 세부 스탯은 저장하기 전 판만 있으면 null */
export interface PubgPlayerStats {
  games: number;
  wins: number;
  top10: number;
  averageRank: number | null;
  kills: number;
  deaths: number;
  assists: number;
  kd: number | null;
  kda: number | null;
  averageDamage: number | null;
  averageKills: number | null;
  averageAssists: number | null;
  averageKnocks: number | null;
  averageSurvivedSec: number | null;
  mostKills: number;
  headshotRate: number | null;
  longestKill: number | null;
  averageRevives: number | null;
  averageMoveDistance: number | null;
}

/** 판 하나에서 한 사람이 낸 기록 */
export interface PubgScrimMatchPlayer {
  userId: string | null;
  /** 사이트 닉네임. 모르면 PUBG 닉네임 */
  name: string;
  playerName: string;
  isMe: boolean;
  kills: number;
  assists: number;
  knocks: number;
  damage: number;
  died: boolean;
  survivedSec: number;
  headshotKills: number | null;
  longestKill: number | null;
  revives: number | null;
  heals: number | null;
  boosts: number | null;
  moveDistance: number | null;
  killPlace: number | null;
}

/** 내전 안의 판 하나 */
export interface PubgScrimMatch {
  id: string;
  /** 내 팀이 치른 순서(1부터) */
  no: number;
  mapName: string | null;
  startedAt: string | null;
  durationSec: number | null;
  teamCount: number | null;
  placement: number;
  teamKills: number;
  teamDeaths: number;
  points: number;
  breakdown: { kill: number; placement: number; death: number };
  me: PubgScrimMatchPlayer | null;
  players: PubgScrimMatchPlayer[];
}

export interface PubgScrimMatchesResponse {
  teamName: string;
  matches: PubgScrimMatch[];
}

export interface PubgHistoryResponse {
  /** 전적 화면 머리 — 이름과 편성 등급(1~9티어) */
  profile?: {
    id: string;
    username: string;
    avatar: string | null;
    playerName: string | null;
    platform: "STEAM" | "KAKAO" | null;
    nexusTier: string | null;
    /** 등급 안 상·중·하. 배린이·산정 전은 null */
    nexusBand?: import("@nexus/types").PubgTierBand | null;
    /** 판수가 모자라 보수적으로 잡은 등급 */
    provisional?: boolean;
    /** 편성 점수 — 운영자(관리자·부운영자)에게만 온다 */
    nexusScore: number | null;
    tierSampleSize: number | null;
  } | null;
  /** 모드별 전적 요약 */
  stats?: Record<PubgStatsMode, PubgPlayerStats>;
  /** 6각형 능력치. 숫자(`value`)는 운영자에게만 실린다. 계정이 없으면 null */
  abilities?: import("@nexus/types").PubgAbility[] | null;
  items: PubgHistoryItem[];
  summary: {
    scrimCount: number;
    killMatchCount: number;
    averageScrimRank: number | null;
    averageKillsPerRound: number | null;
    killMatchWins: number;
    /** 벽킬내기(협동) 판수·성공·실패. 겨루기 킬내기 집계(`killMatch*`)에는 들어가지 않는다. */
    coopKillMatchCount?: number;
    coopKillMatchSuccesses?: number;
    coopKillMatchFails?: number;
  };
  /**
   * 대표 계정의 공식 시즌 지표(평균 딜량·KDA·생존 시간의 재료).
   * 등록한 계정이 없으면 null. 처음 열면 `stats` 가 비어 있고 서버가 뒤에서 받아 온다.
   */
  season?: {
    playerName: string;
    officialTier: string | null;
    stats: import("@nexus/types").PubgSeasonStats | null;
    syncedAt: string | null;
  } | null;
}

/** 배그 내전 기록 검색 결과 */
export interface PubgPlayerSearchResult {
  userId: string;
  username: string;
  avatar: string | null;
  /** 대표(또는 검색어와 일치한) PUBG 계정. 본인이 게임 계정 공개를 껐으면 null */
  pubgAccount: {
    playerName: string;
    platform: "STEAM" | "KAKAO" | null;
    pubgTier: string | null;
    nexusTier: string | null;
  } | null;
  /** 상대가 내전 전적을 공개하지 않는다 */
  historyHidden: boolean;
}

export const pubgApi = {
  getAccounts: async () => {
    const response = await apiClient.get("/pubg/accounts");
    return response.data;
  },

  /**
   * 등록 전 닉네임 확인. 계정 존재·플레이 플랫폼·중복 등록 여부를 돌려준다.
   * PUBG 전역 예산(10 req/분)을 쓰므로 타이핑마다 부르지 않는다.
   */
  lookupPlayer: async (playerName: string) => {
    const response = await apiClient.post("/pubg/accounts/lookup", {
      playerName,
    });
    return response.data as PubgPlayerLookupResult;
  },

  registerAccount: async (data: { playerName: string }) => {
    const response = await apiClient.post("/pubg/accounts", data);
    return response.data;
  },

  deleteAccount: async (accountId: string) => {
    await apiClient.delete(`/pubg/accounts/${accountId}`);
  },

  /**
   * 배그 내전 기록 검색 — 닉네임 또는 PUBG 닉네임으로 NEXUS 유저를 찾는다.
   * PUBG API 예산을 쓰지 않는 DB 검색이다. 2자 이상.
   */
  searchPlayers: async (q: string, limit = 10) => {
    const response = await apiClient.get("/pubg/search", {
      params: { q, limit },
    });
    return response.data as PubgPlayerSearchResult[];
  },

  /** 배그 전적 — 스크림 참가 이력 + 킬내기 결과. 남의 전적은 공개한 경우만(403 이면 비공개) */
  getHistory: async (userId: string) => {
    const response = await apiClient.get(`/pubg/history/${userId}`);
    return response.data as PubgHistoryResponse;
  },

  /**
   * 티어표 — 대표 배그 계정이 있는 모두의 등급 카드.
   * 운영자(관리자·부운영자)는 편성 점수가 실린 쪽을 부른다.
   */
  getTierTable: async (staff: boolean) => {
    const response = await apiClient.get(
      staff ? "/admin/pubg/tier-table" : "/pubg/tier-table",
    );
    return response.data as import("@nexus/types").PubgPlayerCard[];
  },

  /** 등급 카드 — 대기실 카드가 참가자들의 상중하·내전 기록을 한 번에 읽는다 */
  getCards: async (userIds: string[]) => {
    const response = await apiClient.get("/pubg/cards", {
      params: { ids: userIds.join(",") },
    });
    return response.data as import("@nexus/types").PubgPlayerCard[];
  },

  /** 내전 하나의 판 목록과 팀원 기록 — 방이 지워진 내전도 열린다 */
  getScrimMatches: async (userId: string, scrimId: string) => {
    const response = await apiClient.get(
      `/pubg/history/${userId}/scrims/${scrimId}`,
    );
    return response.data as PubgScrimMatchesResponse;
  },

  /** 공식 PUBG 랭크 스냅샷 갱신. NEXUS 편성 등급과 다른 값이다. */
  syncRank: async (accountId: string) => {
    const response = await apiClient.post(
      `/pubg/accounts/${accountId}/rank-sync`,
    );
    return response.data;
  },

  /** 편성 점수 자동 산정. 본인이 넣은 점수는 덮지 않는다. */
  recomputeBalance: async (accountId: string) => {
    const response = await apiClient.post(
      `/pubg/accounts/${accountId}/recompute-balance`,
    );
    return response.data;
  },

  getTierHistory: async (accountId: string) => {
    const response = await apiClient.get(
      `/pubg/accounts/${accountId}/tier-history`,
    );
    return response.data as {
      id: string;
      previousTier: string | null;
      newTier: string | null;
      source: "NONE" | "SELF" | "ADMIN" | "AUTO";
      note: string | null;
      createdAt: string;
    }[];
  },

  setPrimary: async (accountId: string) => {
    const response = await apiClient.patch(
      `/pubg/accounts/${accountId}/primary`,
    );
    return response.data;
  },

  updateScore: async (
    accountId: string,
    data: {
      combatScore: number;
      iglScore: number;
      teamplayScore: number;
      consistencyScore: number;
      experienceScore: number;
    },
  ) => {
    const response = await apiClient.patch(
      `/pubg/accounts/${accountId}/score`,
      data,
    );
    return response.data;
  },
};

/** 배틀로얄 스크림 — 라운드 진행·결과 입력·누적 리더보드 */
export const scrimApi = {
  getScrim: async (roomId: string) => {
    const response = await apiClient.get(`/rooms/${roomId}/scrim`);
    return response.data;
  },

  /**
   * 팀장 준비 토글. 전원이 준비되면 서버가 그 자리에서 경기를 시작한다.
   */
  toggleReady: async (roomId: string) => {
    const response = await apiClient.post(`/rooms/${roomId}/scrim/ready`);
    return response.data;
  },

  createScrim: async (
    roomId: string,
    data: {
      totalRounds?: number;
      pointRule?: {
        placementPoints: number[];
        killPoints: number;
        deathPoints?: number;
        /** 벽킬내기 — 맵별 치킨·사람별 사망 감점·탑텐 면제 */
        chickenPointsByMap?: Record<string, number>;
        deathPointsByUser?: Record<string, number>;
        top10SurvivorNoDeathPenalty?: boolean;
      };
    },
  ) => {
    const response = await apiClient.post(`/rooms/${roomId}/scrim`, data);
    return response.data;
  },

  /** 자동 수집을 쓸 수 있는 상태인지. 버튼을 띄울지 판단한다. */
  getCollectorState: async (roomId: string) => {
    const response = await apiClient.get(`/rooms/${roomId}/scrim/collector`);
    return response.data as { enabled: boolean };
  },

  /**
   * 라운드 결과를 인게임 기록에서 찾아 채운다.
   * 못 찾으면 아무것도 쓰지 않고 이유를 돌려준다.
   */
  collectRound: async (roomId: string, roundNumber: number) => {
    const response = await apiClient.post(
      `/rooms/${roomId}/scrim/rounds/${roundNumber}/collect`,
    );
    return response.data as
      | { matched: true; matchId: string; teamsFilled: number }
      | {
          matched: false;
          reason: string;
          message: string;
          /** 쿨다운에 걸렸을 때만 온다. 남은 초. */
          retryAfterSec?: number;
        };
  },

  startRound: async (roomId: string, roundNumber: number) => {
    const response = await apiClient.post(
      `/rooms/${roomId}/scrim/rounds/${roundNumber}/start`,
    );
    return response.data;
  },

  /**
   * 라운드 결과 입력. 자동 매칭이 붙기 전에는 유일한 경로이고,
   * 붙은 뒤에도 실패했을 때의 보험으로 남는다(커스텀 매치 기록은 2주 보존).
   */
  submitRoundResult: async (
    roomId: string,
    roundNumber: number,
    data: {
      pubgMatchId?: string;
      results: {
        teamId: string;
        placement: number;
        kills: number;
        /** 죽은 팀원 수. 킬내기는 감점이라 점수에 들어간다. */
        deaths?: number;
        damage?: number;
      }[];
    },
  ) => {
    const response = await apiClient.post(
      `/rooms/${roomId}/scrim/rounds/${roundNumber}/result`,
      data,
    );
    return response.data;
  },

  updatePointRule: async (
    roomId: string,
    rule: {
      placementPoints: number[];
      killPoints: number;
      deathPoints?: number;
    },
  ) => {
    const response = await apiClient.patch(
      `/rooms/${roomId}/scrim/point-rule`,
      rule,
    );
    return response.data;
  },

  /** 킬내기 수기 결과 — 판이 끝나자마자 적는다. PUBG 기록이 오면 바뀐다 */
  addProvisional: async (
    roomId: string,
    data: { teamId?: string; placement: number; kills: number; deaths: number },
  ) => {
    const response = await apiClient.post(
      `/rooms/${roomId}/scrim/provisional`,
      data,
    );
    return response.data;
  },
  /** 같이 적는 수기 판 — 작성 중인 값과 올린 사람 표시 */
  getProvisionalDraft: async (roomId: string) => {
    const response = await apiClient.get(
      `/rooms/${roomId}/scrim/provisional/draft`,
    );
    return response.data;
  },
  /** 한 칸 고치기 — 같은 방 사람 화면에 바로 보인다 */
  patchProvisionalDraft: async (
    roomId: string,
    data: {
      teamId?: string;
      placement?: number;
      clearPlacement?: boolean;
      playerUserId?: string;
      kills?: number;
      died?: boolean;
      damage?: number;
    },
  ) => {
    const response = await apiClient.patch(
      `/rooms/${roomId}/scrim/provisional/draft`,
      data,
    );
    return response.data;
  },
  clearProvisionalDraft: async (roomId: string, teamId?: string) => {
    const response = await apiClient.delete(
      `/rooms/${roomId}/scrim/provisional/draft`,
      { params: teamId ? { teamId } : undefined },
    );
    return response.data;
  },
  /** 올리기 — 작성 중인 판을 점수에 올린다 */
  submitProvisionalDraft: async (roomId: string, teamId?: string) => {
    const response = await apiClient.post(
      `/rooms/${roomId}/scrim/provisional/draft/submit`,
      teamId ? { teamId } : {},
    );
    return response.data;
  },
  /** 올린 수기 판 다시 열기 */
  editProvisional: async (roomId: string, roundNumber: number) => {
    const response = await apiClient.post(
      `/rooms/${roomId}/scrim/provisional/${roundNumber}/edit`,
    );
    return response.data;
  },
  removeProvisional: async (roomId: string, roundNumber: number) => {
    const response = await apiClient.delete(
      `/rooms/${roomId}/scrim/provisional/${roundNumber}`,
    );
    return response.data;
  },
  /** 킬내기 팀장 「마지막 판 끝남」 — 제한시간 뒤 */
  markFinished: async (roomId: string) => {
    const response = await apiClient.post(`/rooms/${roomId}/scrim/finished`);
    return response.data;
  },
  completeScrim: async (roomId: string) => {
    const response = await apiClient.post(`/rooms/${roomId}/scrim/complete`);
    return response.data;
  },
};

// 클랜 관련 API
/**
 * 친구 내전 초대. 받은 초대는 친구창 "대기" 탭과 왼쪽 아래 팝업에 뜬다.
 * 유효한 초대가 있으면 비공개 방 비밀번호 없이 들어갈 수 있다.
 */
export const roomInviteApi = {
  invite: async (roomId: string, friendId: string) => {
    const response = await apiClient.post(`/room-invites/${roomId}`, {
      friendId,
    });
    return response.data;
  },

  getReceived: async () => {
    const response = await apiClient.get("/room-invites");
    return response.data;
  },

  decline: async (roomId: string) => {
    const response = await apiClient.delete(`/room-invites/${roomId}`);
    return response.data;
  },
};

export const clanApi = {
  getClans: async (params?: {
    gameTitle?: "LOL" | "PUBG";
    search?: string;
    isRecruiting?: boolean;
    minTier?: string;
    recruitRoles?: string;
    sort?: string;
  }) => {
    const response = await apiClient.get("/clans", { params });
    return response.data;
  },

  getClan: async (clanId: string) => {
    const response = await apiClient.get(`/clans/${clanId}`);
    return response.data;
  },

  getDiscordStats: async (clanId: string) => {
    const response = await apiClient.get(`/clans/${clanId}/discord-stats`);
    return response.data as {
      available: boolean;
      guildId?: string;
      guildName?: string;
      memberCount?: number;
      onlineCount?: number;
      checkedAt: string;
    };
  },

  getMyClan: async (gameTitle: "LOL" | "PUBG" = "LOL") => {
    const response = await apiClient.get("/clans/my", {
      params: { gameTitle },
    });
    return response.data;
  },

  createClan: async (data: {
    gameTitle: "LOL" | "PUBG";
    name: string;
    tag: string;
    description?: string;
    isRecruiting?: boolean;
    minTier?: string;
    accentColor?: string;
    recruitRoles?: string[];
  }) => {
    const response = await apiClient.post("/clans", data);
    return response.data;
  },

  updateClan: async (
    clanId: string,
    data: {
      name?: string;
      description?: string;
      isRecruiting?: boolean;
      maxMembers?: number;
      minTier?: string;
      discord?: string | null;
      accentColor?: string;
      recruitRoles?: string[];
      officerCanManageSettings?: boolean;
      officerCanManageMembers?: boolean;
      officerCanManageAnnouncements?: boolean;
      officerCanManageInvitations?: boolean;
    },
  ) => {
    const response = await apiClient.patch(`/clans/${clanId}`, data);
    return response.data;
  },

  /** 클랜 로고 업로드 → { logo } 반환 */
  uploadClanLogo: async (clanId: string, file: File) => {
    const formData = new FormData();
    formData.append("image", file);
    const response = await apiClient.post(`/clans/${clanId}/logo`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return response.data as { logo: string };
  },

  /** 클랜 배너 업로드 → { banner } 반환 */
  uploadClanBanner: async (clanId: string, file: File) => {
    const formData = new FormData();
    formData.append("image", file);
    const response = await apiClient.post(`/clans/${clanId}/banner`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return response.data as { banner: string };
  },

  deleteClan: async (clanId: string) => {
    const response = await apiClient.delete(`/clans/${clanId}`);
    return response.data;
  },

  joinClan: async (clanId: string) => {
    const response = await apiClient.post(`/clans/${clanId}/join`);
    return response.data;
  },

  leaveClan: async (clanId: string) => {
    const response = await apiClient.post(`/clans/${clanId}/leave`);
    return response.data;
  },

  kickMember: async (clanId: string, userId: string) => {
    // 컨트롤러: DELETE /clans/:id/members/:memberId
    const response = await apiClient.delete(
      `/clans/${clanId}/members/${userId}`,
    );
    return response.data;
  },

  updateMemberRole: async (
    clanId: string,
    userId: string,
    role: "OWNER" | "OFFICER" | "MEMBER",
  ) => {
    const response = await apiClient.patch(
      `/clans/${clanId}/members/${userId}/role`,
      {
        role,
      },
    );
    return response.data;
  },

  transferOwnership: async (clanId: string, newOwnerId: string) => {
    // 컨트롤러: POST /clans/:id/transfer-ownership
    const response = await apiClient.post(
      `/clans/${clanId}/transfer-ownership`,
      {
        newOwnerId,
      },
    );
    return response.data;
  },

  // cursor 기반 페이지네이션으로 변경
  getChatMessages: async (clanId: string, cursor?: string, limit = 50) => {
    const response = await apiClient.get(`/clans/${clanId}/messages`, {
      params: { cursor, limit },
    });
    return response.data as { messages: any[]; nextCursor: string | null };
  },

  deleteChatMessage: async (clanId: string, messageId: string) => {
    const response = await apiClient.delete(
      `/clans/${clanId}/messages/${messageId}`,
    );
    return response.data;
  },

  // 공지사항
  getAnnouncements: async (clanId: string) => {
    const response = await apiClient.get(`/clans/${clanId}/announcements`);
    return response.data;
  },

  createAnnouncement: async (clanId: string, content: string) => {
    const response = await apiClient.post(`/clans/${clanId}/announcements`, {
      content,
    });
    return response.data;
  },

  deleteAnnouncement: async (clanId: string, announcementId: string) => {
    const response = await apiClient.delete(
      `/clans/${clanId}/announcements/${announcementId}`,
    );
    return response.data;
  },

  unpinAnnouncement: async (clanId: string, announcementId: string) => {
    const response = await apiClient.patch(
      `/clans/${clanId}/announcements/${announcementId}/unpin`,
      {},
    );
    return response.data;
  },

  // 초대/가입 요청
  inviteUser: async (clanId: string, inviteeId: string) => {
    const response = await apiClient.post(`/clans/${clanId}/invite`, {
      inviteeId,
    });
    return response.data;
  },

  getSentInvitations: async (clanId: string) => {
    const response = await apiClient.get(`/clans/${clanId}/invitations/sent`);
    return response.data;
  },

  cancelInvitation: async (clanId: string, invitationId: string) => {
    const response = await apiClient.delete(
      `/clans/${clanId}/invitations/${invitationId}`,
    );
    return response.data;
  },

  generateInviteCode: async (clanId: string) => {
    const response = await apiClient.post(`/clans/${clanId}/invite-code`);
    return response.data as { code: string; expiresAt: string };
  },

  requestToJoin: async (clanId: string) => {
    const response = await apiClient.post(`/clans/${clanId}/request-join`);
    return response.data;
  },

  joinByCode: async (code: string) => {
    const response = await apiClient.post("/clans/join-by-code", { code });
    return response.data;
  },

  getMyInvitations: async () => {
    const response = await apiClient.get("/clans/invitations/my");
    return response.data;
  },

  resolveInvitation: async (invitationId: string, accept: boolean) => {
    const response = await apiClient.post(
      `/clans/invitations/${invitationId}/resolve`,
      { accept },
    );
    return response.data;
  },

  getPendingJoinRequests: async (clanId: string) => {
    const response = await apiClient.get(`/clans/${clanId}/join-requests`);
    return response.data;
  },

  /** 내가 오너·운영진인 클랜들에 들어온 가입 요청 (친구창) */
  getManagedJoinRequests: async () => {
    const response = await apiClient.get("/clans/join-requests/managed");
    return response.data;
  },

  resolveJoinRequest: async (
    clanId: string,
    requestId: string,
    accept: boolean,
  ) => {
    const response = await apiClient.post(
      `/clans/${clanId}/join-requests/${requestId}/resolve`,
      { accept },
    );
    return response.data;
  },

  // 활동 로그
  getActivityLogs: async (clanId: string, cursor?: string, limit = 20) => {
    const response = await apiClient.get(`/clans/${clanId}/activity-logs`, {
      params: { cursor, limit },
    });
    return response.data as { logs: any[]; nextCursor: string | null };
  },

  // 통계
  getClanStats: async (clanId: string) => {
    const response = await apiClient.get(`/clans/${clanId}/stats`);
    return response.data;
  },
};

// 커뮤니티 관련 API
export const communityApi = {
  getPosts: async (params?: {
    gameTitle?: GameTitle;
    category?: string;
    boardId?: string;
    boardSlug?: string;
    limit?: number;
    offset?: number;
    sortBy?: string;
    search?: string;
    tag?: string; // 태그 필터
  }) => {
    const response = await apiClient.get("/community/posts", { params });
    return response.data;
  },

  getPost: async (postId: string) => {
    const response = await apiClient.get(`/community/posts/${postId}`);
    return response.data;
  },

  createPost: async (data: {
    title: string;
    content: string;
    contentFormat?: "MARKDOWN" | "RICHTEXT";
    contentJson?: unknown;
    boardId?: string;
    /** 작성 화면의 게임. 게시판이 다른 게임의 것이면 서버가 거부한다 */
    gameTitle?: GameTitle;
    category?: "NOTICE" | "FREE" | "TIP" | "QNA";
    tags?: string[];
  }) => {
    const response = await apiClient.post("/community/posts", data);
    return response.data;
  },

  updatePost: async (
    postId: string,
    data: {
      title?: string;
      content?: string;
      contentFormat?: "MARKDOWN" | "RICHTEXT";
      contentJson?: unknown;
      tags?: string[];
    },
  ) => {
    const response = await apiClient.patch(`/community/posts/${postId}`, data);
    return response.data;
  },

  getPopularTags: async (
    limit = 20,
    gameTitle?: GameTitle,
  ): Promise<{ name: string; count: number }[]> => {
    const response = await apiClient.get("/community/tags/popular", {
      params: { limit, gameTitle },
    });
    return response.data;
  },

  // 게시글 본문 이미지 업로드 → { url } 반환
  uploadImage: async (file: File): Promise<{ url: string }> => {
    const formData = new FormData();
    formData.append("image", file);
    const response = await apiClient.post("/community/images", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return response.data;
  },

  deletePost: async (postId: string) => {
    const response = await apiClient.delete(`/community/posts/${postId}`);
    return response.data;
  },

  togglePin: async (postId: string) => {
    const response = await apiClient.post(`/community/posts/${postId}/pin`);
    return response.data;
  },

  createComment: async (
    postId: string,
    data: { content: string; parentId?: string },
  ) => {
    const response = await apiClient.post(
      `/community/posts/${postId}/comments`,
      data,
    );
    return response.data;
  },

  updateComment: async (commentId: string, content: string) => {
    const response = await apiClient.patch(`/community/comments/${commentId}`, {
      content,
    });
    return response.data;
  },

  deleteComment: async (commentId: string) => {
    const response = await apiClient.delete(`/community/comments/${commentId}`);
    return response.data;
  },

  likePost: async (postId: string) => {
    const response = await apiClient.post(`/community/posts/${postId}/like`);
    return response.data;
  },

  unlikePost: async (postId: string) => {
    const response = await apiClient.delete(`/community/posts/${postId}/like`);
    return response.data;
  },

  hasLikedPost: async (postId: string) => {
    const response = await apiClient.get(`/community/posts/${postId}/liked`);
    return response.data;
  },

  getCommentLikedStatus: async (
    commentIds: string[],
  ): Promise<Record<string, boolean>> => {
    const response = await apiClient.post("/community/comments/liked-status", {
      commentIds,
    });
    return response.data;
  },

  likeComment: async (commentId: string) => {
    const response = await apiClient.post(
      `/community/comments/${commentId}/like`,
    );
    return response.data;
  },

  unlikeComment: async (commentId: string) => {
    const response = await apiClient.delete(
      `/community/comments/${commentId}/like`,
    );
    return response.data;
  },

  hasLikedComment: async (commentId: string) => {
    const response = await apiClient.get(
      `/community/comments/${commentId}/liked`,
    );
    return response.data;
  },

  bookmarkPost: async (postId: string) => {
    const response = await apiClient.post(
      `/community/posts/${postId}/bookmark`,
    );
    return response.data;
  },

  unbookmarkPost: async (postId: string) => {
    const response = await apiClient.delete(
      `/community/posts/${postId}/bookmark`,
    );
    return response.data;
  },

  hasBookmarkedPost: async (postId: string) => {
    const response = await apiClient.get(
      `/community/posts/${postId}/bookmarked`,
    );
    return response.data;
  },

  getBookmarks: async (limit = 20, offset = 0) => {
    const response = await apiClient.get("/community/bookmarks", {
      params: { limit, offset },
    });
    return response.data;
  },

  reportPost: async (
    postId: string,
    data: { reason: string; description: string },
  ) => {
    const response = await apiClient.post("/community/reports", {
      postId,
      ...data,
    });
    return response.data;
  },

  reportComment: async (
    commentId: string,
    data: { reason: string; description: string },
  ) => {
    const response = await apiClient.post("/community/reports", {
      commentId,
      ...data,
    });
    return response.data;
  },
};

// 게시판(Board) 타입
export interface Board {
  id: string;
  slug: string;
  gameTitle?: GameTitle | null;
  name: string;
  fullName: string | null;
  description: string | null;
  iconName: string | null;
  color: string | null;
  order: number;
  isActive: boolean;
  isHidden: boolean;
  writeRole: "USER" | "MODERATOR" | "ADMIN" | null;
  createdAt: string;
  updatedAt: string;
  _count?: { posts: number };
}

export interface BoardInput {
  gameTitle?: GameTitle | null;
  name: string;
  slug?: string;
  fullName?: string | null;
  description?: string | null;
  iconName?: string | null;
  color?: string | null;
  order?: number;
  writeRole?: "USER" | "MODERATOR" | "ADMIN" | null;
  isActive?: boolean;
  isHidden?: boolean;
}

// 게시판 API
export const boardApi = {
  // 공개: 활성 게시판 목록
  list: async (gameTitle?: GameTitle): Promise<Board[]> => {
    const response = await apiClient.get("/boards", { params: { gameTitle } });
    return response.data;
  },
  // 관리자: 전체 목록 (숨김/비활성 포함, 글 수 포함)
  listForAdmin: async (): Promise<Board[]> => {
    const response = await apiClient.get("/boards/admin");
    return response.data;
  },
  create: async (data: BoardInput): Promise<Board> => {
    const response = await apiClient.post("/boards", data);
    return response.data;
  },
  update: async (id: string, data: Partial<BoardInput>): Promise<Board> => {
    const response = await apiClient.patch(`/boards/${id}`, data);
    return response.data;
  },
  remove: async (id: string) => {
    const response = await apiClient.delete(`/boards/${id}`);
    return response.data;
  },
  reorder: async (items: Array<{ id: string; order: number }>) => {
    const response = await apiClient.patch("/boards/admin/reorder", { items });
    return response.data;
  },
};

// 평판/신고 관련 API
/** 칭찬 창을 띄울 경기 (GET /reputation/commendations/pending) */
export interface PendingCommendation {
  matchId: string;
  completedAt: string;
  roomName: string | null;
  gameNumber: number | null;
  players: {
    userId: string;
    username: string;
    avatar: string | null;
    teamSlot: string;
    teamName: string;
    role: string | null;
    championName: string | null;
    isTeammate: boolean;
  }[];
}

export const reputationApi = {
  /** 아직 칭찬 창을 안 끝낸 가장 최근 경기. 없으면 null */
  getPendingCommendation: async (): Promise<PendingCommendation | null> => {
    const response = await apiClient.get("/reputation/commendations/pending");
    return response.data || null;
  },

  /** 칭찬 제출 — 빈 목록이면 건너뛰기 */
  submitCommendations: async (data: {
    matchId: string;
    commendations: { targetUserId: string; tags: string[] }[];
  }) => {
    const response = await apiClient.post("/reputation/commendations", data);
    return response.data;
  },

  rateUser: async (data: {
    targetUserId: string;
    matchId: string;
    skillRating: number;
    attitudeRating: number;
    communicationRating: number;
    comment?: string;
  }) => {
    const response = await apiClient.post("/reputation/ratings", data);
    return response.data;
  },

  getUserRatings: async (userId: string, limit = 10) => {
    const response = await apiClient.get(
      `/reputation/users/${userId}/ratings`,
      {
        params: { limit },
      },
    );
    return response.data;
  },

  getUserStats: async (
    userId: string,
  ): Promise<{
    totalRatings: number;
    averageSkill: number;
    averageAttitude: number;
    averageCommunication: number;
    overallAverage: number;
    /** 평판 표시는 칭찬으로 바뀌었다 — 받은 칭찬 수와 많이 받은 태그 */
    commendations?: CommendationSummary;
  }> => {
    const response = await apiClient.get(`/reputation/users/${userId}/stats`);
    return response.data;
  },

  reportUser: async (data: {
    targetUserId: string;
    matchId?: string;
    /** 클랜 채팅 메시지 신고 시 메시지 ID */
    clanChatMessageId?: string;
    reason: "TOXICITY" | "AFK" | "GRIEFING" | "CHEATING" | "OTHER";
    description: string;
  }) => {
    const response = await apiClient.post("/reputation/reports", data);
    return response.data;
  },
};

// 친구 관련 API
export const friendApi = {
  getFriends: async () => {
    const response = await apiClient.get("/friends");
    return response.data;
  },

  getPendingRequests: async () => {
    const response = await apiClient.get("/friends/requests/pending");
    return response.data;
  },

  getSentRequests: async () => {
    const response = await apiClient.get("/friends/requests/sent");
    return response.data;
  },

  sendRequest: async (targetUserId: string) => {
    const response = await apiClient.post(`/friends/requests/${targetUserId}`);
    return response.data;
  },

  acceptRequest: async (friendshipId: string) => {
    const response = await apiClient.post(
      `/friends/requests/${friendshipId}/accept`,
    );
    return response.data;
  },

  rejectRequest: async (friendshipId: string) => {
    const response = await apiClient.post(
      `/friends/requests/${friendshipId}/reject`,
    );
    return response.data;
  },

  cancelRequest: async (friendshipId: string) => {
    const response = await apiClient.delete(
      `/friends/requests/${friendshipId}`,
    );
    return response.data;
  },

  removeFriend: async (friendId: string) => {
    const response = await apiClient.delete(`/friends/${friendId}`);
    return response.data;
  },

  blockUser: async (targetUserId: string) => {
    const response = await apiClient.post(`/friends/block/${targetUserId}`);
    return response.data;
  },

  unblockUser: async (targetUserId: string) => {
    const response = await apiClient.delete(`/friends/block/${targetUserId}`);
    return response.data;
  },

  getBlockedUsers: async () => {
    const response = await apiClient.get("/friends/blocked");
    return response.data;
  },

  getFriendshipStatus: async (targetUserId: string) => {
    const response = await apiClient.get(`/friends/status/${targetUserId}`);
    return response.data;
  },

  getStats: async () => {
    const response = await apiClient.get("/friends/stats");
    return response.data;
  },
};

// 온라인 상태 관련 API
export const presenceApi = {
  getMyStatus: async () => {
    const response = await apiClient.get("/presence/me");
    return response.data;
  },

  updateMyStatus: async (status: "ONLINE" | "AWAY") => {
    const response = await apiClient.put("/presence/me", { status });
    return response.data;
  },

  getUserStatus: async (userId: string) => {
    const response = await apiClient.get(`/presence/user/${userId}`);
    return response.data;
  },

  getFriendsStatuses: async () => {
    const response = await apiClient.get("/presence/friends");
    return response.data;
  },

  /** 클랜원 접속 상태(클랜원만) — 친구 상태와 같은 모양 */
  getClanMemberStatuses: async (clanId: string) => {
    const response = await apiClient.get(`/presence/clan/${clanId}`);
    return response.data;
  },
};

// 알림 관련 API
/** 운영자 모달 공지 — 알림 중 data.popup 이 붙은 것 */
export type PopupNotice = {
  id: string;
  title: string;
  message: string;
  link: string | null;
  createdAt: string;
};

/** 메달 원장 한 줄 (서버 MedalLedger) */
export interface MedalHistoryItem {
  id: string;
  amount: number;
  balanceAfter: number;
  reason: string;
  createdAt: string;
  sourceId: string | null;
  retro: boolean;
  metadata: Record<string, unknown> | null;
}

/** 메달 요약 (GET /medals/me/summary) */
export interface MedalSummary {
  balance: number;
  /** 오늘(KST) 상한에 잡히는 사유로 받은 양과 하루 상한 */
  today: { earned: number; cap: number };
  /** 지금까지 받은 순합(회수 반영), 쓴 양(구매 − 환불) */
  earned: number;
  spent: number;
  byReason: { reason: string; amount: number }[];
}

/** 상점 진열 한 칸 — 상품 정의(@nexus/types) + 내 보유·장착 */
export interface ShopItemState {
  code: string;
  slot: CosmeticSlot;
  /** 지금 살 가격(관리자가 바꾼 가격·걸린 할인 반영) */
  price: number;
  /** 할인 전 가격 */
  basePrice?: number;
  /** 할인율(%) — 없으면 0 */
  discountPercent?: number;
  discountEndsAt?: string | null;
  rarity: "STARTER" | "COMMON" | "PREMIUM" | "RARE";
  onSale: boolean;
  /** 관리자가 바꾼 이름·설명 — null 이면 화면 기본 문구 */
  name?: string | null;
  description?: string | null;
  owned: boolean;
  equipped: boolean;
  /** 내가 고른 색(닉네임 글꼴, 색상 회전 도) — 안 골랐으면 null */
  tint?: NameTint | null;
}

/** 관리자 상점 관리 — 상품 한 줄(상품표 + 판매 현황) */
export interface AdminShopItem {
  code: string;
  slot: CosmeticSlot;
  price: number;
  basePrice: number;
  discountPercent: number;
  discountEndsAt: string | null;
  rarity: "STARTER" | "COMMON" | "PREMIUM" | "RARE";
  onSale: boolean;
  hidden: boolean;
  name: string | null;
  description: string | null;
  sortOrder: number;
  /** 관리자가 추가한 상품인가 (2단계) — 이것만 지울 수 있다 */
  custom: boolean;
  baseCode: string | null;
  media: CosmeticMedia | null;
  stats: {
    sold: number;
    medals: number;
    refunds: number;
    owners: number;
    granted: number;
    equipped: number;
  };
}

export interface AdminShopDiscount {
  id: string;
  name: string;
  percent: number;
  itemCodes: string[];
  startsAt: string;
  endsAt: string;
  active: boolean;
  createdAt: string;
  status: "LIVE" | "SCHEDULED" | "ENDED" | "OFF";
}

/** 관리자 상점 관리 (ADMIN) */
export const adminShopApi = {
  listItems: async (): Promise<AdminShopItem[]> =>
    (await apiClient.get("/shop/admin/items")).data,
  updateItem: async (
    code: string,
    patch: Partial<{
      name: string | null;
      description: string | null;
      price: number | null;
      rarity: AdminShopItem["rarity"] | null;
      onSale: boolean | null;
      hidden: boolean;
      sortOrder: number | null;
    }>,
  ) => (await apiClient.patch(`/shop/admin/items/${code}`, patch)).data,
  grant: async (userId: string, itemCode: string, memo: string) =>
    (await apiClient.post("/shop/admin/grant", { userId, itemCode, memo }))
      .data,
  revoke: async (userId: string, itemCode: string, memo: string) =>
    (await apiClient.post("/shop/admin/revoke", { userId, itemCode, memo }))
      .data,
  listDiscounts: async (): Promise<AdminShopDiscount[]> =>
    (await apiClient.get("/shop/admin/discounts")).data,
  createDiscount: async (input: {
    name: string;
    percent: number;
    itemCodes: string[];
    startsAt: string;
    endsAt: string;
  }) => (await apiClient.post("/shop/admin/discounts", input)).data,
  stopDiscount: async (id: string) =>
    (await apiClient.post(`/shop/admin/discounts/${id}/stop`)).data,
  /** 새 상품 추가 — 그림은 baseCode 또는 올린 파일(posterUrl 필수) */
  createItem: async (input: {
    slot: CosmeticSlot;
    name: string;
    description: string | null;
    price: number;
    rarity: AdminShopItem["rarity"];
    onSale: boolean;
    baseCode: string | null;
    videoUrl: string | null;
    mp4Url: string | null;
    posterUrl: string | null;
  }): Promise<AdminShopItem> =>
    (await apiClient.post("/shop/admin/items", input)).data,
  /** 묶음 목록·만들기·바꾸기 */
  listBundles: async (): Promise<AdminShopBundle[]> =>
    (await apiClient.get("/shop/admin/bundles")).data,
  createBundle: async (input: {
    name: string;
    description: string | null;
    itemCodes: string[];
    percent: number;
    onSale: boolean;
  }) => (await apiClient.post("/shop/admin/bundles", input)).data,
  updateBundle: async (
    id: string,
    patch: Partial<{
      name: string;
      description: string | null;
      itemCodes: string[];
      percent: number;
      onSale: boolean;
      sortOrder: number;
    }>,
  ) => (await apiClient.patch(`/shop/admin/bundles/${id}`, patch)).data,
  /** 관리자 상품 지우기(가진 사람이 없을 때만) */
  deleteItem: async (code: string) =>
    (await apiClient.delete(`/shop/admin/items/${code}`)).data,
  /** 상품 파일 올리기 — video: WebM, mp4: MP4, image: WebP·PNG */
  uploadMedia: async (
    file: File,
    kind: "video" | "mp4" | "image",
  ): Promise<string> => {
    const form = new FormData();
    form.append("file", file);
    const res = await apiClient.post(`/shop/admin/media?kind=${kind}`, form, {
      headers: { "Content-Type": "multipart/form-data" },
      // 20MB 영상 — 기본 시간 제한보다 넉넉히
      timeout: 120_000,
    });
    return res.data.url;
  },
};

/** 장착 상태 — 자리별 코드 + 닉네임 글꼴에 고른 색(nameTint) */
export type CosmeticLoadoutState = Partial<Record<CosmeticSlot, string>> & {
  nameTint?: NameTint;
};

/** 상점 묶음(번들) — 이미 가진 상품을 뺀 내 기준 값 */
export interface ShopBundleView {
  id: string;
  name: string;
  description: string;
  percent: number;
  itemCodes: string[];
  /** 아직 안 가진(살) 상품 */
  remaining: string[];
  /** 이미 가진 상품 */
  owned: string[];
  /** 남은 상품의 할인 전 가격 합 */
  fullPrice: number;
  /** 낼 값 */
  price: number;
}

/** 관리자 묶음 목록 한 줄 */
export interface AdminShopBundle {
  id: string;
  name: string;
  description: string;
  itemCodes: string[];
  percent: number;
  onSale: boolean;
  sortOrder: number;
  createdAt: string;
  /** 아무것도 안 가진 사람 기준 값 */
  fullPrice: number;
  price: number;
  stats: { sold: number; medals: number };
}

/** 메달 상점 — 진열·구매·장착 */
export const shopApi = {
  /** 판매 중인 묶음 */
  getBundles: async (): Promise<ShopBundleView[]> =>
    (await apiClient.get("/shop/bundles")).data,
  /** 묶음 사기 — 본 가격과 다르면 409 */
  purchaseBundle: async (
    id: string,
    expectedPrice: number,
  ): Promise<{ balance: number; items: string[]; price: number }> =>
    (await apiClient.post(`/shop/bundles/${id}/purchase`, { expectedPrice }))
      .data,
  /** 상품 그림 정의(관리자가 추가한 상품 포함) — 로그인 없이 */
  catalog: async (): Promise<ShopCatalogEntry[]> =>
    (await apiClient.get("/shop/catalog")).data,
  getShop: async (): Promise<{
    balance: number;
    loadout: CosmeticLoadoutState;
    items: ShopItemState[];
  }> => {
    const response = await apiClient.get("/shop");
    return response.data;
  },

  /** 구매 — 기본으로 산 즉시 장착 */
  purchase: async (
    code: string,
    equip = true,
    /** 화면에서 본 가격 — 그 사이 바뀌었으면 서버가 409 로 거절한다 */
    expectedPrice?: number,
  ): Promise<{ balance: number; itemCode: string; equipped: boolean }> => {
    const response = await apiClient.post("/shop/purchase", {
      code,
      equip,
      expectedPrice,
    });
    return response.data;
  },

  /** 닉네임 글꼴 색·채도·밝기 고르기 — tint 가 null 이면 원래 색 */
  setNameTint: async (code: string, tint: NameTint | null) =>
    (await apiClient.put("/shop/name-tint", { code, tint })).data,

  /** 장착·해제 (code 가 null 이면 해제) */
  equip: async (
    slot: CosmeticSlot,
    code: string | null,
  ): Promise<CosmeticLoadoutState> => {
    const response = await apiClient.put("/shop/loadout", { slot, code });
    return response.data;
  },

  /** 여러 사람의 장착 상태 (로비 카드·프로필) */
  getLoadouts: async (
    userIds: string[],
  ): Promise<Record<string, CosmeticLoadoutState>> => {
    if (userIds.length === 0) return {};
    const response = await apiClient.get("/shop/loadouts", {
      params: { userIds: userIds.join(",") },
    });
    return response.data;
  },
};

/** 메달 — 잔액과 내역 (리텐션 기획서 7절) */
/** 출석 현황 (GET /medals/me/attendance) */
export interface AttendanceStatus {
  /** 오늘(KST) YYYY-MM-DD */
  today: string;
  checkedToday: boolean;
  /** 연속 출석 일수 — 오늘 안 했으면 어제까지 */
  streak: number;
  /** 이번 달 출석한 날 */
  monthDays: string[];
  reward: number;
  streakEvery: number;
  streakBonus: number;
  /** 다음 보너스까지 남은 날 (0 이면 오늘 받으면 보너스) */
  daysToBonus: number;
}

export const medalApi = {
  /** 출석 현황 */
  getAttendance: async (): Promise<AttendanceStatus> => {
    const response = await apiClient.get("/medals/me/attendance");
    return response.data;
  },

  /** 오늘 출석 — 이미 했으면 granted 0 */
  checkIn: async (): Promise<
    AttendanceStatus & { granted: number; bonus: number }
  > => {
    const response = await apiClient.post("/medals/me/attendance");
    return response.data;
  },

  getMine: async (): Promise<{ balance: number }> => {
    const response = await apiClient.get("/medals/me");
    return response.data;
  },

  /** 메달 화면 머리 — 잔액·오늘 받은 양/하루 상한·사유별 순합계 */
  getSummary: async (): Promise<MedalSummary> => {
    const response = await apiClient.get("/medals/me/summary");
    return response.data;
  },

  /** 최신순 내역. cursor 는 직전 응답의 nextCursor */
  getHistory: async (
    params: { cursor?: string; limit?: number } = {},
  ): Promise<{ items: MedalHistoryItem[]; nextCursor: string | null }> => {
    const response = await apiClient.get("/medals/me/history", { params });
    return response.data;
  },
};

/** 관리자 원장 한 줄 — 누구 원장인지 이름이 붙는다 (Task 17) */
export interface AdminMedalLedgerItem extends MedalHistoryItem {
  userId: string | null;
  user: { id: string; username: string; avatar: string | null } | null;
}

/** 관리자 사용자 메달 상세 (GET medals/admin/users/:id) */
export interface AdminMedalUser {
  user: {
    id: string;
    username: string;
    avatar: string | null;
    createdAt: string;
  };
  summary: MedalSummary;
  cosmetics: {
    loadout: CosmeticLoadoutState;
    items: {
      itemCode: string;
      slot: CosmeticSlot | null;
      source: string;
      acquiredAt: string;
      paid: number | null;
      equipped: boolean;
      refundable: boolean;
    }[];
  };
}

/** 관리자 메달 운영 — 원장 조회·사용자 상세·지급/회수·환불 (ADMIN, Task 17) */
/** 일괄 보상 지급 설정 — 받는 양 = base + perMatch × min(완주 경기 수, matchCap) */
export interface MedalCampaignInput {
  key: string;
  title: string;
  base: number;
  perMatch: number;
  matchCap: number;
  notify: boolean;
}

export interface MedalCampaignPreview {
  users: number;
  activeUsers: number;
  total: number;
  /** 모두에게 주는 기본 몫 합계 */
  baseTotal: number;
  /** 판당 몫 합계 */
  perMatchTotal: number;
  /** 셈에 들어간 완주 판 수 합계(상한 적용 전) */
  countedMatches: number;
  /** 판 수 상한에 걸린 사람 수 */
  cappedUsers: number;
  min: number;
  max: number;
  alreadyGranted: number;
  top: { username: string; matches: number; amount: number }[];
  /** 받는 사람 전체(많이 받는 순) */
  recipients: {
    userId: string;
    username: string;
    matches: number;
    amount: number;
  }[];
}

/** 스트리머 시청자 지급 설정 — 받는 양 = 기본 + 판당 × min(기간 안에 뛴 판 수, 상한) */
export interface StreamerViewerRewardInput extends MedalCampaignInput {
  streamerId: string;
  /** 방송 회차 시작일 (YYYY-MM-DD, KST 06시 기준) */
  from: string;
  /** 방송 회차 끝일 (포함) */
  to: string;
  /** 미리보기에서 체크를 푼 사람 */
  excludeUserIds?: string[];
}

export interface StreamerViewerRewardPreview {
  streamer: { id: string; username: string };
  /** 기간 안에 끝난 그 스트리머 방송 내전 수 */
  matches: number;
  users: number;
  payableUsers: number;
  total: number;
  alreadyGranted: number;
  recipients: {
    userId: string;
    username: string;
    /** 기간 안에 뛴 판 수 */
    matches: number;
    /** 참가한 방송 날 수 */
    sessions: number;
    amount: number;
    alreadyGranted: boolean;
    excluded: boolean;
  }[];
}

export const adminMedalApi = {
  ledger: async (params: {
    userId?: string;
    reason?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ items: AdminMedalLedgerItem[]; nextCursor: string | null }> => {
    const response = await apiClient.get("/medals/admin/ledger", { params });
    return response.data;
  },
  user: async (userId: string): Promise<AdminMedalUser> => {
    const response = await apiClient.get(`/medals/admin/users/${userId}`);
    return response.data;
  },
  /** 지급(양수)·회수(음수). requestId 는 화면이 한 번 만들어 재시도에도 같은 값을 쓴다 */
  adjust: async (body: {
    userId: string;
    amount: number;
    memo: string;
    requestId: string;
    allowNegative?: boolean;
  }) => {
    const response = await apiClient.post("/medals/admin/adjust", body);
    return response.data;
  },
  refund: async (body: { userId: string; itemCode: string; memo: string }) => {
    const response = await apiClient.post("/medals/admin/refund", body);
    return response.data as { balance: number; refunded: number };
  },
  /** 일괄 보상 지급 미리보기 — 쓰지 않는다 */
  campaignPreview: async (
    body: MedalCampaignInput,
  ): Promise<MedalCampaignPreview> =>
    (await apiClient.post("/medals/admin/campaign/preview", body)).data,
  /** 일괄 보상 지급 — 같은 이름표로 다시 눌러도 이미 받은 사람은 건너뛴다 */
  campaignRun: async (
    body: MedalCampaignInput,
  ): Promise<{
    granted: number;
    skipped: number;
    failed: number;
    total: number;
  }> =>
    (
      await apiClient.post("/medals/admin/campaign", body, {
        // 가입자 수백 명을 한 줄씩 기록한다 — 기본 시간 제한보다 넉넉히
        timeout: 300_000,
      })
    ).data,
  /** 스트리머 시청자 지급 미리보기 — 쓰지 않는다 */
  streamerRewardPreview: async (
    body: StreamerViewerRewardInput,
  ): Promise<StreamerViewerRewardPreview> =>
    (await apiClient.post("/medals/admin/streamer-reward/preview", body)).data,
  /** 스트리머 시청자 지급 — 같은 이름표로 다시 눌러도 이미 받은 사람은 건너뛴다 */
  streamerRewardRun: async (
    body: StreamerViewerRewardInput,
  ): Promise<{
    granted: number;
    skipped: number;
    failed: number;
    total: number;
  }> =>
    (
      await apiClient.post("/medals/admin/streamer-reward", body, {
        timeout: 120_000,
      })
    ).data,
};

export const notificationApi = {
  getNotifications: async (limit = 20, offset = 0) => {
    const response = await apiClient.get("/notifications", {
      params: { limit, offset },
    });
    return response.data;
  },

  /** 아직 확인하지 않은 운영자 모달 공지 (먼저 온 것부터) */
  getPopups: async (): Promise<PopupNotice[]> => {
    const response = await apiClient.get("/notifications/popups");
    return response.data;
  },

  getUnreadCount: async () => {
    const response = await apiClient.get("/notifications/unread-count");
    return response.data;
  },

  markAsRead: async (notificationId: string) => {
    const response = await apiClient.post(
      `/notifications/${notificationId}/read`,
    );
    return response.data;
  },

  markAllAsRead: async () => {
    const response = await apiClient.post("/notifications/read-all");
    return response.data;
  },

  deleteNotification: async (notificationId: string) => {
    const response = await apiClient.delete(`/notifications/${notificationId}`);
    return response.data;
  },

  deleteAllRead: async () => {
    const response = await apiClient.delete("/notifications/read/all");
    return response.data;
  },
};

// 전적 통계 관련 API
export const statsApi = {
  getChampionStats: async (
    gameName: string,
    tagLine: string,
    queueGroup: "ranked" | "normal" | "aram" | "custom" | "all" = "ranked",
  ) => {
    const response = await apiClient.get("/stats/champion-stats", {
      params: {
        gameName: stripInvisibleChars(gameName),
        tagLine: stripInvisibleChars(tagLine),
        queueGroup,
      },
    });
    return response.data;
  },

  getFetchStatus: async (userId: string) => {
    const response = await apiClient.get(`/stats/fetch-status/${userId}`);
    return response.data;
  },

  refreshStats: async (
    userId: string,
    queueGroup: "ranked" | "normal" | "aram" | "custom" | "all" = "ranked",
  ) => {
    const response = await apiClient.post(
      `/stats/refresh/${userId}`,
      undefined,
      {
        params: { queueGroup },
      },
    );
    return response.data;
  },

  getUserChampionStats: async (userId: string) => {
    const response = await apiClient.get(
      `/stats/user/${userId}/champion-stats`,
    );
    return response.data;
  },

  getUserPositionStats: async (userId: string) => {
    const response = await apiClient.get(
      `/stats/user/${userId}/position-stats`,
    );
    return response.data;
  },

  getUserRiotAccounts: async (userId: string) => {
    const response = await apiClient.get(`/stats/user/${userId}/riot-accounts`);
    return response.data;
  },

  findUserByRiotAccount: async (gameName: string, tagLine: string) => {
    const response = await apiClient.get("/stats/summoner", {
      params: { gameName, tagLine },
    });
    return response.data;
  },

  /** 넥서스에 등록된 롤 계정 자동 완성 — 「이름」 또는 「이름#태」(롤 계정을 숨긴 사람은 빠진다) */
  searchRiotAccounts: async (
    query: string,
    limit: number = 8,
  ): Promise<
    { gameName: string; tagLine: string; tier: string; rank: string }[]
  > => {
    const response = await apiClient.get("/stats/riot-accounts/search", {
      params: { q: query, limit },
    });
    return response.data;
  },

  searchUsers: async (query: string, limit: number = 10) => {
    const response = await apiClient.get("/stats/users/search", {
      params: { q: query, limit },
    });
    return response.data;
  },

  // 랭크 챔피언 통계 — 시즌 전체 집계 (DB 캐시 활용, 백엔드가 모든 페이징 처리)
  getRankedChampionStats: async (gameName: string, tagLine: string) => {
    const response = await apiClient.get(
      `/stats/summoner/${encodeURIComponent(stripInvisibleChars(gameName))}/${encodeURIComponent(stripInvisibleChars(tagLine))}/ranked-champion-stats`,
    );
    return response.data;
  },

  // 챔피언 시즌 누적 통계 (등록 무관, background 스캔)
  getChampionSeasonStats: async (gameName: string, tagLine: string) => {
    const response = await apiClient.get(
      `/stats/summoner/${encodeURIComponent(stripInvisibleChars(gameName))}/${encodeURIComponent(stripInvisibleChars(tagLine))}/champion-season`,
    );
    return response.data as {
      queueGroup: string;
      season: string;
      stats: Array<{
        championId: number;
        championName: string;
        championNameKorean?: string;
        games: number;
        wins: number;
        losses: number;
        kills: number;
        deaths: number;
        assists: number;
      }>;
      status: "idle" | "queued" | "scanning" | "done" | "error";
      scannedCount: number;
      lastScanAt: string | null;
    };
  },

  getSummonerRiotMatches: async (
    gameName: string,
    tagLine: string,
    count: number = 20,
    queueId?: number,
    start: number = 0,
  ) => {
    const response = await apiClient.get(
      `/stats/summoner/${encodeURIComponent(stripInvisibleChars(gameName))}/${encodeURIComponent(stripInvisibleChars(tagLine))}/matches`,
      {
        params: { count, queueId, start },
      },
    );
    return response.data;
  },

  getUserRiotMatches: async (
    userId: string,
    count: number = 20,
    queueId?: number,
  ) => {
    const response = await apiClient.get(`/stats/user/${userId}/riot-matches`, {
      params: { count, queueId },
    });
    return response.data;
  },

  getMatchTimeline: async (matchId: string) => {
    const response = await apiClient.get(
      `/stats/match/${encodeURIComponent(matchId)}/timeline`,
    );
    return response.data;
  },

  getUserAuctionStats: async (userId: string) => {
    const response = await apiClient.get(`/stats/user/${userId}/auction-stats`);
    return response.data;
  },

  // DDragon 최신 버전 조회 — 프로필 아이콘 URL 생성에 사용
  getDdragonVersion: async (): Promise<string> => {
    const response = await apiClient.get<{ version: string }>(
      "/stats/ddragon-version",
    );
    return response.data.version;
  },
};

// ========================================
// Ranking API
// ========================================

export interface PubgRankingRow {
  rank: number;
  userId: string;
  scrims: number;
  averagePlacement: number;
  wins: number;
  totalPoints: number;
  totalKills: number;
  totalDeaths: number;
  averageKills: number;
  user: {
    id: string;
    username: string;
    avatar: string | null;
    pubgAccounts: { playerName: string; nexusTier: string | null }[];
  } | null;
}

export interface PubgRankingResponse {
  rankings: PubgRankingRow[];
  total: number;
  page: number;
  totalPages: number;
  /** 랭킹에 오르는 최소 참가 횟수. 화면 설명에 쓴다. */
  minScrims: number;
}

export const rankingApi = {
  /**
   * 배그 랭킹. 롤과 지표가 달라(승패가 없다) 엔드포인트를 따로 둔다.
   */
  getPubgRanking: async (
    page: number = 1,
    limit: number = 50,
    q?: string,
  ): Promise<PubgRankingResponse> => {
    const response = await apiClient.get("/pubg/ranking", {
      params: { page, limit, ...(q ? { q } : {}) },
    });
    return response.data;
  },

  /** role 을 주면 그 라인으로 뛴 경기만 모은 라인별 랭킹 */
  getGlobalRanking: async (
    page: number = 1,
    limit: number = 50,
    q?: string,
    role?: "TOP" | "JUNGLE" | "MID" | "ADC" | "SUPPORT",
  ) => {
    const response = await apiClient.get("/ranking/global", {
      params: { page, limit, ...(q ? { q } : {}), ...(role ? { role } : {}) },
    });
    return response.data;
  },

  getClanRanking: async (
    clanId: string,
    page: number = 1,
    limit: number = 50,
  ) => {
    const response = await apiClient.get(`/ranking/clan/${clanId}`, {
      params: { page, limit },
    });
    return response.data;
  },

  getUserRanking: async (userId: string) => {
    const response = await apiClient.get(`/ranking/user/${userId}`);
    return response.data;
  },

  recalculate: async () => {
    const response = await apiClient.post("/ranking/recalculate");
    return response.data;
  },
};

// ========================================
// Admin API
// ========================================

/** 관리자 내전 기록 목록 행 */
export interface AdminInternalMatch {
  id: string;
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
  matchNumber: number | null;
  bracketRound: string | null;
  riotMatchId: string | null;
  gameDuration: number | null;
  dataCollected: boolean;
  // client = 방장 롤 결과창으로 만든 전적(Riot 기록이 들어오면 riot)
  dataSource?: string | null;
  collectAttempts: number;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  winnerId: string | null;
  room: {
    id: string;
    name: string;
    status: string;
    teamMode: string;
    host: { id: string; username: string } | null;
  } | null;
  teamA: { id: string; name: string } | null;
  teamB: { id: string; name: string } | null;
  winner: { id: string; name: string } | null;
  mvpUser: { id: string; username: string } | null;
  aceUser: { id: string; username: string } | null;
  _count: { participants: number };
}

/** 신고 처리 중 보는 대상 유저의 최근 활동 */
export interface AdminUserActivity {
  user: {
    id: string;
    username: string;
    isBanned: boolean;
    isRestricted: boolean;
    createdAt: string;
  };
  reportCount: number;
  reports: { id: string; reason: string; status: string; createdAt: string }[];
  posts: { id: string; title: string; isDeleted: boolean; createdAt: string }[];
  chats: {
    id: string;
    content: string;
    roomName: string | null;
    createdAt: string;
  }[];
  currentRooms: {
    id: string;
    name: string;
    status: string;
    gameTitle: string;
  }[];
}

export interface AdminAuditLogItem {
  id: string;
  adminId: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
  admin: { id: string; username: string };
}

/** 일별 운영 지표 한 줄. null 은 "그날은 기록이 없었다" 이지 0 이 아니다 */
export interface AdminDailyStat {
  date: string;
  scope: "ALL" | "LOL" | "PUBG";
  totalUsers: number | null;
  newUsers: number | null;
  active1d: number | null;
  active7d: number | null;
  active30d: number | null;
  roomsEnded: number | null;
  roomsStarted: number | null;
  records: number | null;
}

export interface AdminSignupSource {
  /** null 은 이 기능 이전 가입자이거나 쿠키를 막은 사람 */
  source: string | null;
  signups: number;
  linked: number;
  played: number;
}

export interface AdminCohort {
  weekStart: string;
  signups: number;
  activeNow: number;
}

/** 관리자 방 깔때기 — RoomOutcome 이 쌓이기 시작한 뒤의 방만 집계된다 */
export interface AdminRoomFunnel {
  days: number;
  gameTitle: GameTitle | null;
  since: string;
  firstRecordAt: string | null;
  truncated: boolean;
  created: number;
  started: number;
  withResult: number;
  fullAtEnd: number;
  emptied: number;
  medianWaitMinutes: number | null;
  avgHumansInStarted: number | null;
  excludedBotRooms: number;
  /** 최고 인원이 기록된 방 수 (2026-11-26 부터) — 아래 세 값의 분모 */
  peakRecorded: number;
  /** 사람만으로 정원이 한 번이라도 찼던 방 */
  peakFull: number;
  /** 정원 80% 이상 찼다가 시작 못 한 방 */
  nearFullNotStarted: number;
  /** 시작 못 한 방의 평균 최고 인원 */
  avgPeakInNotStarted: number | null;
}

/** 관리자 내전 기록 상세 — 목록 필드에 팀/참가자 지표가 더해진다 */
export interface AdminInternalMatchDetail extends Omit<
  AdminInternalMatch,
  "_count"
> {
  bracketType: string | null;
  round: number | null;
  tournamentCode: string | null;
  patchVersion: string | null;
  lastCollectAttemptAt: string | null;
  blueSideTeamId: string | null;
  scheduledAt: string | null;
  teamStats: {
    teamId: string;
    win: boolean;
    towerKills: number;
    inhibitorKills: number;
    baronKills: number;
    dragonKills: number;
    riftHeraldKills: number;
    firstBlood: boolean;
    firstTower: boolean;
  }[];
  participants: {
    id: string;
    teamId: string | null;
    riotTeamId: number | null;
    championId: number;
    championName: string;
    position: string;
    kills: number;
    deaths: number;
    assists: number;
    totalMinionsKilled: number;
    neutralMinionsKilled: number;
    goldEarned: number;
    totalDamageDealtToChampions: number;
    visionScore: number;
    /** 경기 당시 Riot ID — 미연동 참가자(user=null)의 표시 이름 */
    riotIdSnapshot: string | null;
    user: { id: string; username: string; avatar: string | null } | null;
  }[];
}

/** 운영자 등급 평가 한 줄 — 대표 계정과 세부 평가 결과 */
export interface PubgEvaluationRow {
  id: string;
  userId: string;
  playerName: string;
  pubgTier: string | null;
  nexusTier: string | null;
  nexusScore: number | null;
  nexusTierSource: "NONE" | "SELF" | "ADMIN" | "AUTO";
  nexusTierNote: string | null;
  balanceAdjustNote: string | null;
  balanceAdjustedAt: string | null;
  user: { id: string; username: string; avatar: string | null };
  evaluation: import("@nexus/types").PubgDetailedBalanceResult;
  /** 「적용」하면 되는 등급 — 자동 산정된 등급은 경계를 여유 있게 넘어야 바뀌고 한 단계씩 움직인다 */
  evaluatedTier: string | null;
  /** 점수만으로 본 등급 */
  scoreTier?: string | null;
  /** 지금 보이는 상·중·하(직접 고른 값이 있으면 그것, 없으면 편성 점수로). 배린이·산정 전은 null */
  nexusBand?: import("@nexus/types").PubgTierBand | null;
  /** 운영자가 직접 고른 상·중·하. 안 골랐으면 null */
  nexusTierBand?: string | null;
  /** 프로필에 나가는 것과 같은 6각형 능력치(숫자 포함). 기록도 평가도 없으면 null */
  abilities?: import("@nexus/types").PubgAbility[] | null;
  /** 6각형 능력치의 운영·소통(0~100). 안 넣었으면 null */
  opsRating?: number | null;
  commsRating?: number | null;
  /** 스트리머 평가 요약(같이 내전한 사람들의 별점). 없으면 null — 점수에는 안 들어간다 */
  reviewSummary?: StreamerReviewSummary | null;
}

export const adminApi = {
  /** 배그 등급 평가 목록 — 세부 항목·감점·보정을 지금 기록으로 계산한다 */
  getPubgEvaluations: async () => {
    const response = await apiClient.get("/admin/pubg/evaluations");
    return response.data as PubgEvaluationRow[];
  },
  /** 운영자 보정 저장(묶음별 ±점수·태도). 등급은 바꾸지 않는다 */
  setPubgAdjustments: async (
    accountId: string,
    adjustments: import("@nexus/types").PubgEvalAdjustments,
    note?: string,
  ) => {
    const response = await apiClient.patch(
      `/admin/pubg/accounts/${accountId}/adjustments`,
      { adjustments, note },
    );
    return response.data as Pick<
      PubgEvaluationRow,
      "evaluation" | "evaluatedTier"
    >;
  },
  /** 6각형 능력치의 운영·소통 저장(0~100, null 이면 비운다). 등급·편성 점수는 바꾸지 않는다 */
  setPubgAbilities: async (
    accountId: string,
    ratings: { ops: number | null; comms: number | null },
  ) => {
    const response = await apiClient.patch(
      `/admin/pubg/accounts/${accountId}/abilities`,
      ratings,
    );
    return response.data as {
      id: string;
      opsRating: number | null;
      commsRating: number | null;
    };
  },
  /** 평가 결과를 등급에 적용 */
  applyPubgEvaluation: async (accountId: string) => {
    const response = await apiClient.post(
      `/admin/pubg/accounts/${accountId}/apply-evaluation`,
    );
    return response.data;
  },
  /** 세부 스탯이 비어 있는 이전 판을 PUBG 에서 다시 받아 채운다 */
  backfillPubgRoundDetails: async () => {
    const response = await apiClient.post("/admin/pubg/backfill-round-details");
    return response.data as {
      checked: number;
      filled: number;
      missing: number;
    };
  },
  /** 배그 등급 — 자동 산정과 2단계 이상 벌어져 확인을 기다리는 본인 신고 */
  getPubgClaims: async () => {
    const response = await apiClient.get("/admin/pubg/claims");
    return response.data as {
      id: string;
      playerName: string;
      pubgTier: string | null;
      nexusTier: string | null;
      nexusScore: number | null;
      claimedScore: number | null;
      claimedAt: string | null;
      user: { id: string; username: string; avatar: string | null };
    }[];
  },
  resolvePubgClaim: async (accountId: string, approve: boolean) => {
    const response = await apiClient.patch(
      `/admin/pubg/accounts/${accountId}/claim`,
      { approve },
    );
    return response.data;
  },
  /** 배그 등급을 운영자가 직접 정한다("1"~"9", "10"=배린이). band 는 등급 안 상·중·하 */
  setPubgTier: async (
    accountId: string,
    tier: string,
    note?: string,
    band?: string | null,
  ) => {
    const response = await apiClient.patch(
      `/admin/pubg/accounts/${accountId}/tier`,
      { tier, note, ...(band ? { band } : {}) },
    );
    return response.data;
  },
  // Stats
  // `gameTitle` 을 주면 게임을 가릴 수 있는 지표(방·클랜)만 좁혀진다.
  // 어느 지표가 좁혀졌는지는 응답의 `scopedByGame` 이 알려준다.
  getStats: async (params?: { gameTitle?: "LOL" | "PUBG" }) => {
    const response = await apiClient.get("/admin/stats", { params });
    return response.data;
  },
  getSystemStatus: async () => {
    const response = await apiClient.get("/health");
    return response.data as {
      status: "ok" | "degraded";
      timestamp: string;
      services: {
        database: { status: "healthy" | "unhealthy"; error?: string };
        redis: { status: "healthy" | "unhealthy"; error?: string };
      };
    };
  },
  recomputeMatchStats: async (params: { userId?: string; puuid?: string }) => {
    const response = await apiClient.post(
      "/admin/matches/recompute-stats",
      undefined,
      {
        params,
      },
    );
    return response.data;
  },
  // Users
  getUsers: async (params?: {
    page?: number;
    limit?: number;
    search?: string;
    kind?: "users" | "bots" | "all";
    role?: "USER" | "MODERATOR" | "ADMIN";
    statusFilter?:
      | "normal"
      | "banned"
      | "restricted"
      | "reported"
      | "streamer"
      | "no-riot"
      | "hidden-riot";
    presence?: "online" | "offline" | "away";
    /** 배그 대표 계정의 편성 등급 — "1"~"10", "none"=등급 산정 전 */
    pubgTier?: string;
  }) => {
    const response = await apiClient.get("/admin/users", { params });
    return response.data;
  },
  updateUserRole: async (
    userId: string,
    role: "USER" | "MODERATOR" | "ADMIN",
  ) => {
    const response = await apiClient.patch(`/admin/users/${userId}/role`, {
      role,
    });
    return response.data;
  },
  banUser: async (userId: string, reason: string, banUntil?: string) => {
    const response = await apiClient.post(`/admin/users/${userId}/ban`, {
      reason,
      banUntil,
    });
    return response.data;
  },
  unbanUser: async (userId: string) => {
    const response = await apiClient.post(`/admin/users/${userId}/unban`);
    return response.data;
  },
  /** 관리자 계정 삭제(회원 탈퇴와 같은 처리) — 닉네임을 그대로 다시 받아 실수를 막는다 */
  deleteUser: async (
    userId: string,
    confirmUsername: string,
    reason: string,
  ): Promise<{ ok: true; username: string }> => {
    const response = await apiClient.post(`/admin/users/${userId}/delete`, {
      confirmUsername,
      reason,
    });
    return response.data;
  },
  restrictUser: async (userId: string, restrictedUntil: string) => {
    const response = await apiClient.post(`/admin/users/${userId}/restrict`, {
      restrictedUntil,
    });
    return response.data;
  },
  unrestrictUser: async (userId: string) => {
    const response = await apiClient.post(`/admin/users/${userId}/unrestrict`);
    return response.data;
  },
  // Discord 길드 연동 (멀티 길드)
  getDiscordGuildLinks: async () => {
    const response = await apiClient.get("/admin/discord/guild-links");
    return response.data;
  },
  sendDiscordTestAlert: async () => {
    const response = await apiClient.post("/admin/discord/test-alert");
    return response.data as { ok: boolean };
  },
  approveDiscordGuildLink: async (id: string) => {
    const response = await apiClient.patch(
      `/admin/discord/guild-links/${id}/approve`,
    );
    return response.data;
  },
  disableDiscordGuildLink: async (id: string) => {
    const response = await apiClient.patch(
      `/admin/discord/guild-links/${id}/disable`,
    );
    return response.data;
  },
  // Reports
  getReports: async (params?: {
    page?: number;
    limit?: number;
    status?: string;
    category?: string;
  }) => {
    const response = await apiClient.get("/admin/reports", { params });
    return response.data;
  },
  reviewReport: async (
    reportId: string,
    status: "APPROVED" | "REJECTED",
    reviewerNote: string,
    category?: string,
  ) => {
    const response = await apiClient.patch(
      `/admin/reports/${reportId}/review`,
      { status, reviewerNote, category },
    );
    return response.data;
  },
  // Announcements
  sendAnnouncement: async (
    title: string,
    message: string,
    link?: string,
    popup = false,
  ) => {
    const response = await apiClient.post("/admin/announcements", {
      title,
      message,
      link,
      popup,
    });
    return response.data;
  },
  // 특정 유저(단일/다중)에게 개인 쪽지(DM) 또는 개인 공지(알림) 발송
  sendUserMessage: async (payload: {
    userIds: string[];
    mode: "dm" | "notification";
    title?: string;
    content: string;
    link?: string;
  }): Promise<{ sent: number }> => {
    const response = await apiClient.post("/admin/messages", payload);
    return response.data;
  },
  // Chat Logs
  getChatLogs: async (params?: {
    page?: number;
    limit?: number;
    category?: string;
    roomName?: string;
    userId?: string;
    search?: string;
  }) => {
    const response = await apiClient.get("/admin/chat-logs", { params });
    return response.data;
  },
  getErrorLogs: async (params?: {
    page?: number;
    limit?: number;
    search?: string;
  }) => {
    const response = await apiClient.get("/admin/error-logs", { params });
    return response.data;
  },
  // 경매 리허설 — 운영에서 20인 경매를 통째로 재현한다.
  // 진행 상황은 status 를 짧은 주기로 다시 물어 따라간다. 리허설은 한 번에
  // 하나만 돌고 관리자 화면에서만 보므로 전용 소켓을 새로 열 이유가 없다.
  getRehearsalStatus: async () => {
    const response = await apiClient.get("/admin/load-rehearsal/status");
    return response.data;
  },
  startRehearsal: async (body: {
    count?: number;
    mode?: "light" | "full";
    bidTimeSeconds?: number;
  }) => {
    const response = await apiClient.post("/admin/load-rehearsal/start", body);
    return response.data;
  },
  abortRehearsal: async () => {
    const response = await apiClient.post("/admin/load-rehearsal/abort");
    return response.data;
  },
  // Community
  getPosts: async (params?: {
    page?: number;
    limit?: number;
    search?: string;
    gameTitle?: GameTitle;
  }) => {
    const response = await apiClient.get("/admin/posts", { params });
    return response.data;
  },
  deletePost: async (postId: string) => {
    const response = await apiClient.delete(`/admin/posts/${postId}`);
    return response.data;
  },
  pinPost: async (postId: string, isPinned: boolean) => {
    const response = await apiClient.patch(`/admin/posts/${postId}/pin`, {
      isPinned,
    });
    return response.data;
  },
  deleteComment: async (commentId: string) => {
    const response = await apiClient.delete(`/admin/comments/${commentId}`);
    return response.data;
  },
  // Clans
  getClans: async (params?: {
    page?: number;
    limit?: number;
    search?: string;
    gameTitle?: "LOL" | "PUBG";
  }) => {
    const response = await apiClient.get("/admin/clans", { params });
    return response.data;
  },
  deleteClan: async (clanId: string) => {
    const response = await apiClient.delete(`/admin/clans/${clanId}`);
    return response.data;
  },
  // Rooms
  getRooms: async (params?: {
    page?: number;
    limit?: number;
    status?: string;
    gameTitle?: "LOL" | "PUBG";
  }) => {
    const response = await apiClient.get("/admin/rooms", { params });
    return response.data;
  },

  // 배그 스크림 기록. 롤 내전(`Match`)과 달리 라운드·포인트 구조라 별도다.
  getScrims: async (params?: {
    page?: number;
    limit?: number;
    status?: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
    search?: string;
  }) => {
    const response = await apiClient.get("/admin/scrims", { params });
    return response.data;
  },
  /** CSV 내보내기 — 파일로 저장한다. 인증 헤더가 필요해 링크가 아니라 blob 으로 받는다. */
  downloadExport: async (
    dataset: "daily-stats" | "room-outcomes",
    params?: { gameTitle?: GameTitle; days?: number },
  ) => {
    const response = await apiClient.get(`/admin/export/${dataset}`, {
      params,
      responseType: "blob",
    });
    const disposition = String(response.headers["content-disposition"] ?? "");
    const name =
      /filename="([^"]+)"/.exec(disposition)?.[1] ?? `${dataset}.csv`;
    const url = URL.createObjectURL(response.data as Blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  },
  /** 유저 상세 — 공개 범위·가입/접속·활동·제재 이력·앱 기기(AdminUserDetail) */
  getUserDetail: async (userId: string) => {
    const response = await apiClient.get(`/admin/users/${userId}/detail`);
    return response.data;
  },
  getUserActivity: async (userId: string) => {
    const response = await apiClient.get(`/admin/users/${userId}/activity`);
    return response.data as AdminUserActivity;
  },
  getBotCleanupPreview: async () => {
    const response = await apiClient.get("/admin/bot-cleanup/preview");
    return response.data as { rooms: number; matches: number };
  },
  cleanupBotData: async (options: { rooms: boolean; matches: boolean }) => {
    const response = await apiClient.post("/admin/bot-cleanup", options);
    return response.data as {
      roomsDeleted: number;
      matchesDeleted: number;
      remaining: { rooms: number; matches: number };
    };
  },
  getAuditLogs: async (params?: {
    page?: number;
    limit?: number;
    action?: string;
    adminId?: string;
    targetType?: string;
    from?: string;
    to?: string;
  }) => {
    const response = await apiClient.get("/admin/audit-logs", { params });
    return response.data as {
      logs: AdminAuditLogItem[];
      total: number;
      page: number;
      limit: number;
    };
  },
  getStatsSeries: async (scope: "ALL" | "LOL" | "PUBG", days = 30) => {
    const response = await apiClient.get("/admin/stats/series", {
      params: { scope, days },
    });
    return response.data as AdminDailyStat[];
  },
  getSignupSources: async (days = 30) => {
    const response = await apiClient.get("/admin/stats/signup-sources", {
      params: { days },
    });
    return response.data as AdminSignupSource[];
  },
  getCohortSurvival: async (weeks = 8) => {
    const response = await apiClient.get("/admin/stats/cohorts", {
      params: { weeks },
    });
    return response.data as AdminCohort[];
  },
  getRoomFunnel: async (params?: { gameTitle?: GameTitle; days?: number }) => {
    const response = await apiClient.get("/admin/room-funnel", { params });
    return response.data as AdminRoomFunnel;
  },
  getScrimDetail: async (scrimId: string) => {
    const response = await apiClient.get(`/admin/scrims/${scrimId}`);
    return response.data;
  },
  resetScrimRound: async (scrimId: string, roundId: string) => {
    const response = await apiClient.post(
      `/admin/scrims/${scrimId}/rounds/${roundId}/reset`,
    );
    return response.data;
  },
  retryScrimCollection: async (scrimId: string) => {
    const response = await apiClient.post(
      `/admin/scrims/${scrimId}/retry-collection`,
    );
    return response.data;
  },
  cancelScrim: async (scrimId: string) => {
    const response = await apiClient.post(`/admin/scrims/${scrimId}/cancel`);
    return response.data;
  },
  // 실제 진행된 내전 기록 (외부 랭크 인제스트 매치는 제외)
  getInternalMatches: async (params?: {
    page?: number;
    limit?: number;
    status?: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
    collected?: "collected" | "pending";
    search?: string;
  }) => {
    const response = await apiClient.get("/admin/matches", { params });
    return response.data as {
      matches: AdminInternalMatch[];
      total: number;
      page: number;
      limit: number;
    };
  },
  getInternalMatchDetail: async (matchId: string) => {
    const response = await apiClient.get(`/admin/matches/${matchId}`);
    return response.data as AdminInternalMatchDetail;
  },
  retryMatchCollection: async (matchId: string) => {
    const response = await apiClient.post(
      `/admin/matches/${matchId}/retry-collection`,
    );
    // queue: 15분 수집 주기에 다시 들어감 / crossref: 지금 바로 Riot 에서 찾기 시작
    return response.data as { ok: boolean; mode: "queue" | "crossref" };
  },
  /** 무효 매치 삭제 — 그 판 메달 회수·참가자 전적 재계산까지 서버가 한다 */
  deleteInternalMatch: async (matchId: string, memo: string) => {
    const response = await apiClient.delete(`/admin/matches/${matchId}`, {
      data: { memo },
    });
    return response.data as {
      ok: boolean;
      medalClawed: number;
      affectedUsers: number;
    };
  },
  /** 승패 수정 — 실제로 이긴 팀 칸(A/B). 승리 메달을 옮기고 전적을 다시 계산한다 */
  changeInternalMatchWinner: async (
    matchId: string,
    winnerSlot: "A" | "B",
    memo: string,
  ) => {
    const response = await apiClient.patch(`/admin/matches/${matchId}/winner`, {
      winnerSlot,
      memo,
    });
    return response.data as {
      ok: boolean;
      winnerName: string | null;
      medalClawed: number;
      medalGranted: number;
    };
  },
  closeRoom: async (roomId: string) => {
    const response = await apiClient.post(`/admin/rooms/${roomId}/close`);
    return response.data;
  },
  addBotToRoom: async (roomId: string, count = 1) => {
    const response = await apiClient.post(`/admin/rooms/${roomId}/add-bot`, {
      count,
    });
    return response.data as { addedCount: number; participants: any[] };
  },
};

// ========================================
// DM API
// ========================================

export const dmApi = {
  getConversations: async () => {
    const response = await apiClient.get("/dm/conversations");
    return response.data;
  },

  getMessages: async (userId: string, cursor?: string) => {
    const response = await apiClient.get(`/dm/conversations/${userId}`, {
      params: cursor ? { cursor } : undefined,
    });
    return response.data;
  },

  markAsRead: async (userId: string) => {
    const response = await apiClient.post(`/dm/conversations/${userId}/read`);
    return response.data;
  },

  getUnreadCount: async () => {
    const response = await apiClient.get("/dm/unread-count");
    return response.data;
  },
};

// 이의신청 관련 API
export const appealApi = {
  /** 이의신청 제출 (밴/임시제재 상태인 유저) */
  submit: async (reason: string) => {
    const response = await apiClient.post("/users/me/appeals", { reason });
    return response.data;
  },

  /** 내 가장 최근 이의신청 조회 */
  getLatest: async () => {
    const response = await apiClient.get("/users/me/appeals/latest");
    return response.data;
  },

  // ── 관리자용 ──

  /** 이의신청 목록 조회 */
  list: async (params: { page?: number; limit?: number; status?: string }) => {
    const response = await apiClient.get("/admin/appeals", { params });
    return response.data;
  },

  /** 이의신청 처리 (승인/거절) */
  review: async (
    appealId: string,
    status: "APPROVED" | "REJECTED",
    adminNote?: string,
  ) => {
    const response = await apiClient.patch(
      `/admin/appeals/${appealId}/review`,
      { status, adminNote },
    );
    return response.data;
  },
};

// ── 스트리머 (치지직/SOOP 라이브) ───────────────────────────────────────────────

export type StreamerPlatformKind = "CHZZK" | "SOOP" | "YOUTUBE";

/** 라이브 상태. 조회에 실패하면 null이며 이때는 뱃지를 감춘다. */
export interface StreamerLiveState {
  isLive: boolean;
  title?: string | null;
  viewerCount?: number | null;
  thumbnailUrl?: string | null;
  categoryName?: string | null;
  startedAt?: string | null;
  checkedAt: string;
}

/** 프로필 능력치(api lane-ability.util) — 점수 0~100, 50 = 맞라이너와 같음 */
export type LaneAbilityKey =
  "growth" | "farming" | "damage" | "vision" | "combat";
export interface LaneAbilitySet {
  games: number;
  rawGames: number;
  enoughGames: boolean;
  metrics: Record<LaneAbilityKey, { score: number; diff: number }>;
}
export interface LaneAbilities {
  overall: LaneAbilitySet;
  byRole: (LaneAbilitySet & { role: string })[];
}

export interface StreamerChannelItem {
  platform: StreamerPlatformKind;
  channelUrl: string;
  channelName: string | null;
  channelImageUrl: string | null;
  followerCount: number | null;
  verified: boolean;
  lastLiveAt: string | null;
  live: StreamerLiveState | null;
}

export interface StreamerListItem extends StreamerChannelItem {
  userId: string;
  username: string;
  avatar: string | null;
  channels: StreamerChannelItem[];
  activeRoom: {
    id: string;
    name: string;
    status: string;
    // 방 링크가 게임별 경로라 방마다 게임이 실려 온다
    gameTitle?: "LOL" | "PUBG";
  } | null;
  isFollowing: boolean;
}

export interface AdminStreamerItem {
  id: string;
  userId: string;
  username: string;
  avatar: string | null;
  platform: StreamerPlatformKind;
  channelUrl: string;
  channelId: string | null;
  channelName: string | null;
  followerCount: number | null;
  isActive: boolean;
  verifiedAt: string | null;
  lastLiveAt: string | null;
  lastCheckedAt: string | null;
  isLive: boolean | null;
  createdAt: string;
}

/** 스트리머 내전 참가자 통계표 한 줄 — api streamer-page.util buildParticipantTable */
export interface StreamerParticipantRow {
  userId: string;
  username: string;
  games: number;
  wins: number;
  losses: number;
  score: number;
  statGames: number;
  avgKills: number | null;
  avgDeaths: number | null;
  avgAssists: number | null;
  kda: number | null;
  mvp: number;
  ace: number;
  commendations: number;
  firstAt: string;
  lastAt: string;
  sessions: number;
  roles: { role: string; games: number }[];
  champions: { name: string; games: number }[];
}

/** 스트리머 페이지(/streamers/:id) — api streamer-page.service getPage */
export interface StreamerPageMatch {
  id: string;
  completedAt: string;
  roomName: string | null;
  teamMode: string | null;
  durationSec: number | null;
  teamA: { name: string; champions: string[]; won: boolean };
  teamB: { name: string; champions: string[]; won: boolean };
  /** 스트리머가 뛴 팀. 관전만 했으면 null */
  streamerSlot: "A" | "B" | null;
  streamerLine: {
    championName: string | null;
    kills: number;
    deaths: number;
    assists: number;
  } | null;
  mvp: { userId: string; username: string } | null;
  highlight: string | null;
}

export interface StreamerPageSession {
  /** 방송 날짜 (KST, 새벽 6시 기준) YYYY-MM-DD */
  date: string;
  matchCount: number;
  viewerCount: number;
  matches: StreamerPageMatch[];
}

export interface StreamerNoticeItem {
  id: string;
  content: string;
  pinned: boolean;
  createdAt: string;
}

export interface StreamerPageSettings {
  tagline: string | null;
  /** 0=일 … 6=토 */
  scheduleDays: number[];
  scheduleTime: string | null;
  showPrivateRooms: boolean;
}

export interface StreamerPageData {
  streamer: StreamerListItem;
  isOwner: boolean;
  settings: StreamerPageSettings;
  notices: StreamerNoticeItem[];
  ranking: {
    score: number | null;
    globalRank: number | null;
    totalGames: number;
    wins: number;
    losses: number;
  };
  summary: {
    hostedMatches: number;
    sessions: number;
    viewers: number;
    streamerWins: number;
    streamerLosses: number;
    avgPlayers: number;
    commendations: number;
  };
  sessions: StreamerPageSession[];
  commendationTags: { tag: string; count: number }[];
  league: {
    userId: string;
    username: string;
    games: number;
    wins: number;
    mvp: number;
    score: number;
  }[];
  /** 내전 참가자 통계표 — 방송 내전에 뛴 시청자 전원 */
  participants: StreamerParticipantRow[];
  upcoming: {
    id: string;
    name: string;
    gameTitle: GameTitle;
    teamMode: string;
    scheduledAt: string | null;
    maxParticipants: number;
    players: number;
  }[];
}

/** 스트리머 평가 항목 — 기존 칭찬 태그와 같은 다섯 가지 */
export type StreamerReviewItem =
  "manner" | "shotcall" | "carry" | "teamwork" | "mental";
export type StreamerReviewScores = Record<StreamerReviewItem, number>;

export interface StreamerReviewSummary {
  count: number;
  average: number;
  items: StreamerReviewScores;
}

export interface StreamerReviewsResponse {
  summary: StreamerReviewSummary | null;
  reviews: {
    id: string;
    author: { id: string; username: string; avatar: string | null };
    scrimName: string;
    playedAt: string | null;
    sameTeam: boolean;
    scores: StreamerReviewScores;
    comment: string | null;
    createdAt: string;
    mine: boolean;
  }[];
  /** 보는 사람이 아직 평가하지 않은, 이 스트리머와 같이 한 내전 */
  reviewable: {
    scrimId: string;
    name: string;
    playedAt: string | null;
    sameTeam: boolean;
  }[];
}

export const streamerApi = {
  /** 평가 탭 — 요약·목록·평가할 수 있는 내전 */
  getReviews: async (streamerId: string): Promise<StreamerReviewsResponse> => {
    const response = await apiClient.get(`/streamers/${streamerId}/reviews`);
    return response.data;
  },
  createReview: async (
    streamerId: string,
    body: { scrimId: string; scores: StreamerReviewScores; comment?: string },
  ): Promise<void> => {
    await apiClient.post(`/streamers/${streamerId}/reviews`, body);
  },
  deleteReview: async (reviewId: string): Promise<void> => {
    await apiClient.delete(`/streamers/reviews/${reviewId}`);
  },

  /** 스트리머 탭 목록 — 방송 중인 스트리머가 위로 정렬되어 온다 */
  list: async (gameTitle?: GameTitle): Promise<StreamerListItem[]> => {
    const response = await apiClient.get("/streamers", {
      params: { gameTitle },
    });
    return response.data;
  },

  follow: async (streamerId: string): Promise<void> => {
    await apiClient.post(`/streamers/${streamerId}/follow`);
  },

  unfollow: async (streamerId: string): Promise<void> => {
    await apiClient.delete(`/streamers/${streamerId}/follow`);
  },

  /** 스트리머 페이지 — 머리·공지·방송 내전 기록·시청자 리그·일정 */
  getPage: async (streamerId: string): Promise<StreamerPageData> => {
    const response = await apiClient.get(`/streamers/${streamerId}/page`);
    return response.data;
  },

  /** 내 스트리머 페이지 설정 — 보낸 항목만 바뀐다 */
  updatePage: async (
    data: Partial<StreamerPageSettings>,
  ): Promise<StreamerPageSettings> => {
    const response = await apiClient.patch("/streamers/me/page", data);
    return response.data;
  },

  createNotice: async (data: {
    content: string;
    pinned?: boolean;
  }): Promise<StreamerNoticeItem> => {
    const response = await apiClient.post("/streamers/me/notices", data);
    return response.data;
  },

  updateNotice: async (
    noticeId: string,
    data: { content?: string; pinned?: boolean },
  ): Promise<StreamerNoticeItem> => {
    const response = await apiClient.patch(
      `/streamers/me/notices/${noticeId}`,
      data,
    );
    return response.data;
  },

  deleteNotice: async (noticeId: string): Promise<void> => {
    await apiClient.delete(`/streamers/me/notices/${noticeId}`);
  },

  startChzzkOAuth: async (games?: GameTitle[]): Promise<{ url: string }> => {
    const response = await apiClient.post("/streamers/verify/chzzk/oauth", {
      games,
    });
    return response.data;
  },

  /** 채널 인증 코드 발급 */
  issueVerificationCode: async (
    platform: StreamerPlatformKind,
  ): Promise<{ code: string; expiresAt: string; instruction: string }> => {
    const response = await apiClient.post("/streamers/verify/code", {
      platform,
    });
    return response.data;
  },

  /** 채널 소개글의 코드를 대조해 인증 완료 처리 */
  confirmVerification: async (platform: StreamerPlatformKind) => {
    const response = await apiClient.post("/streamers/verify/confirm", {
      platform,
    });
    return response.data;
  },

  // ── 관리자용 ──

  listForAdmin: async (params?: {
    verified?: "all" | "verified" | "pending";
    search?: string;
    gameTitle?: GameTitle;
  }): Promise<AdminStreamerItem[]> => {
    const response = await apiClient.get("/streamers/admin", { params });
    return response.data;
  },

  setVerified: async (id: string, verified: boolean) => {
    const response = await apiClient.patch(`/streamers/admin/${id}/verified`, {
      verified,
    });
    return response.data;
  },

  setActive: async (id: string, isActive: boolean) => {
    const response = await apiClient.patch(`/streamers/admin/${id}/active`, {
      isActive,
    });
    return response.data;
  },

  /** 폴링을 기다리지 않고 라이브 상태를 즉시 갱신 */
  refresh: async (): Promise<{
    checked: number;
    live: number;
    failed: number;
  }> => {
    const response = await apiClient.post("/streamers/admin/refresh");
    return response.data;
  },
};
