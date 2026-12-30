"use client";

import { GameTierBadge } from "@/components/domain/GameTierBadge";
import React, {
  useMemo,
  useState,
  useCallback,
  useRef,
  useEffect,
} from "react";
import { Card, CardContent, Button, Badge, Avatar } from "@/components/ui";
import { TierBadge } from "./TierBadge";
import { PlayerHoverCard } from "./PlayerHoverCard";
import { PlayerProfileModal } from "./PlayerProfileModal";
import { cn } from "@/lib/utils";
import {
  Coins,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  SkipForward,
} from "lucide-react";
import { getRoleIcon } from "@/lib/role-icon";
import { RoleTierBadges } from "./RoleTierBadges";
import { AuctionLotDetails } from "./AuctionLotDetails";
import { ChampionIcon } from "@/app/[game]/tournaments/[id]/lobby/_components/icons";
import type { RoleTier } from "@/lib/role-tier";
import { DEFAULT_GAME, GAMES, canSeePubgScore } from "@nexus/types";
import { usePubgCards } from "@/components/pubg/usePubgCards";
import { useAuthStore } from "@/stores/auth-store";
import { UserName } from "@/components/cosmetics/UserName";
import { useSecondsLeft } from "@/hooks/useSecondsLeft";
import { useBidAccumulator } from "@/hooks/useBidAccumulator";

interface Player {
  id: string;
  username: string;
  tier: string;
  rank?: string;
  mmr?: number;
  position?: string;
  mainRole?: string;
  subRole?: string;
  avatar?: string;
  /** 주 역할 선호 픽. 본인이 매긴 순서대로 내려온다. */
  champions?: string[];
  /** 라인별 티어. 선택 입력이라 대부분 비어 있고, 비면 아무것도 그리지 않는다. */
  roleTiers?: RoleTier[];
}

interface Team {
  id: string;
  name: string;
  captainId: string;
  captainName?: string;
  color?: string;
  members?: Player[];
  remainingGold?: number;
  remainingBudget?: number;
}

interface AuctionState {
  currentPlayer: Player | null;
  currentPlayerIndex: number;
  currentHighestBid: number;
  currentHighestBidder: string | null;
  currentHighestBidderName?: string | null;
  timerEnd: number;
  status: "WAITING" | "IN_PROGRESS" | "COMPLETED";
  yuchalCount: number;
  maxYuchalCycles: number;
  bidIncrement?: number;
  /** 매물 스킵에 동의한 팀 ID — 전 팀장이 모이면 현재 최고 입찰로 즉시 마감 */
  skipTeamIds?: string[];
  skipVotesRequired?: number;
}

interface BidHistoryEntry {
  username: string;
  amount: number;
  timestamp: number;
  playerLabel?: string;
  isSeparator?: boolean;
}

interface AuctionBoardProps {
  auctionState: AuctionState;
  teams: Team[];
  players: Player[];
  currentUserId?: string;
  onPlaceBid: (amount: number) => void | Promise<void>;
  disabled?: boolean;
  bidHistory?: BidHistoryEntry[];
  className?: string;
  /** 모바일에서 입찰 패널을 숨김 (하단 고정 패널로 분리 시) */
  hideBidPanel?: boolean;
  /** 팀 그리드를 숨김 (데스크톱 3열 레이아웃에서 팀을 외부 사이드 컬럼으로 분리할 때) */
  hideTeams?: boolean;
  /** 매물 스킵 투표 — 입찰 패널 안에서 팀장이 누른다 */
  onVoteItemSkip?: () => void | Promise<void>;
  isVotingItemSkip?: boolean;
  /**
   * 한 팀의 정원. 롤 5인 / 배그 4인 스쿼드.
   *
   * 5로 박아 두면 배그 팀 카드에 빈 자리가 하나 더 보이고, 4명이 차도
   * 만석으로 표시되지 않으며, 예비금을 없는 자리 몫까지 남겨 서버가
   * 허용하는 입찰을 화면이 막는다.
   */
  teamSize?: number;
}

const POSITION_LABELS: Record<string, string> = {
  TOP: "탑",
  JUNGLE: "정글",
  MID: "미드",
  ADC: "원딜",
  SUPPORT: "서포터",
  FLEX: "플렉스",
};

function RoleIcon({
  role,
  dim,
  size = 16,
}: {
  role?: string | null;
  dim?: boolean;
  size?: number;
}) {
  if (!role) return null;
  const url = getRoleIcon(role.toUpperCase());
  if (!url) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt={role}
      width={size}
      height={size}
      className={cn("object-contain brightness-0 invert", dim && "opacity-40")}
      style={{ width: size, height: size }}
    />
  );
}

const parseTeamOrder = (name: string): number => {
  const m = name.match(/\d+/);
  return m ? Number(m[0]) : Number.MAX_SAFE_INTEGER;
};

