"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuthStore } from "@/stores/auth-store";
import { roomApi } from "@/lib/api-client";
import { connectRoomSocket, roomSocketHelpers } from "@/lib/socket-client";
import { useDebounce } from "@/hooks/useDebounce";
import { cn } from "@/lib/utils";
import { NEXUS_DISCORD_INVITE_URL } from "@/lib/constants";
import { RoomCard } from "@/components/domain";
import { EmptyState, RoomCardSkeleton } from "@/components/ui";
import {
  RefreshCcw,
  Home,
  Search,
  Gavel,
  ListOrdered,
  Scale,
  ArrowLeftRight,
  LayoutGrid,
  Crosshair,
  Trophy,
} from "lucide-react";
import {
  GAMES,
  PUBG_PLATFORMS,
  PUBG_PLATFORM_LABELS,
  pubgGameModes,
  type PubgGameMode,
  type PubgPlatform,
} from "@nexus/types";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useDesktopMode } from "@/hooks/useDesktopMode";
import { DesktopRoomCard } from "@/components/desktop-shell/DesktopRoomCard";
import { getRoomEntry } from "@/components/domain/room-entry";

export type StatusFilter = "ALL" | "WAITING" | "IN_PROGRESS" | "COMPLETED";
type ModeFilter =
  "ALL" | "AUCTION" | "SNAKE_DRAFT" | "AUTO_BALANCE" | "MANUAL_TEAM";
export type SortOption = "newest" | "oldest" | "mostPlayers" | "leastPlayers";

const IN_PROGRESS_STATUSES = new Set([
  "IN_PROGRESS",
  "TEAM_SELECTION",
  "DRAFT",
  "ROLE_SELECTION",
  "DRAFT_COMPLETED",
]);

export const roomSortOptions: { value: SortOption; label: string }[] = [
  { value: "newest", label: "최신순" },
  { value: "oldest", label: "오래된순" },
  { value: "mostPlayers", label: "인원 많은순" },
  { value: "leastPlayers", label: "인원 적은순" },
];

/**
 * 배그 방 목록의 1순위는 **경기 모드**다.
 *
 * 킬내기와 배틀로얄은 정원도 진행 방식도 결과 처리도 다른, 사실상 다른
 * 경기다. 반면 팀 편성 방식(경매·스네이크…)은 그 안에서 사람을 담는 방법일
 * 뿐이라 고르는 순서가 뒤다. 롤은 경기 모드가 하나뿐이라 지금처럼
 * 팀 편성이 1순위다.
 */
const PUBG_MODE_ICONS: Record<PubgGameMode, typeof Crosshair> = {
  KILL_MATCH: Crosshair,
  BATTLE_ROYALE: Trophy,
  FREE_MATCH: LayoutGrid,
};

const pubgModeOptions = () => [
  {
    value: "ALL" as const,
    label: "전체",
    description: "모든 경기 모드 보기",
    icon: LayoutGrid,
  },
  ...pubgGameModes().map((mode) => ({
    value: mode.mode,
    label: mode.label,
    description: `${mode.roomSizes[0]}~${mode.roomSizes[mode.roomSizes.length - 1]}명 · 4인 스쿼드`,
    icon: PUBG_MODE_ICONS[mode.mode],
  })),
];

const modeOptions = [
  {
    value: "ALL" as const,
    label: "전체",
    description: "모든 방식의 방 보기",
    icon: LayoutGrid,
  },
  {
    value: "AUCTION" as const,
    label: "경매",
    description: "포인트로 팀원을 영입",
    icon: Gavel,
  },
  {
    value: "SNAKE_DRAFT" as const,
    label: "스네이크",
    description: "순서대로 번갈아 선택",
    icon: ListOrdered,
  },
  {
    value: "AUTO_BALANCE" as const,
    label: "자동 밸런스",
    description: "티어 기준으로 자동 구성",
    icon: Scale,
  },
  {
    value: "MANUAL_TEAM" as const,
    label: "자유 팀 선택",
    description: "원하는 팀을 직접 선택",
    icon: ArrowLeftRight,
  },
];

interface RoomListProps {
  gameTitle?: "LOL" | "PUBG";
  /** 빈 목록 상태에서 방 생성 모달을 여는 콜백 (페이지가 모달과 로그인 리다이렉트를 소유) */
  onCreateRoom?: () => void;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: StatusFilter;
  onStatusFilterChange: (value: StatusFilter) => void;
  showOnlyJoinable: boolean;
  onShowOnlyJoinableChange: (value: boolean) => void;
  sortBy: SortOption;
  onSortByChange: (value: SortOption) => void;
}

