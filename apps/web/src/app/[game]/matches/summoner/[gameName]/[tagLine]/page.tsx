"use client";

import { userProfilePath } from "@/lib/profile-routes";
import { useParams, useRouter } from "next/navigation";
import { useGamePrefix } from "@/hooks/useCurrentGame";
import { useRequireGame } from "@/components/games/RequireGame";
import { useState, useEffect, useRef, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { riotApi, matchApi, statsApi, rankingApi } from "@/lib/api-client";
import { Button, Badge, Skeleton } from "@/components/ui";
import { useToast } from "@/components/ui/Toast";
import {
  ArrowLeft,
  TrendingUp,
  Sword,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Shield,
  Clock3,
  AlertCircle,
} from "lucide-react";
import Link from "next/link";
import Image from "next/image";

import {
  getChampionIcon,
  getProfileIconUrl,
  getTierImage,
} from "@/components/matches/match-utils";
import { useDdragonVersion } from "@/hooks/useDdragonVersion";
import type {
  SummonerData,
  ChampionStats,
  NexusMatchHistory,
} from "@/components/matches/match-utils";
import { getQueueTypeName } from "@/components/matches/match-utils";
import { getChampionKoreanName } from "@nexus/types";
import RecentStatsSummary from "@/components/matches/RecentStatsSummary";
import { RoleRecordList } from "@/components/domain/RoleRecordList";
import RiotMatchList from "@/components/matches/RiotMatchList";
import { AdSlotCard } from "@/components/ads/AdSlot";
import { useDesktopMode } from "@/hooks/useDesktopMode";
import { SummonerHeader } from "@/components/matches/SummonerHeader";
import {
  useRecentStats,
  type RecentTab,
} from "@/components/matches/recent-stats";

type QueueGroup = "ranked" | "normal" | "aram" | "custom" | "all";

interface ChampionStatsCacheResponse {
  queueGroup: QueueGroup;
  matchCount: number;
  isPartial: boolean;
  computedAt: string;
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
}

interface FetchStatusResponse {
  userId: string;
  queuedAt: string | null;
  accounts: Array<{
    puuid: string;
    gameName: string;
    tagLine: string;
    isPrimary: boolean;
  }>;
  queueGroups: Array<{
    queueGroup: QueueGroup;
    fetchedAt: string | null;
    matchCount: number;
    isPartial: boolean;
    computedAt: string | null;
  }>;
}

export default function SummonerStatsPage() {
  // 소환사 검색·챔피언 기록은 롤 전용 개념이다. `/pubg/...` 에서는 404.
  useRequireGame("LOL");
  const params = useParams();
  const router = useRouter();
  const gamePrefix = useGamePrefix();
  const queryClient = useQueryClient();
  // 데스크톱 앱이면 머리 첫 줄에 검색창을 넣고 칸 여섯을 한 줄로(SummonerHeader)
  const desktop = useDesktopMode();
  const { addToast } = useToast();
  const gameName = decodeURIComponent(params.gameName as string).replace(
    /[\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g,
    "",
  );
  const tagLine = decodeURIComponent(params.tagLine as string).replace(
    /[\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g,
    "",
  );

  const [isRefreshing, setIsRefreshing] = useState(false);
  // 「n분 전」 표시의 기준 시각 — 그릴 때마다 Date.now() 를 부르지 않고 화면을 연 시각으로 잡는다
  const [openedAt] = useState(() => Date.now());
  const [refreshCooldown, setRefreshCooldown] = useState(0); // 갱신 쿨다운 (초)
  const [searchInput, setSearchInput] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0); // 히스토리 변경 시 리렌더 트리거
  const [champStatTab, setChampStatTab] = useState<QueueGroup | "nexus">(
    "ranked",
  );

  // 최근 검색 히스토리 (localStorage, 최대 10개)
  const HISTORY_KEY = "summoner_search_history";
  const MAX_HISTORY = 10;

  const getHistory = (): string[] => {
    try {
      return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    } catch {
      return [];
    }
  };

  const saveToHistory = (gameName: string, tagLine: string) => {
    const entry = `${gameName}#${tagLine}`;
    const history = getHistory().filter(
      (h) => h.toLowerCase() !== entry.toLowerCase(),
    );
    history.unshift(entry);
    localStorage.setItem(
      HISTORY_KEY,
      JSON.stringify(history.slice(0, MAX_HISTORY)),
    );
  };

  const removeFromHistory = (entry: string) => {
    const history = getHistory().filter((h) => h !== entry);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  };

  const navigateToSummoner = (
    riotIdGameName: string,
    riotIdTagline: string,
  ) => {
    if (riotIdGameName && riotIdTagline) {
      router.push(
        `${gamePrefix}/matches/summoner/${encodeURIComponent(riotIdGameName)}/${encodeURIComponent(riotIdTagline)}`,
      );
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const input = searchInput.trim();
    if (!input) return;

    const hashIndex = input.lastIndexOf("#");
    if (hashIndex === -1) {
      addToast(
        "소환사명#태그 형식으로 입력해주세요 (예: Hide on bush#KR1)",
        "error",
      );
      return;
    }

    const searchGameName = input.substring(0, hashIndex).trim();
    const searchTagLine = input.substring(hashIndex + 1).trim();

    if (!searchGameName || !searchTagLine) {
      addToast(
        "소환사명#태그 형식으로 입력해주세요 (예: Hide on bush#KR1)",
        "error",
      );
      return;
    }

    saveToHistory(searchGameName, searchTagLine);
    setShowHistory(false);
    router.push(
      `${gamePrefix}/matches/summoner/${encodeURIComponent(searchGameName)}/${encodeURIComponent(searchTagLine)}`,
    );
  };

  // DDragon 최신 버전 조회 (1주일 캐시 — 패치 주기에 맞춤)
  const ddragonVersion = useDdragonVersion();

  // 소환사 기본 정보 (Riot API)
  const {
    data: summoner,
    isLoading: isSummonerLoading,
    error: summonerError,
  } = useQuery<SummonerData>({
    queryKey: ["summoner", gameName, tagLine],
    queryFn: () => riotApi.getSummoner(gameName, tagLine),
    staleTime: 2 * 60 * 1000,
    retry: false,
  });

  // 소환사 로드 성공 시 히스토리에 자동 저장
  useEffect(() => {
    if (summoner?.gameName && summoner?.tagLine) {
      saveToHistory(summoner.gameName, summoner.tagLine);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summoner?.gameName, summoner?.tagLine]);

  // 검색창 외부 클릭 시 히스토리 드롭다운 닫기
  const searchContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setShowHistory(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // 라이브 게임 조회 (30초 폴링)
  // staleTime을 폴링 간격과 동일하게 설정 — 탭 복귀 시 중복 요청 방지
  const { data: liveGameData } = useQuery({
    queryKey: ["liveGame", gameName, tagLine],
    queryFn: () => riotApi.getLiveGame(gameName, tagLine),
    staleTime: 30_000,
    refetchInterval: 30_000,
    retry: false,
    enabled: !!summoner,
  });

  // Nexus 유저 ID 조회
  const { data: nexusUser } = useQuery({
    queryKey: ["nexusUser", gameName, tagLine],
    queryFn: () => statsApi.findUserByRiotAccount(gameName, tagLine),
    staleTime: 5 * 60 * 1000,
    retry: false,
    enabled: !!summoner,
  });

  const nexusUserId = nexusUser?.found ? nexusUser.userId : null;

  // Nexus 매치 히스토리
  const { data: nexusMatches = [] } = useQuery<NexusMatchHistory[]>({
    queryKey: ["nexusMatches", nexusUserId],
    queryFn: () => matchApi.getUserMatchHistory(nexusUserId!, 20, 0),
    staleTime: 2 * 60 * 1000,
    enabled: !!nexusUserId,
  });

  // 「최근 전적 요약」 큐 탭 — 머리의 플레이 지표 칸(킬 관여·분당 골드)도 같은 큐를 따른다.
  // 같은 queryKey 라 요약 칸과 머리가 한 번만 받아 온다.
  const [summaryTab, setSummaryTab] = useState<RecentTab>("soloRanked");
  const recentSummary = useRecentStats({
    gameName,
    tagLine,
    puuid: summoner?.puuid,
    nexusMatches,
    tab: summoner?.puuid ? summaryTab : "nexus",
  });

  const { data: fetchStatus } = useQuery<FetchStatusResponse>({
    queryKey: ["statsFetchStatus", nexusUserId],
    queryFn: () => statsApi.getFetchStatus(nexusUserId!),
    staleTime: 60 * 1000,
    enabled: !!nexusUserId,
  });

  const currentQueueGroup = champStatTab === "nexus" ? null : champStatTab;

  const {
    data: championStatsCache,
    isLoading: isLoadingChampionStats,
    isFetching: isFetchingChampionStats,
  } = useQuery<ChampionStatsCacheResponse>({
    queryKey: ["championStatsCache", gameName, tagLine, currentQueueGroup],
    queryFn: () =>
      statsApi.getChampionStats(gameName, tagLine, currentQueueGroup!),
    staleTime: 10 * 60 * 1000,
    // 랭크 탭에서는 시즌 스캔이 끝나기 전까지 이 값을 대신 그린다(대체 표시).
    // currentQueueGroup 이 "ranked" 라 조건은 그대로지만, 의존 관계를 남겨 둔다.
    enabled: !!gameName && !!tagLine && !!nexusUserId && !!currentQueueGroup,
  });

  // 랭크 챔피언 시즌 누적 통계 (등록 무관, background 스캔). 수집 중이면 폴링.
  const { data: championSeasonData, isLoading: isLoadingSeasonStats } =
    useQuery({
      queryKey: ["championSeasonStats", gameName, tagLine],
      queryFn: () => statsApi.getChampionSeasonStats(gameName, tagLine),
      staleTime: 60 * 1000,
      enabled:
        !!gameName && !!tagLine && !!summoner && champStatTab === "ranked",
      refetchInterval: (query) => {
        const s = query.state.data?.status;
        return s === "queued" || s === "scanning" ? 5000 : false;
      },
    });

  const { data: nexusRanking } = useQuery({
    queryKey: ["nexusRanking", nexusUserId],
    queryFn: () => rankingApi.getUserRanking(nexusUserId!),
    staleTime: 5 * 60 * 1000,
    enabled: !!nexusUserId,
  });

  // 챔피언 숙련도 (championId → 포인트/레벨)
  const { data: masteryList } = useQuery({
    queryKey: ["championMastery", gameName, tagLine],
    queryFn: () => riotApi.getSummonerMastery(gameName, tagLine),
    staleTime: 10 * 60 * 1000,
    retry: false,
    enabled: !!summoner,
  });

  const masteryById = useMemo(() => {
    const map = new Map<
      number,
      { championPoints: number; championLevel: number }
    >();
    (masteryList ?? []).forEach((m) =>
      map.set(m.championId, {
        championPoints: m.championPoints,
        championLevel: m.championLevel,
      }),
    );
    return map;
  }, [masteryList]);

  const formatMasteryPoints = (points: number): string => {
    if (points >= 1_000_000) return `${(points / 1_000_000).toFixed(1)}M`;
    if (points >= 1000) return `${Math.round(points / 1000)}K`;
    return String(points);
  };

  const REFRESH_COOLDOWN_SEC = 30; // 갱신 쿨다운 30초

  const handleRefresh = async () => {
    if (isRefreshing || refreshCooldown > 0) return;
    setIsRefreshing(true);
    try {
      if (nexusUserId) {
        await statsApi.refreshStats(nexusUserId, currentQueueGroup ?? "ranked");
        await queryClient.invalidateQueries({
          queryKey: ["statsFetchStatus", nexusUserId],
        });
      }
      await queryClient.invalidateQueries({
        queryKey: ["summoner", gameName, tagLine],
      });
      await queryClient.invalidateQueries({
        queryKey: ["riotMatches", gameName, tagLine],
      });
      await queryClient.invalidateQueries({
        queryKey: ["championStatsCache", gameName, tagLine],
      });
      await queryClient.invalidateQueries({
        queryKey: ["recentAllStats", gameName, tagLine],
      });
      await queryClient.invalidateQueries({
        queryKey: ["recentSoloRankedStats", gameName, tagLine],
      });
      await queryClient.invalidateQueries({
        queryKey: ["recentFlexRankedStats", gameName, tagLine],
      });
      await queryClient.invalidateQueries({
        queryKey: ["recentNormalStats", gameName, tagLine],
      });
      await queryClient.invalidateQueries({
        queryKey: ["recentAramStats", gameName, tagLine],
      });
      // 갱신 성공 시 쿨다운 시작
      setRefreshCooldown(REFRESH_COOLDOWN_SEC);
      const timer = setInterval(() => {
        setRefreshCooldown((prev) => {
          if (prev <= 1) {
            clearInterval(timer);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    } catch (err: any) {
      if (err?.response?.status === 429) {
        addToast(
          "새로고침 요청이 너무 많습니다. 잠시 후 다시 시도해주세요.",
          "warning",
        );
      } else {
        addToast("데이터 새로고침에 실패했습니다.", "error");
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  const formatRelativeTime = (value?: string | null) => {
    if (!value) return "기록 없음";

    const diffMs = openedAt - new Date(value).getTime();
    const diffMinutes = Math.max(0, Math.floor(diffMs / 60000));

    if (diffMinutes < 1) return "방금 전";
    if (diffMinutes < 60) return `${diffMinutes}분 전`;

    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) return `${diffHours}시간 전`;

    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays}일 전`;
  };

  const calculateWinRate = () => {
    if (!summoner || (!summoner.wins && !summoner.losses)) return 0;
    const total = (summoner.wins || 0) + (summoner.losses || 0);
    if (total === 0) return 0;
    return Math.round(((summoner.wins || 0) / total) * 100);
  };

  const calculateChampionStats = (): ChampionStats[] => {
    const statsMap = new Map<number, ChampionStats>();

    nexusMatches.forEach((match) => {
      const p = match.participant;
      if (!p) return;
      const championId = p.championId;
      const existing = statsMap.get(championId);
      if (existing) {
        existing.games++;
        if (p.win) existing.wins++;
        else existing.losses++;
        existing.kills += p.kills;
        existing.deaths += p.deaths;
        existing.assists += p.assists;
      } else {
        statsMap.set(championId, {
          championId,
          championName: p.championName,
          games: 1,
          wins: p.win ? 1 : 0,
          losses: p.win ? 0 : 1,
          kills: p.kills,
          deaths: p.deaths,
          assists: p.assists,
        });
      }
    });

    return Array.from(statsMap.values()).sort((a, b) => b.games - a.games);
  };

  const isLoading = isSummonerLoading;
  const error = summonerError
    ? (summonerError as any)?.response?.data?.message ||
      "소환사 정보를 불러오는데 실패했습니다."
    : null;

  if (isLoading) {
    return (
      <div className="min-h-screen">
        {/* 검색 헤더 스켈레톤 */}
        <div className="border-b border-bg-tertiary bg-bg-secondary">
          <div className="container mx-auto px-4 py-3">
            <Skeleton className="h-10 w-80 mx-auto rounded-lg" />
          </div>
        </div>
        <div className="container mx-auto px-4 py-8">
          {/* 소환사 프로필 스켈레톤 */}
          <div className="bg-bg-secondary border border-bg-tertiary rounded-xl p-4 sm:p-6 mb-6">
            <div className="flex items-start gap-6">
              <Skeleton className="w-24 h-24 rounded-xl flex-shrink-0" />
              <div className="flex-grow space-y-3">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-9 w-48" />
                  <Skeleton className="h-6 w-16 rounded-full" />
                </div>
                <Skeleton className="h-4 w-32" />
                <div className="flex items-center gap-4 mt-4">
                  <Skeleton className="h-20 w-28 rounded-lg" />
                  <Skeleton className="h-20 w-28 rounded-lg" />
                  <Skeleton className="h-20 w-28 rounded-lg" />
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
            <div className="lg:col-span-2 space-y-6">
              <Skeleton className="h-48 w-full rounded-xl" />
              <div className="bg-bg-secondary border border-bg-tertiary rounded-xl p-4 sm:p-6">
                <Skeleton className="h-7 w-32 mb-4" />
                <div className="space-y-3">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <Skeleton key={i} className="h-20 w-full rounded-lg" />
                  ))}
                </div>
              </div>
            </div>
            <div className="space-y-6">
              <div className="bg-bg-secondary border border-bg-tertiary rounded-xl p-4 sm:p-6">
                <Skeleton className="h-7 w-28 mb-4" />
                <div className="space-y-3">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-14 w-full rounded-lg" />
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (error || !summoner) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <div className="text-center max-w-md">
          <p className="text-accent-danger mb-4">
            {error || "소환사를 찾을 수 없습니다."}
          </p>
          <Button onClick={() => router.push(`${gamePrefix}/matches`)}>
            전적 검색으로 돌아가기
          </Button>
        </div>
      </div>
    );
  }

  const winRate = calculateWinRate();
  const championStats = calculateChampionStats();
  const queueStatus = currentQueueGroup
    ? fetchStatus?.queueGroups.find(
        (entry) => entry.queueGroup === currentQueueGroup,
      )
    : null;
  const queueTabs: Array<{
    key: QueueGroup | "nexus";
    label: string;
    count?: number;
  }> = nexusUserId
    ? [
        { key: "ranked", label: "랭크" },
        { key: "normal", label: "일반" },
        { key: "aram", label: "칼바람" },
        { key: "custom", label: "내전" },
        { key: "all", label: "전체" },
        { key: "nexus", label: "DROP.ing" },
      ]
    : [
        { key: "ranked", label: "랭크" },
        { key: "nexus", label: "DROP.ing" },
      ];
  // 랭크 탭은 시즌 누적(등록 무관)이 목표지만, 그건 Riot 매치를 하나씩 받아
  // 합산하는 백그라운드 스캔이라 첫 조회에서는 비어 있다.
  //
  // 그런데 Nexus 가입자는 이미 우리가 인제스트해 둔 매치로 계산해 둔 값
  // (championStatsCache)이 손에 있다. 스캔이 끝날 때까지 빈 화면을 보여줄 이유가
  // 없으므로, 그동안은 이 값을 대신 그리고 스캔이 끝나면 시즌 전체 수치로 바꾼다.
  const isSeasonScanning =
    championSeasonData?.status === "queued" ||
    championSeasonData?.status === "scanning";
  const seasonStats = championSeasonData?.stats ?? [];
  // 시즌 결과가 아직 없을 때만 캐시로 메운다 (스캔이 끝나면 항상 시즌 값 우선).
  const rankedFallbackStats =
    seasonStats.length === 0 && nexusUserId
      ? (championStatsCache?.stats ?? [])
      : [];
  const isRankedUsingFallback =
    champStatTab === "ranked" && rankedFallbackStats.length > 0;

  const resolvedStats =
    champStatTab === "ranked"
      ? seasonStats.length > 0
        ? seasonStats
        : rankedFallbackStats
      : champStatTab === "nexus"
        ? championStats
        : nexusUserId
          ? (championStatsCache?.stats ?? [])
          : [];
  const currentMatchCount =
    champStatTab === "ranked"
      ? isRankedUsingFallback
        ? (championStatsCache?.matchCount ?? 0)
        : (championSeasonData?.scannedCount ?? 0)
      : champStatTab === "nexus"
        ? championStats.reduce((sum, stat) => sum + stat.games, 0)
        : (championStatsCache?.matchCount ?? queueStatus?.matchCount ?? 0);
  const currentComputedAt =
    champStatTab === "ranked"
      ? isRankedUsingFallback
        ? (championStatsCache?.computedAt ?? null)
        : (championSeasonData?.lastScanAt ?? null)
      : champStatTab === "nexus"
        ? null
        : (championStatsCache?.computedAt ?? queueStatus?.computedAt ?? null);
  const isCurrentPartial =
    champStatTab === "ranked"
      ? // 대체값을 쓰는 동안은 시즌 전체가 아니므로 항상 부분 집계로 표시한다.
        isSeasonScanning || isRankedUsingFallback
      : champStatTab === "nexus"
        ? false
        : (championStatsCache?.isPartial ?? queueStatus?.isPartial ?? false);
  const currentFetchedAt =
    champStatTab === "nexus" || champStatTab === "ranked"
      ? null
      : (queueStatus?.fetchedAt ?? null);
  const isChampionTabLoading =
    champStatTab === "ranked"
      ? isLoadingSeasonStats &&
        !championSeasonData &&
        rankedFallbackStats.length === 0
      : champStatTab === "nexus"
        ? false
        : nexusUserId
          ? isLoadingChampionStats || isFetchingChampionStats
          : false;

  // 검색창·새로고침 — 웹 머리와 앱 머리(SummonerHeader)가 같은 것을 쓴다
  const searchBox = (
    <div
      ref={searchContainerRef}
      className={
        desktop ? "relative min-w-0 flex-1" : "flex-1 max-w-xl relative"
      }
    >
      <form onSubmit={handleSearch}>
        <div className="relative">
          <Search className="absolute left-3 sm:left-4 top-1/2 transform -translate-y-1/2 h-4 w-4 sm:h-5 sm:w-5 text-text-tertiary" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onFocus={() => setShowHistory(true)}
            placeholder="소환사명#태그"
            className="w-full pl-9 sm:pl-12 pr-3 sm:pr-4 py-2 sm:py-3 bg-bg-tertiary border border-bg-elevated rounded-xl text-text-primary placeholder-text-tertiary focus:outline-none focus:border-accent-primary transition-colors text-sm sm:text-base"
          />
        </div>
      </form>

      {/* 최근 검색 히스토리 드롭다운 */}
      {showHistory &&
        (() => {
          // historyVersion 참조로 삭제 시 리렌더 보장
          void historyVersion;
          const history = getHistory();
          if (!history.length) return null;
          return (
            <div className="absolute top-full left-0 right-0 mt-1 bg-bg-secondary border border-bg-tertiary rounded-xl shadow-xl z-50 overflow-hidden">
              <div className="px-3 py-2 text-[10px] text-text-tertiary font-medium border-b border-bg-tertiary">
                최근 검색
              </div>
              {history.map((entry) => (
                <div
                  key={entry}
                  className="flex items-center gap-2 px-3 py-2 hover:bg-bg-tertiary/60 cursor-pointer group"
                >
                  <Search className="h-3 w-3 text-text-tertiary flex-shrink-0" />
                  <span
                    className="flex-1 text-sm text-text-secondary group-hover:text-text-primary transition-colors"
                    onClick={() => {
                      const idx = entry.lastIndexOf("#");
                      if (idx !== -1) {
                        const gn = entry.substring(0, idx);
                        const tl = entry.substring(idx + 1);
                        saveToHistory(gn, tl);
                        setShowHistory(false);
                        router.push(
                          `${gamePrefix}/matches/summoner/${encodeURIComponent(gn)}/${encodeURIComponent(tl)}`,
                        );
                      }
                    }}
                  >
                    {entry}
                  </span>
                  <button
                    className="opacity-0 group-hover:opacity-100 text-text-tertiary hover:text-text-primary transition-all text-xs px-1"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeFromHistory(entry);
                      setHistoryVersion((v) => v + 1); // 리렌더 트리거
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          );
        })()}
    </div>
  );
  const refreshButton = (
    <Button
      onClick={handleRefresh}
      variant={isCurrentPartial ? "primary" : "secondary"}
      size="sm"
      disabled={isRefreshing || refreshCooldown > 0}
      className={`ml-auto ${isCurrentPartial ? "shadow-lg shadow-amber-500/10" : ""}`}
      title={
        refreshCooldown > 0 ? `${refreshCooldown}초 후 갱신 가능` : undefined
      }
    >
      <RefreshCw
        className={`h-4 w-4 sm:mr-2 ${isRefreshing ? "animate-spin" : ""}`}
      />
      <span className="hidden sm:inline">
        {isRefreshing
          ? "새로고침 중..."
          : refreshCooldown > 0
            ? `${refreshCooldown}초`
            : isCurrentPartial
              ? "수집 요청"
              : "새로고침"}
      </span>
    </Button>
  );

  return (
    <div className="min-h-screen">
      {/* Search Header — 앱에선 아래 SummonerHeader 첫 줄로 들어간다 */}
      {!desktop && (
        <div className="border-b border-bg-tertiary bg-bg-secondary">
          <div className="container mx-auto px-4 py-3">
            <div className="flex items-center gap-2 sm:gap-4">
              <Link
                href={`${gamePrefix}/matches`}
                className="inline-flex items-center gap-1 text-text-secondary hover:text-text-primary transition-colors text-xs sm:text-sm flex-shrink-0"
              >
                <ArrowLeft className="h-4 w-4" />
                <span className="hidden sm:inline">전적 검색</span>
              </Link>

              {searchBox}
            </div>
          </div>
        </div>
      )}

      <div className="max-w-screen-2xl mx-auto px-3 sm:px-6 py-4 sm:py-8">
        {/* Summoner Header — 앱·웹 공통 시안 B: 이름 한 줄 + 같은 크기 칸 여섯(웹은 폭 따라 2·3·6칸) */}
        <div className="mb-4 sm:mb-6">
          <SummonerHeader
            app={desktop}
            summoner={summoner}
            winRate={winRate}
            profileIconUrl={getProfileIconUrl(
              summoner.profileIconId,
              ddragonVersion,
            )}
            backHref={`${gamePrefix}/matches`}
            nexusProfileHref={
              nexusUserId ? userProfilePath(nexusUserId, "LOL") : null
            }
            nexusRanking={nexusRanking}
            isNexusUser={!!nexusUserId}
            masteryList={masteryList}
            liveText={
              liveGameData?.isLive
                ? [
                    liveGameData.gameInfo?.gameQueueConfigId != null
                      ? getQueueTypeName(
                          liveGameData.gameInfo.gameQueueConfigId,
                        )
                      : null,
                    liveGameData.gameInfo?.gameLength != null
                      ? `${Math.floor(liveGameData.gameInfo.gameLength / 60)}분`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : null
            }
            recent={{ tab: summaryTab, ...recentSummary }}
            searchBox={searchBox}
            refreshButton={refreshButton}
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
          {/* Main Column */}
          <div className="lg:col-span-2 space-y-6">
            {/* Recent Stats Summary (Ranked / Nexus tabs) */}
            <RecentStatsSummary
              gameName={gameName}
              tagLine={tagLine}
              puuid={summoner.puuid}
              nexusMatches={nexusMatches}
              tab={summaryTab}
              onTabChange={setSummaryTab}
            />

            {/* Riot Match List with Queue Type Tabs */}
            <RiotMatchList
              gameName={gameName}
              tagLine={tagLine}
              puuid={summoner.puuid}
              navigateToSummoner={navigateToSummoner}
              nexusUserId={nexusUserId}
            />

            {/* 광고 — 전적 목록을 다 본 뒤 문서 흐름 안에만 둔다 */}
            <AdSlotCard slotKey="profile" minHeight={90} />
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            {/* Champion Stats (tabbed) */}
            <div className="bg-bg-secondary border border-bg-tertiary rounded-xl p-4 sm:p-6">
              {/* 제목과 큐 탭은 두 줄 — 한 줄에 두면 옆 칸 폭에서 제목이 「챔피언 통/계」로 꺾이고 끝 탭이 잘렸다.
                  탭은 넘치면 다음 줄로(앱 1280×720·웹 1280 옆 칸 ~330px 에서 「Nexus」가 잘렸다) */}
              <div className="flex flex-col gap-3 mb-3 sm:mb-4">
                <h2 className="text-sm sm:text-xl font-bold text-text-primary flex items-center gap-2 whitespace-nowrap">
                  <Sword className="h-4 w-4 sm:h-5 sm:w-5 text-accent-primary" />
                  챔피언 통계
                </h2>
                <div className="flex flex-wrap gap-1 bg-bg-tertiary/50 rounded-lg p-0.5">
                  {queueTabs.map((tab) => {
                    const tabStatus =
                      tab.key === "nexus" || !fetchStatus
                        ? null
                        : fetchStatus.queueGroups.find(
                            (entry) => entry.queueGroup === tab.key,
                          );

                    return (
                      <button
                        key={tab.key}
                        onClick={() => setChampStatTab(tab.key)}
                        className={`flex flex-auto items-center justify-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                          champStatTab === tab.key
                            ? "bg-accent-primary text-accent-on"
                            : "text-text-secondary hover:text-text-primary"
                        }`}
                      >
                        {tab.label}
                        {tab.key !== "nexus" && tabStatus && (
                          <span
                            className={`text-[10px] ${champStatTab === tab.key ? "text-white/70" : "text-text-tertiary"}`}
                          >
                            {tabStatus.matchCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 랭크 탭: 시즌 누적(최근 100판) 상태 배너 — 등록 무관 표시 */}
              {champStatTab === "ranked" && (
                <div
                  className={`mb-4 rounded-lg border px-3 py-2 text-xs ${
                    isSeasonScanning || isRankedUsingFallback
                      ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
                      : "border-bg-tertiary bg-bg-tertiary/40 text-text-secondary"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {isSeasonScanning ? (
                      <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 animate-pulse" />
                    ) : (
                      <Clock3 className="h-3.5 w-3.5 flex-shrink-0" />
                    )}
                    <span>
                      {/*
                        어떤 수치를 보고 있는지 분명히 한다. 대체값은 우리가
                        수집해 둔 매치 범위의 집계라 시즌 전체보다 표본이 적다.
                      */}
                      {isRankedUsingFallback
                        ? "수집된 전적 기준으로 먼저 보여드립니다. 시즌 전체는 수집이 끝나면 자동으로 갱신됩니다."
                        : isSeasonScanning
                          ? "전적을 수집 중입니다. 잠시 후 자동으로 갱신됩니다."
                          : "랭크 시즌 누적 통계 (최근 100판 기준)"}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-text-tertiary">
                    <span>
                      마지막 수집: {formatRelativeTime(currentComputedAt)}
                    </span>
                    <span>{currentMatchCount}게임 집계</span>
                  </div>
                </div>
              )}

              {champStatTab !== "nexus" &&
                champStatTab !== "ranked" &&
                nexusUserId && (
                  <div
                    className={`mb-4 rounded-lg border px-3 py-2 text-xs ${
                      isCurrentPartial
                        ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
                        : "border-bg-tertiary bg-bg-tertiary/40 text-text-secondary"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        {isCurrentPartial ? (
                          <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
                        ) : (
                          <Clock3 className="h-3.5 w-3.5 flex-shrink-0" />
                        )}
                        <span>
                          {isCurrentPartial
                            ? "수집 중인 전적이 있어 통계가 부분 집계 상태입니다."
                            : "캐시된 통계를 표시하고 있습니다."}
                        </span>
                      </div>
                      {fetchStatus?.queuedAt && (
                        <Badge variant="secondary" className="text-[10px]">
                          대기열 {formatRelativeTime(fetchStatus.queuedAt)}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-text-tertiary">
                      <span>
                        마지막 계산: {formatRelativeTime(currentComputedAt)}
                      </span>
                      {currentQueueGroup !== "all" && (
                        <span>
                          마지막 수집: {formatRelativeTime(currentFetchedAt)}
                        </span>
                      )}
                      <span>{currentMatchCount}게임 집계</span>
                    </div>
                  </div>
                )}

              {(() => {
                const stats = resolvedStats;
                const emptyMsg =
                  champStatTab === "ranked" && isSeasonScanning
                    ? "전적 수집 중입니다… 잠시만 기다려주세요"
                    : champStatTab === "nexus"
                      ? "DROP.ing 챔피언 통계가 없습니다"
                      : "해당 큐 챔피언 통계가 없습니다";

                if (isChampionTabLoading) {
                  return (
                    <div className="space-y-2">
                      {[...Array(5)].map((_, i) => (
                        <div
                          key={i}
                          className="flex items-center justify-between p-3 bg-bg-tertiary rounded-lg animate-pulse"
                        >
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-full bg-bg-elevated" />
                            <div className="space-y-1.5">
                              <div className="h-3 w-20 bg-bg-elevated rounded" />
                              <div className="h-2.5 w-14 bg-bg-elevated rounded" />
                            </div>
                          </div>
                          <div className="space-y-1.5 items-end flex flex-col">
                            <div className="h-3 w-10 bg-bg-elevated rounded" />
                            <div className="h-2.5 w-12 bg-bg-elevated rounded" />
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                }

                if (stats.length === 0) {
                  return (
                    <div className="text-center py-8">
                      <p className="text-text-secondary text-sm">{emptyMsg}</p>
                    </div>
                  );
                }

                return (
                  <div className="space-y-2">
                    {stats.slice(0, 5).map((stat: any) => {
                      const champWinRate = Math.round(
                        (stat.wins / stat.games) * 100,
                      );
                      const avgKDA =
                        stat.deaths === 0
                          ? stat.kills + stat.assists
                          : ((stat.kills + stat.assists) / stat.deaths).toFixed(
                              2,
                            );

                      return (
                        <div
                          key={stat.championId}
                          className="flex items-center justify-between p-3 bg-bg-tertiary rounded-lg"
                        >
                          <div className="flex items-center gap-3">
                            <Image
                              src={getChampionIcon(stat.championName)}
                              alt={stat.championName}
                              width={40}
                              height={40}
                              className="w-10 h-10 rounded-full flex-shrink-0"
                              onError={(e) => {
                                e.currentTarget.style.display = "none";
                              }}
                            />
                            <div>
                              <p className="font-semibold text-text-primary text-sm flex items-center gap-1.5">
                                {getChampionKoreanName(stat.championName)}
                                {(() => {
                                  const m = masteryById.get(stat.championId);
                                  if (!m || m.championPoints <= 0) return null;
                                  return (
                                    <span
                                      className="inline-flex items-center gap-0.5 rounded bg-accent-primary/15 px-1.5 py-0.5 text-[10px] font-bold text-accent-primary"
                                      title={`숙련도 ${m.championLevel}레벨 · ${m.championPoints.toLocaleString()}점`}
                                    >
                                      M{m.championLevel} ·{" "}
                                      {formatMasteryPoints(m.championPoints)}
                                    </span>
                                  );
                                })()}
                              </p>
                              <p className="text-xs text-text-tertiary">
                                {stat.games}게임 · {stat.wins}승 {stat.losses}패
                              </p>
                            </div>
                          </div>
                          <div className="text-right">
                            <p
                              className={`font-bold text-sm ${
                                champWinRate >= 60
                                  ? "text-accent-success"
                                  : champWinRate >= 50
                                    ? "text-accent-primary"
                                    : "text-accent-danger"
                              }`}
                            >
                              {champWinRate}%
                            </p>
                            <p className="text-xs text-text-tertiary">
                              {avgKDA} KDA
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>

            {/* Overall Stats */}
            <div className="bg-bg-secondary border border-bg-tertiary rounded-xl p-4 sm:p-6">
              <h2 className="text-sm sm:text-xl font-bold text-text-primary mb-3 sm:mb-4 flex items-center gap-2">
                <TrendingUp className="h-4 w-4 sm:h-5 sm:w-5 text-accent-primary" />
                종합 통계
              </h2>

              <div className="space-y-3">
                <div className="flex justify-between items-center">
                  <span className="text-sm text-text-secondary">총 게임</span>
                  <span className="font-bold text-text-primary">
                    {nexusMatches.length}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-text-secondary">
                    플레이한 챔피언
                  </span>
                  <span className="font-bold text-text-primary">
                    {championStats.length}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
