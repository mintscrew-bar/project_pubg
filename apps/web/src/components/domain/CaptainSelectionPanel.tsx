"use client";

import { useEffect, useState } from "react";
import { Check, Hand, Users } from "lucide-react";
import { canSeePubgScore, pubgTierLabel } from "@nexus/types";
import { Button, Card, CardContent } from "@/components/ui";
import { TeamModeHelp } from "@/components/rooms/TeamModeHelp";
import { usePubgCards } from "@/components/pubg/usePubgCards";
import { PubgTierTag } from "@/components/pubg/PubgTierTag";
import { useCosmeticLoadouts } from "@/components/cosmetics/useCosmeticLoadouts";
import { PortraitParticipantCard } from "@/app/[game]/tournaments/[id]/lobby/_components/PortraitParticipantCard";
import { useAuthStore } from "@/stores/auth-store";
import { cn } from "@/lib/utils";

/**
 * 팀장 선정 화면 (방장 직접 지명 · 자원 모집).
 *
 * 경매 화면 안에 있던 것을 꺼냈다. 스네이크 드래프트도 같은 두 방식을 쓰게 되어
 * 화면을 두 벌로 두지 않으려는 것이다. 서버에 보내는 일은 부르는 쪽이 맡고
 * (`onVolunteer` 등), 여기서는 고른 사람과 남은 시간만 들고 있는다.
 */

export interface CaptainCandidate {
  id: string;
  username: string;
  tier?: string | null;
  rank?: string | null;
  mmr?: number | null;
  /** 배그 선수는 이 키가 있다(등급 산정 전이면 null) */
  nexusTier?: string | null;
  pubgName?: string | null;
}

const noop = () => {};

export interface CaptainSelectionPhaseView {
  mode: string;
  requiredCount: number;
  volunteers: string[];
  timerEnd: number | null;
  participants: CaptainCandidate[];
  hostId?: string | null;
}

interface CaptainSelectionPanelProps {
  phase: CaptainSelectionPhaseView;
  currentUserId?: string;
  isHost: boolean;
  /** 도움말에 띄울 팀 구성 방식 */
  helpMode: "AUCTION" | "SNAKE_DRAFT";
  onVolunteer: () => void;
  onFinalizeVolunteers: (selectedUserIds?: string[]) => void;
  onSelectManual: (userIds: string[]) => void;
  /** 머리글 위 오른쪽에 놓을 것(연결 상태·내전 종료 버튼 등) */
  headerExtra?: React.ReactNode;
}

