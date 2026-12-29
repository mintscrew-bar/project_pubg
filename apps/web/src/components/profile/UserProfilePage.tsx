"use client";

import { UserAvatarDecoration } from "@/components/cosmetics/UserAvatarDecoration";
import {
  NexusChampionsPanel,
  NexusMatchHistoryList,
} from "./NexusRecordsSection";
import { RoleScorePentagon } from "./RoleScorePentagon";
import { LaneAbilityPanel } from "./LaneAbilityPanel";
import { CustomGameStatsCard } from "@/components/matches/CustomGameStatsCard";
import { useFillHeight } from "@/hooks/useFillHeight";
import { LolAccountsSide } from "./LolAccountsSide";
import { ProfileEditModal } from "./ProfileEditModal";
import { PubgAccountsManager } from "./PubgAccountsManager";
import { useEffect, useState, useCallback, useMemo } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import Image from "next/image";
import { useAuthStore } from "@/stores/auth-store";
import { useFriendStore } from "@/stores/friend-store";
import { useDmStore } from "@/stores/dm-store";
import { useDdragonStore } from "@/stores/ddragon-store";
import {
  userApi,
  friendApi,
  statsApi,
  presenceApi,
  reputationApi,
  rankingApi,
} from "@/lib/api-client";
import { ChampionImage } from "@/components/ChampionImage";
import {
  PositionIcon,
  POSITION_LABELS,
} from "@/app/[game]/tournaments/[id]/lobby/_components/icons";

import { LoadingSpinner, Button } from "@/components/ui";
import { AdSlotCard } from "@/components/ads/AdSlot";
import {
  Trophy,
  User,
  UserPlus,
  UserCheck,
  UserX,
  MessageSquare,
  Loader2,
  Star,
  Gavel,
  ExternalLink,
  Shield,
  ThumbsUp,
} from "lucide-react";
import { commendationTagLabel } from "@/lib/commendation";
import { TierBadge } from "@/components/domain/TierBadge";
import { StreamerPlatformBadge } from "@/components/domain/StreamerPlatformBadge";

import { useToast } from "@/components/ui/Toast";
import { getChampionKoreanName } from "@nexus/types";
import { useGamePrefix, useNavigationGame } from "@/hooks/useCurrentGame";
import {
  DEFAULT_GAME,
  GAMES,
  enabledGames,
  gameFromSlug,
  type GameTitle,
} from "@nexus/types";
import { PubgProfileSection } from "@/components/pubg/PubgProfileSection";
import { PubgProfileGrade } from "@/components/pubg/PubgProfileGrade";
import type { PubgTierBand } from "@nexus/types";
import { cn } from "@/lib/utils";
import { UserName } from "@/components/cosmetics/UserName";
import {
  LiveBanner,
  liveBannerAspect,
} from "@/components/cosmetics/live-banner";
import {
  findCosmetic,
  useCosmeticCatalog,
} from "@/components/cosmetics/catalog";
import { useCosmeticLoadouts } from "@/components/cosmetics/useCosmeticLoadouts";
import { useProfileTarget } from "@/components/profile/ProfileTargetContext";
import { myProfilePath, userProfilePath } from "@/lib/profile-routes";
import { useQueryDataSetter } from "@/hooks/useQuerySetter";

const PROFILE_ACCENT = "#667EEA";

// ─── 헬퍼 함수 ───────────────────────────────────────────────

interface ProfileUser {
  id: string;
  username: string;
  bio: string | null;
  avatar: string | null;
  profileBanner: string | null;
  createdAt: string;
  reputationScore: number | null;
  /** 이 사람이 연동한 게임. 프로필 탭과 `/profile/:id` 폴백이 여기서 갈린다. */
  linkedGames?: Record<GameTitle, boolean>;
  pubgAccounts?: Array<{
    id: string;
    playerName: string;
    lastMatchShard: "STEAM" | "KAKAO" | null;
    isPrimary: boolean;
    pubgTier: string | null;
    nexusTier: string | null;
    /** 등급 안 상·중·하 */
    nexusBand?: PubgTierBand | null;
    /** 판수가 모자라 보수적으로 잡은 등급 */
    provisional?: boolean;
    nexusScore: number | null;
  }>;
  riotAccounts: Array<{
    id: string;
    gameName: string;
    tagLine: string;
    tier: string;
    rank: string;
    lp: number;
    peakTier: string | null;
    peakRank: string | null;
    lastSyncedAt: string | null;
    mainRole: string | null;
    subRole: string | null;
    roleTiers: Array<{
      role: string;
      tier: string;
      rank: string;
      lp: number;
    }>;
    balanceScores: Record<string, number> | null;
    isPrimary: boolean;
    championPreferences: Array<{
      id: string;
      role: string;
      championId: string;
      order: number;
    }>;
  }>;
  clanMemberships: Array<{
    clan: {
      id: string;
      name: string;
      tag: string;
      gameTitle: GameTitle;
    };
  }>;
  stats: {
    gamesPlayed: number;
    wins: number;
    losses: number;
    winRate: number;
    participations: number;
  };
  settings?: {
    showRiotAccounts: boolean;
    showChampionStats: boolean;
    highlightChampionId: string | null;
    highlightStatType: string | null;
  } | null;
  streamerProfiles?: {
    platform: "CHZZK" | "SOOP" | "YOUTUBE";
    channelUrl: string;
    channelName: string | null;
    isActive?: boolean;
  }[];
  streamerLinks?: {
    id: string;
    label: string;
    url: string;
    imageUrl: string | null;
    order: number;
    isActive?: boolean;
  }[];
}

