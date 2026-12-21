"use client";

import { GameTierBadge } from "@/components/domain/GameTierBadge";
import { useParams, useRouter } from "next/navigation";
import { useCurrentGame, useGamePrefix } from "@/hooks/useCurrentGame";
import { afterTeamsPath } from "@nexus/types";
import { GAMES } from "@nexus/types";
import React, {
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
} from "react";
import { useAuction } from "@/hooks/useAuction";
import { useAuctionSfx } from "@/hooks/useAuctionSfx";
import { useAuthStore } from "@/stores/auth-store";
import { roomApi } from "@/lib/api-client";
import { AuctionBoard, TierBadge } from "@/components/domain";
import {
  LoadingSpinner,
  Badge,
  Button,
  Card,
  CardContent,
  ConfirmModal,
  Avatar,
  HoldToEndButton,
} from "@/components/ui";
import { useToast } from "@/components/ui/Toast";
import { GameChatPanel } from "@/components/domain/GameChatPanel";
import { UserName } from "@/components/cosmetics/UserName";
import { AuctionStageError } from "@/components/domain/AuctionStageError";
import { cn } from "@/lib/utils";
import {
  Users,
  Hand,
  Check,
  Coins,
  ScrollText,
  Gavel,
  MessageSquare,
  SkipForward,
} from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { TeamModeHelp } from "@/components/rooms/TeamModeHelp";
import {
  AuctionDesktopLayout,
  BidLog,
  PlayersList,
  RemainingPlayersPanel,
  TeamSummaryPanel,
} from "./_components/AuctionPanels";
import { useSecondsLeft } from "@/hooks/useSecondsLeft";
import { useBidAccumulator } from "@/hooks/useBidAccumulator";
import { useResetOn } from "@/hooks/useResetOn";

// 입찰 포기 확인 모달의 "다시 보지 않기" 저장 키 (브라우저 단위)
const FOLD_CONFIRM_SKIP_KEY = "auction:fold-confirm-skip";