export function CaptainSelectionPanel({
  phase,
  currentUserId,
  isHost,
  helpMode,
  onVolunteer,
  onFinalizeVolunteers,
  onSelectManual,
  headerExtra,
}: CaptainSelectionPanelProps) {
  const [selectedCaptains, setSelectedCaptains] = useState<string[]>([]);
  const [volunteerTimer, setVolunteerTimer] = useState(0);

  // 자원 모집 남은 시간 (표시용 — 마감은 서버가 한다)
  useEffect(() => {
    if (!phase.timerEnd) return;
    const tick = () =>
      setVolunteerTimer(
        Math.max(0, Math.floor((phase.timerEnd! - Date.now()) / 1000)),
      );
    tick();
    const interval = setInterval(tick, 200);
    return () => clearInterval(interval);
  }, [phase.timerEnd]);

  // 배그 방은 편성 등급·편성 점수로 보여준다. 롤 티어 칸은 비어 온다.
  const isPubg = (phase.participants ?? []).some(
    (p) => p.nexusTier !== undefined,
  );
  const scoreLabel = isPubg ? "편성 점수" : "MMR";
  // 편성 점수는 운영자(관리자·부운영자)만 본다. 방 응답에는 없어 카드 조회로 받는다.
  const showPubgScore = canSeePubgScore(useAuthStore((s) => s.user?.role));
  // 배그 방은 참가자를 대기실 카드로 그린다 — 등급 구간·내전 기록과 장착한 꾸미기를 읽는다.
  // (점수는 카드 조회가 운영자에게만 실어 준다)
  const pubgIds = isPubg ? (phase.participants ?? []).map((p) => p.id) : [];
  const pubgCards = usePubgCards(pubgIds);
  const cosmeticLoadouts = useCosmeticLoadouts(pubgIds);
  /** 이름 아래 한 줄. 보여줄 게 없으면 빈 문자열 */
  const playerLine = (p: CaptainCandidate, withScore = false) => {
    if (p.nexusTier !== undefined) {
      const tier = pubgTierLabel(p.nexusTier);
      const score = showPubgScore ? pubgCards.get(p.id)?.score : null;
      return withScore && score != null ? `${tier} · ${score}점` : tier;
    }
    if (!p.tier) return "";
    const base = `${p.tier} ${p.rank ?? ""}`.trim();
    return withScore && p.mmr != null ? `${base} · MMR ${p.mmr}` : base;
  };

  const { mode, requiredCount, volunteers, participants } = phase;
  const isVolunteer = volunteers.includes(currentUserId ?? "");
  const tooManyVolunteers = volunteers.length > requiredCount;
  const meParticipant = (participants ?? []).find(
    (p: any) => p.id === currentUserId,
  );
  const volunteerParticipants = (participants ?? []).filter((p: any) =>
    volunteers.includes(p.id),
  );
  const otherWaitingParticipants = (participants ?? []).filter(
    (p: any) => p.id !== currentUserId && !volunteers.includes(p.id),
  );
  const selectedCaptainParticipants = (participants ?? []).filter((p: any) =>
    selectedCaptains.includes(p.id),
  );
  const selectedCaptainSummary = selectedCaptainParticipants
    .map((p: any) => p.pubgName ?? p.username)
    .join(", ");
  const volunteerConfirmSummary = volunteerParticipants
    .slice(0, requiredCount)
    .map((p: any) => p.pubgName ?? p.username)
    .join(", ");
  const captainFooterSummary =
    mode === "MANUAL" || tooManyVolunteers
      ? selectedCaptainSummary
        ? `확정 대상: ${selectedCaptainSummary}`
        : `${requiredCount}명을 선택해야 확정할 수 있습니다.`
      : volunteers.length === 0
        ? `지원자 없이 ${scoreLabel} 상위 참가자로 자동 선정합니다.`
        : volunteers.length < requiredCount
          ? `현재 지원: ${volunteerConfirmSummary} · 부족분은 ${scoreLabel} 상위로 자동 선정`
          : `확정 대상: ${volunteerConfirmSummary}`;
  const progressPct = Math.min(100, (volunteers.length / requiredCount) * 100);
  // 자원자가 모자라면 서버가 점수 상위로 채운다
  const willBeFilledByMmr =
    !tooManyVolunteers && volunteers.length < requiredCount;

  // ── 배그 방 전용 구성 ──
  // 위: 팀장 자리(필요한 수만큼) / 아래: 참가자 전원을 대기실 카드로.
  // 자원 모집이면 내 카드 안에서 지원·취소하고, 방장이 고르는 상황이면 카드를 눌러 고른다.
  const hostPicks = isHost && (mode === "MANUAL" || tooManyVolunteers);
  // 팀장 자리에 앉은 사람 — 방장이 고르는 중이면 고른 사람, 아니면 지원한 순서대로
  const seatedIds = (
    mode === "MANUAL" || tooManyVolunteers ? selectedCaptains : volunteers
  ).slice(0, requiredCount);
  const toggleCaptain = (id: string) =>
    setSelectedCaptains((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : prev.length < requiredCount
          ? [...prev, id]
          : prev,
    );
  const pubgBoard = !isPubg ? null : (
    <div className="flex flex-col gap-3">
      {/* 팀장 자리 */}
      <div
        className="grid grid-cols-2 gap-2 sm:[grid-template-columns:repeat(var(--seats),minmax(0,1fr))]"
        style={{ "--seats": Math.min(requiredCount, 8) } as React.CSSProperties}
      >
        {Array.from({ length: requiredCount }).map((_, index) => {
          const seated = (participants ?? []).find(
            (p) => p.id === seatedIds[index],
          );
          return (
            <div
              key={index}
              className={cn(
                "flex min-w-0 items-center gap-2 border px-3 py-2",
                seated
                  ? "border-accent-primary/60 bg-accent-primary/10"
                  : "border-dashed border-bg-tertiary bg-bg-secondary",
              )}
            >
              <span className="flex-shrink-0 text-[11px] font-bold text-text-tertiary">
                팀장 {index + 1}
              </span>
              {seated ? (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm font-bold text-text-primary">
                    {seated.pubgName ?? seated.username}
                  </span>
                  <PubgTierTag
                    tier={seated.nexusTier}
                    band={pubgCards.get(seated.id)?.band ?? null}
                    tone="tint"
                    className="flex-shrink-0 px-1 py-0 text-[10px]"
                  />
                </>
              ) : (
                <span className="min-w-0 flex-1 truncate text-xs text-text-muted">
                  {mode === "MANUAL"
                    ? "빈 자리"
                    : `빈 자리 · ${scoreLabel} 상위로 자동 선정`}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* 지금 할 일 한 줄 */}
      <p className="text-center text-sm text-text-secondary">
        {hostPicks
          ? tooManyVolunteers
            ? `자원자가 초과되었습니다. 지원한 카드 중 ${requiredCount}명을 눌러 고르세요.`
            : `카드를 눌러 팀장 ${requiredCount}명을 고르세요.`
          : mode === "MANUAL"
            ? "방장이 팀장을 선택 중입니다"
            : tooManyVolunteers
              ? "자원자가 초과되어 방장이 선택합니다."
              : "팀장을 하려면 내 카드에서 지원하세요."}
      </p>

      {/* 참가자 카드 */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(148px,1fr))]">
        {(participants ?? []).map((p) => {
          const card = pubgCards.get(p.id);
          const loadout = cosmeticLoadouts[p.id];
          const isMe = p.id === currentUserId;
          const volunteered = volunteers.includes(p.id);
          const picked = hostPicks && selectedCaptains.includes(p.id);
          // 방장이 고를 수 있는 카드 — 지명이면 전원, 자원 초과면 지원한 사람만
          const pickable = hostPicks && (mode === "MANUAL" || volunteered);
          return (
            <div
              key={p.id}
              data-captain-card
              role={pickable ? "button" : undefined}
              tabIndex={pickable ? 0 : undefined}
              aria-pressed={pickable ? picked : undefined}
              onClick={pickable ? () => toggleCaptain(p.id) : undefined}
              onKeyDown={
                pickable
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleCaptain(p.id);
                      }
                    }
                  : undefined
              }
              className={cn(
                "relative h-[206px] min-w-0 transition-transform",
                pickable && "cursor-pointer hover:-translate-y-0.5",
                // 방장이 고르는 중에는 고를 수 없는 카드를 눌러 둔다
                hostPicks && !pickable && "opacity-40",
                (picked || (!hostPicks && volunteered)) &&
                  "outline outline-2 outline-offset-2 outline-accent-primary",
              )}
            >
              <PortraitParticipantCard
                p={{
                  userId: p.id,
                  username: p.username,
                  avatar: card?.avatar ?? null,
                  pubgAccount: {
                    playerName: p.pubgName ?? p.username,
                    nexusTier: p.nexusTier,
                  },
                  // 팀장 선정에는 사람별 준비가 없다 — 흑백으로 눌리지 않게 켜 둔다
                  isReady: true,
                  isHost: p.id === phase.hostId,
                }}
                size="lg"
                roster
                isCurrentUserHost={false}
                isSelf={isMe}
                // 친구 추가·강퇴 버튼은 띄우지 않는다
                isFriend
                isSent={false}
                addingFriend={null}
                setHoveredPlayer={noop}
                scheduleHoverClose={noop}
                cancelHoverClose={noop}
                handleAddFriend={noop}
                setKickTarget={noop}
                frameCode={loadout?.CARD_FRAME}
                avatarFrameCode={loadout?.AVATAR_FRAME}
                nameStyleCode={loadout?.NAME_STYLE}
                nameTint={loadout?.nameTint}
                pubgCard={card}
              />
              {(picked || volunteered) && (
                <span className="absolute right-1.5 top-1.5 z-20 flex items-center gap-0.5 bg-accent-primary px-1.5 py-0.5 text-[10px] font-black text-accent-on">
                  {picked ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Hand className="h-3 w-3" />
                  )}
                  {picked ? "팀장" : "지원"}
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
              {/* 자원 모집 — 내 카드의 내전 기록 자리에서 지원·취소한다 */}
              {mode === "VOLUNTEER" && isMe && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onVolunteer();
                  }}
                  className={cn(
                    "absolute inset-x-1.5 bottom-1.5 z-20 flex h-[42px] items-center justify-center gap-1 text-sm font-black transition-colors",
                    isVolunteer
                      ? "bg-bg-elevated text-text-primary hover:bg-bg-tertiary"
                      : "bg-accent-primary text-accent-on hover:bg-accent-primary/90",
                  )}
                >
                  {!isVolunteer && <Hand className="h-4 w-4" />}
                  {isVolunteer ? "지원 취소" : "팀장 지원하기"}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="flex-grow min-h-0 p-4 md:p-8">
      <div
        className={cn(
          "container mx-auto flex h-[calc(100vh-6rem)] min-h-[520px] flex-col",
          // 배그는 카드 격자라 폭을 넓게 쓴다
          isPubg ? "max-w-6xl" : "max-w-4xl",
        )}
      >
        {headerExtra && (
          <div className="mb-2 flex flex-shrink-0 items-center justify-end gap-2">
            {headerExtra}
          </div>
        )}
        {/* 헤더 */}
        <div className="mb-4 flex-shrink-0 text-center">
          <h1 className="mb-1 flex items-center justify-center gap-2 text-2xl font-bold text-text-primary">
            팀장 선정
            <TeamModeHelp mode={helpMode} compact />
          </h1>
          {mode === "VOLUNTEER" && (
            <p className="text-text-secondary">
              필요 팀장{" "}
              <span className="font-bold text-accent-primary">
                {requiredCount}명
              </span>
              {phase.timerEnd && (
                <span className="ml-3 text-accent-warning font-mono text-lg">
                  {volunteerTimer}초
                </span>
              )}
            </p>
          )}
          {mode === "MANUAL" && (
            <p className="text-text-secondary">
              {isHost ? (
                <>
                  참가자 중{" "}
                  <span className="font-bold text-accent-primary">
                    {requiredCount}명
                  </span>
                  의 팀장을 선택해주세요
                </>
              ) : (
                <>
                  방장이{" "}
                  <span className="font-bold text-accent-primary">
                    {requiredCount}명
                  </span>
                  의 팀장을 선택하고 있습니다
                </>
              )}
            </p>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1 pb-4">
          {isPubg && pubgBoard}
          {/* ─── VOLUNTEER 모드 ─── */}
          {!isPubg && mode === "VOLUNTEER" && (
            <>
              {/* 1) 본인 액션 카드 — 가장 큰 시각 비중, 명시적 지원/취소 버튼 */}
              {meParticipant && (
                <Card className="mb-4 p-0">
                  <CardContent className="p-5">
                    <div className="flex items-center gap-4 mb-4">
                      <div
                        className={cn(
                          "w-12 h-12 rounded-full flex items-center justify-center text-base font-bold flex-shrink-0 transition-colors",
                          isVolunteer
                            ? "bg-accent-primary text-accent-on"
                            : "bg-bg-elevated text-text-primary",
                        )}
                      >
                        {meParticipant.username[0].toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-text-primary truncate">
                          {meParticipant.username}
                        </div>
                        {playerLine(meParticipant, true) && (
                          <div className="text-xs text-text-tertiary">
                            {playerLine(meParticipant, true)}
                          </div>
                        )}
                        <div
                          className={cn(
                            "mt-1 text-xs font-medium",
                            isVolunteer
                              ? "text-accent-success"
                              : "text-text-tertiary",
                          )}
                        >
                          {isVolunteer
                            ? "✓ 팀장 지원 완료"
                            : "아직 지원하지 않음"}
                        </div>
                      </div>
                    </div>
                    <Button
                      onClick={() => onVolunteer()}
                      variant={isVolunteer ? "secondary" : "primary"}
                      className="w-full"
                      size="lg"
                    >
                      {isVolunteer ? (
                        "지원 취소"
                      ) : (
                        <>
                          <Hand className="w-4 h-4 mr-2" />
                          팀장 지원하기
                        </>
                      )}
                    </Button>
                  </CardContent>
                </Card>
              )}

              {/* 2) 자원자 현황 — 진행 바 + 자원자 카드 (초과 시 방장 선택 영역) */}
              <Card className="mb-4 p-0">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-semibold text-text-primary">
                      자원자 현황
                    </span>
                    <span
                      className={cn(
                        "text-sm font-bold tabular-nums",
                        tooManyVolunteers
                          ? "text-accent-warning"
                          : "text-accent-primary",
                      )}
                    >
                      {volunteers.length}/{requiredCount}명
                    </span>
                  </div>
                  <div className="h-1.5 bg-bg-tertiary rounded-full overflow-hidden mb-3">
                    <div
                      className={cn(
                        "h-full transition-all",
                        tooManyVolunteers
                          ? "bg-accent-warning"
                          : "bg-accent-primary",
                      )}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  {volunteerParticipants.length === 0 ? (
                    <p className="text-xs text-text-tertiary text-center py-2">
                      아직 자원한 사람이 없습니다.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {volunteerParticipants.map((p: any) => {
                        const isSelected =
                          tooManyVolunteers && selectedCaptains.includes(p.id);
                        const canHostSelect = tooManyVolunteers && isHost;
                        return (
                          <div
                            key={p.id}
                            className={cn(
                              "flex items-center gap-2.5 p-2 rounded-lg border transition-all",
                              canHostSelect
                                ? "cursor-pointer hover:border-accent-primary/50"
                                : "cursor-default",
                              isSelected
                                ? "border-accent-primary bg-accent-primary/10"
                                : "border-bg-tertiary bg-bg-secondary",
                            )}
                            onClick={() => {
                              if (!canHostSelect) return;
                              setSelectedCaptains((prev) =>
                                prev.includes(p.id)
                                  ? prev.filter((id) => id !== p.id)
                                  : prev.length < requiredCount
                                    ? [...prev, p.id]
                                    : prev,
                              );
                            }}
                          >
                            <div className="w-7 h-7 rounded-full bg-accent-primary/20 text-accent-primary flex items-center justify-center text-xs font-bold flex-shrink-0">
                              {p.username[0].toUpperCase()}
                            </div>
                            <div className="flex-1 min-w-0">
                              <span className="text-sm font-medium text-text-primary truncate block">
                                {p.username}
                              </span>
                              {playerLine(p) && (
                                <span className="text-[11px] text-text-tertiary">
                                  {playerLine(p)}
                                </span>
                              )}
                            </div>
                            {isSelected && (
                              <Check className="w-4 h-4 text-accent-primary flex-shrink-0" />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {tooManyVolunteers && (
                    <p className="text-xs text-accent-warning mt-3 text-center">
                      {isHost
                        ? `자원자가 초과되었습니다. ${requiredCount}명을 선택해 확정해주세요.`
                        : "자원자가 초과되어 방장이 선택합니다."}
                    </p>
                  )}
                  {willBeFilledByMmr && volunteers.length > 0 && (
                    <p className="text-xs text-text-tertiary mt-3 text-center">
                      자원자가 부족하면 부족한 자리는 {scoreLabel} 상위 참가자로
                      자동 채워집니다.
                    </p>
                  )}
                </CardContent>
              </Card>

              {/* 3) 아직 미지원 참가자 (작은 칩) */}
              {otherWaitingParticipants.length > 0 && (
                <Card className="mb-4 p-0">
                  <CardContent className="p-4">
                    <div className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-2">
                      대기 중 ({otherWaitingParticipants.length})
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {otherWaitingParticipants.map((p: any) => (
                        <div
                          key={p.id}
                          className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-bg-secondary text-xs text-text-secondary"
                          title={
                            playerLine(p)
                              ? `${p.username} · ${playerLine(p)}`
                              : p.username
                          }
                        >
                          <div className="w-4 h-4 rounded-full bg-bg-elevated flex items-center justify-center text-[9px] font-bold">
                            {p.username[0].toUpperCase()}
                          </div>
                          <span className="truncate max-w-[120px]">
                            {p.username}
                          </span>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          )}

          {/* ─── MANUAL 모드 ─── */}
          {!isPubg && mode === "MANUAL" && (
            <>
              {isHost ? (
                <div className="mb-6 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {(participants ?? []).map((p: any) => {
                    const isSelected = selectedCaptains.includes(p.id);
                    return (
                      <div
                        key={p.id}
                        className={cn(
                          "flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all",
                          isSelected
                            ? "border-accent-primary bg-accent-primary/10"
                            : "border-bg-tertiary bg-bg-secondary hover:border-accent-primary/50",
                        )}
                        onClick={() => {
                          setSelectedCaptains((prev) =>
                            prev.includes(p.id)
                              ? prev.filter((id) => id !== p.id)
                              : prev.length < requiredCount
                                ? [...prev, p.id]
                                : prev,
                          );
                        }}
                      >
                        <div className="w-8 h-8 rounded-full bg-bg-elevated flex items-center justify-center text-sm font-bold text-text-primary flex-shrink-0">
                          {p.username[0].toUpperCase()}
                        </div>
                        <div className="flex-1 min-w-0">
                          <span className="font-medium text-text-primary truncate block">
                            {p.username}
                          </span>
                          {playerLine(p, true) && (
                            <span className="text-xs text-text-tertiary">
                              {playerLine(p, true)}
                            </span>
                          )}
                        </div>
                        {isSelected && (
                          <Check className="w-4 h-4 text-accent-primary flex-shrink-0" />
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* 비방장: 참가자 목록 표시 (방장 선택 중 상태 안내) */
                <Card className="mb-6 p-0">
                  <CardContent className="p-5">
                    <div className="flex items-center gap-2 mb-4">
                      <Users className="w-4 h-4 text-accent-primary animate-pulse" />
                      <p className="text-text-primary font-medium">
                        방장이 팀장을 선택 중입니다
                      </p>
                    </div>
                    {(participants ?? []).length > 0 ? (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {(participants ?? []).map((p: any) => (
                          <div
                            key={p.id}
                            className="flex items-center gap-2.5 p-2 rounded-lg bg-bg-secondary"
                          >
                            <div className="w-7 h-7 rounded-full bg-bg-elevated flex items-center justify-center text-xs font-bold text-text-primary flex-shrink-0">
                              {p.username[0].toUpperCase()}
                            </div>
                            <div className="flex-1 min-w-0">
                              <span className="text-sm font-medium text-text-primary truncate block">
                                {p.username}
                              </span>
                              {playerLine(p) && (
                                <span className="text-[11px] text-text-tertiary">
                                  {playerLine(p)}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-text-tertiary text-center py-2">
                        잠시만 기다려주세요...
                      </p>
                    )}
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </div>

        {/* 방장 마감/확정 버튼 */}
        {(mode === "VOLUNTEER" || mode === "MANUAL") && isHost && (
          <div className="flex-shrink-0 border-t border-bg-tertiary bg-bg-primary/95 px-1 pt-4 backdrop-blur">
            <p className="mx-auto mb-3 max-w-xl truncate text-center text-xs font-medium text-text-secondary">
              {captainFooterSummary}
            </p>
            {mode === "VOLUNTEER" && (
              <div className="flex justify-center">
                <Button
                  onClick={() =>
                    onFinalizeVolunteers(
                      tooManyVolunteers ? selectedCaptains : undefined,
                    )
                  }
                  disabled={
                    tooManyVolunteers &&
                    selectedCaptains.length !== requiredCount
                  }
                  size="lg"
                  className="w-full sm:w-auto"
                >
                  <Users className="w-4 h-4 mr-2" />
                  {tooManyVolunteers
                    ? `${selectedCaptains.length}/${requiredCount}명 선택 후 확정`
                    : volunteers.length === requiredCount
                      ? "팀장 확정"
                      : volunteers.length === 0
                        ? `${scoreLabel} 상위로 자동 선정`
                        : "지금 마감 (부족분 자동 선정)"}
                </Button>
              </div>
            )}
            {mode === "MANUAL" && (
              <div className="flex justify-center">
                <Button
                  onClick={() => onSelectManual(selectedCaptains)}
                  disabled={selectedCaptains.length !== requiredCount}
                  size="lg"
                  className="w-full sm:w-auto"
                >
                  <Check className="w-4 h-4 mr-2" />
                  팀장 {selectedCaptains.length}/{requiredCount}명 확정
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
