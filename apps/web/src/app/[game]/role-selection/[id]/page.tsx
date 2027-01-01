"use client";

import { useParams, useRouter } from "next/navigation";
import { useCurrentGame, useGamePrefix } from "@/hooks/useCurrentGame";
import { GAMES, afterTeamsPath } from "@nexus/types";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  useRoleSelectionStore,
  EXTENSION_SECONDS,
  MAX_EXTENSIONS_PER_USER,
} from "@/stores/role-selection-store";
import { useAuthStore } from "@/stores/auth-store";
import { roomApi } from "@/lib/api-client";
import { GameChatPanel } from "@/components/domain/GameChatPanel";
import { PlayerHoverCard } from "@/components/domain/PlayerHoverCard";
import { PlayerProfileModal } from "@/components/domain/PlayerProfileModal";
import { PositionIcon } from "@/app/[game]/tournaments/[id]/lobby/_components/icons";
import { TierBadge } from "@/components/domain/TierBadge";
import { getRoleTier } from "@/lib/role-tier";
import {
  LoadingSpinner,
  Badge,
  Avatar,
  Button,
  HoldToEndButton,
} from "@/components/ui";
import { useToast } from "@/components/ui/Toast";
import { Clock, Check, CheckCircle2, TimerReset } from "lucide-react";
import { cn } from "@/lib/utils";
import { RoleSelectionHelp } from "@/components/rooms/TeamModeHelp";

const ROLES = ["TOP", "JUNGLE", "MID", "ADC", "SUPPORT"] as const;
type Role = (typeof ROLES)[number];

const ROLE_META: Record<Role, { label: string; icon: string; color: string }> =
  {
    TOP: { label: "탑", icon: "⚔️", color: "text-red-400" },
    JUNGLE: { label: "정글", icon: "🌲", color: "text-green-400" },
    MID: { label: "미드", icon: "⭐", color: "text-yellow-400" },
    ADC: { label: "원딜", icon: "🏹", color: "text-blue-400" },
    SUPPORT: { label: "서포터", icon: "🛡️", color: "text-pink-400" },
  };

