"use client";

import React, { useCallback, useRef, useState } from "react";
import { TierBadge } from "@/components/domain";
import { PlayerHoverCard } from "@/components/domain/PlayerHoverCard";
import { PlayerProfileModal } from "@/components/domain/PlayerProfileModal";
import { PositionIcon } from "@/app/[game]/tournaments/[id]/lobby/_components/icons";
import { Check, Clock, Crown, Users, Swords } from "lucide-react";
import { cn } from "@/lib/utils";
import { useResetOn } from "@/hooks/useResetOn";
import { canSeePubgScore } from "@nexus/types";
import { usePubgCards } from "@/components/pubg/usePubgCards";
import { PubgTierTag } from "@/components/pubg/PubgTierTag";
import { useCosmeticLoadouts } from "@/components/cosmetics/useCosmeticLoadouts";
import { PortraitParticipantCard } from "@/app/[game]/tournaments/[id]/lobby/_components/PortraitParticipantCard";
import { useAuthStore } from "@/stores/auth-store";

interface Player {
  id: string;
  username: string;
  tier?: string;
  rank?: string;
  mmr?: number | null;
  position?: string | null;
  /** 배그 방에서만 온다 — 편성 등급("1"~"9", "10"=배린이, 없으면 산정 전) */
  nexusTier?: string | null;
  /** 배그 인게임 닉네임 */
  pubgName?: string | null;
}

/** 배그 방의 선수인지 — 서버가 배그 방에서만 nexusTier 칸을 싣는다(값이 null 이어도 칸은 온다) */
const isPubgPlayer = (player: Player) => player.nexusTier !== undefined;

const noop = () => {};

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
  currentPickIndex: number;
  currentTeamId: string | null;
  timerEnd: number;
  status: "WAITING" | "IN_PROGRESS" | "COMPLETED";
  /**
   * 티어 드래프트에서만 온다 — 묶음별 선수 id (위 묶음부터).
   * 한 묶음은 팀 수만큼이고, pickOrder 도 묶음마다 팀 수만큼 이어진다.
   * 묶음의 마지막 차례는 고르지 않고 남은 한 명을 자동으로 받는다.
   */
  tierGroups?: string[][];
}

interface DraftBoardProps {
  draftState: DraftState;
  currentUserId?: string;
  onMakePick: (playerId: string) => void | Promise<void>;
  disabled?: boolean;
}