export function RoomList({
  gameTitle = "LOL",
  onCreateRoom,
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  showOnlyJoinable,
  onShowOnlyJoinableChange,
  sortBy,
  onSortByChange,
}: RoomListProps) {
  const router = useRouter();
  const currentUserId = useAuthStore((state) => state.user?.id);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const authLoading = useAuthStore((state) => state.isLoading);

  const [modeFilter, setModeFilter] = useState<ModeFilter>("ALL");
  // 배그는 경기 모드가 1순위 필터다.
  const [gameModeFilter, setGameModeFilter] = useState<PubgGameMode | "ALL">(
    "ALL",
  );
  // 스배와 카배는 같이 못 하므로 목록에서 갈라 볼 수 있어야 한다.
  const [platformFilter, setPlatformFilter] = useState<PubgPlatform | "ALL">(
    "ALL",
  );

  // Debounce search query to improve performance
  const debouncedSearchQuery = useDebounce(searchQuery, 300);

  const roomQuery = useMemo(
    () => ({
      gameTitle,
      status: statusFilter === "ALL" ? undefined : statusFilter,
      teamMode: modeFilter === "ALL" ? undefined : modeFilter,
      pubgPlatform:
        gameTitle === "PUBG" && platformFilter !== "ALL"
          ? platformFilter
          : undefined,
      pubgGameMode:
        gameTitle === "PUBG" && gameModeFilter !== "ALL"
          ? gameModeFilter
          : undefined,
      // 비공개 방도 목록에 보여준다(자물쇠 표시). 입장은 로비에서 비밀번호를 받는다.
      includePrivate: true,
      search: debouncedSearchQuery || undefined,
      sort: sortBy,
      limit: 24,
    }),
    [
      gameTitle,
      statusFilter,
      modeFilter,
      platformFilter,
      gameModeFilter,
      debouncedSearchQuery,
      sortBy,
    ],
  );

  // 방 목록은 React Query(커서 페이지)로 — 예전엔 효과에서 loadRooms() 로 setIsLoading·
  // setRooms 했다(react-hooks/set-state-in-effect). 필터·정렬·검색이 바뀌면 키가 바뀌어
  // 첫 페이지부터 다시 불러오고, "방 더 보기" 는 다음 쪽을 이어 붙인다.
  const roomsQuery = useInfiniteQuery({
    queryKey: ["rooms", "list", roomQuery],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      roomApi.getRooms({
        ...roomQuery,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const rooms = useMemo(() => {
    // 쪽 사이에 방이 옮겨 와 겹칠 수 있어 id 로 한 번만 남긴다
    const seen = new Set<string>();
    const list: any[] = [];
    for (const page of roomsQuery.data?.pages ?? []) {
      for (const room of page.items as any[]) {
        if (seen.has(room.id)) continue;
        seen.add(room.id);
        list.push(room);
      }
    }
    return list;
  }, [roomsQuery.data]);
  const pages = roomsQuery.data?.pages;
  const totalRooms: number = pages?.[pages.length - 1]?.total ?? 0;
  const nextCursor = roomsQuery.hasNextPage;
  const isLoading = roomsQuery.isLoading;
  const isLoadingMore = roomsQuery.isFetchingNextPage;
  const roomsError = roomsQuery.error as any;
  const error: string | null = roomsQuery.isError
    ? (roomsError?.response?.data?.message ??
      roomsError?.message ??
      "방 목록을 불러오지 못했습니다.")
    : null;
  // 다시 불러오기(append=true 면 다음 쪽) — 예전 이름 그대로 둔다
  const { refetch: refetchRooms, fetchNextPage } = roomsQuery;
  const loadRooms = useCallback(
    async (append = false) => {
      if (append) await fetchNextPage();
      else await refetchRooms();
    },
    [fetchNextPage, refetchRooms],
  );

  const visibleRooms = useMemo(() => {
    if (!showOnlyJoinable) return rooms;
    return rooms.filter((room) => {
      const currentPlayers = (room.participants ?? []).filter(
        (participant: any) => participant.role !== "SPECTATOR",
      ).length;
      const isFull = currentPlayers >= room.maxParticipants;
      const isParticipant =
        !!currentUserId &&
        (room.participants ?? []).some((p: any) => p.userId === currentUserId);
      const isJoinable =
        room.status === "WAITING" &&
        (!isFull || room.allowSpectators !== false);
      return isJoinable || isParticipant;
    });
  }, [rooms, showOnlyJoinable, currentUserId]);

  // 실시간 델타가 오면 불러온 쪽들을 서버 기준으로 다시 조회한다. 구독 응답의
  // 전체 배열은 무시해, 페이지네이션 상태를 덮어쓰지 않는다.
  useEffect(() => {
    if (authLoading || !isAuthenticated) return;
    if (!connectRoomSocket()) return;

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    roomSocketHelpers.subscribeRoomList(() => undefined);
    roomSocketHelpers.onRoomListUpdated(() => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => void loadRooms(), 250);
    });

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      roomSocketHelpers.unsubscribeRoomList();
      roomSocketHelpers.offRoomListUpdated();
    };
  }, [authLoading, isAuthenticated, loadRooms]);

  // 데스크톱 앱이면 앱 카드(눌러서 들어가기)로
  const desktop = useDesktopMode();

  const handleRoomClick = (roomId: string) => {
    if (!isAuthenticated) {
      const redirect = encodeURIComponent(
        `/${GAMES[gameTitle].slug}/tournaments/${roomId}/lobby`,
      );
      router.push(`/auth/login?redirect=${redirect}`);
      return;
    }
    router.push(`/${GAMES[gameTitle].slug}/tournaments/${roomId}/lobby`);
  };

  /**
   * 1순위 필터.
   *
   * 배그는 경기 모드(킬내기·배틀로얄)가 먼저다 — 정원도 진행도 결과도 다른
   * 사실상 다른 경기라서다. 팀 편성 방식은 그 안에서 사람을 담는 방법이라
   * 아래 줄로 내린다. 롤은 경기 모드가 하나뿐이라 지금처럼 팀 편성이 1순위다.
   */
  const isPubg = gameTitle === "PUBG";
  const primaryOptions = isPubg
    ? pubgModeOptions()
    : modeOptions.filter(
        (option) =>
          option.value === "ALL" ||
          GAMES[gameTitle].teamModes.includes(option.value),
      );
  const primaryValue = isPubg ? gameModeFilter : modeFilter;
  const selectPrimary = (value: string) => {
    if (isPubg) setGameModeFilter(value as PubgGameMode | "ALL");
    else setModeFilter(value as ModeFilter);
  };

  return (
    <div className="space-y-8">
      <section aria-labelledby="room-mode-heading">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2
            id="room-mode-heading"
            className="text-sm font-bold text-text-primary"
          >
            {gameTitle === "PUBG" ? "경기 모드" : "모드 선택"}
          </h2>
          {gameTitle === "PUBG" && (
            <div className="flex items-center gap-1.5">
              {(["ALL", ...PUBG_PLATFORMS] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setPlatformFilter(value)}
                  aria-pressed={platformFilter === value}
                  className={cn(
                    "rounded-lg px-3 py-1.5 text-xs font-bold transition-colors",
                    platformFilter === value
                      ? "bg-accent-primary text-accent-on"
                      : "bg-bg-tertiary/60 text-text-secondary hover:text-text-primary",
                  )}
                >
                  {value === "ALL" ? "전체" : PUBG_PLATFORM_LABELS[value].short}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 앱(본문 920px)에선 설명 없이 한 줄 칩 — 설명은 마우스를 올리면 */}
        {desktop ? (
          <div className="flex flex-wrap gap-2">
            {primaryOptions.map((option) => {
              const Icon = option.icon;
              const isSelected = primaryValue === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  title={option.description}
                  onClick={() =>
                    selectPrimary(isSelected ? "ALL" : (option.value as never))
                  }
                  aria-pressed={isSelected}
                  className={cn(
                    "flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-[13px] font-semibold transition-colors",
                    isSelected
                      ? "bg-accent-primary/15 text-accent-primary"
                      : "bg-bg-secondary/70 text-text-secondary hover:bg-bg-secondary hover:text-text-primary",
                  )}
                >
                  <Icon className="h-4 w-4" />
                  {option.label}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {primaryOptions.map((option) => {
              const Icon = option.icon;
              const isSelected = primaryValue === option.value;

              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() =>
                    selectPrimary(isSelected ? "ALL" : (option.value as never))
                  }
                  aria-pressed={isSelected}
                  className={cn(
                    "group flex min-w-0 items-center gap-3 rounded-xl border p-4 text-left transition-all duration-150",
                    isSelected
                      ? "border-accent-primary/40 bg-accent-primary/10 shadow-[0_8px_24px_rgb(var(--color-accent-primary)/0.08)]"
                      : "border-bg-tertiary/60 bg-bg-secondary/55 hover:border-bg-elevated hover:bg-bg-secondary",
                  )}
                >
                  <span
                    className={cn(
                      "flex h-10 w-10 flex-none items-center justify-center rounded-lg transition-colors",
                      isSelected
                        ? "bg-accent-primary text-accent-on"
                        : "bg-bg-elevated/50 text-text-secondary group-hover:text-text-primary",
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span
                      className={cn(
                        "block truncate text-sm font-bold",
                        isSelected
                          ? "text-accent-primary"
                          : "text-text-primary",
                      )}
                    >
                      {option.label}
                    </span>
                    <span className="mt-1 block truncate text-xs text-text-tertiary">
                      {option.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* 팀 편성은 2순위 — 경기 모드를 고른 뒤에 좁히는 조건이다. */}
        {isPubg && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-text-tertiary">
              팀 편성
            </span>
            {modeOptions
              .filter(
                (option) =>
                  option.value === "ALL" ||
                  GAMES.PUBG.teamModes.includes(option.value),
              )
              .map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setModeFilter(option.value)}
                  aria-pressed={modeFilter === option.value}
                  className={cn(
                    "rounded-lg px-3 py-1.5 text-xs font-bold transition-colors",
                    modeFilter === option.value
                      ? "bg-accent-primary text-accent-on"
                      : "bg-bg-tertiary/60 text-text-secondary hover:text-text-primary",
                  )}
                >
                  {option.label}
                </button>
              ))}
          </div>
        )}
      </section>

      {/* Results */}
      {isLoading && rooms.length === 0 ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-6">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <RoomCardSkeleton key={i} />
          ))}
        </div>
      ) : error ? (
        <EmptyState
          icon={RefreshCcw}
          title="방 목록을 불러올 수 없습니다"
          description={error}
          action={{
            label: "다시 시도",
            onClick: () => void loadRooms(),
          }}
          className="py-16 md:py-24"
        />
      ) : visibleRooms.length === 0 ? (
        rooms.length === 0 ? (
          <EmptyState
            icon={Home}
            title="아직 열린 게임 방이 없습니다"
            description={
              <>
                첫 방을 만들면 이 목록 맨 위에 바로 노출됩니다. 처음이라면
                가이드에서 팀 구성 방식을 먼저 확인해 보세요.{" "}
                <a
                  href={NEXUS_DISCORD_INVITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent-primary hover:underline"
                >
                  Discord에서 같이 할 사람 찾기
                </a>
              </>
            }
            action={
              onCreateRoom
                ? { label: "방 만들기", onClick: onCreateRoom }
                : undefined
            }
            secondaryAction={{
              label: "가이드 보기",
              href: `/${GAMES[gameTitle].slug}/guide`,
            }}
            className="py-16 md:py-24"
          />
        ) : (
          <EmptyState
            icon={Search}
            title="조건에 맞는 방이 없습니다"
            description="필터 조건을 변경하거나 검색어를 수정해보세요."
            action={{
              label: "필터 초기화",
              onClick: () => {
                onStatusFilterChange("ALL");
                setModeFilter("ALL");
                onSearchQueryChange("");
                onShowOnlyJoinableChange(false);
                onSortByChange("newest");
              },
            }}
            className="py-16 md:py-24"
          />
        )
      ) : desktop ? (
        // 데스크톱 앱 — 두 줄 카드, 내가 참가 중인 방을 맨 앞에
        <div className="grid grid-cols-[repeat(auto-fill,minmax(420px,1fr))] gap-3 animate-fade-in">
          {[...visibleRooms]
            .sort(
              (a, b) =>
                Number(getRoomEntry(b, currentUserId).isParticipant) -
                Number(getRoomEntry(a, currentUserId).isParticipant),
            )
            .map((room) => (
              <DesktopRoomCard
                key={room.id}
                room={room}
                currentUserId={currentUserId}
                onClick={() => handleRoomClick(room.id)}
              />
            ))}
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-6 animate-fade-in">
          {visibleRooms.map((room) => (
            <RoomCard
              key={room.id}
              room={room}
              currentUserId={currentUserId}
              onClick={() => handleRoomClick(room.id)}
            />
          ))}
        </div>
      )}

      {/* Results count */}
      {rooms.length > 0 && (
        <div className="flex flex-col items-center gap-3 pt-2">
          <p className="text-center text-sm text-text-tertiary">
            {showOnlyJoinable
              ? `현재 불러온 방 중 ${visibleRooms.length}개 표시 · `
              : ""}
            {rooms.length}/{totalRooms}개 불러옴
          </p>
          {nextCursor && (
            <button
              type="button"
              onClick={() => void loadRooms(true)}
              disabled={isLoadingMore}
              className="rounded-lg border border-bg-tertiary bg-bg-secondary px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoadingMore ? "불러오는 중..." : "방 더 보기"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