type FriendshipStatus =
  "none" | "friends" | "pending_sent" | "pending_received" | "blocked";

export default function UserProfilePage() {
  const params = useParams();
  const profileTarget = useProfileTarget();
  const router = useRouter();
  const gamePrefix = useGamePrefix();
  const navigationGame = useNavigationGame();
  const userId = profileTarget?.userId ?? (params.id as string);
  const isOwnProfile = profileTarget?.isOwnProfile ?? false;
  const { user: currentUser, isAuthenticated } = useAuthStore();
  const { championMap, fetchChampions } = useDdragonStore();
  const { addToast } = useToast();

  // 롤 내전 랭킹 순위 — 이름 옆 배지로 띄우고 누르면 랭킹에서 이 사람을 찾아 준다
  const { data: nexusRanking } = useQuery({
    queryKey: ["userRanking", userId],
    queryFn: () => rankingApi.getUserRanking(userId),
    enabled: Boolean(userId),
    staleTime: 2 * 60 * 1000,
  });

  // 서버 조회는 React Query 로 — 예전엔 들어올 때 효과에서 fetchX() 6개를 불러
  // setProfile·setIsLoading 등을 했다(react-hooks/set-state-in-effect).
  const profileQuery = useQuery<ProfileUser>({
    queryKey: ["user-profile", userId],
    queryFn: () => userApi.getProfile(userId),
  });
  const profile = profileQuery.data ?? null;

  // DM — 별도 주소(/dm/:id)가 없다. 친구창과 같은 플로팅 DM 창을 이 사람으로 연다.
  // (예전엔 없는 /dm/:id 로 보내 404 였다)
  const openFloatingDm = useFriendStore((s) => s.openFloatingDm);
  const floatingDmTargetId = useFriendStore((s) => s.floatingDmTarget?.id);
  const openDmChat = useDmStore((s) => s.openChat);
  const openDm = useCallback(() => {
    if (!profile) return;
    // openFloatingDm 은 같은 사람이면 닫는 토글이라, 이미 열려 있으면 그대로 둔다
    if (floatingDmTargetId !== userId) {
      openFloatingDm({
        id: userId,
        username: profile.username,
        avatar: profile.avatar,
      });
    }
    // 읽음 처리 등 기존 대화 로직을 위해 dm-store 에도 알린다
    openDmChat(userId);
  }, [profile, floatingDmTargetId, userId, openFloatingDm, openDmChat]);
  const isLoading = profileQuery.isLoading;
  useEffect(() => {
    // 로그아웃 상태면 화면이 로그인 안내를 띄우므로 오류 알림은 생략
    if (profileQuery.isError && isAuthenticated)
      addToast("프로필을 불러올 수 없습니다.", "error");
  }, [profileQuery.isError, isAuthenticated, addToast]);

  // 친구 관계 — 로그인했고 남의 프로필일 때만. 버튼을 누른 뒤엔 캐시를 바로 고친다
  const friendshipKey = ["user-profile", userId, "friendship"];
  const friendshipQuery = useQuery<{
    status: FriendshipStatus;
    id: string | null;
  }>({
    queryKey: friendshipKey,
    enabled: isAuthenticated && !isOwnProfile,
    queryFn: async () => {
      const data = await friendApi.getFriendshipStatus(userId);
      // 백엔드는 ACCEPTED/PENDING/BLOCKED + isRequester를 반환 → 프론트 상태로 매핑
      const status: FriendshipStatus = !data.status
        ? "none"
        : data.status === "ACCEPTED"
          ? "friends"
          : data.status === "PENDING"
            ? data.isRequester
              ? "pending_sent"
              : "pending_received"
            : data.status === "BLOCKED"
              ? "blocked"
              : "none";
      return { status, id: data.friendshipId || null };
    },
  });
  const friendshipStatus = friendshipQuery.data?.status ?? "none";
  const friendshipId = friendshipQuery.data?.id ?? null;
  const setFriendship = useQueryDataSetter<{
    status: FriendshipStatus;
    id: string | null;
  }>(friendshipKey, { status: "none", id: null });
  const setFriendshipStatus = (status: FriendshipStatus) =>
    setFriendship((prev) => ({ ...prev, status }));
  const setFriendshipId = (id: string | null) =>
    setFriendship((prev) => ({ ...prev, id }));
  const [friendActionLoading, setFriendActionLoading] = useState(false);
  // 아래 셋은 실패해도 화면에 큰 지장이 없어 조용히 비워 둔다
  const { data: auctionStats = null } = useQuery<any>({
    queryKey: ["user-profile", userId, "auction-stats"],
    queryFn: () => statsApi.getUserAuctionStats(userId),
  });
  const { data: onlineStatus = null } = useQuery<string | null>({
    queryKey: ["user-profile", userId, "online-status"],
    enabled: isAuthenticated,
    queryFn: async () =>
      (await presenceApi.getUserStatus(userId))?.status || null,
  });
  const { data: rep = null } = useQuery<any>({
    queryKey: ["user-profile", userId, "reputation"],
    queryFn: () => reputationApi.getUserStats(userId),
  });
  // 내 프로필 편집 창
  const [editOpen, setEditOpen] = useState(false);
  // 왼쪽 카드는 넓은 화면에서 화면 아래까지 — 내용만큼만 늘면 어중간한 데서 끝났다. 버튼은 맨 아래
  const [cardRef, cardHeight] = useFillHeight<HTMLElement>({ min: 560 });
  // 오른쪽 탭(롤) — 요약 · 내전 기록 · 챔피언 · 연동된 계정 (2026-12-10, 왼쪽 카드 + 탭)
  const [tab, setTab] = useState<
    "summary" | "records" | "champions" | "accounts"
  >("summary");
  // 요약 숫자 칸의 평균 KDA — 내전 지표 카드와 같은 키라 한 번만 받는다
  const { data: hoverStats } = useQuery({
    queryKey: ["hoverProfile", userId, "LOL"],
    queryFn: () => userApi.getHoverProfile(userId, "LOL"),
    staleTime: 10 * 60 * 1000,
    enabled: Boolean(userId),
  });
  // 장착한 프로필 배경 장식(Task 22) — 있으면 올린 배경 이미지 대신 움직이는 배경을 보인다.
  // 올린 이미지는 지우지 않아서, 상점에서 해제하면 바로 다시 보인다
  // 관리자가 추가한 상품의 그림 정의가 들어오면 다시 그린다
  useCosmeticCatalog();
  const loadouts = useCosmeticLoadouts([profile?.id]);
  const bannerFx = profile
    ? findCosmetic(loadouts[profile.id]?.PROFILE_BANNER)?.liveBanner
    : undefined;
  const searchParams = useSearchParams();
  /**
   * 프로필에 띄울 게임 탭.
   *
   * 연동한 게임만 나온다. 아무것도 연동 안 했으면 기본 게임 하나만 둔다 —
   * 탭이 하나면 아예 안 그리므로 화면에는 롤 구획만 보인다.
   */
  const availableGames = useMemo<GameTitle[]>(() => {
    // 꺼진 게임(롤)은 탭에 올리지 않는다 — 이 서비스는 배그 전용이다
    const open = enabledGames().map((game) => game.title);
    if (isOwnProfile) return open;
    const linked = profile?.linkedGames;
    if (!linked) return [DEFAULT_GAME];
    const games = open.filter((title) => linked[title]);
    return games.length > 0 ? games : [DEFAULT_GAME];
  }, [isOwnProfile, profile?.linkedGames]);
  // 사용자가 누른 탭(없으면 null). 실제로 보일 탭은 아래에서 계산한다
  const [chosenGame, setActiveGame] = useState<GameTitle | null>(null);
  /**
   * 어느 게임 경로에서 넘어왔는지(`/lol/profile/:id` → `?game=lol`).
   * 그 게임을 연동한 사람이면 그 탭으로 연다.
   */
  const requestedGame =
    gameFromSlug(searchParams.get("game")) ??
    (isOwnProfile ? navigationGame : null);

  // 연동 목록이 확정되면(로딩 완료) 탭을 맞춘다 — 효과에서 setActiveGame 하던 것을 계산으로.
  // 롤 미연동·배그만 하는 사람 프로필이 빈 롤 탭으로 열리면 안 된다.
  // 경로로 게임이 정해져 왔으면 그 게임을, 아니면 누른 탭을(연동돼 있을 때) 쓴다.
  const preferredGame =
    requestedGame && availableGames.includes(requestedGame)
      ? requestedGame
      : availableGames[0];
  const activeGame: GameTitle =
    !requestedGame && chosenGame && availableGames.includes(chosenGame)
      ? chosenGame
      : preferredGame;

  // 공개 URL로 자기 프로필에 들어오면 정규 내 프로필 URL로 한 번만 정리한다.
  useEffect(() => {
    if (!isOwnProfile && currentUser && currentUser.id === userId) {
      router.replace(myProfilePath(requestedGame));
    }
  }, [currentUser, isOwnProfile, requestedGame, userId, router]);

  // 편집·계정 변경 뒤 다시 불러오기 — 로딩 화면 없이 조용히 (창이 닫히지 않게)
  const refetchProfile = profileQuery.refetch;
  const refreshProfile = useCallback(async () => {
    await refetchProfile();
  }, [refetchProfile]);

  // 챔피언 정보는 공용 스토어(외부 저장소)에서 받아 온다
  useEffect(() => {
    fetchChampions();
  }, [fetchChampions]);

  const handleFriendAction = async () => {
    if (!isAuthenticated) {
      router.push("/auth/login");
      return;
    }

    setFriendActionLoading(true);
    try {
      switch (friendshipStatus) {
        case "none":
          await friendApi.sendRequest(userId);
          setFriendshipStatus("pending_sent");
          addToast("친구 요청을 보냈습니다.", "success");
          break;
        case "pending_sent":
          if (friendshipId) {
            await friendApi.cancelRequest(friendshipId);
            setFriendshipStatus("none");
            setFriendshipId(null);
            addToast("친구 요청을 취소했습니다.", "info");
          }
          break;
        case "pending_received":
          if (friendshipId) {
            await friendApi.acceptRequest(friendshipId);
            setFriendshipStatus("friends");
            addToast("친구 요청을 수락했습니다.", "success");
          }
          break;
        case "friends":
          openDm();
          return;
      }
    } catch {
      addToast("요청 처리에 실패했습니다.", "error");
    } finally {
      setFriendActionLoading(false);
    }
  };

  const getChampionName = (championId: string): string => {
    const champ = championMap.get(championId);
    if (!champ?.name) return championId;
    // 영문 이름을 한글로 변환
    const koreanName = getChampionKoreanName(champ.name);
    return koreanName || champ.name;
  };

  const getChampionKey = (championId: string): string => {
    const champ = championMap.get(championId);
    return champ?.id || championId;
  };

  const getFriendButtonConfig = () => {
    switch (friendshipStatus) {
      case "none":
        return {
          label: "친구 요청",
          icon: UserPlus,
          variant: "primary" as const,
        };
      case "pending_sent":
        return {
          label: "요청 취소",
          icon: UserX,
          variant: "ghost" as const,
        };
      case "pending_received":
        return {
          label: "요청 수락",
          icon: UserCheck,
          variant: "primary" as const,
        };
      case "friends":
        return {
          label: "DM 보내기",
          icon: MessageSquare,
          variant: "ghost" as const,
        };
      default:
        return {
          label: "친구 요청",
          icon: UserPlus,
          variant: "primary" as const,
        };
    }
  };

  if (isLoading) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <div className="text-center">
          <LoadingSpinner size="lg" />
          <p className="text-text-secondary mt-4">프로필 로딩 중...</p>
        </div>
      </div>
    );
  }

  // 프로필 API(/users/:id)는 로그인한 사람에게만 열려 있다.
  // 로그아웃 상태에서 "찾을 수 없습니다"라고 하면 계정이 없는 것처럼 보여서 로그인 안내로 바꾼다.
  if (!profile && !isAuthenticated) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <div className="text-center">
          <User className="h-16 w-16 mx-auto mb-4 text-text-tertiary" />
          <h2 className="text-xl font-bold text-text-primary mb-2">
            로그인하면 프로필을 볼 수 있습니다
          </h2>
          <p className="text-text-secondary mb-4">
            DROP.ing 유저의 프로필과 내전 기록은 로그인한 회원에게 보입니다.
          </p>
          <Button onClick={() => router.push("/auth/login")}>로그인</Button>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <div className="text-center">
          <User className="h-16 w-16 mx-auto mb-4 text-text-tertiary" />
          <h2 className="text-xl font-bold text-text-primary mb-2">
            프로필을 찾을 수 없습니다
          </h2>
          <p className="text-text-secondary mb-4">
            존재하지 않는 사용자이거나 삭제된 계정입니다.
          </p>
          <Button onClick={() => router.back()}>뒤로 가기</Button>
        </div>
      </div>
    );
  }

  const primary =
    profile.riotAccounts?.find((a) => a.isPrimary) || profile.riotAccounts?.[0];
  const clan = profile.clanMemberships?.find(
    (membership) => membership.clan.gameTitle === activeGame,
  )?.clan;
  const friendBtn = getFriendButtonConfig();
  const settings = profile.settings;
  // 롤을 꺼 둔 사이트에서는 예전에 연결해 둔 라이엇 계정·대표 챔피언도 그리지 않는다.
  const lolEnabled = enabledGames().some((game) => game.title === "LOL");
  const showRiot = lolEnabled && settings?.showRiotAccounts !== false;
  // 배그 대표 계정 — 왼쪽 카드의 편성 등급 칸에 쓴다
  const pubgPrimary =
    profile?.pubgAccounts?.find((account) => account.isPrimary) ??
    profile?.pubgAccounts?.[0] ??
    null;
  const showChampStats = settings?.showChampionStats !== false;
  const highlightChampionId = settings?.highlightChampionId;

  // ── 요약 숫자 칸 ──
  const mainRoleRecord = [...(nexusRanking?.byRole ?? [])]
    .filter((r: any) => r.totalGames > 0)
    .sort((a: any, b: any) => b.totalGames - a.totalGames)[0];
  const kda = hoverStats?.kda ?? null;
  const kdaRatio = kda
    ? kda.deaths > 0
      ? ((kda.kills + kda.assists) / kda.deaths).toFixed(2)
      : "Perfect"
    : null;
  const statCells: {
    label: string;
    value: string;
    sub: string;
    accent?: boolean;
  }[] = [
    {
      label: "내전",
      value: nexusRanking ? `${nexusRanking.totalGames}전` : "—",
      sub: nexusRanking
        ? `${nexusRanking.wins}승 ${nexusRanking.losses}패`
        : "기록 없음",
    },
    {
      label: "승률",
      value: nexusRanking?.totalGames
        ? `${Math.round(nexusRanking.winRate)}%`
        : "—",
      sub: nexusRanking?.globalRank
        ? `랭킹 #${nexusRanking.globalRank} · 점수 ${nexusRanking.score}`
        : "랭킹 없음",
      accent: !!nexusRanking?.totalGames,
    },
    {
      label: "KDA",
      value: kdaRatio ?? "—",
      sub: kda
        ? `${kda.kills.toFixed(1)} / ${kda.deaths.toFixed(1)} / ${kda.assists.toFixed(1)}`
        : "기록 없음",
    },
    {
      label: "주 라인",
      value: mainRoleRecord
        ? (POSITION_LABELS[mainRoleRecord.role] ?? mainRoleRecord.role)
        : "—",
      sub: mainRoleRecord
        ? `${mainRoleRecord.wins}승 ${mainRoleRecord.losses}패 · ${Math.round(mainRoleRecord.winRate)}%`
        : "기록 없음",
    },
  ];

  const statusLabel =
    onlineStatus === "ONLINE"
      ? "온라인"
      : onlineStatus === "AWAY"
        ? "자리 비움"
        : onlineStatus
          ? "오프라인"
          : null;

  // ── 왼쪽 카드 — 배경·사진·이름·배지·소개·클랜·롤 계정·버튼 ──
  // 폭 440px(1280+) — 360px 이면 라이브 배경(12:5)이 150px 로 작았다. 비율 그대로라 잘리지 않는다
  const profileCard = (
    <aside
      ref={cardRef}
      style={cardHeight ? { height: cardHeight } : undefined}
      className="lg:sticky lg:top-4 lg:flex lg:flex-col"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-bg-tertiary bg-bg-secondary">
        {/* 배경 — 꾸미기 규격 비율(12:5) 그대로라 상점의 배경이 잘리지 않는다 */}
        <div
          className="relative w-full bg-bg-tertiary"
          style={{
            aspectRatio: liveBannerAspect(bannerFx),
            ...(profile.profileBanner
              ? {}
              : {
                  background: `linear-gradient(135deg, ${PROFILE_ACCENT}44, ${PROFILE_ACCENT}0d)`,
                }),
          }}
        >
          {profile.profileBanner && (
            <Image
              src={profile.profileBanner}
              alt={`${profile.username} 프로필 배경`}
              fill
              className="pointer-events-none object-cover"
              unoptimized
            />
          )}
          {bannerFx && <LiveBanner code={bannerFx} />}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-bg-secondary to-transparent" />
        </div>

        <div className="relative -mt-12 flex min-h-0 flex-1 flex-col px-4 pb-4">
          <div className="relative w-fit">
            <UserAvatarDecoration userId={profile.id} size={88}>
              <div className="relative flex h-[88px] w-[88px] items-center justify-center overflow-hidden rounded-full border-4 border-bg-secondary bg-bg-tertiary">
                {profile.avatar ? (
                  <Image
                    src={profile.avatar}
                    alt={profile.username}
                    fill
                    className="object-cover"
                    unoptimized
                  />
                ) : (
                  <User className="h-10 w-10 text-text-tertiary" />
                )}
              </div>
            </UserAvatarDecoration>
            {statusLabel && (
              <span
                title={statusLabel}
                className={`absolute bottom-1 right-1 h-4 w-4 rounded-full border-[3px] border-bg-secondary ${
                  onlineStatus === "ONLINE"
                    ? "bg-accent-success"
                    : onlineStatus === "AWAY"
                      ? "bg-yellow-500"
                      : "bg-text-tertiary"
                }`}
              />
            )}
          </div>

          <h1 className="mt-2 text-xl font-black leading-tight text-text-primary">
            {/* 장착한 닉네임 글꼴 */}
            <UserName userId={profile.id}>{profile.username}</UserName>
          </h1>
          <p className="mt-0.5 text-xs text-text-tertiary">
            {statusLabel ? `${statusLabel} · ` : ""}
            {new Date(profile.createdAt).toLocaleDateString("ko-KR")} 가입
          </p>

          {/* 배지 — 랭킹 · 클랜 · 방송 · 칭찬 */}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {nexusRanking?.globalRank ? (
              <Link
                href={`/pubg/ranking?q=${encodeURIComponent(profile.username)}`}
                title={`내전 ${nexusRanking.totalGames}전 ${nexusRanking.wins}승 ${nexusRanking.losses}패 · 랭킹에서 보기`}
                className="inline-flex items-center gap-1 rounded-md bg-accent-gold/15 px-1.5 py-0.5 text-[11px] font-black text-accent-gold hover:bg-accent-gold/25"
              >
                <Trophy className="h-3 w-3" />#{nexusRanking.globalRank}
              </Link>
            ) : null}
            {rep?.commendations?.total > 0 && (
              <span
                className="inline-flex items-center gap-1 rounded-md bg-accent-primary/15 px-1.5 py-0.5 text-[11px] font-black text-accent-primary"
                title={
                  rep.commendations.topTags?.[0]
                    ? `가장 많이 받은 칭찬: ${commendationTagLabel(rep.commendations.topTags[0].tag)}`
                    : undefined
                }
              >
                <ThumbsUp className="h-3 w-3" />
                칭찬 {rep.commendations.total}
              </span>
            )}
            {(profile.streamerProfiles ?? []).map((streamer) => (
              <a
                key={streamer.platform}
                href={streamer.channelUrl}
                target="_blank"
                rel="noreferrer"
                title={streamer.channelName ?? streamer.channelUrl}
              >
                <StreamerPlatformBadge platform={streamer.platform} />
              </a>
            ))}
          </div>

          {/* 편성 등급 · 내전 기록 · 6각형 능력치 — 배그 프로필에서 대표 계정이 있을 때 */}
          {activeGame === "PUBG" && pubgPrimary && (
            <PubgProfileGrade userId={userId} account={pubgPrimary} />
          )}

          {/* 소개·클랜·대표 계정 — 길면 이 칸만 스크롤 */}
          <div className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto border-t border-bg-tertiary pt-3">
            <section>
              <p className="mb-1 text-[11px] font-bold text-text-muted">소개</p>
              <p className="whitespace-pre-wrap break-keep text-sm text-text-secondary">
                {profile.bio || (
                  <span className="italic text-text-tertiary">
                    자기소개가 없습니다.
                  </span>
                )}
              </p>
            </section>

            {(profile.streamerLinks ?? []).length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {profile.streamerLinks!.slice(0, 4).map((link) => (
                  <a
                    key={link.id}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex max-w-[150px] items-center gap-1.5 rounded-md bg-bg-tertiary px-2 py-1 text-xs font-bold text-text-primary hover:text-accent-primary"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0 text-text-tertiary" />
                    <span className="truncate">{link.label}</span>
                  </a>
                ))}
              </div>
            )}

            {clan && (
              <section>
                <p className="mb-1 text-[11px] font-bold text-text-muted">
                  클랜
                </p>
                <button
                  type="button"
                  onClick={() => router.push(`/clans/${clan.id}`)}
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-black"
                  style={{
                    color: PROFILE_ACCENT,
                    backgroundColor: `${PROFILE_ACCENT}22`,
                  }}
                >
                  <Shield className="h-3 w-3" />
                  {clan.tag} {clan.name}
                </button>
              </section>
            )}

            {primary && showRiot && (
              <section>
                <p className="mb-1 flex items-center text-[11px] font-bold text-text-muted">
                  대표 롤 계정
                  <button
                    type="button"
                    onClick={() => setTab("accounts")}
                    className="ml-auto font-semibold text-accent-primary hover:underline"
                  >
                    {isOwnProfile ? "계정 관리 →" : "전체 보기 →"}
                  </button>
                </p>
                <Link
                  href={`${gamePrefix}/matches/summoner/${encodeURIComponent(primary.gameName)}/${encodeURIComponent(primary.tagLine)}`}
                  title="소환사 전적 보기"
                  className="flex items-center gap-2 rounded-lg bg-bg-tertiary px-2.5 py-2 transition-colors hover:bg-bg-elevated"
                >
                  {primary.tier && <TierBadge tier={primary.tier} size="sm" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-text-primary">
                      {primary.gameName}
                      <span className="text-text-tertiary">
                        #{primary.tagLine}
                      </span>
                    </span>
                    <span className="block truncate text-[11px] text-text-tertiary">
                      {primary.rank ? `${primary.rank} ` : ""}
                      {primary.lp ? `${primary.lp}LP` : ""}
                      {primary.peakTier
                        ? ` · 최고 ${primary.peakTier} ${primary.peakRank ?? ""}`
                        : ""}
                      {(profile.riotAccounts?.length ?? 0) > 1
                        ? ` · 외 ${(profile.riotAccounts?.length ?? 1) - 1}개`
                        : ""}
                    </span>
                  </span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />
                </Link>
              </section>
            )}
            {lolEnabled && highlightChampionId && (
              <p className="flex items-center gap-1.5 text-xs text-text-tertiary">
                대표 챔피언
                <ChampionImage
                  championKey={getChampionKey(highlightChampionId)}
                  size={16}
                  className="rounded"
                />
                <span className="font-bold text-accent-gold">
                  {getChampionName(highlightChampionId)}
                </span>
              </p>
            )}
          </div>

          {/* 버튼 — 내 프로필이면 편집·설정, 남이면 친구·DM */}
          {isOwnProfile && (
            <div className="mt-auto flex gap-2 pt-4">
              <Button
                className="flex-1"
                size="sm"
                onClick={() => setEditOpen(true)}
              >
                프로필 편집
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => router.push("/settings")}
              >
                설정
              </Button>
            </div>
          )}
          {isAuthenticated && currentUser?.id !== userId && (
            <div className="mt-auto flex gap-2 pt-4">
              <Button
                className="flex-1"
                variant={
                  friendBtn.variant === "ghost"
                    ? "secondary"
                    : friendBtn.variant
                }
                size="sm"
                onClick={handleFriendAction}
                disabled={friendActionLoading || friendshipStatus === "blocked"}
              >
                {friendActionLoading ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <friendBtn.icon className="mr-1 h-4 w-4" />
                )}
                {friendBtn.label}
              </Button>
              {friendshipStatus === "friends" && (
                <Button variant="secondary" size="sm" onClick={openDm}>
                  <MessageSquare className="mr-1 h-4 w-4" />
                  DM
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );

  const TABS = [
    { id: "summary" as const, label: "요약" },
    {
      id: "records" as const,
      label: "내전 기록",
      count: nexusRanking?.totalGames as number | undefined,
    },
    { id: "champions" as const, label: "챔피언" },
    {
      id: "accounts" as const,
      // 연동된 Riot 계정 + 라인별 선호 챔피언 — 내 프로필이면 추가·대표 지정·수정·연동 해제도 여기서
      label: "연동된 계정",
    },
  ];

  const auctionCard = auctionStats &&
    (auctionStats.captainCount > 0 || auctionStats.totalAuctions > 0) && (
      <div className="rounded-xl border border-bg-tertiary bg-bg-secondary p-4">
        <div className="mb-2 flex items-center gap-2">
          <Gavel className="h-4 w-4 text-accent-warning" />
          <h3 className="text-sm font-bold text-text-primary">경매 기록</h3>
          <span className="ml-auto text-xs text-text-muted">
            팀장 {auctionStats.captainCount}회 · 경매 등장{" "}
            {auctionStats.totalAuctions}회
            {auctionStats.yuchalCount > 0
              ? ` · 유찰 ${auctionStats.yuchalCount}회`
              : ""}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            [
              "평균 낙찰가",
              auctionStats.avgSoldPrice > 0 ? auctionStats.avgSoldPrice : "—",
            ],
            [
              "최고 낙찰가",
              auctionStats.maxSoldPrice > 0 ? auctionStats.maxSoldPrice : "—",
            ],
            ["팀장", `${auctionStats.captainCount}회`],
            ["경매 등장", `${auctionStats.totalAuctions}회`],
          ].map(([k, v]) => (
            <div key={k as string}>
              <p className="text-[11px] text-text-muted">{k}</p>
              <p className="text-base font-extrabold tabular-nums text-text-primary">
                {v}
              </p>
            </div>
          ))}
        </div>
        {auctionStats.titles.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {auctionStats.titles.map((t: any) => (
              <span
                key={t.key}
                title={t.description}
                className="inline-flex items-center gap-1 rounded-full bg-accent-warning/10 px-2 py-0.5 text-[11px] font-bold text-accent-warning"
              >
                <Star className="h-3 w-3" />
                {t.label}
              </span>
            ))}
          </div>
        )}
      </div>
    );

  const summaryTab = (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {statCells.map((c) => (
          <div key={c.label} className="rounded-lg bg-bg-tertiary px-4 py-3">
            <p className="text-xs font-bold text-text-muted">{c.label}</p>
            <p
              className={cn(
                "truncate text-xl font-extrabold tabular-nums",
                c.accent ? "text-accent-primary" : "text-text-primary",
              )}
            >
              {c.value}
            </p>
            <p className="truncate text-[11px] text-text-muted">{c.sub}</p>
          </div>
        ))}
      </div>
      {/* 라인별 점수(팀 나누기 기준) + 같은 기준의 능력치 — 서로 어긋나지 않는다 */}
      <div className="grid items-center gap-4 rounded-xl border border-bg-tertiary bg-bg-secondary p-4 md:grid-cols-[280px_minmax(0,1fr)]">
        <div className="flex flex-col items-center">
          <h3 className="self-start text-sm font-bold text-text-primary">
            라인별 점수
          </h3>
          <div className="text-text-secondary">
            <RoleScorePentagon
              scores={showRiot ? primary?.balanceScores : null}
              roleTiers={showRiot ? primary?.roleTiers : null}
              mainRole={primary?.mainRole}
              subRole={primary?.subRole}
            />
          </div>
        </div>
        <LaneAbilityPanel userId={userId} />
      </div>
      {auctionCard}
    </div>
  );

  return (
    <div className="flex-grow p-3 sm:p-4 md:p-6">
      {/* 왼쪽 프로필 카드 + 오른쪽 탭(2026-12-10). 예전엔 배경이 360px 를 먹어 앱(1280×720) 첫 화면에
          배경·이름·소개만 보였다. 폰은 카드 아래로 탭이 내려간다 */}
      <div className="mx-auto grid max-w-[1480px] gap-4 lg:grid-cols-[400px_minmax(0,1fr)] lg:items-start xl:grid-cols-[440px_minmax(0,1fr)]">
        {profileCard}

        <section className="min-w-0">
          <div className="mb-4 flex items-center gap-1 border-b border-bg-tertiary">
            {activeGame === "LOL" &&
              TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  aria-current={tab === t.id ? "page" : undefined}
                  className={cn(
                    "-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-bold transition-colors",
                    tab === t.id
                      ? "border-text-primary text-text-primary"
                      : "border-transparent text-text-tertiary hover:text-text-secondary",
                  )}
                >
                  {t.label}
                  {t.count ? (
                    <span className="ml-1 font-semibold text-text-muted">
                      {t.count}
                    </span>
                  ) : null}
                </button>
              ))}
            {/* 게임 — 연동한 게임만. 신원(왼쪽 카드)은 공통이고 전적만 게임별 */}
            {availableGames.length > 1 && (
              <div className="ml-auto flex gap-1 pb-1.5">
                {availableGames.map((title) => (
                  <button
                    key={title}
                    type="button"
                    onClick={() => {
                      setActiveGame(title);
                      router.replace(
                        isOwnProfile
                          ? myProfilePath(title)
                          : userProfilePath(userId, title),
                        { scroll: false },
                      );
                    }}
                    aria-pressed={activeGame === title}
                    className={`rounded-md px-2.5 py-1 text-xs font-bold transition-colors ${
                      activeGame === title
                        ? "bg-accent-primary/15 text-accent-primary"
                        : "text-text-tertiary hover:text-text-secondary"
                    }`}
                  >
                    {GAMES[title].label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {activeGame === "PUBG" ? (
            <>
              {/* 내 프로필이면 계정 등록·관리 (예전 설정 → 게임 계정 → 배그) */}
              {isOwnProfile && (
                <div className="mb-6">
                  <PubgAccountsManager />
                </div>
              )}
              <PubgProfileSection
                userId={userId}
                accounts={profile.pubgAccounts ?? []}
                hideAccounts={isOwnProfile}
              />
            </>
          ) : tab === "summary" ? (
            summaryTab
          ) : tab === "records" ? (
            <div className="space-y-4">
              <CustomGameStatsCard userId={userId} ranking={nexusRanking} />
              <NexusMatchHistoryList userId={userId} />
              {/* 광고 — 기록을 다 본 뒤 */}
              <AdSlotCard slotKey="profile" minHeight={100} />
            </div>
          ) : tab === "champions" ? (
            showChampStats ? (
              <NexusChampionsPanel userId={userId} />
            ) : (
              <p className="rounded-xl border border-bg-tertiary bg-bg-secondary p-6 text-center text-sm text-text-secondary">
                챔피언 통계를 공개하지 않은 사람이에요.
              </p>
            )
          ) : (
            // 연동된 Riot 계정 · 라인별 선호 챔피언 (내 프로필이면 추가·대표 지정·수정·연동 해제)
            <LolAccountsSide
              accounts={profile.riotAccounts ?? []}
              own={isOwnProfile}
              showAccounts={showRiot}
              showPreferred={showChampStats}
              gamePrefix={gamePrefix}
              getChampionKey={getChampionKey}
              getChampionName={getChampionName}
              onChanged={refreshProfile}
            />
          )}
        </section>
      </div>
      {isOwnProfile && (
        <ProfileEditModal
          isOpen={editOpen}
          onClose={() => setEditOpen(false)}
          banner={profile.profileBanner}
          onSaved={refreshProfile}
        />
      )}
    </div>
  );
}