export function DraftBoard({
  draftState,
  currentUserId,
  onMakePick,
  disabled = false,
}: DraftBoardProps) {
  const [timeLeft, setTimeLeft] = React.useState(0);
  // 편성 점수는 운영자(관리자·부운영자)만 본다. 방 응답에는 없고,
  // 카드 조회가 운영자에게만 점수를 실어 준다.
  const showPubgScore = canSeePubgScore(useAuthStore((s) => s.user?.role));
  // 등급 구간(상·중·하)과 내전 기록(KDA·평딜) — 대기실 카드와 같은 값
  const pubgCards = usePubgCards(
    [
      ...draftState.availablePlayers,
      ...draftState.teams.flatMap((team) => team.members),
    ]
      .filter(isPubgPlayer)
      .map((p) => p.id),
  );
  // 남은 선수 카드에 장착한 꾸미기(상점 상품)를 그린다 — 배그 방에서만 읽는다
  const cosmeticLoadouts = useCosmeticLoadouts(
    draftState.availablePlayers.filter(isPubgPlayer).map((p) => p.id),
  );
  // 차례가 바뀌면 고른 선수·지명 중 표시를 비운다(효과 없이 — useResetOn)
  const [selectedPlayer, setSelectedPlayer] = useResetOn<string | null>(
    null,
    draftState.currentTeamId,
  );
  const [isPicking, setIsPicking] = useResetOn(false, draftState.currentTeamId);
  const [hoveredPlayer, setHoveredPlayer] = useState<{
    userId: string;
    rect: DOMRect;
  } | null>(null);
  const [profileUserId, setProfileUserId] = useState<string | null>(null);
  // 모바일(<lg)에서 매물/팀 탭 전환
  const [mobileTab, setMobileTab] = useState<"pool" | "teams">("pool");
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHoverClose = useCallback(() => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
  }, []);

  const scheduleHoverClose = useCallback(() => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => setHoveredPlayer(null), 80);
  }, []);

  const handlePlayerHover = useCallback(
    (userId: string, el: HTMLElement) => {
      cancelHoverClose();
      const rect = el.getBoundingClientRect();
      hoverTimerRef.current = setTimeout(
        () => setHoveredPlayer({ userId, rect }),
        300,
      );
    },
    [cancelHoverClose],
  );

  // Calculate time remaining
  React.useEffect(() => {
    const interval = setInterval(() => {
      const remaining = Math.max(
        0,
        Math.ceil((draftState.timerEnd - Date.now()) / 1000),
      );
      setTimeLeft(remaining);
    }, 100);

    return () => clearInterval(interval);
  }, [draftState.timerEnd]);

  // Find current picking team
  const currentTeam = draftState.teams.find(
    (t) => t.id === draftState.currentTeamId,
  );
  const isMyTurn = currentTeam?.captainId === currentUserId;
  const totalPicks = draftState.pickOrder.length;
  const progressPercent =
    totalPicks > 0
      ? Math.min(100, (draftState.currentPickIndex / totalPicks) * 100)
      : 0;

  // 타이머 색상 — 10초 이하 경고, 5초 이하 위험
  const timerColor =
    timeLeft <= 5
      ? "text-accent-danger"
      : timeLeft <= 10
        ? "text-accent-warning"
        : "text-text-primary";

  // 팀당 총 픽 슬롯: pickOrder에서 해당 팀 ID 등장 횟수 (팀장 제외 추가 픽 수)
  const pickSlotsByTeam = (teamId: string) =>
    draftState.pickOrder.filter((id) => id === teamId).length;

  // 좌·우 분할: 앞 절반은 왼쪽, 뒤 절반은 오른쪽 (2팀=1:1, 4팀=2:2)
  const splitMid = Math.ceil(draftState.teams.length / 2);
  const leftTeams = draftState.teams.slice(0, splitMid);
  const rightTeams = draftState.teams.slice(splitMid);

  const handlePickPlayer = async () => {
    if (selectedPlayer && !disabled && isMyTurn && !isPicking) {
      setIsPicking(true);
      try {
        await onMakePick(selectedPlayer);
      } finally {
        setIsPicking(false);
      }
      setSelectedPlayer(null);
    }
  };

  // ── 팀 카드 ──
  const renderTeamCard = (team: Team) => {
    const isMyTeam =
      team.captainId === currentUserId ||
      team.members.some((m) => m.id === currentUserId);
    const isCurrentTurn = team.id === draftState.currentTeamId;
    const totalSlots = 1 + pickSlotsByTeam(team.id); // 팀장 + 추가 픽 수
    const emptySlots = Math.max(0, totalSlots - team.members.length);

    return (
      <div
        key={team.id}
        className={cn(
          "rounded-xl border bg-bg-secondary overflow-hidden transition-colors",
          isCurrentTurn
            ? "border-accent-primary/60 shadow-[0_0_0_1px] shadow-accent-primary/30"
            : isMyTeam
              ? "border-accent-primary/40"
              : "border-bg-tertiary",
        )}
      >
        <div
          className="flex items-center justify-between px-4 py-3 border-b border-bg-tertiary"
          style={team.color ? { background: `${team.color}14` } : undefined}
        >
          <div className="flex items-center gap-2 min-w-0">
            {team.color && (
              <span
                className="h-2.5 w-2.5 rounded-full flex-shrink-0"
                style={{ backgroundColor: team.color }}
              />
            )}
            <span className="font-bold text-text-primary truncate">
              {team.name}
            </span>
            {isCurrentTurn ? (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-accent-primary/20 text-accent-primary flex-shrink-0">
                픽 중
              </span>
            ) : isMyTeam ? (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-accent-primary/20 text-accent-primary flex-shrink-0">
                내 팀
              </span>
            ) : null}
          </div>
          <span className="text-xs text-text-secondary flex-shrink-0">
            {team.members.length}/{totalSlots}
          </span>
        </div>
        <div className="p-2.5 space-y-1.5">
          {team.members.map((member) => (
            <div
              key={member.id}
              className="flex items-center justify-between rounded-lg bg-bg-tertiary/50 px-2.5 py-2 cursor-default"
              onMouseEnter={(e) =>
                handlePlayerHover(member.id, e.currentTarget)
              }
              onMouseLeave={scheduleHoverClose}
            >
              <div className="flex items-center gap-2 min-w-0">
                {/* 배그에는 라인이 없어 라인 아이콘 자리를 두지 않는다 */}
                {!isPubgPlayer(member) && (
                  <span className="inline-flex w-5 justify-center flex-shrink-0">
                    <PositionIcon
                      position={(member.position ?? "").toUpperCase()}
                    />
                  </span>
                )}
                <span className="font-medium text-text-primary truncate">
                  {member.username}
                </span>
                {member.id === team.captainId && (
                  <Crown className="h-3.5 w-3.5 text-accent-gold flex-shrink-0" />
                )}
              </div>
              {isPubgPlayer(member) ? (
                <PubgTierTag
                  tier={member.nexusTier}
                  band={pubgCards.get(member.id)?.band ?? null}
                  tone="tint"
                  className="flex-shrink-0 px-1.5 py-0.5 text-[11px]"
                />
              ) : (
                member.tier && <TierBadge tier={member.tier} size="sm" />
              )}
            </div>
          ))}
          {Array.from({ length: emptySlots }).map((_, i) => (
            <div
              key={`empty-${i}`}
              className="flex items-center rounded-lg border border-dashed border-bg-tertiary px-2.5 py-2 text-sm text-text-muted"
            >
              대기 중...
            </div>
          ))}
        </div>
      </div>
    );
  };

  // ── 중앙 매물 풀 ──
  const renderPool = () => (
    <div className="rounded-xl border border-bg-tertiary bg-bg-secondary overflow-hidden flex flex-col">
      <div className="flex items-center justify-between px-4 py-3 border-b border-bg-tertiary">
        <h2 className="font-bold text-text-primary flex items-center gap-2">
          <Swords className="h-4 w-4 text-accent-primary" />
          선택 가능한 선수
          <span className="text-text-secondary font-normal">
            ({draftState.availablePlayers.length})
          </span>
        </h2>
      </div>
      <div className="p-2.5 space-y-1.5 overflow-y-auto max-h-[60vh]">
        {draftState.availablePlayers.map((player) => (
          <button
            key={player.id}
            onClick={() => setSelectedPlayer(player.id)}
            disabled={!isMyTurn || disabled}
            onMouseEnter={(e) => handlePlayerHover(player.id, e.currentTarget)}
            onMouseLeave={scheduleHoverClose}
            className={cn(
              "w-full flex items-center justify-between rounded-lg border px-3 py-2.5 transition-colors text-left",
              selectedPlayer === player.id
                ? "border-accent-primary/50 bg-accent-primary/10"
                : "border-transparent bg-bg-tertiary/50 hover:bg-bg-elevated",
              (!isMyTurn || disabled) && "opacity-50 cursor-not-allowed",
            )}
          >
            <div className="flex items-center gap-3 min-w-0">
              {!isPubgPlayer(player) && (
                <span className="inline-flex w-6 justify-center flex-shrink-0">
                  <PositionIcon
                    position={(player.position ?? "").toUpperCase()}
                    className="!w-5 !h-5"
                  />
                </span>
              )}
              <div className="min-w-0">
                <p className="font-semibold text-text-primary truncate">
                  {player.username}
                </p>
                {player.position && (
                  <p className="text-xs text-text-secondary">
                    {player.position}
                  </p>
                )}
                {/* 배그는 인게임 닉네임으로 서로를 알아본다 */}
                {isPubgPlayer(player) && player.pubgName && (
                  <p className="truncate text-xs text-text-tertiary">
                    {player.pubgName}
                  </p>
                )}
              </div>
            </div>
            {isPubgPlayer(player) ? (
              <div className="flex flex-shrink-0 items-center gap-3">
                {/* 내전 기록 — 고를 때 바로 비교하게 칸을 맞춘다. 기록이 없으면 줄표 */}
                {(
                  [
                    ["KDA", pubgCards.get(player.id)?.kda?.toFixed(2)],
                    ["평딜", pubgCards.get(player.id)?.averageDamage],
                  ] as const
                ).map(([label, value]) => (
                  <span key={label} className="w-11 text-right leading-tight">
                    <span className="block text-[10px] text-text-tertiary">
                      {label}
                    </span>
                    <span className="block text-sm font-bold tabular-nums text-text-primary">
                      {(pubgCards.get(player.id)?.games ?? 0) > 0 &&
                      value != null
                        ? value
                        : "–"}
                    </span>
                  </span>
                ))}
                {showPubgScore && pubgCards.get(player.id)?.score != null && (
                  <span
                    className="w-8 text-right font-mono text-xs font-semibold text-text-muted"
                    title="편성 점수"
                  >
                    {pubgCards.get(player.id)?.score}
                  </span>
                )}
                <PubgTierTag
                  tier={player.nexusTier}
                  band={pubgCards.get(player.id)?.band ?? null}
                  tone="tint"
                  className="w-[68px] justify-center px-1.5 py-1 text-xs"
                />
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-shrink-0">
                {player.mmr != null && (
                  <span className="text-xs font-mono font-semibold text-text-muted">
                    {player.mmr}
                  </span>
                )}
                {player.tier && <TierBadge tier={player.tier} size="sm" />}
              </div>
            )}
          </button>
        ))}

        {draftState.availablePlayers.length === 0 && (
          <div className="text-center py-10 text-text-secondary">
            모든 플레이어가 선택되었습니다
          </div>
        )}
      </div>
      <div className="p-3 border-t border-bg-tertiary">
        {isMyTurn ? (
          <button
            onClick={handlePickPlayer}
            disabled={!selectedPlayer || disabled || isPicking}
            className={cn(
              "w-full py-3 rounded-lg font-bold transition-colors",
              selectedPlayer && !disabled && !isPicking
                ? "bg-accent-primary text-accent-on hover:bg-accent-primary/90"
                : "bg-bg-tertiary text-text-muted cursor-not-allowed",
            )}
          >
            {isPicking
              ? "선택 중..."
              : selectedPlayer
                ? "선택 확정"
                : "선수를 선택하세요"}
          </button>
        ) : (
          <div className="text-center py-3 text-sm text-text-secondary">
            다른 팀의 픽을 기다리는 중...
          </div>
        )}
      </div>
    </div>
  );

  // ── 배그 방 전용 구성 ──
  // 위: 타이머·차례·픽 순서 한 줄 / 가운데: 남은 선수를 대기실 카드로 / 아래: 팀 칸을 가로로.
  // 선수를 카드로 보고 고르는 화면이라 가운데를 화면 폭 전체로 쓴다.
  const isPubgBoard = [
    ...draftState.availablePlayers,
    ...draftState.teams.flatMap((team) => team.members),
  ].some(isPubgPlayer);
  const teamById = new Map(draftState.teams.map((team) => [team.id, team]));
  const selected = draftState.availablePlayers.find(
    (p) => p.id === selectedPlayer,
  );
  const canPickNow = isMyTurn && !disabled;

  const renderPubgTeam = (team: Team) => {
    const isMyTeam =
      team.captainId === currentUserId ||
      team.members.some((m) => m.id === currentUserId);
    const isCurrentTurn = team.id === draftState.currentTeamId;
    const totalSlots = 1 + pickSlotsByTeam(team.id);
    const emptySlots = Math.max(0, totalSlots - team.members.length);
    return (
      <div
        key={team.id}
        className={cn(
          "min-w-0 border bg-bg-secondary transition-colors",
          isCurrentTurn ? "border-accent-primary/70" : "border-bg-tertiary",
        )}
      >
        <div
          className="flex items-center justify-between gap-2 px-3 py-2"
          style={team.color ? { background: `${team.color}1f` } : undefined}
        >
          <span className="flex min-w-0 items-center gap-2">
            {team.color && (
              <span
                className="h-2.5 w-2.5 flex-shrink-0 rounded-full"
                style={{ backgroundColor: team.color }}
              />
            )}
            <span className="truncate text-sm font-bold text-text-primary">
              {team.name}
            </span>
            {isCurrentTurn ? (
              <span className="flex-shrink-0 bg-accent-primary px-1.5 py-0.5 text-[10px] font-bold text-accent-on">
                픽 중
              </span>
            ) : isMyTeam ? (
              <span className="flex-shrink-0 bg-accent-primary/20 px-1.5 py-0.5 text-[10px] font-bold text-accent-primary">
                내 팀
              </span>
            ) : null}
          </span>
          <span className="flex-shrink-0 text-xs tabular-nums text-text-secondary">
            {team.members.length}/{totalSlots}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1 p-1.5 sm:grid-cols-2">
          {team.members.map((member) => (
            <div
              key={member.id}
              className="flex min-w-0 items-center justify-between gap-1.5 bg-bg-tertiary/60 px-2 py-1.5"
              onMouseEnter={(e) =>
                handlePlayerHover(member.id, e.currentTarget)
              }
              onMouseLeave={scheduleHoverClose}
            >
              <span className="flex min-w-0 items-center gap-1">
                {member.id === team.captainId && (
                  <Crown className="h-3 w-3 flex-shrink-0 text-accent-gold" />
                )}
                <span className="truncate text-[13px] font-semibold text-text-primary">
                  {member.pubgName ?? member.username}
                </span>
              </span>
              <PubgTierTag
                tier={member.nexusTier}
                band={pubgCards.get(member.id)?.band ?? null}
                tone="tint"
                className="flex-shrink-0 px-1 py-0 text-[10px]"
              />
            </div>
          ))}
          {Array.from({ length: emptySlots }).map((_, i) => (
            <div
              key={`empty-${i}`}
              className="border border-dashed border-bg-tertiary px-2 py-1.5 text-[13px] text-text-muted"
            >
              빈 자리
            </div>
          ))}
        </div>
      </div>
    );
  };

  // 남은 선수 카드 한 장 — 스네이크·티어 드래프트가 같이 쓴다
  const renderPickCard = (
    player: Player,
    opts: { pickable?: boolean; team?: Team } = {},
  ) => {
    const canPick = canPickNow && opts.pickable !== false && !opts.team;
    const card = pubgCards.get(player.id);
    const loadout = cosmeticLoadouts[player.id];
    const isSelected = selectedPlayer === player.id;
    return (
      <div
        key={player.id}
        // 안에 확정 버튼이 들어가 바깥은 버튼 태그를 쓰지 않는다(버튼 안 버튼 금지)
        role="button"
        tabIndex={canPick ? 0 : -1}
        aria-pressed={isSelected}
        aria-disabled={!canPick}
        onClick={() => canPick && setSelectedPlayer(player.id)}
        onKeyDown={(e) => {
          if (canPick && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setSelectedPlayer(player.id);
          }
        }}
        className={cn(
          "relative min-w-0 text-left transition-transform",
          canPick ? "cursor-pointer hover:-translate-y-0.5" : "cursor-default",
          isSelected &&
            "outline outline-2 outline-offset-2 outline-accent-primary",
        )}
      >
        <PortraitParticipantCard
          p={{
            userId: player.id,
            username: player.username,
            avatar: card?.avatar ?? null,
            pubgAccount: {
              playerName: player.pubgName ?? player.username,
              nexusTier: player.nexusTier,
            },
            // 드래프트에는 사람별 준비가 없다 — 흑백으로 눌리지 않게 켜 둔다
            isReady: true,
            isHost: false,
          }}
          size="lg"
          roster
          isCurrentUserHost={false}
          isSelf={false}
          // 친구 추가·강퇴 버튼은 띄우지 않는다
          isFriend
          isSent={false}
          addingFriend={null}
          setHoveredPlayer={(value) =>
            value
              ? setHoveredPlayer({
                  userId: value.id,
                  rect: value.rect,
                })
              : setHoveredPlayer(null)
          }
          scheduleHoverClose={scheduleHoverClose}
          cancelHoverClose={cancelHoverClose}
          handleAddFriend={noop}
          setKickTarget={noop}
          frameCode={loadout?.CARD_FRAME}
          avatarFrameCode={loadout?.AVATAR_FRAME}
          nameStyleCode={loadout?.NAME_STYLE}
          nameTint={loadout?.nameTint}
          pubgCard={card}
        />
        {/* 고른 카드 — 내전 기록 자리가 선택 확정 버튼으로 바뀐다 */}
        {isSelected && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handlePickPlayer();
            }}
            disabled={disabled || isPicking}
            className="absolute inset-x-1.5 bottom-1.5 z-20 flex h-[42px] items-center justify-center gap-1 bg-accent-primary text-sm font-black text-accent-on transition-colors hover:bg-accent-primary/90 disabled:opacity-60"
          >
            <Check className="h-4 w-4" />
            {isPicking ? "선택 중..." : "선택 확정"}
          </button>
        )}
        {/* 이미 팀으로 간 카드 — 기록 자리 위에 팀 색 띠 */}
        {opts.team && (
          <span
            className="absolute inset-x-1.5 bottom-1.5 z-20 flex h-[42px] items-center justify-center text-sm font-black text-white"
            style={{ backgroundColor: opts.team.color ?? "#555" }}
          >
            {opts.team.name}
          </span>
        )}
        {showPubgScore && card?.score != null && (
          <span
            className="absolute bottom-[52px] right-1.5 z-20 bg-black/60 px-1 font-mono text-[10px] font-semibold text-white/80"
            title="편성 점수"
          >
            {card.score}점
          </span>
        )}
      </div>
    );
  };

  // ── 티어 드래프트 ──
  // 비슷한 등급끼리 팀 수만큼 묶어 두고, 묶음 하나에서 팀장이 차례로 한 명씩 고른다.
  // 마지막 팀장은 남은 한 명을 자동으로 받는다. 제한 시간은 없다.
  // 왼쪽: 지금 묶음의 카드 / 오른쪽: 모든 묶음과 누가 어디로 갔는지.
  const renderTierBoard = () => {
    const groups = draftState.tierGroups ?? [];
    const teamCount = Math.max(1, draftState.teams.length);
    const playerById = new Map<string, Player>(
      [
        ...draftState.availablePlayers,
        ...draftState.teams.flatMap((team) => team.members),
      ].map((p) => [p.id, p]),
    );
    const teamOfPlayer = new Map<string, Team>();
    for (const team of draftState.teams)
      for (const member of team.members) teamOfPlayer.set(member.id, team);
    const finished = draftState.currentPickIndex >= totalPicks;
    const groupIndex = Math.min(
      groups.length - 1,
      Math.floor(draftState.currentPickIndex / teamCount),
    );
    const teamNumber = (teamId: string) =>
      draftState.teams.findIndex((t) => t.id === teamId) + 1;

    // 묶음 하나의 차례 띠 — 마지막 칸은 「자동」
    const renderOrder = (g: number, size: "lg" | "sm") => (
      <span className="flex flex-none items-center gap-1">
        {draftState.pickOrder
          .slice(g * teamCount, (g + 1) * teamCount)
          .map((teamId, i) => {
            const index = g * teamCount + i;
            const team = teamById.get(teamId);
            const now = !finished && index === draftState.currentPickIndex;
            const done = index < draftState.currentPickIndex;
            const auto = i === teamCount - 1;
            return (
              <span
                key={index}
                className="flex flex-none flex-col items-center gap-0.5"
              >
                <span
                  className={cn(
                    "flex items-center justify-center font-black tabular-nums text-white",
                    size === "lg" ? "h-8 w-8 text-sm" : "h-5 w-5 text-[10px]",
                    now && "ring-2 ring-white",
                    done && "opacity-30",
                  )}
                  style={{ backgroundColor: team?.color ?? "#555" }}
                >
                  {teamNumber(teamId)}
                </span>
                {size === "lg" && (
                  <span className="text-[10px] leading-none text-text-tertiary">
                    {auto ? "자동" : "고름"}
                  </span>
                )}
              </span>
            );
          })}
      </span>
    );

    const statLine = (id: string) => {
      const card = pubgCards.get(id);
      const played = (card?.games ?? 0) > 0;
      return `KDA ${played && card?.kda != null ? card.kda.toFixed(2) : "–"} · 평딜 ${
        played && card?.averageDamage != null ? card.averageDamage : "–"
      }`;
    };
    const turnColor = currentTeam?.color ?? "#888";
    const nextGroups = groups
      .map((ids, g) => ({ ids, g }))
      .filter(({ g }) => !finished && g > groupIndex);

    // 상자를 겹치지 않는다 — 위: 지금 차례 한 줄 / 가운데: 고를 카드 / 아래: 팀 표 한 장
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 py-2 sm:gap-10 sm:py-6">
        {/* 지금 차례 */}
        <div className="flex flex-col items-center gap-3 text-center">
          <p className="text-xs font-bold tracking-[0.2em] text-text-tertiary">
            {groupIndex + 1}묶음 · 총 {groups.length}묶음
          </p>
          <p className="flex items-center gap-3 text-3xl font-black text-text-primary sm:text-4xl">
            {!finished && (
              <span
                className="h-3 w-3 flex-none rounded-full"
                style={{ backgroundColor: turnColor }}
              />
            )}
            {finished
              ? "팀 구성이 끝났어요"
              : currentTeam
                ? `${currentTeam.name} 차례`
                : "대기 중"}
          </p>
          {renderOrder(groupIndex, "lg")}
        </div>

        {/* 고를 카드 — 이 묶음에 남은 사람만 */}
        {!finished && (
          <div className="flex flex-col items-center gap-3">
            <div className="flex w-full flex-wrap justify-center gap-2 sm:gap-4">
              {(groups[groupIndex] ?? [])
                .filter((id) => !teamOfPlayer.has(id))
                .map((id) => {
                  const player = playerById.get(id);
                  if (!player) return null;
                  return (
                    <div
                      key={id}
                      className="w-[calc(50%-0.25rem)] sm:w-[176px]"
                    >
                      {renderPickCard(player)}
                    </div>
                  );
                })}
            </div>
            <p className="text-sm text-text-secondary">
              {!isMyTurn
                ? "다른 팀의 픽을 기다리는 중..."
                : selected
                  ? "고른 카드의 선택 확정을 누르세요"
                  : "카드를 눌러 선수를 고르세요 · 마지막 차례 팀장은 남은 한 명을 자동으로 받아요"}
            </p>
          </div>
        )}

        {/* 팀 표 — 세로줄이 팀, 가로줄이 묶음 */}
        <div
          className="grid gap-x-2 gap-y-1 [grid-template-columns:repeat(var(--teams),minmax(0,1fr))] sm:gap-x-3"
          style={{ "--teams": teamCount } as React.CSSProperties}
        >
          {draftState.teams.map((team) => {
            const isCurrentTurn =
              !finished && team.id === draftState.currentTeamId;
            return (
              <div
                key={team.id}
                className="flex items-center justify-center gap-2 py-2 text-sm font-black"
                style={{
                  color: isCurrentTurn ? "#fff" : (team.color ?? undefined),
                  backgroundColor: isCurrentTurn
                    ? (team.color ?? undefined)
                    : `${team.color ?? "#888888"}1f`,
                }}
              >
                {team.name}
                {isCurrentTurn && (
                  <span className="hidden text-[10px] font-bold sm:inline">
                    픽 중
                  </span>
                )}
              </div>
            );
          })}
          {Array.from({ length: groups.length + 1 }).flatMap((_, slot) =>
            draftState.teams.map((team) => {
              const member = team.members[slot];
              if (!member)
                return (
                  <div
                    key={`${team.id}-${slot}`}
                    className={cn(
                      "flex h-11 items-center justify-center text-xs",
                      slot - 1 === groupIndex
                        ? "bg-bg-tertiary/70 text-text-secondary"
                        : "bg-bg-tertiary/25 text-text-muted",
                    )}
                  >
                    {slot}묶음
                  </div>
                );
              return (
                <div
                  key={member.id}
                  className="flex h-11 min-w-0 items-center justify-between gap-1.5 bg-bg-secondary px-2 sm:px-3"
                  onMouseEnter={(e) =>
                    handlePlayerHover(member.id, e.currentTarget)
                  }
                  onMouseLeave={scheduleHoverClose}
                >
                  <span className="flex min-w-0 items-center gap-1">
                    {member.id === team.captainId && (
                      <Crown className="h-3 w-3 flex-none text-accent-gold" />
                    )}
                    <span className="truncate text-[13px] font-bold text-text-primary">
                      {member.pubgName ?? member.username}
                    </span>
                  </span>
                  <span className="hidden flex-none text-[10px] tabular-nums text-text-tertiary lg:inline">
                    {statLine(member.id)}
                  </span>
                  <PubgTierTag
                    tier={member.nexusTier}
                    band={pubgCards.get(member.id)?.band ?? null}
                    tone="tint"
                    className="hidden flex-none px-1 py-0 text-[10px] sm:inline-flex"
                  />
                </div>
              );
            }),
          )}
        </div>

        {/* 다음 묶음 — 누가 나올지 한 줄로 */}
        {nextGroups.map(({ ids, g }) => (
          <div
            key={g}
            className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2"
          >
            <span className="text-xs font-bold text-text-tertiary">
              다음 · {g + 1}묶음
            </span>
            {ids.map((id) => {
              const player = playerById.get(id);
              if (!player) return null;
              return (
                <span
                  key={id}
                  className="flex items-center gap-1.5"
                  onMouseEnter={(e) => handlePlayerHover(id, e.currentTarget)}
                  onMouseLeave={scheduleHoverClose}
                >
                  <span className="text-[13px] font-semibold text-text-secondary">
                    {player.pubgName ?? player.username}
                  </span>
                  <PubgTierTag
                    tier={player.nexusTier}
                    band={pubgCards.get(id)?.band ?? null}
                    tone="tint"
                    className="px-1 py-0 text-[10px]"
                  />
                </span>
              );
            })}
          </div>
        ))}
      </div>
    );
  };

  const renderPubgBoard = () => (
    <div className="flex flex-col gap-3">
      {/* 위: 타이머 · 지금 차례 · 픽 순서 */}
      <div className="flex flex-col gap-3 border border-bg-tertiary bg-bg-secondary px-4 py-3 lg:flex-row lg:items-center lg:gap-6">
        <div className="flex items-center gap-4">
          <p
            className={cn(
              "w-[84px] text-center text-5xl font-black tabular-nums leading-none",
              timerColor,
            )}
          >
            {timeLeft}
          </p>
          <div className="min-w-0">
            <p className="text-xs text-text-secondary">
              {draftState.currentPickIndex + 1}번째 픽 · 총 {totalPicks}픽
            </p>
            <p className="flex items-center gap-2 text-xl font-black text-text-primary">
              {currentTeam?.color && (
                <span
                  className="h-3 w-3 flex-shrink-0 rounded-full"
                  style={{ backgroundColor: currentTeam.color }}
                />
              )}
              <span className="truncate">
                {currentTeam ? `${currentTeam.name} 차례` : "대기 중"}
              </span>
              {isMyTurn && (
                <span className="flex-shrink-0 bg-accent-primary px-2 py-0.5 text-xs font-bold text-accent-on">
                  내 차례
                </span>
              )}
            </p>
          </div>
        </div>
        {/* 픽 순서 — 지나간 픽은 흐리게, 지금 픽은 크게 */}
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto lg:justify-end">
          {draftState.pickOrder.map((teamId, index) => {
            const team = teamById.get(teamId);
            const done = index < draftState.currentPickIndex;
            const now = index === draftState.currentPickIndex;
            return (
              <span
                key={index}
                title={`${index + 1}번째 픽 · ${team?.name ?? ""}`}
                className={cn(
                  "flex flex-none items-center justify-center font-black tabular-nums text-white",
                  now
                    ? "h-9 w-9 text-sm ring-2 ring-white"
                    : "h-6 w-6 text-[11px]",
                  done && "opacity-30",
                )}
                style={{ backgroundColor: team?.color ?? "#555" }}
              >
                {draftState.teams.findIndex((t) => t.id === teamId) + 1}
              </span>
            );
          })}
        </div>
      </div>

      {/* 가운데: 남은 선수 — 대기실 카드 */}
      <div className="border border-bg-tertiary bg-bg-secondary">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <h2 className="flex items-center gap-2 font-bold text-text-primary">
            <Swords className="h-4 w-4 text-accent-primary" />
            선택 가능한 선수
            <span className="font-normal text-text-secondary">
              ({draftState.availablePlayers.length})
            </span>
          </h2>
          {/* 확정은 카드 안에서 한다 — 여기에는 지금 할 일만 한 줄로 적는다 */}
          <span
            className={cn(
              "text-sm",
              isMyTurn
                ? "font-bold text-accent-primary"
                : "text-text-secondary",
            )}
          >
            {!isMyTurn
              ? "다른 팀의 픽을 기다리는 중..."
              : selected
                ? "고른 카드의 선택 확정을 누르세요"
                : "카드를 눌러 선수를 고르세요"}
          </span>
        </div>
        {draftState.availablePlayers.length === 0 ? (
          <div className="py-10 text-center text-text-secondary">
            모든 플레이어가 선택되었습니다
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 p-2 pt-0 sm:grid-cols-[repeat(auto-fill,minmax(148px,1fr))] sm:p-3 sm:pt-0">
            {draftState.availablePlayers.map((p) => renderPickCard(p))}
          </div>
        )}
      </div>

      {/* 아래: 팀 칸 — 팀 수만큼 가로로 */}
      <div
        className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:[grid-template-columns:repeat(var(--teams),minmax(0,1fr))]"
        style={
          {
            "--teams": Math.min(draftState.teams.length, 4),
          } as React.CSSProperties
        }
      >
        {draftState.teams.map(renderPubgTeam)}
      </div>
    </div>
  );

  if (isPubgBoard) {
    return (
      <>
        {draftState.tierGroups ? renderTierBoard() : renderPubgBoard()}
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
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Draft Status Header */}
      <div className="rounded-xl border border-bg-tertiary bg-bg-secondary px-5 py-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Clock
              className={cn(
                "h-6 w-6",
                timeLeft <= 5 ? "text-accent-danger" : "text-text-secondary",
              )}
            />
            <div>
              <p className="text-sm text-text-secondary">픽 타이머</p>
              <p
                className={cn(
                  "text-2xl md:text-3xl font-bold tabular-nums",
                  timerColor,
                )}
              >
                {timeLeft === 0 ? "자동 픽 중..." : `${timeLeft}초`}
              </p>
            </div>
          </div>

          {currentTeam && (
            <div className="text-right">
              <p className="text-sm text-text-secondary">현재 픽 순서</p>
              <p className="flex items-center justify-end gap-2 text-lg font-semibold text-text-primary">
                {currentTeam.color && (
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: currentTeam.color }}
                  />
                )}
                {currentTeam.name}
              </p>
              {isMyTurn && (
                <p className="text-sm text-accent-primary mt-1">내 차례</p>
              )}
            </div>
          )}
        </div>

        {/* Pick Progress */}
        <div className="mt-4">
          <div className="flex justify-between text-xs text-text-secondary mb-1">
            <span>드래프트 진행도</span>
            <span>
              {draftState.currentPickIndex} / {totalPicks}
            </span>
          </div>
          <div className="h-2 bg-bg-primary rounded-full overflow-hidden">
            <div
              className="h-full bg-accent-primary transition-all duration-300"
              style={{
                width: `${progressPercent}%`,
              }}
            />
          </div>
        </div>
      </div>

      {/* 데스크탑: 좌 팀 | 중앙 매물 | 우 팀 */}
      <div className="hidden lg:grid lg:grid-cols-[1fr_1.5fr_1fr] gap-4 items-start">
        <div className="space-y-3">{leftTeams.map(renderTeamCard)}</div>
        {renderPool()}
        <div className="space-y-3">{rightTeams.map(renderTeamCard)}</div>
      </div>

      {/* 모바일: 탭 (매물 / 팀) */}
      <div className="lg:hidden">
        <div className="grid grid-cols-2 gap-1.5 mb-3 rounded-lg bg-bg-tertiary/50 p-1">
          {(
            [
              ["pool", "매물"],
              ["teams", "팀"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setMobileTab(key)}
              className={cn(
                "py-2 rounded-md text-sm font-semibold transition-colors flex items-center justify-center gap-1.5",
                mobileTab === key
                  ? "bg-accent-primary text-accent-on"
                  : "text-text-secondary",
              )}
            >
              {key === "pool" ? (
                <Swords className="h-4 w-4" />
              ) : (
                <Users className="h-4 w-4" />
              )}
              {label}
            </button>
          ))}
        </div>
        {mobileTab === "pool" ? (
          renderPool()
        ) : (
          <div className="space-y-3">
            {draftState.teams.map(renderTeamCard)}
          </div>
        )}
      </div>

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
    </div>
  );
}