export default function RoleSelectionPage() {
  const params = useParams();
  const router = useRouter();
  const gamePrefix = useGamePrefix();
  const game = useCurrentGame();
  const roomId = params.id as string;

  /**
   * 역할 선택이 없는 게임(배그)은 이 화면에 올 일이 없다.
   *
   * 편성 경로는 이미 건너뛰지만 주소를 직접 치거나 옛 링크를 누르면 여기로
   * 온다. 그때 라인 5개짜리 화면이 열리고, 서버는 "역할 선택 단계가
   * 없습니다"만 돌려줘 아무것도 못 하는 상태로 남는다.
   */
  useEffect(() => {
    if (GAMES[game].hasPositions) return;
    router.replace(
      afterTeamsPath(
        { id: roomId, gameTitle: game, teamMode: "MANUAL_TEAM" },
        gamePrefix,
      ),
    );
  }, [game, roomId, gamePrefix, router]);
  const { addToast } = useToast();
  const { user } = useAuthStore();
  const hasRedirected = useRef(false);
  const redirectRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const [isAborting, setIsAborting] = useState(false);
  const [isMarkingReady, setIsMarkingReady] = useState(false);
  const [hoveredMember, setHoveredMember] = useState<{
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
    hoverTimerRef.current = setTimeout(() => setHoveredMember(null), 80);
  }, []);

  const handleMemberHover = useCallback(
    (userId: string, el: HTMLElement) => {
      cancelHoverClose();
      const rect = el.getBoundingClientRect();
      hoverTimerRef.current = setTimeout(
        () => setHoveredMember({ userId, rect }),
        300,
      );
    },
    [cancelHoverClose],
  );

  const {
    room,
    timeRemaining,
    isConnected,
    isLoading,
    isCompleted,
    navigationTarget,
    error,
    connect,
    disconnect,
    selectRole,
    cancelRole,
    extendTimer,
    markCaptainReady,
    remainingExtensions,
    readyCaptainIds,
    readyCaptainsRequired,
    sessionAbortedAt,
    sessionAbortMessage,
    clearSessionAbort,
  } = useRoleSelectionStore();

  // connect/disconnect는 zustand 스토어 함수로 참조가 안정적이므로 dependency에서 제외
  useEffect(() => {
    if (roomId) connect(roomId);
    return () => disconnect();
  }, [roomId]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 역할 선택 완료는 소켓 이벤트 한 번에만 의존하면 안 된다.
   *
   * 브라우저가 백그라운드에 있거나 라우터 전환이 다른 렌더와 겹치면 서버에서
   * 대진표를 정상 생성했는데도 역할 선택 화면에 남을 수 있다. 우선 App Router로
   * 부드럽게 이동하고, 실제 URL이 바뀌지 않으면 전체 문서 이동으로 복구한다.
   */
  const redirectToNextStage = useCallback(
    (target: string) => {
      if (hasRedirected.current) return;
      // 지금 이 화면으로의 "이동"은 이동이 아니다. 여기서 표시를 켜면 이후 상태
      // 확인이 대진표를 찾아도 전부 무시돼 화면에 갇힌다(서버가 역할 선택
      // 경로를 목표로 보냈던 2026-09 버그). 표시를 켜지 않고 넘겨서, 상태 확인
      // 루프가 대진표로 데려가게 둔다.
      if (target === window.location.pathname) return;
      hasRedirected.current = true;
      addToast("역할 선택 완료! 대진표로 이동합니다.", "success");
      router.replace(target);

      if (redirectRecoveryTimerRef.current) {
        clearTimeout(redirectRecoveryTimerRef.current);
      }
      // 주소 비교로는 부족하다 — 주소만 바뀌고 화면은 남는 경우가 있다
      // (2026-09-30 경매 화면에서 실측). 이동이 끝나면 이 화면이 내려가며
      // 아래 정리에서 타이머가 취소되므로, 타이머가 돌았다면 이동 실패다.
      redirectRecoveryTimerRef.current = setTimeout(() => {
        window.location.replace(target);
      }, 3000);
    },
    [addToast, router],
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

  useEffect(() => {
    if (isCompleted) {
      redirectToNextStage(
        navigationTarget ?? `${gamePrefix}/tournaments/${roomId}/bracket`,
      );
    }
  }, [isCompleted, navigationTarget, roomId, gamePrefix, redirectToNextStage]);

  useEffect(() => {
    if (!roomId) return;
    let cancelled = false;
    const checkRoomStage = async () => {
      try {
        const currentRoom = await roomApi.getRoom(roomId);
        if (cancelled || hasRedirected.current) return;
        if (currentRoom?.status === "IN_PROGRESS") {
          redirectToNextStage(
            gamePrefix + "/tournaments/" + roomId + "/bracket",
          );
        }
      } catch {}
    };
    void checkRoomStage();
    const timer = window.setInterval(checkRoomStage, 2000);

    // 백그라운드 탭에서는 interval이 수십 초 이상 지연될 수 있다. 사용자가
    // 돌아오는 순간 서버 상태를 다시 읽어 이미 생성된 대진표로 즉시 복구한다.
    const checkOnReturn = () => {
      if (document.visibilityState === "visible") void checkRoomStage();
    };
    window.addEventListener("focus", checkOnReturn);
    window.addEventListener("pageshow", checkOnReturn);
    document.addEventListener("visibilitychange", checkOnReturn);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", checkOnReturn);
      window.removeEventListener("pageshow", checkOnReturn);
      document.removeEventListener("visibilitychange", checkOnReturn);
    };
  }, [roomId, gamePrefix, redirectToNextStage]);

  useEffect(() => {
    if (!sessionAbortedAt) return;
    addToast(
      sessionAbortMessage ?? "게임이 종료되어 로비로 이동합니다.",
      "warning",
    );
    clearSessionAbort();
    // 사용자가 toast 메시지를 읽을 수 있도록 약간의 딜레이 후 이동
    const timer = setTimeout(
      () => router.push(`${gamePrefix}/tournaments/${roomId}/lobby`),
      1500,
    );
    return () => clearTimeout(timer);
  }, [
    sessionAbortedAt,
    sessionAbortMessage,
    clearSessionAbort,
    addToast,
    router,
    roomId,
    gamePrefix,
  ]);

  // 내전 종료 — 머리글의 "길게 눌러 종료" 버튼이 확인 창을 대신한다
  const handleAbortConfirm = async () => {
    setIsAborting(true);
    try {
      await roomApi.abortToLobby(roomId);
      addToast("게임을 종료하고 대기실로 복귀합니다.", "success");
      router.push(`${gamePrefix}/tournaments/${roomId}/lobby`);
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "게임 종료에 실패했습니다.",
        "error",
      );
    } finally {
      setIsAborting(false);
    }
  };

  const handleSelectRole = async (role: Role) => {
    try {
      await selectRole(roomId, role);
    } catch (err: any) {
      addToast(err.message || "역할 선택에 실패했습니다.", "error");
    }
  };

  const handleCancelRole = async () => {
    try {
      await cancelRole(roomId);
    } catch (err: any) {
      addToast(err.message || "역할 취소에 실패했습니다.", "error");
    }
  };

  const handleExtendTimer = async () => {
    try {
      await extendTimer(roomId);
      addToast(`시간이 ${EXTENSION_SECONDS}초 연장됐습니다.`, "success");
    } catch (err: any) {
      addToast(err.message || "시간 연장에 실패했습니다.", "error");
    }
  };

  const handleMarkCaptainReady = async () => {
    setIsMarkingReady(true);
    try {
      await markCaptainReady(roomId);
    } catch (err: any) {
      addToast(err.message || "팀 역할 확정에 실패했습니다.", "error");
    } finally {
      setIsMarkingReady(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <div className="text-center">
          <LoadingSpinner size="lg" />
          <p className="text-text-secondary mt-4">역할 선택 방에 연결 중...</p>
        </div>
      </div>
    );
  }

  if (error && !room) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <div className="text-center">
          <p className="text-accent-danger mb-4">{error}</p>
        </div>
      </div>
    );
  }

  if (!room) {
    return (
      <div className="flex-grow flex items-center justify-center">
        <p className="text-text-secondary">역할 선택 대기 중...</p>
      </div>
    );
  }

  const timerColor =
    timeRemaining <= 10
      ? "text-accent-danger"
      : timeRemaining <= 20
        ? "text-accent-warning"
        : "text-accent-primary";
  const myTeam = room.teams.find((team) =>
    team.members.some((member) => member.userId === user?.id),
  );
  const myMember = myTeam?.members.find((member) => member.userId === user?.id);
  const isMyTeamCaptain = !!user?.id && myTeam?.captainId === user.id;
  const hasMarkedReady = !!user?.id && readyCaptainIds.includes(user.id);
  const allCaptainsReady =
    readyCaptainsRequired > 0 &&
    readyCaptainIds.length === readyCaptainsRequired;
  const selectedRole = myMember?.assignedRole as Role | null;
  const myTeamTakenRoles =
    myTeam?.members
      .filter((member) => member.assignedRole)
      .map((member) => member.assignedRole as Role) ?? [];
  const myTeamOpenRoles = ROLES.filter(
    (role) => !myTeamTakenRoles.includes(role),
  );

  return (
    // AppShell이 이 라우트를 대시보드로 보고 overflow-hidden으로 가두므로
    // 페이지가 자체 스크롤을 가져야 한다. flex-grow만 두면 팀이 많을 때
    // (20명 4팀 이상) 아래 카드가 뷰포트 밖으로 잘린다. 대진표와 같은 방식.
    <div className="h-full overflow-y-auto p-4 md:p-6">
      <div className="container mx-auto max-w-5xl">
        {/* Header */}
        <div className="flex flex-col gap-4 mb-5 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-text-primary md:text-3xl">
              역할 선택
              <RoleSelectionHelp />
            </h1>
            <p className="text-text-secondary text-sm mt-1">
              원하는 포지션을 선택하세요. 시간 종료 시 선호 포지션으로 자동
              배정됩니다.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:justify-end">
            <HoldToEndButton
              size="sm"
              isBusy={isAborting}
              onConfirm={handleAbortConfirm}
            />
            <Badge variant={isConnected ? "success" : "danger"}>
              {isConnected ? "● 연결됨" : "● 연결 끊김"}
            </Badge>
            <Badge variant={allCaptainsReady ? "success" : "primary"}>
              팀 역할 확정 {readyCaptainIds.length}/{readyCaptainsRequired}
            </Badge>
            {isMyTeamCaptain && (
              <Button
                variant={hasMarkedReady ? "secondary" : "outline"}
                size="sm"
                isLoading={isMarkingReady}
                disabled={!isConnected || hasMarkedReady || isMarkingReady}
                onClick={handleMarkCaptainReady}
                title="모든 팀이 역할을 확정하면 아직 안 고른 역할을 자동 배정하고 대진표로 넘어갑니다."
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>{hasMarkedReady ? "확정됨" : "팀 역할 확정"}</span>
              </Button>
            )}
            <button
              onClick={handleExtendTimer}
              disabled={remainingExtensions <= 0 || !isConnected}
              title={`연장은 인당 ${MAX_EXTENSIONS_PER_USER}회까지 가능합니다.`}
              className={cn(
                "flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border transition-colors",
                remainingExtensions <= 0
                  ? "bg-bg-tertiary text-text-muted border-bg-tertiary cursor-not-allowed opacity-50"
                  : "bg-accent-primary/10 text-accent-primary border-accent-primary/30 hover:bg-accent-primary/20",
              )}
            >
              <TimerReset className="h-4 w-4" />
              {remainingExtensions <= 0
                ? "연장 모두 사용"
                : `+${EXTENSION_SECONDS}초`}
              {/* 잔여 횟수는 남아있을 때만 노출해 버튼이 불필요하게 길어지지 않게 한다 */}
              {remainingExtensions > 0 && (
                <span className="text-[11px] font-semibold opacity-70">
                  {remainingExtensions}/{MAX_EXTENSIONS_PER_USER}
                </span>
              )}
            </button>
            <div className="flex items-center gap-2 bg-bg-secondary border border-bg-tertiary rounded-lg px-4 py-2">
              <Clock className={cn("h-5 w-5", timerColor)} />
              <span
                className={cn(
                  "text-xl md:text-2xl font-bold tabular-nums",
                  timerColor,
                )}
              >
                {Math.floor(timeRemaining / 60)}:
                {String(timeRemaining % 60).padStart(2, "0")}
              </span>
            </div>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-accent-danger/10 border border-accent-danger/30 rounded-lg text-sm text-accent-danger">
            {error}
          </div>
        )}

        {myTeam && (
          <section className="mb-4 rounded-xl border border-accent-primary/30 bg-accent-primary/5 px-4 py-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wide text-accent-primary">
                  내 선택
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="text-base font-bold text-text-primary">
                    {selectedRole
                      ? `${ROLE_META[selectedRole]?.label} 선택됨`
                      : "아직 선택하지 않았습니다"}
                  </span>
                  {selectedRole && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-accent-success/10 px-2 py-1 text-xs font-bold text-accent-success">
                      <PositionIcon position={selectedRole} />
                      완료
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-text-secondary">
                  {selectedRole
                    ? "바꾸려면 내 카드에서 다른 포지션을 선택하세요."
                    : "아래 내 카드에서 원하는 포지션을 선택하세요."}
                </p>
              </div>
              <div className="sm:text-right">
                <p className="text-xs font-medium text-text-tertiary">
                  {myTeam.name} 남은 포지션
                </p>
                <div className="mt-1 flex flex-wrap gap-1.5 sm:justify-end">
                  {myTeamOpenRoles.length > 0 ? (
                    myTeamOpenRoles.map((role) => (
                      <span
                        key={role}
                        className="inline-flex items-center gap-1 rounded-md border border-bg-tertiary bg-bg-secondary px-2 py-1 text-xs font-semibold text-text-secondary"
                      >
                        <PositionIcon position={role} />
                        {ROLE_META[role]?.label}
                      </span>
                    ))
                  ) : (
                    <span className="rounded-md bg-accent-success/10 px-2 py-1 text-xs font-semibold text-accent-success">
                      전원 선택 완료
                    </span>
                  )}
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Teams */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {room.teams.map((team) => {
            const isMyTeam = team.members.some((m) => m.userId === user?.id);
            const takenRoles = team.members
              .filter((m) => m.assignedRole)
              .map((m) => m.assignedRole as Role);

            const myMember = team.members.find((m) => m.userId === user?.id);
            const myRole = myMember?.assignedRole as Role | null;

            return (
              <div
                key={team.id}
                className={cn(
                  "bg-bg-secondary border rounded-xl overflow-hidden",
                  isMyTeam ? "border-accent-primary/40" : "border-bg-tertiary",
                )}
              >
                {/* Team Header */}
                <div
                  className={cn(
                    "px-5 py-3 flex items-center justify-between",
                    isMyTeam ? "bg-accent-primary/5" : "bg-bg-tertiary/20",
                  )}
                >
                  <div className="flex items-center gap-2">
                    {team.color && (
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: team.color }}
                      />
                    )}
                    <h2 className="font-bold text-text-primary">{team.name}</h2>
                    {isMyTeam && (
                      <Badge variant="primary" size="sm">
                        내 팀
                      </Badge>
                    )}
                  </div>
                  <span className="text-xs text-text-tertiary">
                    {takenRoles.length}/{team.members.length} 선택 완료
                  </span>
                </div>

                {/* Members + Role Selection */}
                <div className="p-3 space-y-2.5">
                  {team.members.map((member) => {
                    const memberRole = member.assignedRole as Role | null;
                    const isMe = member.userId === user?.id;
                    const riotAccount = member.user.riotAccounts?.[0];
                    const selectedRoleTier = getRoleTier(
                      riotAccount,
                      memberRole,
                    );
                    const displayTier =
                      selectedRoleTier?.tier || riotAccount?.tier;
                    const displayRank =
                      selectedRoleTier?.rank || riotAccount?.rank;

                    return (
                      <div key={member.id} className="space-y-2">
                        <div
                          className={cn(
                            "flex items-center gap-3 px-3 py-2.5 rounded-lg border cursor-default",
                            isMe && !memberRole
                              ? "bg-accent-warning/10 border-accent-warning/35"
                              : isMe
                                ? "bg-accent-primary/5 border-accent-primary/20"
                                : "bg-bg-tertiary/60 border-transparent",
                          )}
                          onMouseEnter={(e) =>
                            handleMemberHover(member.userId, e.currentTarget)
                          }
                          onMouseLeave={scheduleHoverClose}
                        >
                          <Avatar
                            src={member.user.avatar}
                            alt={member.user.username}
                            fallback={member.user.username[0]}
                            size="sm"
                          />
                          <div className="flex-1 min-w-0">
                            <p
                              className={cn(
                                "text-sm font-medium truncate",
                                isMe
                                  ? "text-accent-primary"
                                  : "text-text-primary",
                              )}
                            >
                              {member.user.username}
                              {isMe && (
                                <span className="text-xs ml-1">(나)</span>
                              )}
                            </p>
                          </div>
                          {displayTier && displayTier !== "UNRANKED" && (
                            <span
                              title={
                                selectedRoleTier
                                  ? `${ROLE_META[memberRole!]?.label} 티어`
                                  : "솔로랭크 티어"
                              }
                            >
                              <TierBadge
                                tier={displayTier}
                                rank={displayRank || undefined}
                                size="sm"
                                showIcon={false}
                              />
                            </span>
                          )}
                          {memberRole ? (
                            <div className="flex items-center gap-1.5 px-2.5 py-1 bg-accent-success/10 rounded-md">
                              <PositionIcon position={memberRole} />
                              <span className="text-xs font-bold text-accent-success">
                                {ROLE_META[memberRole]?.label}
                              </span>
                              <Check className="h-3.5 w-3.5 text-accent-success" />
                            </div>
                          ) : (
                            <span className="text-xs text-text-tertiary px-2 py-1 bg-bg-secondary rounded-md">
                              미선택
                            </span>
                          )}
                        </div>

                        {/* Role buttons - 내 팀원이면 역할 변경 가능 (자동 배정 후에도) */}
                        {isMe && (
                          <div className="grid grid-cols-5 gap-1.5">
                            {ROLES.map((role) => {
                              const takenByOther = team.members.some(
                                (m) =>
                                  m.assignedRole === role &&
                                  m.userId !== user?.id,
                              );
                              const isMyCurrentRole = myRole === role;
                              const meta = ROLE_META[role];
                              return (
                                <button
                                  key={role}
                                  onClick={() => {
                                    if (isMyCurrentRole) {
                                      handleCancelRole();
                                    } else if (!takenByOther) {
                                      handleSelectRole(role);
                                    }
                                  }}
                                  disabled={
                                    (takenByOther && !isMyCurrentRole) ||
                                    !isConnected
                                  }
                                  title={
                                    isMyCurrentRole
                                      ? "클릭해서 취소"
                                      : undefined
                                  }
                                  className={cn(
                                    "flex flex-col items-center gap-0.5 py-2 rounded-lg border text-xs font-medium transition-colors",
                                    isMyCurrentRole
                                      ? "bg-accent-primary/10 text-accent-primary border-accent-primary/40"
                                      : takenByOther
                                        ? "bg-bg-tertiary/40 text-text-muted border-transparent cursor-not-allowed opacity-40"
                                        : "bg-bg-tertiary/60 border-transparent hover:bg-bg-elevated cursor-pointer text-text-primary",
                                  )}
                                >
                                  <PositionIcon
                                    position={role}
                                    className="!w-5 !h-5"
                                  />
                                  <span>{meta.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Bottom info */}
        <div className="mt-5 rounded-lg border border-bg-tertiary bg-bg-secondary/50 px-4 py-3 text-center">
          <p className="text-text-tertiary text-sm">
            직접 선택하지 않으면 선호 포지션(주/부) 기준으로 자동 배정됩니다.
          </p>
        </div>
      </div>

      {/* 채팅 패널 (플로팅) */}
      <GameChatPanel roomId={roomId} />
      {hoveredMember && (
        <PlayerHoverCard
          userId={hoveredMember.userId}
          anchorRect={hoveredMember.rect}
          onOpenProfile={(uid) => {
            setProfileUserId(uid);
            setHoveredMember(null);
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