export const AuctionBoard: React.FC<AuctionBoardProps> = ({
  auctionState,
  teams,
  players: _players,
  currentUserId,
  onPlaceBid,
  disabled = false,
  bidHistory = [],
  className,
  hideBidPanel = false,
  hideTeams = false,
  onVoteItemSkip,
  isVotingItemSkip = false,
  teamSize = GAMES[DEFAULT_GAME].teamSize,
}) => {
  // 배그의 편성 점수는 운영자(관리자·부운영자)에게만 보인다
  const showPubgScore = canSeePubgScore(
    useAuthStore((state) => state.user?.role),
  );
  // 방 응답에는 점수가 없어 운영자만 카드 조회로 받는다 (다른 사람은 조회하지 않는다)
  const pubgScoreCards = usePubgCards(
    showPubgScore
      ? (teams ?? []).flatMap((team) =>
          (team?.members ?? []).filter((m) => !m.tier).map((m) => m.id),
        )
      : [],
  );
  const sortedTeams = useMemo(
    () =>
      [...(teams ?? [])].sort((a, b) => {
        const na = String(a?.name ?? "");
        const nb = String(b?.name ?? "");
        const oa = parseTeamOrder(na);
        const ob = parseTeamOrder(nb);
        if (oa !== ob) return oa - ob;
        return na.localeCompare(nb);
      }),
    [teams],
  );

  const getTeamBudget = (team?: Team | null) =>
    team?.remainingGold ?? team?.remainingBudget ?? 0;

  const [isBidding, setIsBidding] = useState(false);
  const currentTeam = sortedTeams.find((t) => t.captainId === currentUserId);
  const canCurrentUserBid =
    Boolean(currentTeam) && auctionState.status === "IN_PROGRESS";
  const isAlreadyHighestBidder =
    !!auctionState.currentHighestBidder &&
    (auctionState.currentHighestBidder === currentUserId ||
      auctionState.currentHighestBidder === currentTeam?.id);
  const myBudget = getTeamBudget(currentTeam);
  const bidIncrement = auctionState.bidIncrement ?? 50;
  const bidSteps = [bidIncrement, bidIncrement * 2, bidIncrement * 5];
  // 서버와 동일한 예비금 계산: 남은 빈자리당 최소 입찰 단위를 확보
  const memberCount = currentTeam?.members?.length ?? 0;
  const slotsNeeded = Math.max(0, teamSize - memberCount);
  const reserveAmount = Math.max(0, (slotsNeeded - 1) * bidIncrement);
  const availableBudget = Math.max(0, myBudget - reserveAmount);
  // 쌓은 추가 입찰액 — 경매 대상 선수가 바뀔 때만 0(다른 사람 입찰 시에는 유지),
  // 예산을 넘으면 잘라 보인다(예비금 반영). 예전엔 효과 둘에서 setAccumulatedBid 했다.
  const [accumulatedBid, setAccumulatedBid] = useBidAccumulator(
    auctionState.currentPlayer?.id,
    Math.max(0, availableBudget - auctionState.currentHighestBid),
  );
  const totalBid = auctionState.currentHighestBid + accumulatedBid;
  const canPlaceBid =
    accumulatedBid > 0 && totalBid <= availableBudget && !isBidding;
  const shouldDockBidPanel = hideTeams && !hideBidPanel;

  // 입찰 포기(fold) — 입찰과 같은 결정이라 입찰 패널 안에서 함께 다룬다.
  // 포기한 팀은 이번 매물에 입찰 불가. 입찰자만 남으면 즉시 낙찰, 전원 포기 시 유찰.
  const foldCount = auctionState.skipTeamIds?.length ?? 0;
  const foldRequired = auctionState.skipVotesRequired || sortedTeams.length;
  const hasFolded =
    !!currentTeam && (auctionState.skipTeamIds ?? []).includes(currentTeam.id);

  const [hoveredPlayer, setHoveredPlayer] = useState<{
    userId: string;
    rect: DOMRect;
  } | null>(null);
  const [profileUserId, setProfileUserId] = useState<string | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHoverClose = useCallback(() => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
  }, []);

  const scheduleHoverClose = useCallback(() => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => setHoveredPlayer(null), 80);
  }, [setHoveredPlayer]);

  // 300ms 대기 후 카드 표시 — 마우스 스쳐 지나가는 경우 불필요한 표시 방지
  const handlePlayerHover = useCallback(
    (userId: string, el: HTMLElement) => {
      cancelHoverClose();
      const rect = el.getBoundingClientRect();
      hoverTimerRef.current = setTimeout(
        () => setHoveredPlayer({ userId, rect }),
        300,
      );
    },
    [cancelHoverClose, setHoveredPlayer],
  );

  const [teamsExpanded, setTeamsExpanded] = useState(true);
  // 모바일 아코디언: 개별 팀 접기/펼치기 (lg 미만에서만 사용)
  const [expandedTeamIds, setExpandedTeamIds] = useState<Set<string>>(
    new Set(),
  );
  const toggleTeam = useCallback((teamId: string) => {
    setExpandedTeamIds((prev) => {
      const next = new Set(prev);
      if (next.has(teamId)) next.delete(teamId);
      else next.add(teamId);
      return next;
    });
  }, []);
  // 남은 초 — 그릴 때 계산(예전엔 효과에서 setTimeLeft, react-hooks/set-state-in-effect)
  const timeLeft = useSecondsLeft(auctionState.timerEnd);

  const handleBid = async () => {
    if (!canPlaceBid || isBidding) return;
    setIsBidding(true);
    try {
      await onPlaceBid(totalBid);
    } finally {
      setAccumulatedBid(0);
      setIsBidding(false);
    }
  };

  const addToBid = (increment: number) => {
    setAccumulatedBid((prev) => {
      const next = prev + increment;
      return auctionState.currentHighestBid + next <= availableBudget
        ? next
        : prev;
    });
  };

  const getPlayerPosition = (player: Player) => {
    const role = player.mainRole ?? player.position ?? "";
    return POSITION_LABELS[role] ?? role;
  };

  const highestBidderName = useMemo(() => {
    if (auctionState.currentHighestBidderName) {
      return auctionState.currentHighestBidderName;
    }

    const bidderId = auctionState.currentHighestBidder;
    if (!bidderId) return "없음";

    const matchedTeam = sortedTeams.find(
      (t) => t.id === bidderId || t.captainId === bidderId,
    );
    if (!matchedTeam) return "없음";
    if (matchedTeam.captainName) return matchedTeam.captainName;

    const captainMember = (matchedTeam.members ?? []).find(
      (m) => m.id === matchedTeam.captainId,
    );
    if (captainMember?.username) return captainMember.username;

    const lastBidder = [...bidHistory]
      .reverse()
      .find((b) => b.amount === auctionState.currentHighestBid)?.username;
    return lastBidder ?? "없음";
  }, [
    auctionState.currentHighestBid,
    auctionState.currentHighestBidder,
    auctionState.currentHighestBidderName,
    bidHistory,
    sortedTeams,
  ]);

  // ── 실시간 피드백 애니메이션 상태 ──
  // 입찰 flash: 최고입찰가가 변경될 때 트리거
  const [bidFlash, setBidFlash] = useState(false);
  const prevBidRef = useRef(auctionState.currentHighestBid);
  useEffect(() => {
    const changed =
      auctionState.currentHighestBid !== prevBidRef.current &&
      prevBidRef.current > 0;
    prevBidRef.current = auctionState.currentHighestBid;
    if (changed) {
      setBidFlash(true);
      const timer = setTimeout(() => setBidFlash(false), 400);
      return () => clearTimeout(timer);
    }
  }, [auctionState.currentHighestBid]);

  // 유찰 shake: yuchalCount가 증가할 때 트리거
  const [yuchalShake, setYuchalShake] = useState(false);
  const prevYuchalRef = useRef(auctionState.yuchalCount);
  useEffect(() => {
    const increased = auctionState.yuchalCount > prevYuchalRef.current;
    prevYuchalRef.current = auctionState.yuchalCount;
    if (increased) {
      setYuchalShake(true);
      const timer = setTimeout(() => setYuchalShake(false), 500);
      return () => clearTimeout(timer);
    }
  }, [auctionState.yuchalCount]);

  // 매물 전환 fade: currentPlayer가 바뀔 때 트리거
  const [playerTransition, setPlayerTransition] = useState(false);
  const prevPlayerIdRef = useRef(auctionState.currentPlayer?.id);
  useEffect(() => {
    const changed =
      auctionState.currentPlayer?.id !== prevPlayerIdRef.current &&
      prevPlayerIdRef.current;
    prevPlayerIdRef.current = auctionState.currentPlayer?.id;
    if (changed) {
      setPlayerTransition(true);
      const timer = setTimeout(() => setPlayerTransition(false), 300);
      return () => clearTimeout(timer);
    }
  }, [auctionState.currentPlayer?.id]);

  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {auctionState.currentPlayer && (
        <>
          {/* ── 모바일 compact sticky 헤더 (lg 미만) ── */}
          <div
            className={cn(
              "lg:hidden sticky top-0 z-20 -mx-4 px-4 py-2 bg-bg-primary/95 backdrop-blur-sm border-b border-bg-tertiary",
              yuchalShake && "animate-shake",
            )}
          >
            {/* 1줄: 선수 정보 */}
            <div className="flex items-center gap-2 mb-1.5">
              <Avatar
                src={auctionState.currentPlayer.avatar}
                alt={auctionState.currentPlayer.username}
                fallback={auctionState.currentPlayer.username[0]}
                size="sm"
                className="ring-2 ring-accent-primary/50 flex-shrink-0"
              />
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-semibold text-accent-primary">
                  현재 매물 · 팀장 동시 입찰
                </p>
                <p className="truncate font-bold text-text-primary">
                  <UserName userId={auctionState.currentPlayer.id}>
                    {auctionState.currentPlayer.username}
                  </UserName>
                </p>
              </div>
              <GameTierBadge
                player={auctionState.currentPlayer as any}
                tier={auctionState.currentPlayer.tier}
                size="sm"
                showIcon={false}
              />
              {/* 배그에는 포지션이 없다 — 빈 배지를 그리지 않는다 */}
              {getPlayerPosition(auctionState.currentPlayer) && (
                <Badge variant="primary" className="text-[10px] px-1.5 py-0.5">
                  {getPlayerPosition(auctionState.currentPlayer)}
                </Badge>
              )}
              {auctionState.yuchalCount > 0 && (
                <div className="flex items-center gap-0.5 text-accent-warning text-[10px] font-medium ml-auto flex-shrink-0">
                  <AlertTriangle className="w-3 h-3" />
                  {auctionState.yuchalCount}회
                </div>
              )}
            </div>
            {/* 2줄: 타이머 + 최고입찰가 + 최고입찰자 */}
            <div className="flex items-center gap-3">
              <div
                className={cn(
                  "text-xl md:text-2xl font-bold flex-shrink-0",
                  timeLeft <= 5
                    ? "text-accent-danger animate-pulse [text-shadow:0_0_14px_rgba(239,68,68,0.8)]"
                    : "text-text-primary",
                )}
              >
                {timeLeft}초
              </div>
              <div
                className={cn(
                  "flex items-center gap-1.5 flex-1 min-w-0 rounded px-1 -mx-1",
                  bidFlash && "animate-bid-flash",
                )}
              >
                <Coins className="w-4 h-4 text-accent-gold flex-shrink-0" />
                <span className="text-lg font-bold text-accent-gold">
                  {auctionState.currentHighestBid.toLocaleString()}G
                </span>
              </div>
              {auctionState.currentHighestBidder &&
                (() => {
                  const bidderTeam = sortedTeams.find(
                    (t) =>
                      t.id === auctionState.currentHighestBidder ||
                      t.captainId === auctionState.currentHighestBidder,
                  );
                  return (
                    <div className="flex items-center gap-1.5 flex-shrink-0 text-sm">
                      {bidderTeam?.color && (
                        <div
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: bidderTeam.color }}
                        />
                      )}
                      <span className="font-medium text-text-primary">
                        {highestBidderName}
                      </span>
                    </div>
                  );
                })()}
            </div>
          </div>

          {/* ── 데스크톱 현재 선수 카드 (lg 이상) ── */}
          <Card
            variant="elevated"
            className={cn(
              // 데스크톱에선 남는 세로 공간을 이 카드가 다 가진다 → 입찰 패널이 바닥에 붙는다.
              "hidden lg:flex lg:flex-1 lg:flex-col overflow-hidden border-bg-tertiary bg-bg-secondary p-0 shadow-none",
              playerTransition && "animate-fade-in",
              yuchalShake && "animate-shake",
            )}
          >
            <CardContent className="flex flex-1 flex-col p-0">
              {/* 상단: 선수 정보 좌우 2단 + 타이머. 누르면 프로필 모달 */}
              <div
                className="flex flex-1 cursor-pointer flex-col"
                onClick={() => setProfileUserId(auctionState.currentPlayer!.id)}
              >
                <AuctionLotDetails
                  player={auctionState.currentPlayer}
                  timeLeft={timeLeft}
                  yuchalCount={auctionState.yuchalCount}
                />
              </div>

              {/*
                하단: 최고 입찰가 + 그 금액을 건 사람을 한 줄로.
                예전엔 "현재 선두"를 카드 밖 별도 블록으로 뒀는데, FHD 에서
                하단에 고정된 입찰 패널 뒤로 가려져 금액과 입찰자를 한 눈에
                볼 수 없었다(2026-10-01 운영자 제보). 금액 바로 옆에 붙인다.
              */}
              <div
                className={cn(
                  // 화면이 1000px 미만이면 위아래 여백을 줄인다 — 매물 카드 위 카운트다운 띠에 높이를 내준다
                  "flex items-center justify-center gap-6 px-5 py-3.5 [[data-auc-frame]:not([data-vh1000])_&]:py-2.5 bg-bg-secondary/60 border-t border-bg-tertiary transition-colors",
                  bidFlash && "animate-bid-flash",
                )}
              >
                <div className="flex items-center gap-2">
                  <Coins className="w-7 h-7 text-accent-gold" />
                  <span className="text-4xl font-black text-accent-gold tabular-nums">
                    {auctionState.currentHighestBid.toLocaleString()}
                  </span>
                  <span className="text-sm text-text-tertiary self-end mb-1">
                    G
                  </span>
                </div>
                <span className="h-8 w-px bg-bg-tertiary" aria-hidden />
                {auctionState.currentHighestBidder ? (
                  (() => {
                    const bidderTeam = sortedTeams.find(
                      (team) =>
                        team.id === auctionState.currentHighestBidder ||
                        team.captainId === auctionState.currentHighestBidder,
                    );
                    return (
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="rounded bg-accent-gold/15 px-1.5 py-0.5 text-xs font-bold text-accent-gold">
                          선두
                        </span>
                        {bidderTeam?.color && (
                          <span
                            className="h-3.5 w-3.5 flex-shrink-0 rounded-full"
                            style={{ backgroundColor: bidderTeam.color }}
                          />
                        )}
                        <strong className="truncate text-2xl font-black text-text-primary">
                          {highestBidderName}
                        </strong>
                        {bidderTeam && (
                          <span className="truncate text-sm text-text-tertiary">
                            {bidderTeam.name}
                          </span>
                        )}
                      </div>
                    );
                  })()
                ) : (
                  <span className="text-base font-medium text-text-muted">
                    첫 입찰을 기다리는 중
                  </span>
                )}
              </div>
            </CardContent>
          </Card>
        </>
      )}

      {/*
        팀별 예산 요약 바 — 스크롤 없이 한눈에 확인.
        데스크톱 3열(hideTeams)에선 왼쪽 "팀 요약"이 같은 예산·인원을 보여주고,
        이 바가 세로 공간을 먹어 입찰 패널이 매물 카드를 덮었다. 그때는 숨긴다.
      */}
      {auctionState.currentPlayer && sortedTeams.length > 0 && !hideTeams && (
        <div className="flex items-center gap-2 flex-wrap rounded-lg border border-bg-tertiary bg-bg-secondary/60 px-3 py-2.5">
          <span className="hidden xl:inline text-xs font-medium text-text-tertiary mr-1">
            팀 현황
          </span>
          {sortedTeams.map((team) => {
            const budget = getTeamBudget(team);
            const isMine = team.captainId === currentUserId;
            const isHighest =
              team.id === auctionState.currentHighestBidder ||
              team.captainId === auctionState.currentHighestBidder;
            // 팀장 포함 정원이 차면 만석 — 더 이상 입찰에 참여할 수 없음을 시각적으로 표시
            const isFull = (team.members?.length ?? 0) >= teamSize;
            return (
              <div
                key={team.id}
                className={cn(
                  "flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium transition-colors",
                  isFull
                    ? "text-text-muted opacity-60"
                    : isMine
                      ? "bg-accent-primary/10"
                      : isHighest
                        ? "bg-accent-gold/10"
                        : "text-text-secondary",
                )}
              >
                {team.color && (
                  <div
                    className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                    style={{ backgroundColor: team.color }}
                  />
                )}
                <span
                  className={cn(
                    "truncate max-w-[72px] text-sm",
                    isFull
                      ? "text-text-muted line-through"
                      : isMine
                        ? "text-accent-primary"
                        : "text-text-secondary",
                  )}
                >
                  {team.name}
                </span>
                {isFull ? (
                  <span className="font-bold px-1.5 py-0.5 rounded bg-text-muted/20 text-text-muted">
                    꽉 참
                  </span>
                ) : (
                  <>
                    <span
                      className={cn(
                        "font-bold flex items-center gap-0.5",
                        budget === 0
                          ? "text-accent-danger"
                          : isHighest
                            ? "text-accent-gold"
                            : "text-text-secondary",
                      )}
                    >
                      <Coins className="w-3 h-3" />
                      {budget.toLocaleString()}
                    </span>
                    <span className="text-text-muted">
                      ({team.members?.length ?? 0}/{teamSize})
                    </span>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 비캡틴/관전자 관전 안내 */}
      {!canCurrentUserBid && auctionState.currentPlayer && !hideBidPanel && (
        <div
          className={cn(
            "py-3 px-4 rounded-lg bg-bg-secondary border border-bg-tertiary text-center text-sm text-text-secondary",
            shouldDockBidPanel &&
              "sticky bottom-0 z-20 bg-bg-secondary/95 shadow-[0_-18px_44px_rgba(0,0,0,0.28)] backdrop-blur",
          )}
        >
          {auctionState.status === "IN_PROGRESS"
            ? "모든 팀장이 동시에 입찰 중입니다. 현재 관전 중입니다."
            : "경매가 종료되었습니다."}
          {auctionState.status === "IN_PROGRESS" && foldCount > 0 && (
            <span className="ml-1.5 text-accent-warning">
              · 입찰 포기 {foldCount}/{foldRequired}
            </span>
          )}
        </div>
      )}

      {canCurrentUserBid && auctionState.currentPlayer && !hideBidPanel && (
        <Card
          className={cn(
            "overflow-hidden p-0",
            shouldDockBidPanel &&
              "sticky bottom-0 z-20 border-accent-primary/20 bg-bg-secondary/95 shadow-[0_-18px_44px_rgba(0,0,0,0.32)] backdrop-blur",
          )}
        >
          <CardContent className="p-4">
            <div className="flex items-center justify-between mb-3">
              <Badge variant="success">지금 입찰 가능</Badge>
              <p className="text-sm text-text-tertiary">
                사용 가능:{" "}
                <span
                  className="text-accent-gold font-bold"
                  title="남은 예산에서 예비금을 뺀 금액 — 이번 매물에 실제로 걸 수 있는 최대치입니다"
                >
                  <Coins className="w-3.5 h-3.5 inline mr-0.5" />
                  {availableBudget.toLocaleString()}G
                </span>
                {reserveAmount > 0 && (
                  <span
                    className="text-text-muted text-xs ml-1.5"
                    title={`남은 빈자리를 채우려면 최소 ${bidIncrement}G씩은 남겨둬야 해서 예약된 금액입니다`}
                  >
                    (예비 {reserveAmount.toLocaleString()}G)
                  </span>
                )}
              </p>
            </div>

            {/*
              화면이 낮으면(배율 125% FHD 등) 이 블록을 접는다. 입찰가는 아래
              입찰 버튼에 "150G 입찰"로 그대로 나오므로 정보는 잃지 않는다.
            */}
            {/*
              입찰가 큰 숫자. 입찰 버튼에도 "○○G 입찰"로 같은 금액이 나오므로 화면이
              낮으면(900px 미만) 접는다. 매물 카드 위에 카운트다운 줄이 생기면서
              820~900px 에서 카드 아래 입찰 현황 줄이 가려졌다(2026-11-02).
            */}
            <div className="border-y border-bg-tertiary py-2.5 mb-3 text-center [[data-auc-frame]:not([data-vh900])_&]:hidden">
              <p className="text-xs text-text-tertiary mb-1">입찰가</p>
              <p
                className={cn(
                  "text-2xl font-bold",
                  accumulatedBid > 0
                    ? "text-accent-gold"
                    : "text-text-tertiary",
                )}
              >
                {totalBid.toLocaleString()}G
              </p>
              {accumulatedBid > 0 && (
                <p className="text-xs text-text-secondary mt-1">
                  {auctionState.currentHighestBid.toLocaleString()}G +
                  <span className="text-accent-primary">
                    {" "}
                    {accumulatedBid.toLocaleString()}G
                  </span>
                </p>
              )}
              {accumulatedBid === 0 && (
                <p className="text-xs text-text-tertiary mt-1">
                  아래 버튼으로 입찰액을 올리세요
                </p>
              )}
            </div>

            {isAlreadyHighestBidder && (
              <div className="mb-3 py-2 px-3 rounded-lg bg-accent-primary/10 border border-accent-primary/30 text-sm text-accent-primary text-center font-medium">
                현재 최고 입찰자입니다
              </div>
            )}

            {hasFolded && (
              <div className="mb-3 py-2 px-3 rounded-lg bg-bg-tertiary border border-bg-elevated text-sm text-text-secondary text-center font-medium">
                이번 매물 입찰을 포기했습니다 — 다음 매물부터 다시 참여합니다
              </div>
            )}

            <div className="grid grid-cols-3 gap-2 mb-3">
              {bidSteps.map((inc) => (
                <Button
                  key={inc}
                  variant="secondary"
                  size="sm"
                  onClick={() => addToBid(inc)}
                  title={`입찰가를 ${inc.toLocaleString()}G 올립니다 (누르면 누적)`}
                  disabled={
                    disabled ||
                    isBidding ||
                    isAlreadyHighestBidder ||
                    hasFolded ||
                    auctionState.currentHighestBid + accumulatedBid + inc >
                      availableBudget
                  }
                >
                  +{inc}G
                </Button>
              ))}
            </div>

            <div className="flex gap-2">
              <Button
                variant="secondary"
                onClick={() => setAccumulatedBid(0)}
                disabled={disabled || accumulatedBid === 0}
                className="flex-shrink-0"
              >
                초기화
              </Button>
              <Button
                variant="primary"
                onClick={handleBid}
                disabled={
                  disabled ||
                  !canPlaceBid ||
                  isAlreadyHighestBidder ||
                  hasFolded
                }
                isLoading={isBidding}
                className="flex-1"
              >
                {isBidding
                  ? "입찰 중..."
                  : isAlreadyHighestBidder
                    ? "최고 입찰 중"
                    : hasFolded
                      ? "입찰 포기함"
                      : canPlaceBid
                        ? `${totalBid.toLocaleString()}G 입찰`
                        : "금액을 먼저 추가하세요"}
              </Button>
            </div>

            {/* 입찰 포기 — 입찰을 접는 결정도 입찰 패널에서 내린다 */}
            {onVoteItemSkip && !hasFolded && (
              <div className="mt-3 flex items-center justify-between gap-3 border-t border-bg-tertiary pt-3">
                <p className="text-xs text-text-tertiary [[data-auc-frame]:not([data-vh821])_&]:invisible">
                  포기하면 이 매물에 입찰할 수 없습니다. 입찰자만 남으면 즉시
                  낙찰, 전원 포기 시 유찰됩니다.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  isLoading={isVotingItemSkip}
                  disabled={
                    disabled || isVotingItemSkip || isAlreadyHighestBidder
                  }
                  onClick={() => void onVoteItemSkip()}
                  title={
                    isAlreadyHighestBidder
                      ? "현재 최고 입찰자는 포기할 수 없습니다"
                      : undefined
                  }
                  className="shrink-0"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                  입찰 포기
                  <span className="text-xs tabular-nums opacity-70">
                    {foldCount}/{foldRequired}
                  </span>
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── 팀 상세 — 데스크톱: 접기/펼치기, 모바일: 개별 아코디언 (hideTeams=true 시 숨김) ── */}
      {!hideTeams && (
        <div>
          <button
            onClick={() => setTeamsExpanded((prev) => !prev)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-bg-secondary hover:bg-bg-tertiary transition-colors mb-2"
          >
            <span className="text-sm font-semibold text-text-secondary">
              팀 구성 ({sortedTeams.length}팀)
            </span>
            {teamsExpanded ? (
              <ChevronUp className="w-4 h-4 text-text-muted" />
            ) : (
              <ChevronDown className="w-4 h-4 text-text-muted" />
            )}
          </button>
        </div>
      )}

      {/* 데스크톱: 기존 그리드 (lg 이상, hideTeams=false 일 때만) */}
      {!hideTeams && teamsExpanded && (
        <div className="hidden lg:grid grid-cols-2 gap-3">
          {sortedTeams.map((team) => {
            const members = team.members ?? [];
            const teamBudget = getTeamBudget(team);
            const isFull = members.length >= teamSize;
            return (
              <Card
                key={team.id}
                className={cn(
                  "overflow-hidden p-0",
                  team.captainId === currentUserId &&
                    "border-accent-primary/40",
                )}
              >
                <CardContent className="p-0">
                  <div className="flex items-center justify-between border-b border-bg-tertiary/70 bg-bg-tertiary/20 px-4 py-3">
                    <div className="flex items-center gap-2">
                      {team.color && (
                        <div
                          className="w-3 h-3 rounded-full flex-shrink-0"
                          style={{ backgroundColor: team.color }}
                        />
                      )}
                      <h3 className="text-lg font-semibold text-text-primary">
                        {team.name}
                      </h3>
                      {/* 만석 팀 — 더 이상 입찰 불가 */}
                      {isFull && (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-accent-success/15 text-accent-success border border-accent-success/30">
                          꽉 참
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 text-text-secondary">
                      <Coins className="h-4 w-4" />
                      <span
                        className={cn(
                          "font-bold text-sm",
                          teamBudget === 0 && "text-accent-danger",
                        )}
                      >
                        {teamBudget.toLocaleString()}G
                      </span>
                    </div>
                  </div>
                  <div className="space-y-1.5 p-3">
                    {members.length === 0 ? (
                      <p className="text-sm text-text-tertiary text-center py-4">
                        배정된 선수가 없습니다
                      </p>
                    ) : (
                      members.map((player, idx) => {
                        const isCaptain = player.id === team.captainId;
                        return (
                          <div
                            key={player.id}
                            className={cn(
                              "flex items-center gap-2 px-2 py-1.5 rounded cursor-default",
                              isCaptain
                                ? "bg-accent-gold/5"
                                : "bg-bg-tertiary/60",
                            )}
                            onMouseEnter={(e) =>
                              handlePlayerHover(player.id, e.currentTarget)
                            }
                            onMouseLeave={scheduleHoverClose}
                          >
                            <span className="text-sm text-text-tertiary w-5 text-center flex-shrink-0">
                              {isCaptain ? "C" : idx}
                            </span>
                            <Avatar
                              src={player.avatar}
                              alt={player.username}
                              fallback={player.username[0]}
                              size="sm"
                            />
                            <div className="flex-1 min-w-0">
                              <p className="text-base font-semibold text-text-primary truncate">
                                <UserName userId={player.id}>
                                  {player.username}
                                </UserName>
                              </p>
                              <p className="text-sm text-text-secondary">
                                {getPlayerPosition(player) ||
                                  (player as any).pubgName ||
                                  ""}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 flex-shrink-0">
                              {/* 배그의 편성 점수는 운영자(관리자·부운영자)에게만 */}
                              {(() => {
                                // 배그 점수는 방 응답에 없다. 운영자만 카드 조회로 받는다.
                                const score = player.tier
                                  ? player.mmr
                                  : showPubgScore
                                    ? pubgScoreCards.get(player.id)?.score
                                    : null;
                                return score != null ? (
                                  <span className="text-xs font-mono text-text-muted">
                                    {score}
                                  </span>
                                ) : null;
                              })()}
                              <GameTierBadge
                                player={player as any}
                                tier={player.tier}
                                size="sm"
                                showIcon={false}
                              />
                            </div>
                          </div>
                        );
                      })
                    )}
                    {Array.from({
                      length: Math.max(0, teamSize - members.length),
                    }).map((_, idx) => (
                      <div
                        key={`empty-${idx}`}
                        className="flex items-center gap-2 px-2 py-1.5 rounded border border-dashed border-bg-tertiary/80"
                      >
                        <span className="text-xs text-text-tertiary w-4 text-center">
                          {members.length + idx}
                        </span>
                        <span className="flex-1 text-sm text-text-tertiary">
                          빈 슬롯
                        </span>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {hoveredPlayer && (
        <PlayerHoverCard
          userId={hoveredPlayer.userId}
          anchorRect={hoveredPlayer.rect}
          onOpenProfile={(uid) => {
            setProfileUserId(uid);
            setHoveredPlayer(null);
          }}
          onMouseEnter={cancelHoverClose}
          onMouseLeave={scheduleHoverClose}
        />
      )}
      <PlayerProfileModal
        userId={profileUserId}
        onClose={() => setProfileUserId(null)}
      />

      {/* 모바일: 개별 팀 아코디언 (lg 미만, hideTeams=false 일 때만) */}
      {!hideTeams && teamsExpanded && (
        <div className="lg:hidden space-y-2">
          {sortedTeams.map((team) => {
            const members = team.members ?? [];
            const teamBudget = getTeamBudget(team);
            const isExpanded = expandedTeamIds.has(team.id);
            const isFull = members.length >= teamSize;
            return (
              <div
                key={team.id}
                className={cn(
                  "rounded-xl border overflow-hidden",
                  team.captainId === currentUserId
                    ? "border-accent-primary"
                    : "border-bg-tertiary",
                  isFull && "opacity-60",
                )}
              >
                {/* 아코디언 헤더 — 항상 표시 */}
                <button
                  onClick={() => toggleTeam(team.id)}
                  className="w-full flex items-center gap-2 px-3 py-2.5 bg-bg-secondary hover:bg-bg-tertiary transition-colors"
                >
                  {team.color && (
                    <div
                      className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                      style={{ backgroundColor: team.color }}
                    />
                  )}
                  <span className="font-semibold text-sm text-text-primary">
                    {team.name}
                  </span>
                  {isFull ? (
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-accent-success/15 text-accent-success border border-accent-success/30">
                      꽉 참
                    </span>
                  ) : (
                    <span className="text-xs text-text-muted">
                      ({members.length}/{teamSize})
                    </span>
                  )}
                  <div className="ml-auto flex items-center gap-1.5">
                    <Coins className="w-3.5 h-3.5 text-accent-gold" />
                    <span
                      className={cn(
                        "font-bold text-xs",
                        teamBudget === 0
                          ? "text-accent-danger"
                          : "text-accent-gold",
                      )}
                    >
                      {teamBudget.toLocaleString()}G
                    </span>
                    {isExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5 text-text-muted" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 text-text-muted" />
                    )}
                  </div>
                </button>
                {/* 아코디언 본문 — 펼쳤을 때만 표시 */}
                {isExpanded && (
                  <div className="px-3 pb-3 pt-1 space-y-1.5">
                    {members.length === 0 ? (
                      <p className="text-xs text-text-tertiary text-center py-2">
                        배정된 선수가 없습니다
                      </p>
                    ) : (
                      members.map((player, idx) => {
                        const isCaptain = player.id === team.captainId;
                        return (
                          <div
                            key={player.id}
                            className={cn(
                              "flex items-center gap-2 p-1.5 rounded text-sm cursor-default",
                              isCaptain
                                ? "bg-accent-gold/10 border border-accent-gold/30"
                                : "bg-bg-tertiary",
                            )}
                            onMouseEnter={(e) =>
                              handlePlayerHover(player.id, e.currentTarget)
                            }
                            onMouseLeave={scheduleHoverClose}
                          >
                            <span className="text-xs text-text-tertiary w-4 text-center flex-shrink-0">
                              {isCaptain ? "C" : idx}
                            </span>
                            <Avatar
                              src={player.avatar}
                              alt={player.username}
                              fallback={player.username[0]}
                              size="sm"
                            />
                            <span className="font-semibold text-text-primary truncate flex-1 text-sm">
                              <UserName userId={player.id}>
                                {player.username}
                              </UserName>
                            </span>
                            <GameTierBadge
                              player={player as any}
                              tier={player.tier}
                              size="sm"
                              showIcon={false}
                            />
                          </div>
                        );
                      })
                    )}
                    {Array.from({
                      length: Math.max(0, teamSize - members.length),
                    }).map((_, idx) => (
                      <div
                        key={`empty-${idx}`}
                        className="flex items-center gap-2 p-1.5 rounded bg-bg-tertiary/50 border border-dashed border-bg-tertiary text-sm"
                      >
                        <span className="text-[10px] text-text-tertiary w-3 text-center">
                          {members.length + idx}
                        </span>
                        <span className="text-text-tertiary">빈 슬롯</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
