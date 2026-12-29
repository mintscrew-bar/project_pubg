import { enabledGames } from "@nexus/types";
// 유저 관리 탭이 공유하는 타입과 상수. UsersTab.tsx 에서 동작 변경 없이 옮겼다.

export type UserRole = "USER" | "MODERATOR" | "ADMIN";
export type UserPresence = "ONLINE" | "OFFLINE" | "AWAY";
export type UserKindFilter = "users" | "bots" | "all";
export type UserRoleFilter = "all" | UserRole;
export type UserStatusFilter =
  | "all"
  | "normal"
  | "banned"
  | "restricted"
  | "reported"
  | "streamer"
  | "no-riot"
  | "hidden-riot";
export type UserPresenceFilter = "all" | "online" | "offline" | "away";
export type StreamerProfileSummary = {
  platform: "CHZZK" | "SOOP" | "YOUTUBE";
  channelUrl: string;
  channelName: string | null;
  isActive: boolean;
};
export interface AdminUser {
  id: string;
  username: string;
  email: string | null;
  isBot?: boolean;
  role: UserRole;
  status: UserPresence;
  lastSeenAt: string | null;
  isBanned: boolean;
  banReason: string | null;
  banUntil: string | null;
  isRestricted: boolean;
  restrictedUntil: string | null;
  createdAt: string;
  authProviders: { provider: string }[];
  riotAccounts: {
    id: string;
    gameName: string;
    tagLine: string;
    puuid?: string;
    tier: string;
    rank: string;
    isPrimary: boolean;
  }[];
  streamerProfiles?: StreamerProfileSummary[];
  _count: { reportsReceived: number };
}

export const ROLE_LABELS: Record<UserRole, string> = {
  USER: "일반",
  MODERATOR: "매니저",
  ADMIN: "관리자",
};
export const ROLE_VARIANTS: Record<
  UserRole,
  "default" | "primary" | "secondary" | "danger" | "gold"
> = {
  USER: "default",
  MODERATOR: "secondary",
  ADMIN: "danger",
};
export const USER_KIND_FILTERS: Array<{
  value: UserKindFilter;
  label: string;
}> = [
  { value: "users", label: "일반 유저" },
  { value: "bots", label: "테스트 봇" },
  { value: "all", label: "전체" },
];
export const USER_ROLE_FILTERS: Array<{
  value: UserRoleFilter;
  label: string;
}> = [
  { value: "all", label: "전체 권한" },
  { value: "USER", label: "일반" },
  { value: "MODERATOR", label: "매니저" },
  { value: "ADMIN", label: "관리자" },
];
export const USER_STATUS_FILTERS: Array<{
  value: UserStatusFilter;
  label: string;
}> = [
  { value: "all", label: "전체 상태" },
  { value: "normal", label: "정상" },
  { value: "banned", label: "밴" },
  { value: "restricted", label: "제재 중" },
  { value: "reported", label: "신고 있음" },
  { value: "streamer", label: "스트리머" },
  // 라이엇 계정 필터는 롤을 켠 사이트에서만
  ...(enabledGames().some((game) => game.title === "LOL")
    ? [
        { value: "no-riot" as const, label: "라이엇 미연동" },
        { value: "hidden-riot" as const, label: "롤 계정 숨김" },
      ]
    : []),
];
export const USER_PRESENCE_FILTERS: Array<{
  value: UserPresenceFilter;
  label: string;
}> = [
  { value: "all", label: "전체 접속" },
  { value: "online", label: "온라인" },
  { value: "away", label: "자리비움" },
  { value: "offline", label: "오프라인" },
];
export const PRESENCE_LABELS: Record<UserPresence, string> = {
  ONLINE: "온라인",
  OFFLINE: "오프라인",
  AWAY: "자리비움",
};
export const PRESENCE_VARIANTS: Record<
  UserPresence,
  "default" | "primary" | "secondary" | "danger" | "gold"
> = {
  ONLINE: "primary",
  OFFLINE: "default",
  AWAY: "secondary",
};

/**
 * 유저 상세 창을 열 때 불러오는 추가 정보(GET /admin/users/:id/detail, 2026-12-11).
 * 비밀번호·토큰·IP·기기 열쇠는 서버가 고르지도 않는다.
 */
export interface AdminUserDetail {
  id: string;
  username: string;
  privacy: {
    /** false 면 설정을 한 번도 안 바꿈(전부 기본값 공개) */
    customized: boolean;
    showOnlineStatus: boolean;
    showMatchHistory: boolean;
    showRiotAccounts: boolean;
    showChampionStats: boolean;
    allowFriendRequests: boolean;
    updatedAt: string | null;
  };
  signup: {
    createdAt: string;
    source: string | null;
    medium: string | null;
    referrer: string | null;
    emailVerified: boolean;
    providers: { provider: string; createdAt: string }[];
  };
  login: {
    activeSessions: number;
    lastLoginAt: string | null;
    /** 「Chrome · Windows」처럼 줄인 것 */
    lastLoginClient: string | null;
  };
  lastSeenAt: string | null;
  activity: {
    matches: number;
    hostedRooms: number;
    posts: number;
    comments: number;
    friends: number;
    commendationsReceived: number;
    cosmetics: number;
    medalBalance: number;
    clans: { id: string; name: string; role: string; joinedAt: string }[];
  };
  sanctions: {
    isBanned: boolean;
    banReason: string | null;
    bannedAt: string | null;
    banUntil: string | null;
    isRestricted: boolean;
    restrictedUntil: string | null;
    appeals: {
      id: string;
      reason: string;
      status: "PENDING" | "APPROVED" | "REJECTED";
      adminNote: string | null;
      createdAt: string;
      reviewedAt: string | null;
    }[];
    /** 관리자 조치 기록 — 매니저가 열면 null(관리 기록은 관리자 전용) */
    actions:
      | {
          id: string;
          action: string;
          createdAt: string;
          admin: { id: string; username: string } | null;
        }[]
      | null;
  };
  desktopDevices: {
    id: string;
    name: string;
    appVersion: string | null;
    createdAt: string;
    lastSeenAt: string | null;
    revokedAt: string | null;
  }[];
  pubgAccounts: {
    id: string;
    playerName: string;
    isPrimary: boolean;
    pubgTier: string | null;
    nexusTier: string | null;
    verificationStatus: string;
  }[];
}