export default function AuctionRoomPage() {
  const params = useParams();
  const router = useRouter();
  const gamePrefix = useGamePrefix();
  const game = useCurrentGame();
  const auctionId = params.id as string;
  const { user } = useAuthStore();
  const { addToast } = useToast();
  const hasRedirected = useRef(false);
  // 입찰·카운트다운·낙찰 효과음 (방송 화면에는 없다)
  useAuctionSfx();
  const redirectRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  /**
   * 경매 다음 단계(역할 선택·대진표)로 넘어간다. 라우터 이동이 안 끝나면 전체 이동으로 복구한다.
   *
   * 2026-09-30 운영에서 주소는 역할 선택으로 바뀌었는데 화면은 경매에 남아 있었다.
   * 경매 화면의 상태 확인 루프는 "이미 이동함" 표시를 보고 결과를 버리므로
   * 새로고침 전까지 빠져나갈 길이 없었다.
   *
   * 역할 선택 화면의 복구는 "주소가 안 바뀌었으면"을 기준으로 삼는데, 이번엔
   * 주소가 이미 바뀐 채 멈췄으므로 그 기준으로는 못 잡는다. 대신 "이 화면이
   * 아직 떠 있는가"를 본다. 이동이 끝나면 경매 화면이 내려가며 아래 정리에서
   * 타이머가 취소되므로, 타이머가 실행됐다는 것 자체가 이동 실패의 증거다.
   */
  const goToNextStage = useCallback(
    (target: string, mode: "push" | "replace" = "push") => {
      hasRedirected.current = true;
      if (mode === "replace") router.replace(target);
      else router.push(target);

      if (redirectRecoveryTimerRef.current) {
        clearTimeout(redirectRecoveryTimerRef.current);
      }
      // 느린 네트워크에서 정상 이동까지 전체 이동으로 바꾸지 않도록 여유를 둔다.
      redirectRecoveryTimerRef.current = setTimeout(() => {
        window.location.replace(target);
      }, 3000);
    },
    [router],
  );

  useEffect(
    () => () => {
      if (redirectRecoveryTimerRef.current) {
        clearTimeout(redirectRecoveryTimerRef.current);
        redirectRecoveryTimerRef.current = null;
      }
    },
    [],
  );
  const logEndRef = useRef<HTMLDivElement>(null);
  const [selectedCaptains, setSelectedCaptains] = useState<string[]>([]);
  const [volunteerTimer, setVolunteerTimer] = useState(0);
  const [isAborting, setIsAborting] = useState(false);
  const [isVotingItemSkip, setIsVotingItemSkip] = useState(false);
  const [isFoldConfirmOpen, setIsFoldConfirmOpen] = useState(false);
  // 모바일 탭: "auction" | "players" | "log" | "chat"
  const [mobileTab, setMobileTab] = useState<
    "auction" | "players" | "log" | "chat"
  >("auction");
  // 대기 선수 전체 보기 모달
  const [playersModalOpen, setPlayersModalOpen] = useState(false);

  const {
    auctionState,
    players,
    teams,
    bidHistory,
    isConnected,
    isLoading,
    error,
    placeBid,
    voteItemSkip,
    retryRoleSelection,
    stageError,
    captainSelectionPhase,
    volunteerAsCaptain,
    finalizeVolunteers,
    selectManualCaptains,
    sessionAbortedAt,
    sessionAbortMessage,
    clearSessionAbort,
    lastSoldEvent,
  } = useAuction(auctionId);

  // 경매 종료 뒤 역할 선택 시작 실패(소켓 점검 H1). 호스트만 다시 시작할 수 있다.
  const [isRetryingStage, setIsRetryingStage] = useState(false);
  const handleRetryStage = async () => {
    setIsRetryingStage(true);
    try {
      await retryRoleSelection();
    } finally {
      setIsRetryingStage(false);
    }
  };

  const isHost =
    user?.id === (captainSelectionPhase?.hostId ?? auctionState?.hostId);

  // VOLUNTEER 타이머 카운트다운 (클라이언트 표시용)
  useEffect(() => {
    if (!captainSelectionPhase?.timerEnd) return;
    const interval = setInterval(() => {
      const left = Math.max(
        0,
        Math.floor((captainSelectionPhase.timerEnd! - Date.now()) / 1000),
      );
      setVolunteerTimer(left);
    }, 200);
    return () => clearInterval(interval);
  }, [captainSelectionPhase?.timerEnd]);

  // 경매 완료 → 5초 카운트다운 후 역할 선택으로 이동.
  // 역할 선택이 열리지 않았다면(stageError.retryable) 이동하지 않고 여기서 호스트의 재시도를
  // 기다린다. 이동하면 역할 선택 화면에 빈 상태로 도착하고, 그쪽엔 재시도 수단이 없다.
  // 재시도가 풀리면(서버가 auction-error-cleared 를 방송) stageError 가 지워져 5초부터 다시 센다.
  //
  // 예전엔 효과에서 setCompleteCountdown(5) 로 시작하고 setState 갱신 함수 안에서 이동까지
  // 했다(react-hooks/set-state-in-effect). 지금은 "몇 번째 카운트다운인지(run)" 와 "몇 초
  // 지났는지(ticks)" 만 상태로 두고 남은 초는 계산한다. 이동은 0 이 된 뒤 별도 효과에서 한다.
  const countdownActive =
    auctionState?.status === "COMPLETED" && !stageError?.retryable;
  // 카운트다운이 (다시) 시작될 때마다 run 이 1 씩 는다 — 그리는 중에 바뀐 걸 알아채고 고친다
  const [countdownRun, setCountdownRun] = useState({ active: false, run: 0 });
  let run = countdownRun.run;
  if (countdownRun.active !== countdownActive) {
    run = countdownActive ? countdownRun.run + 1 : countdownRun.run;
    setCountdownRun({ active: countdownActive, run });
  }
  // run 이 바뀌면 지난 초는 0 으로 돌아간다
  const [countdownTicks, setCountdownTicks] = useResetOn(0, run);
  // 경매 완료 결과 화면 카운트다운 — 한 번도 시작하지 않았으면 null(결과 화면을 띄우지 않음)
  const completeCountdown: number | null =
    auctionState?.status === "COMPLETED" && run > 0
      ? Math.max(0, 5 - countdownTicks)
      : null;

  // 1초마다 센다 — 0 이 되면 멈춘다
  const countdownDone = completeCountdown === 0;
  useEffect(() => {
    if (!countdownActive || hasRedirected.current) return;
    if (countdownDone) return;
    const interval = setInterval(() => setCountdownTicks((t) => t + 1), 1000);
    return () => clearInterval(interval);
  }, [countdownActive, countdownDone, setCountdownTicks]);

  useEffect(() => {
    if (!countdownActive || completeCountdown !== 0) return;
    if (hasRedirected.current) return;
    goToNextStage(
      afterTeamsPath(
        { id: auctionId, gameTitle: game, teamMode: "AUCTION" },
        gamePrefix,
      ),
    );
  }, [
    countdownActive,
    completeCountdown,
    auctionId,
    goToNextStage,
    gamePrefix,
    game,
  ]);
  useEffect(() => {
    if (
      hasRedirected.current ||
      auctionState?.status === "COMPLETED" ||
      !auctionId
    )
      return;
    let cancelled = false;
    const checkAuctionStage = async () => {
      try {
        const currentRoom = await roomApi.getRoom(auctionId);
        if (cancelled || hasRedirected.current) return;
        if (
          currentRoom?.status === "DRAFT_COMPLETED" ||
          currentRoom?.status === "IN_PROGRESS"
        ) {
          goToNextStage(
            afterTeamsPath(
              {
                id: auctionId,
                gameTitle: currentRoom.gameTitle ?? game,
                teamMode: "AUCTION",
              },
              gamePrefix,
            ),
            "replace",
          );
        }
      } catch {}
    };
    void checkAuctionStage();
    const timer = window.setInterval(checkAuctionStage, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [auctionState?.status, auctionId, goToNextStage, gamePrefix, game]);

  useEffect(() => {
    if (!sessionAbortedAt) return;
    addToast(
      sessionAbortMessage ?? "내전이 종료되어 로비로 이동합니다.",
      "warning",
    );
    clearSessionAbort();
    const timer = setTimeout(
      () => router.push(`${gamePrefix}/tournaments/${auctionId}/lobby`),
      1500,
    );
    return () => clearTimeout(timer);
  }, [
    sessionAbortedAt,
    sessionAbortMessage,
    clearSessionAbort,
    addToast,
    router,
    auctionId,
    gamePrefix,
  ]);

  // 낙찰 토스트 표시
  useEffect(() => {
    if (!lastSoldEvent) return;
    addToast(
      `${lastSoldEvent.teamName}이(가) ${lastSoldEvent.playerName}을(를) ${lastSoldEvent.price.toLocaleString()}G에 낙찰!`,
      "success",
    );
  }, [lastSoldEvent]); // eslint-disable-line react-hooks/exhaustive-deps

  // 입찰 로그 자동 스크롤
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [bidHistory.length]);

  // ── LoL형 레이아웃: 팀 정렬 후 좌우 균등 분할 (훅 규칙: early return 이전에 선언) ──
  // 방어: teams/이름이 null·undefined여도 절대 throw하지 않게 (비정상 방 상태에서 페이지 전체 크래시 방지)
  const sortedTeamsForLayout = useMemo(
    () =>
      [...(teams ?? [])].sort((a: any, b: any) => {
        const na = String(a?.name ?? "");
        const nb = String(b?.name ?? "");
        const ma = na.match(/\d+/);
        const mb = nb.match(/\d+/);
        const oa = ma ? Number(ma[0]) : Infinity;
        const ob = mb ? Number(mb[0]) : Infinity;
        if (oa !== ob) return oa - ob;
        return na.localeCompare(nb);
      }),
    [teams],
  );

  // 내전 종료 — 머리글의 "길게 눌러 종료" 버튼이 확인 창을 대신한다
  const handleAbortConfirm = async () => {
    setIsAborting(true);
    try {
      await roomApi.abortToLobby(auctionId);
      addToast("내전을 종료하고 대기실로 복귀합니다.", "success");
      router.push(`${gamePrefix}/tournaments/${auctionId}/lobby`);
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "내전 종료에 실패했습니다.",
        "error",
      );
    } finally {
      setIsAborting(false);
    }
  };

  const handleVoteItemSkip = async () => {
    setIsVotingItemSkip(true);
    try {
      await voteItemSkip();
    } catch (err: any) {
      addToast(err.message || "입찰 포기에 실패했습니다.", "error");
    } finally {
      setIsVotingItemSkip(false);
    }
  };

  // 포기는 되돌릴 수 없으므로 실행 전에 확인을 받는다.
  // "다시 보지 않기"를 선택했으면 이후에는 바로 실행한다.
  const requestFold = () => {
    if (localStorage.getItem(FOLD_CONFIRM_SKIP_KEY) === "1") {
      void handleVoteItemSkip();
      return;
    }
    setIsFoldConfirmOpen(true);
  };
  const handleFoldConfirm = async (dontAskAgain?: boolean) => {
    if (dontAskAgain) {
      try {
        localStorage.setItem(FOLD_CONFIRM_SKIP_KEY, "1");
      } catch {
        // 저장 실패(시크릿 모드 등)해도 포기 진행에는 지장 없다
      }
    }
    setIsFoldConfirmOpen(false);
    await handleVoteItemSkip();
  };

  if (isLoading) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <div className="text-center">
          <LoadingSpinner size="lg" />
          <p className="text-text-secondary mt-4">경매 방에 연결 중...</p>
        </div>
      </div>
    );
  }

  if (error && !auctionState) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <div className="text-center">
          <p className="text-accent-danger mb-4">오류: {error}</p>
          <p className="text-text-secondary mb-6">
            경매 방에 연결할 수 없습니다
          </p>
          <div className="flex gap-3 justify-center">
            <Button variant="primary" onClick={() => window.location.reload()}>
              다시 시도
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                router.push(`${gamePrefix}/tournaments/${auctionId}/lobby`)
              }
            >
              로비로 돌아가기
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // 팀장 선정 단계
  if (captainSelectionPhase) {
    const { mode, requiredCount, volunteers, participants } =
      captainSelectionPhase;
    const isVolunteer = volunteers.includes(user?.id ?? "");
    const tooManyVolunteers = volunteers.length > requiredCount;
    const meParticipant = (participants ?? []).find(
      (p: any) => p.id === user?.id,
    );
    const volunteerParticipants = (participants ?? []).filter((p: any) =>
      volunteers.includes(p.id),
    );
    const otherWaitingParticipants = (participants ?? []).filter(
      (p: any) => p.id !== user?.id && !volunteers.includes(p.id),
    );
    const selectedCaptainParticipants = (participants ?? []).filter((p: any) =>
      selectedCaptains.includes(p.id),
    );
    const selectedCaptainSummary = selectedCaptainParticipants
      .map((p: any) => p.username)
      .join(", ");
    const volunteerConfirmSummary = volunteerParticipants
      .slice(0, requiredCount)
      .map((p: any) => p.username)
      .join(", ");
    const captainFooterSummary =
      mode === "MANUAL" || tooManyVolunteers
        ? selectedCaptainSummary
          ? `확정 대상: ${selectedCaptainSummary}`
          : `${requiredCount}명을 선택해야 확정할 수 있습니다.`
        : volunteers.length === 0
          ? "지원자 없이 MMR 상위 참가자로 자동 선정합니다."
          : volunteers.length < requiredCount
            ? `현재 지원: ${volunteerConfirmSummary} · 부족분은 MMR로 자동 선정`
            : `확정 대상: ${volunteerConfirmSummary}`;
    const progressPct = Math.min(
      100,
      (volunteers.length / requiredCount) * 100,
    );
    // 자원자 부족 시 백엔드가 MMR로 자동 채움
    const willBeFilledByMmr =
      !tooManyVolunteers && volunteers.length < requiredCount;

    return (
      <div className="flex-grow min-h-0 p-4 md:p-8">
        <div className="container mx-auto flex h-[calc(100vh-6rem)] max-w-4xl min-h-[520px] flex-col">
          {/* 헤더 */}
          <div className="mb-4 flex-shrink-0 text-center">
            <h1 className="mb-1 flex items-center justify-center gap-2 text-2xl font-bold text-text-primary">
              팀장 선정
              <TeamModeHelp mode="AUCTION" compact />
            </h1>
            {mode === "VOLUNTEER" && (
              <p className="text-text-secondary">
                필요 팀장{" "}
                <span className="font-bold text-accent-primary">
                  {requiredCount}명
                </span>
                {captainSelectionPhase.timerEnd && (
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
            {/* ─── VOLUNTEER 모드 ─── */}
            {mode === "VOLUNTEER" && (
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
                          {meParticipant.tier && (
                            <div className="text-xs text-text-tertiary">
                              {meParticipant.tier} {meParticipant.rank} · MMR{" "}
                              {meParticipant.mmr}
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
                        onClick={() => volunteerAsCaptain(auctionId)}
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
                            tooManyVolunteers &&
                            selectedCaptains.includes(p.id);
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
                                {p.tier && (
                                  <span className="text-[11px] text-text-tertiary">
                                    {p.tier} {p.rank}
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
                        자원자가 부족하면 부족한 자리는 MMR 상위 참가자로 자동
                        채워집니다.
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
                              p.tier
                                ? `${p.username} · ${p.tier} ${p.rank}`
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
            {mode === "MANUAL" && (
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
                            {p.tier && (
                              <span className="text-xs text-text-tertiary">
                                {p.tier} {p.rank} · MMR {p.mmr}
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
                                {p.tier && (
                                  <span className="text-[11px] text-text-tertiary">
                                    {p.tier} {p.rank}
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
                      finalizeVolunteers(
                        auctionId,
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
                          ? "MMR 자동 선정으로 시작"
                          : `지금 마감 (부족분 MMR 자동)`}
                  </Button>
                </div>
              )}
              {mode === "MANUAL" && (
                <div className="flex justify-center">
                  <Button
                    onClick={() =>
                      selectManualCaptains(auctionId, selectedCaptains)
                    }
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

  // 경매 완료 결과 요약 화면
  if (auctionState?.status === "COMPLETED" && completeCountdown !== null) {
    return (
      <div className="flex-grow p-4 md:p-8">
        <div className="container mx-auto max-w-3xl animate-fade-in">
          <div className="text-center mb-6">
            <h1 className="text-2xl font-bold text-text-primary mb-2">
              경매 완료!
            </h1>
            <p className="text-text-secondary">
              {stageError?.retryable
                ? `${game === "PUBG" ? "경기 화면" : "역할 선택"}이 열리지 않아 이동을 멈췄습니다.`
                : completeCountdown > 0
                  ? `${completeCountdown}초 후 ${game === "PUBG" ? "경기 화면으로" : "역할 선택으로"} 이동합니다...`
                  : "이동 중..."}
            </p>
            {stageError && (
              <div className="mt-4">
                <AuctionStageError
                  stageError={stageError}
                  isHost={isHost}
                  isRetrying={isRetryingStage}
                  onRetry={() => void handleRetryStage()}
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
            {(teams ?? [])
              .slice()
              .sort((a, b) => {
                const na = String(a?.name ?? "");
                const nb = String(b?.name ?? "");
                const oa = na.match(/\d+/)
                  ? Number(na.match(/\d+/)![0])
                  : Infinity;
                const ob = nb.match(/\d+/)
                  ? Number(nb.match(/\d+/)![0])
                  : Infinity;
                return oa - ob || na.localeCompare(nb);
              })
              .map((team) => {
                const members = (team as any).members ?? [];
                const budget =
                  (team as any).remainingGold ??
                  (team as any).remainingBudget ??
                  0;
                return (
                  <Card key={team.id} className="p-0">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                          {(team as any).color && (
                            <div
                              className="w-3 h-3 rounded-full"
                              style={{ backgroundColor: (team as any).color }}
                            />
                          )}
                          <h3 className="font-semibold text-text-primary">
                            {team.name}
                          </h3>
                        </div>
                        <div className="flex items-center gap-1 text-sm">
                          <Coins className="w-3.5 h-3.5 text-accent-gold" />
                          <span className="font-bold text-accent-gold">
                            {budget.toLocaleString()}G
                          </span>
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        {members.map((m: any) => (
                          <div
                            key={m.id}
                            className={cn(
                              "flex items-center gap-2 p-1.5 rounded text-sm",
                              m.id === team.captainId
                                ? "bg-accent-gold/10"
                                : "bg-bg-tertiary",
                            )}
                          >
                            <span className="text-[10px] text-text-tertiary w-3 flex-shrink-0">
                              {m.id === team.captainId ? "C" : "·"}
                            </span>
                            <span className="font-medium text-text-primary truncate flex-1">
                              {m.username}
                            </span>
                            <GameTierBadge
                              player={m as any}
                              tier={m.tier}
                              size="sm"
                              showIcon={false}
                            />
                          </div>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
          </div>

          <div className="text-center">
            <Button
              variant="primary"
              onClick={() => {
                // 바로 이동 — 남은 초를 0 으로(지난 초를 5 로) 맞춘다
                setCountdownTicks(5);
                goToNextStage(
                  afterTeamsPath(
                    { id: auctionId, gameTitle: game, teamMode: "AUCTION" },
                    gamePrefix,
                  ),
                );
              }}
            >
              {game === "PUBG" ? "경기 화면으로 이동" : "역할 선택으로 이동"}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!auctionState) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <div className="text-center animate-fade-in">
          <LoadingSpinner size="lg" />
          <p className="text-lg font-semibold text-text-primary mt-4">
            경매 준비 중
          </p>
          <p className="text-text-secondary mt-2">
            팀장이 확정되었습니다. 잠시 후 경매가 시작됩니다...
          </p>
          {!isConnected && (
            <div className="mt-6">
              <p className="text-accent-warning text-sm mb-3">
                연결이 끊어졌습니다
              </p>
              <Button
                variant="primary"
                size="sm"
                onClick={() => window.location.reload()}
              >
                다시 연결
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // 현재 유저가 캡틴인지 (모바일 하단 입찰 패널 표시 여부 판단)
  const myTeam = teams.find((t) => t.captainId === user?.id);
  const isCaptainTurn =
    Boolean(myTeam) && auctionState.status === "IN_PROGRESS";
  // currentHighestBidder는 teamId 또는 userId일 수 있음 — 둘 다 체크
  const isAlreadyHighest =
    !!auctionState.currentHighestBidder &&
    (auctionState.currentHighestBidder === user?.id ||
      auctionState.currentHighestBidder === myTeam?.id);

  return (
    <div className="flex h-full flex-col overflow-hidden p-4">
      <ConfirmModal
        isOpen={isFoldConfirmOpen}
        onClose={() => setIsFoldConfirmOpen(false)}
        onConfirm={handleFoldConfirm}
        title="입찰 포기"
        message={`${auctionState.currentPlayer?.username ?? "현재 매물"} 입찰을 포기하시겠습니까? 이번 매물에는 다시 입찰할 수 없습니다.`}
        confirmText="포기"
        cancelText="취소"
        variant="warning"
        isLoading={isVotingItemSkip}
        dontAskAgainLabel="다시 보지 않기"
      />

      <div className="mx-auto flex w-full max-w-[1720px] flex-1 flex-col min-h-0">
        {/* 헤더 */}
        <div className="mb-3 flex h-12 shrink-0 items-center justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-text-primary">
              경매 진행 중
              <TeamModeHelp mode="AUCTION" compact />
              <span className="text-sm font-normal text-text-secondary ml-2">
                ({players.length}명 남음)
              </span>
            </h1>
          </div>
          <div className="flex items-center gap-2">
            {error && auctionState && (
              <span className="hidden sm:inline text-xs text-accent-danger animate-fade-in">
                {error}
              </span>
            )}
            <Badge
              variant={isConnected ? "success" : "danger"}
              className="hidden sm:inline-flex"
              title={
                isConnected
                  ? "서버와 실시간 연결됨"
                  : "연결이 끊겼습니다 — 입찰이 반영되지 않을 수 있습니다"
              }
            >
              {isConnected ? "● 연결됨" : "● 연결 끊김"}
            </Badge>
            {/* 매물 스킵 투표는 입찰 패널 안에 있다 (데스크톱: AuctionBoard, 모바일: 하단 패널) */}
            <HoldToEndButton
              size="sm"
              isBusy={isAborting}
              onConfirm={handleAbortConfirm}
              shortLabel="종료"
              title="1초 동안 누르고 있으면 경매를 종료하고 대기실로 돌아갑니다 (진행 중인 입찰이 모두 취소됨, 방장만 가능)"
            />
          </div>
        </div>

        {/* 단계 오류 — 경매 완료 뒤 역할 선택이 안 열렸을 때 호스트가 직접 다시 시작한다 */}
        {stageError && (
          <div className="mb-3">
            <AuctionStageError
              stageError={stageError}
              isHost={isHost}
              isRetrying={isRetryingStage}
              onRetry={() => void handleRetryStage()}
            />
          </div>
        )}

        {/* 모바일 입찰 에러 */}
        {error && auctionState && (
          <div className="sm:hidden mb-3 p-2.5 bg-accent-danger/10 border border-accent-danger/30 rounded-lg text-sm text-accent-danger text-center animate-fade-in">
            {error}
          </div>
        )}

        {/* ── 모바일 탭 네비게이션 (lg 미만) ── */}
        <div className="lg:hidden flex shrink-0 rounded-lg bg-bg-secondary p-1 mb-3 gap-1">
          {[
            { key: "auction" as const, label: "경매", icon: Gavel },
            { key: "players" as const, label: "대기", icon: Users },
            { key: "log" as const, label: "로그", icon: ScrollText },
            { key: "chat" as const, label: "채팅", icon: MessageSquare },
          ].map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              onClick={() => setMobileTab(key)}
              className={cn(
                "flex-1 flex items-center justify-center gap-1.5 px-2 py-2 rounded-md text-xs font-medium transition-colors",
                mobileTab === key
                  ? "bg-bg-primary text-accent-primary shadow-sm"
                  : "text-text-tertiary hover:text-text-secondary",
              )}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        {/* ── 데스크톱: 팀 요약 | 경매 | 남은 매물 ── */}
        <AuctionDesktopLayout
          teams={
            <TeamSummaryPanel
              teams={sortedTeamsForLayout}
              currentUserId={user?.id}
              auctionState={auctionState}
              teamSize={GAMES[game].teamSize}
            />
          }
          chat={
            <GameChatPanel
              roomId={auctionId}
              variant="inline"
              className="h-full min-h-0"
            />
          }
          players={
            <RemainingPlayersPanel
              players={players}
              currentPlayerId={auctionState.currentPlayer?.id}
              onExpandPlayers={() => setPlayersModalOpen(true)}
            />
          }
          board={
            <AuctionBoard
              auctionState={auctionState}
              teams={teams}
              players={players}
              currentUserId={user?.id}
              onPlaceBid={placeBid}
              disabled={!isConnected}
              bidHistory={bidHistory}
              hideTeams
              className="flex-1"
              onVoteItemSkip={requestFold}
              isVotingItemSkip={isVotingItemSkip}
              teamSize={GAMES[game].teamSize}
            />
          }
        />

        {/* ── 모바일: 탭 컨텐츠 (lg 미만) ── */}
        <div className="flex-1 min-h-0 overflow-auto lg:hidden">
          {mobileTab === "auction" && (
            <AuctionBoard
              auctionState={auctionState}
              teams={teams}
              players={players}
              currentUserId={user?.id}
              onPlaceBid={placeBid}
              disabled={!isConnected}
              bidHistory={bidHistory}
              hideBidPanel
              teamSize={GAMES[game].teamSize}
            />
          )}
          {mobileTab === "players" && (
            <Card className="p-0">
              <CardContent className="p-3">
                <PlayersList
                  players={players}
                  currentPlayerId={auctionState.currentPlayer?.id}
                />
              </CardContent>
            </Card>
          )}
          {mobileTab === "log" && (
            <Card className="p-0">
              <CardContent className="p-3 h-[60vh]">
                <BidLog bidHistory={bidHistory} logEndRef={logEndRef} />
              </CardContent>
            </Card>
          )}
          {mobileTab === "chat" && (
            <GameChatPanel
              roomId={auctionId}
              variant="inline"
              className="h-[60vh]"
            />
          )}
        </div>
      </div>

      {/* ── 모바일 하단 고정 입찰 패널 (lg 미만, 캡틴 차례일 때만) ── */}
      {isCaptainTurn && auctionState.currentPlayer && (
        <MobileBidPanel
          auctionState={auctionState}
          myTeam={myTeam!}
          isAlreadyHighest={isAlreadyHighest}
          isConnected={isConnected}
          onPlaceBid={placeBid}
          onFocusAuction={() => setMobileTab("auction")}
          onVoteItemSkip={requestFold}
          isVotingItemSkip={isVotingItemSkip}
        />
      )}

      {/* 모바일에서 하단 입찰 패널이 있을 때 여백 확보 */}
      {isCaptainTurn && auctionState.currentPlayer && (
        <div className="lg:hidden h-48" />
      )}

      {/* 대기 선수 전체 보기 모달 */}
      <Modal
        isOpen={playersModalOpen}
        onClose={() => setPlayersModalOpen(false)}
        title={`대기 선수 (${players.length}명)`}
        size="lg"
      >
        <div className="h-[60vh]">
          <PlayersList
            players={players}
            currentPlayerId={auctionState.currentPlayer?.id}
          />
        </div>
      </Modal>
    </div>
  );
}

/** 모바일 하단 고정 입찰 패널 — lg 미만에서만 표시 */
function MobileBidPanel({
  auctionState,
  myTeam,
  isAlreadyHighest,
  isConnected,
  onPlaceBid,
  onFocusAuction,
  onVoteItemSkip,
  isVotingItemSkip = false,
}: {
  auctionState: any;
  myTeam: any;
  isAlreadyHighest: boolean;
  isConnected: boolean;
  onPlaceBid: (amount: number) => void | Promise<void>;
  onFocusAuction?: () => void;
  onVoteItemSkip?: () => void | Promise<void>;
  isVotingItemSkip?: boolean;
}) {
  const game = useCurrentGame();
  const [isBidding, setIsBidding] = useState(false);
  // 남은 초 — 그릴 때 계산(예전엔 효과에서 setTimeLeft, react-hooks/set-state-in-effect)
  const timeLeft = useSecondsLeft(auctionState.timerEnd);

  const bidIncrement = auctionState.bidIncrement ?? 50;
  const bidSteps = [bidIncrement, bidIncrement * 2, bidIncrement * 5];
  const memberCount = myTeam.members?.length ?? 0;
  // 팀 정원은 게임마다 다르다(롤 5인 · 배그 4인 스쿼드).
  // 5로 박아 두면 배그 팀이 있지도 않은 다섯 번째 자리 몫까지 예산을 남긴다.
  const slotsNeeded = Math.max(0, GAMES[game].teamSize - memberCount);
  const reserveAmount = Math.max(0, (slotsNeeded - 1) * bidIncrement);
  const budget = myTeam.remainingGold ?? myTeam.remainingBudget ?? 0;
  const availableBudget = Math.max(0, budget - reserveAmount);
  // 쌓은 추가 입찰액 — 매물이 바뀌면 0, 예산을 넘으면 잘라 보인다(효과 없이)
  const [accBid, setAccBid] = useBidAccumulator(
    auctionState.currentPlayer?.id,
    Math.max(0, availableBudget - auctionState.currentHighestBid),
  );
  const totalBid = auctionState.currentHighestBid + accBid;
  const canBid = accBid > 0 && totalBid <= availableBudget && !isBidding;
  const currentPlayer = auctionState.currentPlayer;
  // 입찰 포기(fold) 상태 — 포기하면 이번 매물엔 입찰 불가, 다음 매물에서 초기화
  const foldCount = auctionState.skipTeamIds?.length ?? 0;
  const foldRequired = auctionState.skipVotesRequired || 0;
  const hasFolded =
    !!myTeam?.id && (auctionState.skipTeamIds ?? []).includes(myTeam.id);

  const addToBid = (inc: number) => {
    setAccBid((prev) => {
      const next = prev + inc;
      return auctionState.currentHighestBid + next <= availableBudget
        ? next
        : prev;
    });
  };

  const handleBid = async () => {
    if (!canBid || isBidding) return;
    setIsBidding(true);
    try {
      await onPlaceBid(totalBid);
    } finally {
      setAccBid(0);
      setIsBidding(false);
    }
  };

  if (!currentPlayer) return null;

  return (
    <div className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-bg-primary/95 backdrop-blur-sm border-t border-bg-tertiary px-4 py-3 safe-area-pb">
      {/* 1줄: 현재 매물 + 타이머 */}
      <div className="mb-2 flex items-center gap-2 rounded-lg border border-bg-tertiary bg-bg-secondary px-2.5 py-2">
        <Avatar
          src={currentPlayer.avatar}
          alt={currentPlayer.username}
          fallback={currentPlayer.username?.[0] ?? "?"}
          size="sm"
          className="shrink-0 ring-1 ring-accent-primary/40"
        />
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold text-accent-primary">
            현재 매물 · 팀장 동시 입찰
          </p>
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-bold text-text-primary">
              <UserName userId={currentPlayer.id}>
                {currentPlayer.username}
              </UserName>
            </span>
            {currentPlayer.tier && (
              <span className="shrink-0 text-[10px] font-semibold text-text-tertiary">
                {currentPlayer.tier}
              </span>
            )}
          </div>
          <p className="truncate text-[11px] text-text-secondary">
            최고가 {auctionState.currentHighestBid.toLocaleString()}G
            {auctionState.currentHighestBidderName
              ? ` · 선두 ${auctionState.currentHighestBidderName}`
              : ""}
          </p>
        </div>
        {onVoteItemSkip && (
          <button
            type="button"
            onClick={() => void onVoteItemSkip()}
            disabled={
              !isConnected || hasFolded || isVotingItemSkip || isAlreadyHighest
            }
            title={
              isAlreadyHighest
                ? "현재 최고 입찰자는 포기할 수 없습니다"
                : "포기하면 이 매물에 입찰할 수 없습니다. 입찰자만 남으면 즉시 낙찰, 전원 포기 시 유찰됩니다."
            }
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold",
              hasFolded
                ? "border-bg-elevated text-text-tertiary"
                : "border-bg-tertiary text-text-secondary",
            )}
          >
            <SkipForward className="h-3 w-3" />
            {hasFolded ? "포기함" : "포기"} {foldCount}/{foldRequired}
          </button>
        )}
        {onFocusAuction && (
          <button
            type="button"
            onClick={onFocusAuction}
            className="shrink-0 rounded-md border border-bg-tertiary px-2 py-1 text-[11px] font-semibold text-text-secondary"
          >
            경매 보기
          </button>
        )}
        <div
          className={cn(
            "min-w-10 shrink-0 text-right text-lg font-bold tabular-nums",
            timeLeft <= 5 ? "text-accent-danger" : "text-text-primary",
          )}
        >
          {timeLeft}s
        </div>
      </div>

      {/* 2줄: 예산 + 입찰가 디스플레이 */}
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-text-tertiary">
          예산{" "}
          <span className="text-accent-gold font-bold">
            {availableBudget.toLocaleString()}G
          </span>
        </span>
        <div className="flex items-center gap-1">
          <Coins className="w-4 h-4 text-accent-gold" />
          <span
            className={cn(
              "text-xl font-bold",
              accBid > 0 ? "text-accent-gold" : "text-text-tertiary",
            )}
          >
            {totalBid.toLocaleString()}G
          </span>
        </div>
      </div>

      {isAlreadyHighest ? (
        <div className="py-2 rounded-lg bg-accent-primary/10 border border-accent-primary/30 text-sm text-accent-primary text-center font-medium">
          현재 최고 입찰자입니다
        </div>
      ) : hasFolded ? (
        <div className="py-2 rounded-lg bg-bg-tertiary border border-bg-elevated text-sm text-text-secondary text-center font-medium">
          이번 매물 입찰을 포기했습니다 — 다음 매물부터 다시 참여합니다
        </div>
      ) : (
        <>
          {/* 3줄: 증액 버튼 + 초기화 + 입찰 */}
          <div className="flex items-center gap-2">
            {bidSteps.map((inc) => (
              <Button
                key={inc}
                variant="secondary"
                size="sm"
                onClick={() => addToBid(inc)}
                disabled={
                  !isConnected ||
                  isBidding ||
                  auctionState.currentHighestBid + accBid + inc >
                    availableBudget
                }
                className="flex-1 text-xs px-1"
              >
                +{inc}G
              </Button>
            ))}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setAccBid(0)}
              disabled={accBid === 0}
              className="px-2 text-xs"
            >
              초기화
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleBid}
              disabled={!isConnected || !canBid}
              isLoading={isBidding}
              className="flex-[2] text-xs"
            >
              {isBidding
                ? "입찰 중..."
                : canBid
                  ? `${totalBid.toLocaleString()}G`
                  : "금액 추가"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
