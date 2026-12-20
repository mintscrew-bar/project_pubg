"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { ScrimProgressChart } from "./_components/ScrimProgressChart";
import {
  KillMatchGameSheet,
  KillMatchLeader,
  KillMatchRaceTrack,
  isRowResult,
} from "./_components/KillMatchRaceTrack";
import { motion } from "framer-motion";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  Crosshair,
  Download,
  Flag,
  ListOrdered,
  Play,
  Skull,
  Trophy,
  CheckCircle2,
  ChevronDown,
} from "lucide-react";
import {
  KILL_MATCH_EXTEND_PRESETS,
  PUBG_POINT_RULE_PRESETS,
  calculateScrimPoints,
  defaultPointRuleForMode,
  defaultPresetKeyForMode,
  type PubgPointRule,
  type ScrimLeaderboardRow,
} from "@nexus/types";
import { roomApi, scrimApi } from "@/lib/api-client";
import { HoldToEndButton } from "@/components/ui/HoldToEndButton";
import { connectScrimSocket, disconnectScrimSocket } from "@/lib/socket-client";
import { useAuthStore } from "@/stores/auth-store";
import { useLobbyStore } from "@/stores/lobby-store";
import { useGamePrefix } from "@/hooks/useCurrentGame";
import { useToast } from "@/components/ui/Toast";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  LoadingSpinner,
} from "@/components/ui";
import { useQuery } from "@tanstack/react-query";

type ScrimRound = {
  id: string;
  roundNumber: number;
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED";
  pubgMatchId: string | null;
  /** 결과를 어떻게 넣었는지. 자동으로 가져온 값과 손으로 넣은 값을 구분한다. */
  resultSource: string | null;
  /** 판이 실제로 끝난 시각 */
  endedAt?: string | null;
  /** 목표 점수를 넘긴 팀이 나온 뒤에 끝나 점수에서 빠진 판 */
  afterGoal?: boolean;
  results: {
    damage?: number;
    teamId: string | null;
    teamName: string;
    placement: number;
    kills: number;
    deaths: number;
    points: number;
  }[];
};

type Scrim = {
  startsAt: string | null;
  cutoffAt: string | null;
  lastCollectedAt: string | null;
  collectionError: string | null;
  /** 킬내기 목표 점수. 없으면 시간제. */
  targetScore?: number | null;
  /** 목표를 먼저 넘긴 팀. 아직 없으면 null. */
  goal?: {
    teamId: string | null;
    teamName: string;
    reachedAt: string | null;
    roundNumber: number;
    total: number;
  } | null;
  id: string;
  /** 시작할 때 방 모드를 남겨둔 값. 예전 스크림은 없을 수 있다 */
  gameMode?: "BATTLE_ROYALE" | "KILL_MATCH" | "FREE_MATCH" | null;
  totalRounds: number;
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
  pointRule: PubgPointRule;
  rounds: ScrimRound[];
  leaderboard: ScrimLeaderboardRow[];
  /** 시작 전 팀장 준비 현황. 시작한 뒤에는 null. */
  ready: {
    captains: {
      teamId: string;
      teamName: string;
      userId: string;
      username: string;
      avatar: string | null;
      ready: boolean;
    }[];
    readyCount: number;
    requiredCount: number;
  } | null;
};

export default function ScrimPage() {
  const params = useParams();
  const router = useRouter();
  const gamePrefix = useGamePrefix();
  const roomId = params.id as string;
  const { addToast } = useToast();
  const { user } = useAuthStore();
  const lobbyRoom = useLobbyStore((state) => state.room);
  // 로비를 거치지 않고 이 화면을 바로 열거나 새로고침하면 로비 스토어가 비어 있다.
  // 그러면 방장 버튼(중단·연장·확정)과 방 이름이 사라졌다 — 그때는 방을 직접 받는다.
  const hasLobbyRoom = lobbyRoom?.id === roomId;
  const roomQuery = useQuery({
    queryKey: ["scrimRoom", roomId],
    queryFn: () => roomApi.getRoom(roomId),
    enabled: !hasLobbyRoom,
    staleTime: 60_000,
  });
  const room: typeof lobbyRoom = hasLobbyRoom
    ? lobbyRoom
    : (roomQuery.data ?? null);

  const [busy, setBusy] = useState(false);
  const [editingRound, setEditingRound] = useState<number | null>(null);
  // 자동 수집은 커스텀 매치 판별이 실측되기 전까지 서버에서 꺼둔다.
  // null = 아직 모름. 설정 화면이 받기 전에 「수집 불가」를 번쩍 띄우지 않게 구분한다.
  const [collectorEnabled, setCollectorEnabled] = useState<boolean | null>(
    null,
  );
  const [ruleOpen, setRuleOpen] = useState(false);
  const [aborting, setAborting] = useState(false);
  // 처음 값은 한 번만 잡는다(초기값 함수) — 이후엔 1초 타이머가 갱신한다
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const isHost = !!user && !!room && room.hostId === user.id;
  const teams = useMemo(() => room?.teams ?? [], [room]);

  // 스크림 정보는 React Query 로 — 예전엔 효과에서 load() 로 setScrim·setLoading 했다
  // (react-hooks/set-state-in-effect). 마감 시각이 있고 안 끝났으면 15초마다 다시 받는다.
  const scrimQuery = useQuery<Scrim | null>({
    queryKey: ["scrim", roomId],
    queryFn: async () => (await scrimApi.getScrim(roomId)) ?? null,
    refetchInterval: (query) => {
      const data = query.state.data;
      return data?.cutoffAt && data.status !== "COMPLETED" ? 15_000 : false;
    },
  });
  const scrim = scrimQuery.data ?? null;
  const loading = scrimQuery.isLoading;
  useEffect(() => {
    if (scrimQuery.isError)
      addToast("스크림 정보를 불러오지 못했습니다.", "error");
  }, [scrimQuery.isError, addToast]);
  // 처리 뒤·소켓 알림 뒤 새로고침 — 예전 이름 그대로 둔다
  const refetchScrim = scrimQuery.refetch;
  const load = useCallback(async () => {
    await refetchScrim();
  }, [refetchScrim]);

  useEffect(() => {
    void scrimApi
      .getCollectorState(roomId)
      .then((state) => setCollectorEnabled(state.enabled))
      // 상태를 못 받으면 버튼을 띄우지 않는다. 수동 입력은 그대로 쓸 수 있다.
      .catch(() => setCollectorEnabled(false));
  }, [roomId]);

  // 라운드 시작·결과가 방장 화면에서만 보이면 나머지는 새로고침을 눌러야 한다.
  useEffect(() => {
    const socket = connectScrimSocket();
    if (!socket) return;
    socket.emit("join-scrim", { roomId });
    const refresh = () => void load();
    socket.on("scrim-created", refresh);
    // 준비 상태와 시작은 모두에게 동시에 보여야 한다.
    socket.on("scrim-ready", refresh);
    socket.on("scrim-started", refresh);
    socket.on("round-started", refresh);
    socket.on("round-completed", refresh);
    socket.on("goal-reached", refresh);
    socket.on("scrim-updated", refresh);
    socket.on("scrim-completed", refresh);
    // 방장이 내전을 중단하면 모두 대기실로 — 이 스크림은 취소돼 기록에 남지 않는다
    const onAborted = (data: { abortedBy?: string }) => {
      if (data?.abortedBy === useAuthStore.getState().user?.id) return;
      addToast("방장이 내전을 중단했습니다. 대기실로 이동합니다.", "warning");
      useLobbyStore.getState().disconnect({ skipLeave: true });
      router.push(`${gamePrefix}/tournaments/${roomId}/lobby`);
    };
    socket.on("session-aborted", onAborted);
    return () => {
      socket.emit("leave-scrim", { roomId });
      disconnectScrimSocket();
    };
  }, [roomId, load, addToast, router, gamePrefix]);

  const handleCreate = async (rule: PubgPointRule, totalRounds: number) => {
    setBusy(true);
    try {
      await scrimApi.createScrim(roomId, { totalRounds, pointRule: rule });
      await load();
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "스크림을 시작하지 못했습니다.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleStartRound = async (roundNumber: number) => {
    setBusy(true);
    try {
      await scrimApi.startRound(roomId, roundNumber);
      await load();
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "라운드를 시작하지 못했습니다.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  /**
   * 라운드 결과 자동 수집.
   *
   * 못 찾으면 서버가 아무것도 쓰지 않고 이유를 돌려준다. 그 문장을 그대로
   * 보여주고 수동 입력으로 넘어가게 한다.
   */
  const handleCollect = async (roundNumber: number) => {
    setBusy(true);
    try {
      const result = await scrimApi.collectRound(roomId, roundNumber);
      if (result.matched) {
        addToast(
          `${roundNumber} 라운드 결과를 가져왔습니다. (${result.teamsFilled}팀)`,
          "success",
        );
        await load();
      } else {
        addToast(result.message, "warning");
        // 자동으로 못 찾았으면 바로 손으로 넣을 수 있게 입력창을 연다.
        // 쿨다운은 "못 찾았다"가 아니라 "아직 안 봤다"라서 열지 않는다 —
        // 기다리면 자동으로 채워질 수 있는데 입력창부터 들이밀 이유가 없다.
        if (result.reason !== "COOLDOWN") setEditingRound(roundNumber);
      }
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "결과를 가져오지 못했습니다.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  /**
   * 포인트 규칙 변경.
   *
   * 이미 입력된 결과의 포인트도 서버가 다시 계산해 덮는다 —
   * 규칙만 바꾸고 결과를 그대로 두면 화면 합계와 저장값이 어긋난다.
   */
  const handleRuleChange = async (rule: PubgPointRule) => {
    setBusy(true);
    try {
      await scrimApi.updatePointRule(roomId, rule);
      addToast(
        "포인트 규칙을 바꾸고 기존 결과를 다시 계산했습니다.",
        "success",
      );
      setRuleOpen(false);
      await load();
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "규칙을 바꾸지 못했습니다.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleComplete = async () => {
    if (
      scrim?.cutoffAt &&
      !window.confirm(
        "시간 안에 시작한 마지막 경기까지 결과가 반영됐나요? 확정하면 자동 수집이 종료됩니다.",
      )
    )
      return;
    setBusy(true);
    try {
      await scrimApi.completeScrim(roomId);
      addToast(
        isKillMatch ? "킬내기를 확정했습니다." : "스크림을 확정했습니다.",
        "success",
      );
      await load();
    } catch (err: any) {
      addToast(err?.response?.data?.message || "확정하지 못했습니다.", "error");
    } finally {
      setBusy(false);
    }
  };

  /**
   * 방장 중단 — 진행 중인 스크림을 취소하고 대기실로 돌아간다.
   * 취소된 스크림은 전적·랭킹에 남지 않는다(서버가 CANCELLED 로 남긴다).
   */
  const handleAbort = async () => {
    setAborting(true);
    try {
      await roomApi.abortToLobby(roomId);
      addToast("내전을 중단하고 대기실로 돌아갑니다.", "success");
      // 남겨 둔 로비 연결은 「진행 중」 상태라 버리고 로비 화면이 새로 연결하게 한다
      useLobbyStore.getState().disconnect({ skipLeave: true });
      router.push(`${gamePrefix}/tournaments/${roomId}/lobby`);
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "내전을 중단하지 못했습니다.",
        "error",
      );
      setAborting(false);
    }
  };

  /**
   * 「한 판 더」 — 확정된 방을 다시 쓴다. 이 판 기록은 그대로 남는다.
   *
   * - 같은 팀으로: 팀을 풀지 않고 이 화면에서 곧바로 새 판 준비로 넘어간다.
   * - 새로 편성: 대기실로 돌아가 모두 다시 준비하고 팀을 새로 짠다.
   */
  const handleReplay = async (keepTeams: boolean) => {
    setBusy(true);
    try {
      if (keepTeams) {
        await roomApi.returnToLobby(roomId, { keepTeams: true });
        addToast("같은 팀으로 새 판을 준비합니다.", "success");
        // 지난 스크림은 기록으로 넘어가고 이 화면은 새 판 준비 화면이 된다
        await load();
        setBusy(false);
        return;
      }
      await roomApi.returnToLobby(roomId);
      // 로비 연결은 「완료」 상태를 들고 있어 버리고 로비 화면이 새로 연결하게 한다
      useLobbyStore.getState().disconnect({ skipLeave: true });
      router.push(`${gamePrefix}/tournaments/${roomId}/lobby`);
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "대기실로 되돌리지 못했습니다.",
        "error",
      );
      setBusy(false);
    }
  };

  /** 킬내기 연장 — 종료 시각을 미룬다. 수집기도 그만큼 더 본다. */
  const handleExtend = async (minutes: number) => {
    setBusy(true);
    try {
      await scrimApi.extendKillMatch(roomId, minutes);
      addToast(`진행시간을 ${minutes}분 늘렸습니다.`, "success");
      await load();
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "시간을 늘리지 못했습니다.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-24">
        <LoadingSpinner />
      </div>
    );
  }

  if (!scrim) {
    return (
      <ScrimSetup
        isHost={isHost}
        busy={busy}
        // 방 모드에 맞는 규칙으로 열어야 한다. 킬내기 방에서 배틀로얄 표를
        // 기본으로 띄우면 사망 감점이 빠진 채 시작된다.
        mode={room?.pubgGameMode ?? "BATTLE_ROYALE"}
        durationMinutes={room?.killMatchDurationMinutes ?? 60}
        targetScore={room?.killMatchTargetScore ?? null}
        configuredRounds={room?.battleRoyaleRounds ?? 3}
        onCreate={handleCreate}
        onAbort={handleAbort}
        aborting={aborting}
        collectorEnabled={collectorEnabled}
      />
    );
  }

  const completedRounds = scrim.rounds.filter(
    (round) => round.status === "COMPLETED",
  ).length;

  /**
   * 지금 어느 라운드인가.
   *
   * 진행 중이면 그 라운드를, 방금 끝났으면 다음 라운드를 가리킨다.
   * 킬내기는 시간제라 라운드를 미리 세어두지 않으므로 "다음 라운드"가 없다.
   */
  const lastRoundIndex = scrim.rounds.reduce(
    (last, round, index) => (round.status === "COMPLETED" ? index : last),
    -1,
  );

  /**
   * 라운드 형태는 배틀로얄만이다.
   *
   * 배틀로얄은 정해둔 판수를 차례로 치르므로 "한 판 끝 → 순위 확인 →
   * 다음 판 시작"이 흐름이 된다. 킬내기는 제한시간 안에 몇 판이든 치르는
   * 형식이라 다음 라운드라는 개념이 없다 — 판마다 기록이 쌓이고 총점만 본다.
   */
  const isTimed = !!scrim.cutoffAt;
  // 스크림에 남긴 모드가 정본이다. 예전 스크림만 방 설정을 본다.
  const scrimMode = scrim.gameMode ?? room?.pubgGameMode ?? "BATTLE_ROYALE";
  const isKillMatch = scrimMode === "KILL_MATCH";
  // 킬내기는 팀장이 모두 준비해야 시계가 돈다. 그 전엔 판수·확정이 의미가 없다.
  const waitingForReady = scrim.status === "PENDING" && !!scrim.ready;
  const cutoffMs = scrim.cutoffAt ? Date.parse(scrim.cutoffAt) : null;
  const canExtend =
    isHost &&
    isKillMatch &&
    scrim.status === "IN_PROGRESS" &&
    cutoffMs !== null &&
    now < cutoffMs;
  // 확정은 기록이 하나라도 있고, 시간제면 종료 시각이 지난 뒤에만
  const canComplete =
    scrim.status === "IN_PROGRESS" &&
    completedRounds > 0 &&
    !(cutoffMs !== null && now < cutoffMs);
  const runningRound = scrim.rounds.find(
    (round) => round.status === "IN_PROGRESS",
  );
  const nextPending = scrim.rounds.find((round) => round.status === "PENDING");
  // 시간제 킬내기는 매치 로그를 시트로 보여주고, 고른 매치만 아래에서 수정한다
  const sheetMode = isKillMatch && isTimed && !scrim.ready;
  const editingTarget = sheetMode
    ? (scrim.rounds.find((round) => round.roundNumber === editingRound) ?? null)
    : null;
  const roundStatus = isTimed
    ? completedRounds > 0
      ? {
          message: scrim.goal
            ? scrim.status === "COMPLETED"
              ? `${scrim.goal.teamName} 승리 · 목표 ${scrim.targetScore}점 달성`
              : `${scrim.goal.teamName} 목표 ${scrim.targetScore}점 달성 · 방장이 확정하면 끝납니다`
            : `${completedRounds}판 기록됨 · 지금 총점입니다`,
          nextRound: null,
        }
      : { message: "아직 기록된 판이 없습니다", nextRound: null }
    : runningRound
      ? {
          message: `${runningRound.roundNumber}라운드 진행 중`,
          nextRound: null,
        }
      : lastRoundIndex >= 0
        ? {
            message: `${scrim.rounds[lastRoundIndex].roundNumber}라운드 종료 · 지금 순위입니다`,
            nextRound: nextPending?.roundNumber ?? null,
          }
        : nextPending
          ? {
              message: "아직 시작한 라운드가 없습니다",
              nextRound: nextPending.roundNumber,
            }
          : null;

  return (
    <div className="flex-grow px-5 py-8 sm:px-6 md:py-10 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <ScrimFlowStepper
          mode={scrimMode}
          currentStep={getScrimFlowStep(
            scrim,
            scrimMode,
            completedRounds,
            runningRound,
          )}
        />

        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-accent-primary">
              {isKillMatch ? "킬내기" : "배틀로얄 스크림"}
            </p>
            <h1 className="mt-1 text-2xl font-bold text-text-primary">
              {room?.name ?? "스크림"}
            </h1>
            <p className="mt-1 text-sm text-text-secondary">
              {waitingForReady
                ? "팀장 준비 대기 중"
                : isKillMatch || scrim.cutoffAt
                  ? `${completedRounds}경기 자동 집계`
                  : `${completedRounds}/${scrim.totalRounds} 라운드 완료`}{" "}
              · {isKillMatch ? "치킨" : "1위"}{" "}
              {scrim.pointRule.placementPoints[0] ?? 0}점 · 킬{" "}
              {scrim.pointRule.killPoints}점
              {(scrim.pointRule.deathPoints ?? 0) !== 0 &&
                ` · 사망 ${scrim.pointRule.deathPoints}점`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* 진행 중에는 대기실이 곧바로 이 화면으로 되돌려 보내 링크가 고장난 것처럼 보였다.
                끝난 뒤에만 보여준다. 진행 중에 대기실로 가려면 방장의 「중단」을 쓴다. */}
            {scrim.status === "COMPLETED" && (
              <Link
                href={`${gamePrefix}/tournaments/${roomId}/lobby`}
                className="rounded-lg bg-bg-tertiary px-3 py-2 text-sm font-semibold text-text-secondary transition-colors hover:text-text-primary"
              >
                대기실로
              </Link>
            )}
            {isHost && scrim.status === "COMPLETED" && (
              <>
                {/* 킬내기는 같은 팀으로 연달아 하는 일이 많다 — 팀을 유지하는 쪽을 앞에 둔다 */}
                <Button onClick={() => handleReplay(true)} disabled={busy}>
                  같은 팀으로 한 판 더
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => handleReplay(false)}
                  disabled={busy}
                >
                  새로 편성
                </Button>
              </>
            )}
            {isHost && scrim.status !== "COMPLETED" && (
              <>
                <Button
                  variant="ghost"
                  onClick={() => setRuleOpen((open) => !open)}
                >
                  포인트 규칙
                </Button>
                {/* 시작 전에는 확정할 것이 없으니 버튼 자체를 숨긴다 */}
                {!waitingForReady && (
                  <Button
                    onClick={handleComplete}
                    disabled={busy || !canComplete}
                    title={
                      canComplete
                        ? undefined
                        : completedRounds === 0
                          ? "기록된 경기가 없습니다"
                          : "진행시간이 끝난 뒤 확정할 수 있습니다"
                    }
                  >
                    <Flag className="mr-1.5 h-4 w-4" />
                    {isKillMatch ? "결과 확정" : "스크림 확정"}
                  </Button>
                )}
                <HoldToEndButton
                  isBusy={aborting}
                  onConfirm={handleAbort}
                  label="길게 눌러 중단"
                  shortLabel="중단"
                  title="1초 동안 누르고 있으면 이 판을 중단하고 대기실로 돌아갑니다 (전적·랭킹에 남지 않음)"
                />
              </>
            )}
          </div>
        </header>

        {ruleOpen && isHost && (
          <Card>
            <CardHeader>
              <CardTitle>포인트 규칙 변경</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <p className="text-xs text-text-tertiary">
                이미 입력된 라운드 결과의 점수도 함께 다시 계산됩니다.
              </p>
              {/* 시작 화면과 같은 기준 — 킬내기 방에 배틀로얄 순위표를 고르면 사망 감점이 빠진다 */}
              {PUBG_POINT_RULE_PRESETS.filter((option) =>
                isKillMatch
                  ? option.key.startsWith("kill-match")
                  : !option.key.startsWith("kill-match"),
              ).map((option) => (
                <button
                  key={option.key}
                  type="button"
                  disabled={busy}
                  onClick={() => handleRuleChange(option.rule)}
                  className="w-full rounded-xl border border-bg-tertiary p-3 text-left transition-colors hover:border-accent-primary disabled:opacity-50"
                >
                  <div className="font-semibold text-text-primary">
                    {option.label}
                  </div>
                  <div className="mt-0.5 text-xs text-text-tertiary">
                    {option.description}
                  </div>
                </button>
              ))}
            </CardContent>
          </Card>
        )}

        {/*
          라운드 사이에 멈춰 서는 자리.

          누적 표만 있으면 "지금 몇 라운드고 다음에 뭘 해야 하는지"가 표
          어딘가에 묻힌다. 대회 중계처럼 한 라운드가 끝나면 순위를 보여주고
          다음 라운드 시작을 눌러 넘어가는 흐름을 만든다.
        */}
        {/* 시작 전에는 준비가 화면의 전부다. 라운드·리더보드는 시작 뒤에. */}
        {scrim.ready ? (
          <KillMatchReady
            ready={scrim.ready}
            meId={user?.id}
            roomId={roomId}
            onChanged={load}
          />
        ) : null}

        {!scrim.ready && !isTimed && roundStatus && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent-primary/25 bg-accent-primary/[0.07] px-4 py-3">
            <p className="text-sm font-semibold text-text-primary">
              {roundStatus.message}
            </p>
            {roundStatus.nextRound &&
              isHost &&
              scrim.status !== "COMPLETED" && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => handleStartRound(roundStatus.nextRound!)}
                >
                  {roundStatus.nextRound}라운드 시작
                </Button>
              )}
          </div>
        )}

        {/*
          시간제 킬내기 상태 배너. 예전엔 위쪽 한 줄 안내와 아래쪽 상태 카드가
          같은 말을 두 번 했다. 하나로 합쳐 맨 위에 둔다 (테두리 없이, 각지게).
        */}
        {!scrim.ready && scrim.cutoffAt && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-accent-primary/[0.1] px-3 py-3 sm:px-4">
            <div className="min-w-0 space-y-0.5">
              <p className="break-keep text-sm font-bold text-text-primary">
                {scrim.status === "COMPLETED"
                  ? scrim.goal
                    ? `${scrim.goal.teamName} 승리 · 목표 ${scrim.targetScore}점 달성`
                    : "결과 확정"
                  : scrim.goal
                    ? `${scrim.goal.teamName} 목표 ${scrim.targetScore}점 달성 · 방장이 확정하면 끝납니다`
                    : now < Date.parse(scrim.cutoffAt)
                      ? `남은 시간 ${Math.ceil((Date.parse(scrim.cutoffAt) - now) / 60_000)}분 · ${completedRounds}매치 기록됨`
                      : "진행시간 종료 · 마지막 매치 결과 수집 중"}
              </p>
              <p className="break-keep text-xs text-text-secondary">
                {scrim.goal
                  ? `${new Date(scrim.cutoffAt).toLocaleTimeString("ko-KR")}에 끝난 매치에서 목표를 넘겼습니다. 그 뒤에 끝난 매치는 점수에 넣지 않습니다.`
                  : `${new Date(scrim.cutoffAt).toLocaleTimeString("ko-KR")} 전에 시작한 매치까지 포함합니다.`}
                {/* 확정 뒤에는 수집 안내가 필요 없다 */}
                {scrim.status !== "COMPLETED" &&
                  (scrim.lastCollectedAt
                    ? ` · 마지막 조회 ${new Date(scrim.lastCollectedAt).toLocaleTimeString("ko-KR")}`
                    : // 이미 기록된 매치가 있으면 "첫 매치를 기다린다"는 말은 틀리다.
                      scrim.rounds.length > 0
                      ? " · 다음 매치 기록을 기다리는 중"
                      : " · 팀원 전원이 같은 스쿼드로 뛴 매치를 자동 기록합니다")}
              </p>
              {(collectorEnabled === false || scrim.collectionError) && (
                <p className="text-xs text-accent-warning">
                  {scrim.collectionError ??
                    "자동 수집 연결을 사용할 수 없습니다. 운영자에게 문의해주세요."}
                </p>
              )}
            </div>
            {canExtend && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="whitespace-nowrap text-xs text-text-secondary">
                  시간 연장
                </span>
                {KILL_MATCH_EXTEND_PRESETS.map((minutes) => (
                  <Button
                    key={minutes}
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => handleExtend(minutes)}
                  >
                    +{minutes}분
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}

        {!scrim.ready && <FinalResultSummary scrim={scrim} />}
        {/* 킬내기는 요약 타일 대신 지금 1위를 보여준다. 확정 뒤에는 위의 최종 결과가 그 역할을 한다. */}
        {!scrim.ready && isKillMatch && scrim.status !== "COMPLETED" && (
          <KillMatchLeader
            leaderboard={scrim.leaderboard}
            targetScore={scrim.targetScore ?? null}
            goal={scrim.goal ?? null}
          />
        )}
        {!scrim.ready && !isKillMatch && <ScrimStatStrip scrim={scrim} />}
        {/* 킬내기는 팀마다 다른 판을 돌아 라운드 축이 없다. 꺾은선 대신
            "목표까지 누가 얼마나 왔나"를 보여주는 트랙을 표보다 먼저 둔다. */}
        {!scrim.ready && isKillMatch && (
          <KillMatchRaceTrack
            leaderboard={scrim.leaderboard}
            rounds={scrim.rounds}
            targetScore={scrim.targetScore ?? null}
            goal={scrim.goal ?? null}
            finished={scrim.status === "COMPLETED"}
            teams={teams}
          />
        )}
        {/* 킬내기는 스코어보드·팀 스탯이 같은 숫자를 보여줘 리더보드 표를 따로 두지 않는다 */}
        {!scrim.ready && !isKillMatch && (
          <Leaderboard
            scrim={scrim}
            lastRoundIndex={lastRoundIndex}
            teams={teams}
            perTeamGames={isKillMatch}
          />
        )}
        {/* 표가 정본이고 그림은 흐름을 읽는 용도라 표 뒤에 둔다. 배틀로얄만 —
            모든 팀이 같은 판을 치러 라운드 축이 맞는다. */}
        {!scrim.ready && !isKillMatch && (
          <ScrimProgressChart
            rounds={scrim.rounds}
            leaderboard={scrim.leaderboard}
          />
        )}
        {/* 시작 전(팀장 준비 중)에는 라운드가 없어 빈 카드만 남는다 */}
        {/* 시간제 킬내기: 매치마다 카드 한 장이면 화면이 끝없이 길어진다. 시트 하나로 본다. */}
        {sheetMode && (
          <KillMatchGameSheet
            leaderboard={scrim.leaderboard}
            rounds={scrim.rounds}
            startsAt={scrim.startsAt}
            canEdit={isHost && scrim.status !== "COMPLETED"}
            editingRound={editingRound}
            onEdit={(roundNumber) =>
              setEditingRound(editingRound === roundNumber ? null : roundNumber)
            }
          />
        )}
        {scrim.rounds.length > 0 && (
          <Card
            className={
              sheetMode
                ? editingTarget
                  ? "overflow-hidden"
                  : "hidden"
                : undefined
            }
          >
            <CardHeader>
              <CardTitle>
                {sheetMode ? "결과 수정" : isKillMatch ? "매치 로그" : "라운드"}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {(sheetMode
                ? // 시트에서 고른 매치 하나만 수정 칸으로 연다
                  editingTarget
                  ? [editingTarget]
                  : []
                : isKillMatch
                  ? // 킬내기는 기록 번호가 수집 순서라 뒤섞인다. 끝난 시각 순으로 보여준다.
                    [...scrim.rounds].sort(
                      (a, b) =>
                        (a.endedAt ? Date.parse(a.endedAt) : Infinity) -
                          (b.endedAt ? Date.parse(b.endedAt) : Infinity) ||
                        a.roundNumber - b.roundNumber,
                    )
                  : scrim.rounds
              ).map((round, index) => (
                <RoundRow
                  key={round.id}
                  round={round}
                  // 끝난 시각 순으로 다시 세운 줄이라 번호도 그 순서로 매긴다
                  order={index + 1}
                  timedStartsAt={isKillMatch ? scrim.startsAt : null}
                  isHost={isHost && scrim.status !== "COMPLETED"}
                  busy={busy}
                  canCollect={!!collectorEnabled && !scrim.cutoffAt}
                  onCollect={() => handleCollect(round.roundNumber)}
                  editing={editingRound === round.roundNumber}
                  onStart={() => handleStartRound(round.roundNumber)}
                  onEdit={() =>
                    setEditingRound(
                      editingRound === round.roundNumber
                        ? null
                        : round.roundNumber,
                    )
                  }
                  onSubmitted={async () => {
                    setEditingRound(null);
                    await load();
                  }}
                  roomId={roomId}
                  teams={
                    scrim.cutoffAt
                      ? teams.filter((team) =>
                          round.results.some(
                            (result) => result.teamId === team.id,
                          ),
                        )
                      : teams
                  }
                  pointRule={scrim.pointRule}
                />
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

/** 확정된 스크림의 결과를 경기 종료 화면처럼 먼저 보여준다. */
function FinalResultSummary({ scrim }: { scrim: Scrim }) {
  if (scrim.status !== "COMPLETED" || scrim.leaderboard.length === 0) {
    return null;
  }
  const podium = scrim.leaderboard.slice(0, 3);
  const modeLabel = scrim.cutoffAt ? "킬내기 최종 결과" : "배틀로얄 최종 결과";
  return (
    <Card className="overflow-hidden border-accent-primary/30 bg-gradient-to-br from-accent-primary/[0.12] via-bg-secondary to-bg-secondary">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2">
            <Trophy className="h-5 w-5 text-accent-warning" />
            {modeLabel}
          </CardTitle>
          <Badge variant="success">집계 확정</Badge>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid gap-3 sm:grid-cols-3">
          {podium.map((row, index) => (
            <motion.div
              key={row.teamId ?? row.teamName}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: index * 0.08 }}
              className={`rounded-xl border p-4 ${
                index === 0
                  ? "border-accent-warning/50 bg-accent-warning/10"
                  : "border-bg-tertiary bg-bg-primary/40"
              }`}
            >
              <p className="text-xs font-bold text-text-tertiary">
                {index + 1}위
              </p>
              <p className="mt-1 truncate text-lg font-black text-text-primary">
                {row.teamName}
              </p>
              <p className="mt-1 text-sm font-bold text-accent-primary">
                {row.totalPoints}점
              </p>
            </motion.div>
          ))}
        </div>
        <p className="mt-4 text-xs text-text-secondary">
          전체 {scrim.leaderboard.length}팀의 라운드별 기록과 순위 변동은
          아래에서 확인할 수 있습니다.
        </p>
      </CardContent>
    </Card>
  );
}

/**
 * 시간제 킬내기 준비 화면.
 *
 * 만들자마자 시계가 돌면 아무도 안 모인 채로 제한시간이 흘러간다.
 * 팀장이 전원 준비를 누르면 그 순간 시작한다 — 마지막 사람이 누르는 즉시라
 * 방장이 따로 시작을 누르지 않는다.
 */
function KillMatchReady({
  ready,
  meId,
  roomId,
  onChanged,
}: {
  ready: NonNullable<Scrim["ready"]>;
  meId: string | undefined;
  roomId: string;
  onChanged: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const { addToast } = useToast();
  const mine = ready.captains.find((captain) => captain.userId === meId);

  const toggle = async () => {
    setBusy(true);
    try {
      await scrimApi.toggleReady(roomId);
      await onChanged();
    } catch (error: any) {
      addToast(
        error?.response?.data?.message ?? "준비 상태를 바꾸지 못했습니다.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>팀장 준비</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-text-secondary">
          팀장 {ready.readyCount}/{ready.requiredCount}명 준비됐습니다. 전원이
          준비하면 그 순간 제한시간이 돌기 시작합니다.
        </p>

        <ul className="grid gap-2 sm:grid-cols-2">
          {ready.captains.map((captain) => (
            <li
              key={captain.teamId}
              className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 ${
                captain.ready
                  ? "border-accent-success/40 bg-accent-success/[0.08]"
                  : "border-bg-tertiary bg-bg-primary/40"
              }`}
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-text-primary">
                  {captain.teamName}
                </span>
                <span className="block truncate text-xs text-text-tertiary">
                  {captain.username}
                </span>
              </span>
              <Badge variant={captain.ready ? "success" : "secondary"}>
                {captain.ready ? "준비" : "대기"}
              </Badge>
            </li>
          ))}
        </ul>

        {mine ? (
          <Button
            className="w-full"
            variant={mine.ready ? "secondary" : "primary"}
            disabled={busy}
            onClick={toggle}
          >
            {mine.ready ? "준비 취소" : "준비"}
          </Button>
        ) : (
          <p className="text-xs text-text-tertiary">
            팀장이 모두 준비하면 자동으로 시작합니다.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

type ScrimFlowMode = "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH";

function getScrimFlowStep(
  scrim: Scrim,
  mode: ScrimFlowMode,
  completedRounds: number,
  runningRound: ScrimRound | undefined,
) {
  if (scrim.status === "COMPLETED") return 4;
  if (mode === "KILL_MATCH") {
    if (scrim.ready) return 1;
    return completedRounds > 0 ? 3 : 2;
  }
  if (runningRound) return 2;
  return completedRounds > 0 ? 3 : 1;
}

function ScrimFlowStepper({
  mode,
  currentStep,
}: {
  mode: ScrimFlowMode;
  currentStep: number;
}) {
  const labels =
    mode === "KILL_MATCH"
      ? ["설정", "팀장 준비", "시간제 경기", "결과 검토", "최종 확정"]
      : ["설정", "라운드 시작", "경기 진행", "누적 순위", "최종 확정"];
  return (
    <div
      className="rounded-xl border border-bg-tertiary bg-bg-secondary px-4 py-3"
      aria-label="스크림 진행 단계"
    >
      <div className="flex items-center justify-between gap-2 overflow-x-auto">
        {labels.map((label, index) => (
          <div key={label} className="flex min-w-max flex-1 items-center gap-2">
            <div className="flex items-center gap-2">
              <span
                className={
                  index <= currentStep
                    ? "flex h-7 w-7 items-center justify-center rounded-full bg-accent-primary text-xs font-bold text-accent-on"
                    : "flex h-7 w-7 items-center justify-center rounded-full border border-bg-elevated text-xs font-bold text-text-tertiary"
                }
              >
                {index < currentStep ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : (
                  index + 1
                )}
              </span>
              <span
                className={
                  index === currentStep
                    ? "text-sm font-bold text-text-primary"
                    : index < currentStep
                      ? "text-sm font-semibold text-accent-primary"
                      : "text-sm text-text-tertiary"
                }
              >
                {label}
              </span>
            </div>
            {index < labels.length - 1 && (
              <div
                className={
                  index < currentStep
                    ? "h-px flex-1 bg-accent-primary"
                    : "h-px flex-1 bg-bg-elevated"
                }
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 스크림 시작 전 — 라운드 수와 포인트표를 고른다. */
function ScrimSetup({
  configuredRounds,
  durationMinutes,
  targetScore,
  isHost,
  busy,
  mode,
  onCreate,
  onAbort,
  aborting,
  collectorEnabled,
}: {
  configuredRounds: number;
  durationMinutes: number;
  /** 킬내기 목표 점수. 없으면 시간제. */
  targetScore: number | null;
  isHost: boolean;
  busy: boolean;
  mode: "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH";
  onCreate: (rule: PubgPointRule, totalRounds: number) => void;
  /** 팀 편성을 풀고 대기실로 — 아직 기록이 없어 남는 것도 없다 */
  onAbort: () => void;
  aborting: boolean;
  /** 배그 경기 자동 수집을 쓸 수 있는지. null 이면 아직 확인 중 */
  collectorEnabled: boolean | null;
}) {
  const isKillMatch = mode === "KILL_MATCH";
  // 킬내기는 결과를 자동 수집으로만 받는다. 수집이 꺼져 있으면 서버가 시작을 거절하는데,
  // 전에는 버튼을 누른 뒤에야 오류가 떴다. 미리 알리고 버튼을 막는다.
  const blockedByCollector = isKillMatch && collectorEnabled === false;
  const [preset, setPreset] = useState(() => defaultPresetKeyForMode(mode));
  const totalRounds = configuredRounds;
  const rule =
    PUBG_POINT_RULE_PRESETS.find((p) => p.key === preset)?.rule ??
    defaultPointRuleForMode(mode);

  if (!isHost) {
    return (
      <div className="flex flex-1 items-center justify-center px-5 py-20">
        <EmptyState
          icon={Trophy}
          title={
            isKillMatch
              ? "방장이 킬내기를 준비하고 있어요"
              : "아직 스크림이 시작되지 않았습니다"
          }
          description={
            isKillMatch
              ? "방장이 규칙을 고르고 시작하면 팀장 준비 화면이 열립니다. 이 화면에서 기다리면 바로 바뀝니다."
              : "방장이 시작하면 경기별 결과와 누적 팀 순위가 표시됩니다."
          }
        />
      </div>
    );
  }

  return (
    <div className="flex-grow px-5 py-10">
      <div className="mx-auto max-w-2xl space-y-6">
        <ScrimFlowStepper mode={mode} currentStep={0} />
        <header>
          <h1 className="text-2xl font-bold text-text-primary">
            {isKillMatch ? "킬내기 설정" : "스크림 설정"}
          </h1>
          <p className="mt-2 text-sm text-text-secondary">
            {mode === "KILL_MATCH"
              ? `시작하면 팀장 준비로 넘어갑니다. 팀장이 모두 준비하는 순간 ${durationMinutes}분 제한시간이 흐르고, 참가 계정을 기준으로 경기 결과를 자동 수집합니다.${targetScore ? ` ${targetScore}점을 먼저 넘긴 팀이 이깁니다.` : ""}`
              : `모든 팀이 탈락 없이 ${totalRounds}판에 참가합니다. 매 판 킬·순위 점수를 합산하며 데스는 통계로 기록합니다.`}
          </p>
        </header>

        <Card>
          <CardContent className="space-y-5 pt-5">
            <label className="block text-sm text-text-secondary">
              {mode === "KILL_MATCH"
                ? `${targetScore ? `목표 ${targetScore}점 먼저 · ` : ""}진행시간 ${durationMinutes}분 · 경기 수 제한 없음`
                : "라운드 수"}
              {mode !== "KILL_MATCH" && (
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={totalRounds}
                  readOnly
                  className="mt-2 w-full input"
                />
              )}
            </label>

            <div>
              <p className="text-sm text-text-secondary">포인트 규칙</p>
              <div className="mt-2 space-y-2">
                {PUBG_POINT_RULE_PRESETS.filter((option) =>
                  mode === "KILL_MATCH"
                    ? option.key.startsWith("kill-match")
                    : !option.key.startsWith("kill-match"),
                ).map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    onClick={() => setPreset(option.key)}
                    className={`w-full rounded-xl border p-3 text-left transition-colors ${
                      preset === option.key
                        ? "border-accent-primary bg-accent-primary/10"
                        : "border-bg-tertiary hover:border-bg-elevated"
                    }`}
                  >
                    <div className="font-semibold text-text-primary">
                      {option.label}
                    </div>
                    <div className="mt-0.5 text-xs text-text-tertiary">
                      {option.description}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {blockedByCollector && (
              <p className="rounded-lg bg-accent-warning/10 px-3 py-2 text-sm text-accent-warning">
                지금은 배그 경기 자동 수집을 쓸 수 없어 킬내기를 시작할 수
                없습니다. 운영자에게 문의해주세요.
              </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {/* 「로비로」 링크는 진행 중인 방이라 이 화면으로 되튕겼다.
                  팀을 다시 짜려면 편성을 풀어야 하므로 중단 버튼을 쓴다. */}
              <HoldToEndButton
                isBusy={aborting}
                onConfirm={onAbort}
                label="길게 눌러 팀 다시 짜기"
                shortLabel="팀 다시 짜기"
                title="1초 동안 누르고 있으면 팀 편성을 풀고 대기실로 돌아갑니다. 아직 기록된 것은 없습니다."
              />
              <Button
                onClick={() => onCreate(rule, totalRounds)}
                disabled={busy || blockedByCollector}
              >
                {isKillMatch ? "킬내기 시작" : "스크림 시작"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/**
 * 직전 라운드가 끝나기 전의 순위.
 *
 * 라운드 하나로 순위가 어떻게 뒤집혔는지가 대회에서 가장 재미있는 지점인데,
 * 누적 표만 보면 그게 안 보인다. 방금 끝난 라운드 점수를 빼고 다시 세운다.
 *
 * 동점은 지금 순위 순서를 그대로 둔다 — 서버가 총점 다음에 쓰는 기준(총킬 등)을
 * 라운드별로는 알 수 없어서, 억지로 가르면 없던 변동이 생긴다.
 */
function previousRanks(
  scrim: Scrim,
  lastRoundIndex: number,
): Map<string, number> {
  if (lastRoundIndex < 0) return new Map();
  const rows = scrim.leaderboard.map((row, index) => ({
    key: row.teamId ?? row.teamName,
    before: row.totalPoints - (row.roundPoints[lastRoundIndex] ?? 0),
    order: index,
  }));
  rows.sort((a, b) => b.before - a.before || a.order - b.order);
  return new Map(rows.map((row, index) => [row.key, index + 1]));
}

/** 순위 변동 표시. 오른 팀은 초록 ▲, 내린 팀은 빨강 ▼. */
function RankDelta({ delta }: { delta: number | null }) {
  if (delta === null) return null;
  // 변동 없음은 표시하지 않는다. "–" 가 줄마다 붙으면 숫자처럼 읽혀 시끄러웠다.
  if (delta === 0) return null;
  const up = delta > 0;
  return (
    <span
      className={`ml-1 text-[10px] font-bold ${up ? "text-accent-success" : "text-accent-danger"}`}
    >
      {up ? "▲" : "▼"}
      {Math.abs(delta)}
    </span>
  );
}

/**
 * 점수 글자색. 킬내기는 사망 감점이라 음수가 흔하다 — 음수만 빨강으로 띄워
 * "어느 판에서 깎였는지"가 숫자를 읽기 전에 보이게 한다. 양수는 기본 글자색.
 */
const pointTone = (points: number) =>
  points < 0 ? "text-accent-danger" : "text-text-primary";

/** +3 / -2 / 0 처럼 부호를 붙인다. 득실은 부호가 있어야 한눈에 읽힌다. */
const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);

/**
 * 표 위 요약 통계.
 *
 * 리더보드는 팀마다 한 줄이라 "이번 판 최다 킬은 누구였지" 같은 질문은
 * 열을 훑어야 답이 나온다. 많이 묻는 네 가지를 숫자 하나씩으로 먼저 보여준다.
 */
function ScrimStatStrip({ scrim }: { scrim: Scrim }) {
  const done = scrim.rounds.filter((round) => round.status === "COMPLETED");
  if (done.length === 0 || scrim.leaderboard.length === 0) return null;

  const mostKills = [...scrim.leaderboard].sort(
    (a, b) => b.totalKills - a.totalKills,
  )[0];
  // 한 판 최고 점수 — 어느 라운드, 어느 팀이었는지까지
  let bestGame: { team: string; round: number; points: number } | null = null;
  for (const round of done)
    for (const result of round.results)
      if (!bestGame || result.points > bestGame.points)
        bestGame = {
          team: result.teamName,
          round: round.roundNumber,
          points: result.points,
        };
  const mostWins = [...scrim.leaderboard].sort((a, b) => b.wins - a.wins)[0];
  const totalKills = scrim.leaderboard.reduce(
    (sum, row) => sum + row.totalKills,
    0,
  );

  const tiles: { label: string; value: string; sub: string }[] = [
    {
      label: "진행한 판",
      value: `${done.length}판`,
      sub: `전체 ${totalKills}킬`,
    },
    {
      label: "최다 킬",
      value: `${mostKills.totalKills}킬`,
      sub: mostKills.teamName,
    },
    {
      label: "한 판 최고 점수",
      value: bestGame ? `${bestGame.points}점` : "–",
      // 킬내기는 기록 번호가 라운드가 아니라서 팀 이름만 적는다
      sub: bestGame
        ? scrim.cutoffAt
          ? bestGame.team
          : `${bestGame.team} · ${bestGame.round}R`
        : "",
    },
    {
      label: "최다 치킨",
      value: mostWins.wins > 0 ? `${mostWins.wins}회` : "없음",
      sub: mostWins.wins > 0 ? mostWins.teamName : "아직 1위 기록 없음",
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
      {tiles.map((tile) => (
        <div
          key={tile.label}
          className="m-no-bleed rounded-xl border border-bg-tertiary bg-bg-secondary px-3 py-3 sm:px-4"
        >
          <p className="whitespace-nowrap text-xs text-text-tertiary">
            {tile.label}
          </p>
          <p className="mt-1 text-xl font-black tabular-nums text-text-primary sm:text-2xl">
            {tile.value}
          </p>
          <p className="mt-0.5 truncate text-xs text-text-secondary">
            {tile.sub}
          </p>
        </div>
      ))}
    </div>
  );
}

function Leaderboard({
  scrim,
  lastRoundIndex,
  teams,
  perTeamGames = false,
}: {
  scrim: Scrim;
  lastRoundIndex: number;
  /**
   * 킬내기: 팀마다 다른 판을 돌아 "1R·2R" 열이 대부분 빈칸이 된다.
   * 라운드 열 대신 판 수와 그 팀의 판별 점수를 차례로 보여준다.
   */
  perTeamGames?: boolean;
  teams: {
    id: string;
    name: string;
    members?: { id: string; user?: { username?: string; nickname?: string } }[];
  }[];
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  // 순위 변동(▲▼)은 "같은 판이 끝난 뒤"를 비교하는 값이라 킬내기에는 쓰지 않는다.
  const before = perTeamGames
    ? new Map<string, number>()
    : previousRanks(scrim, lastRoundIndex);
  // 팀별 판 기록 — 끝난 시각 순. 목표 달성 뒤에 끝난 판은 점수에 없으므로 뺀다.
  const gamesOf = (row: ScrimLeaderboardRow) =>
    scrim.rounds
      .filter((round) => round.status === "COMPLETED" && !round.afterGoal)
      .map((round) => ({
        id: round.id,
        at: round.endedAt ? Date.parse(round.endedAt) : 0,
        result: round.results.find((result) => isRowResult(row, result)),
      }))
      .filter(
        (
          game,
        ): game is {
          id: string;
          at: number;
          result: ScrimRound["results"][number];
        } => !!game.result,
      )
      .sort((a, b) => a.at - b.at);
  const teamMembers = new Map(
    teams.map((team) => [team.id, team.members ?? []]),
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>누적 리더보드</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="overflow-x-auto">
          {/* 폰은 가로 스크롤 없이 순위·팀·득실·총점만. 라운드별·킬·데스는 아래 라운드 카드와 통계 칸에 있다. */}
          <table className="w-full text-sm sm:min-w-[680px]">
            <thead>
              <tr className="border-b border-bg-tertiary text-left text-xs text-text-tertiary">
                <th className="py-2 pr-3">#</th>
                <th className="py-2 pr-3">팀</th>
                {perTeamGames ? (
                  <>
                    <th className="whitespace-nowrap py-2 pr-3 text-right">
                      판 수
                    </th>
                    <th className="hidden py-2 pr-3 text-left sm:table-cell">
                      판 기록
                    </th>
                  </>
                ) : (
                  scrim.rounds.map((round, i) => (
                    <th
                      key={round.id}
                      className={`hidden py-2 pr-3 text-center sm:table-cell ${i === lastRoundIndex ? "text-accent-primary" : ""}`}
                    >
                      {round.roundNumber}R
                      {i === lastRoundIndex && (
                        <span className="ml-0.5 text-[10px]">최근</span>
                      )}
                    </th>
                  ))
                )}
                <th className="hidden py-2 pr-3 text-right sm:table-cell">
                  킬
                </th>
                <th className="hidden py-2 pr-3 text-right sm:table-cell">
                  데스
                </th>
                {/* 킬 − 데스. 킬내기는 사망이 감점이라 이 차이가 점수의 뼈대다. */}
                <th className="py-2 pr-3 text-right">득실</th>
                <th className="py-2 text-right">총점</th>
              </tr>
            </thead>
            <tbody>
              {scrim.leaderboard.map((row, index) => {
                const key = row.teamId ?? row.teamName;
                const members = teamMembers.get(row.teamId ?? "") ?? [];
                const isOpen = expanded === key;
                const games = perTeamGames ? gamesOf(row) : [];
                return (
                  <Fragment key={key}>
                    <tr
                      className={`border-b border-bg-tertiary/50 ${index === 0 ? "bg-accent-primary/[0.06]" : ""}`}
                    >
                      <td
                        className={`whitespace-nowrap py-3 pl-2 pr-3 text-base font-black ${index === 0 ? "text-accent-primary" : "text-text-tertiary"}`}
                      >
                        {index + 1}
                        <RankDelta
                          delta={
                            before.size === 0
                              ? null
                              : (before.get(key) ?? index + 1) - (index + 1)
                          }
                        />
                      </td>
                      <td className="py-3 pr-3">
                        <button
                          type="button"
                          onClick={() => setExpanded(isOpen ? null : key)}
                          aria-expanded={isOpen}
                          aria-label={`${row.teamName} 팀원 ${isOpen ? "접기" : "보기"}`}
                          className="inline-flex items-center gap-1 text-left font-semibold text-text-primary hover:text-accent-primary"
                        >
                          {row.teamName}
                          <ChevronDown
                            className={`h-4 w-4 text-text-tertiary transition-transform ${isOpen ? "rotate-180" : ""}`}
                          />
                        </button>
                        {row.wins > 0 && (
                          <Badge
                            variant="primary"
                            className="ml-2 whitespace-nowrap"
                          >
                            치킨 {row.wins}회
                          </Badge>
                        )}
                      </td>
                      {perTeamGames ? (
                        <>
                          <td className="whitespace-nowrap py-3 pr-3 text-right tabular-nums text-text-secondary">
                            {games.length}판
                          </td>
                          <td className="hidden py-3 pr-3 sm:table-cell">
                            <div className="flex flex-wrap gap-1">
                              {games.length === 0 && (
                                <span className="text-xs text-text-tertiary">
                                  기록 없음
                                </span>
                              )}
                              {games.map((game) => (
                                <span
                                  key={game.id}
                                  title={`${game.result.placement}위 · ${game.result.kills}킬 ${game.result.deaths}데스`}
                                  className={`rounded-md px-1.5 py-0.5 text-[11px] font-black tabular-nums ${
                                    game.result.placement === 1
                                      ? "bg-accent-primary/15 text-accent-primary"
                                      : game.result.points < 0
                                        ? "bg-bg-tertiary text-accent-danger"
                                        : "bg-bg-tertiary text-text-secondary"
                                  }`}
                                >
                                  {signed(game.result.points)}
                                </span>
                              ))}
                            </div>
                          </td>
                        </>
                      ) : (
                        row.roundPoints.map((points, i) => (
                          <td
                            key={i}
                            className={`hidden py-3 pr-3 text-center tabular-nums sm:table-cell ${i === lastRoundIndex ? "font-bold" : ""} ${
                              points === null
                                ? "text-text-tertiary"
                                : points < 0
                                  ? "text-accent-danger"
                                  : i === lastRoundIndex
                                    ? "text-text-primary"
                                    : "text-text-secondary"
                            }`}
                          >
                            {points === null ? "–" : points}
                          </td>
                        ))
                      )}
                      <td className="hidden py-3 pr-3 text-right tabular-nums text-text-secondary sm:table-cell">
                        {row.totalKills}
                      </td>
                      <td className="hidden py-3 pr-3 text-right tabular-nums text-text-secondary sm:table-cell">
                        {row.totalDeaths}
                      </td>
                      <td
                        className={`py-3 pr-3 text-right font-semibold tabular-nums ${row.totalKills - row.totalDeaths < 0 ? "text-accent-danger" : "text-text-secondary"}`}
                      >
                        {signed(row.totalKills - row.totalDeaths)}
                      </td>
                      <td
                        className={`py-3 pr-2 text-right text-lg font-black tabular-nums ${pointTone(row.totalPoints)}`}
                      >
                        {row.totalPoints}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-bg-tertiary">
                        <td
                          colSpan={(perTeamGames ? 2 : scrim.rounds.length) + 6}
                          className="bg-bg-primary p-3"
                        >
                          <div className="grid gap-2 sm:grid-cols-2">
                            {members.length > 0 ? (
                              members.map((member) => (
                                <div
                                  key={member.id}
                                  className="flex items-center justify-between rounded-md border border-bg-tertiary bg-bg-secondary px-4 py-3"
                                >
                                  <span className="truncate font-semibold">
                                    {member.user?.nickname ??
                                      member.user?.username ??
                                      "참가자"}
                                  </span>
                                  <span className="text-xs text-text-tertiary">
                                    K/D/A · 딜량 수집 대기
                                  </span>
                                </div>
                              ))
                            ) : (
                              <p className="px-2 py-3 text-xs text-text-tertiary">
                                팀원 정보가 아직 없습니다.
                              </p>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-text-tertiary">
          팀 이름을 누르면 팀원 목록이 펼쳐집니다. 빨간 숫자는 감점으로
          마이너스가 된 점수입니다.
          {perTeamGames &&
            " 판 기록은 그 팀이 치른 순서대로이고 노란 칸은 치킨입니다."}
        </p>
      </CardContent>
    </Card>
  );
}

function RoundRow({
  round,
  order,
  timedStartsAt,
  isHost,
  busy,
  editing,
  canCollect,
  onStart,
  onEdit,
  onCollect,
  onSubmitted,
  roomId,
  teams,
  pointRule,
}: {
  round: ScrimRound;
  /** 화면에 놓인 순서(1부터). 킬내기에서 "N번째 기록" 번호로 쓴다. */
  order: number;
  /** 킬내기 시작 시각. 있으면 "라운드" 대신 "N번째 기록 · 시작 후 몇 분"으로 적는다. */
  timedStartsAt?: string | null;
  isHost: boolean;
  busy: boolean;
  editing: boolean;
  /** 자동 수집이 열려 있는지. 닫혀 있으면 버튼 자체를 띄우지 않는다. */
  canCollect: boolean;
  onStart: () => void;
  onEdit: () => void;
  onCollect: () => void;
  onSubmitted: () => void;
  roomId: string;
  teams: { id: string; name: string }[];
  pointRule: PubgPointRule;
}) {
  const statusLabel =
    round.status === "COMPLETED"
      ? "완료"
      : round.status === "IN_PROGRESS"
        ? "진행 중"
        : "대기";

  return (
    <div
      className={
        round.status === "IN_PROGRESS"
          ? // 지금 치르는 판이 어느 것인지 목록에서도 바로 보여야 한다.
            "rounded-xl border border-accent-primary/40 bg-accent-primary/[0.06] p-4"
          : "rounded-xl border border-bg-tertiary bg-bg-primary/40 p-4"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* 배지가 많아 폰에서는 줄을 바꿔야 화면 밖으로 넘치지 않는다 */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="whitespace-nowrap font-bold text-text-primary">
            {timedStartsAt !== undefined && timedStartsAt !== null
              ? `매치 #${round.roundNumber}`
              : `${round.roundNumber} 라운드`}
          </span>
          {/* 킬내기는 팀마다 판이 달라 번호보다 "언제 끝난 판인지"가 기준이다 */}
          {timedStartsAt && round.endedAt && (
            <span className="whitespace-nowrap text-xs text-text-secondary">
              {Math.max(
                0,
                Math.round(
                  (Date.parse(round.endedAt) - Date.parse(timedStartsAt)) /
                    60_000,
                ),
              )}
              분에 끝남
            </span>
          )}
          {round.afterGoal && (
            <Badge variant="secondary" className="whitespace-nowrap">
              목표 달성 뒤 · 점수 제외
            </Badge>
          )}
          <Badge
            variant={round.status === "COMPLETED" ? "primary" : "secondary"}
          >
            {statusLabel}
          </Badge>
          {round.pubgMatchId && (
            <span className="whitespace-nowrap text-[11px] text-text-tertiary">
              매치 {round.pubgMatchId.slice(0, 12)}…
            </span>
          )}
          {round.resultSource && (
            <span className="whitespace-nowrap text-[11px] text-text-tertiary">
              {round.resultSource === "AUTO" ? "자동 수집" : "직접 입력"}
            </span>
          )}
        </div>
        {isHost && (
          <div className="flex items-center gap-2">
            {round.status === "PENDING" && (
              <Button size="sm" onClick={onStart} disabled={busy}>
                <Play className="mr-1 h-3.5 w-3.5" />
                라운드 시작
              </Button>
            )}
            {canCollect && round.status === "IN_PROGRESS" && (
              <Button size="sm" onClick={onCollect} disabled={busy}>
                <Download className="mr-1 h-3.5 w-3.5" />
                결과 가져오기
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={onEdit}>
              <ListOrdered className="mr-1 h-3.5 w-3.5" />
              {round.status === "COMPLETED" ? "결과 수정" : "결과 입력"}
            </Button>
          </div>
        )}
      </div>

      {round.results.length > 0 && !editing && (
        <div
          className={`mt-3 grid gap-1.5 ${
            // 킬내기는 보통 한 판에 한 팀뿐이다. 반쪽 칸으로 두면 오른쪽이 빈다.
            round.results.length > 1 ? "sm:grid-cols-2" : ""
          }`}
        >
          {[...round.results]
            .sort((a, b) => a.placement - b.placement)
            .map((result) => (
              <div
                key={`${result.teamId ?? result.teamName}`}
                className={`flex min-w-0 items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm ${
                  // 1위(치킨)만 옅은 강조 바탕. 나머지는 같은 바탕으로 둔다.
                  result.placement === 1
                    ? "bg-accent-primary/[0.1]"
                    : "bg-bg-tertiary/50"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={`whitespace-nowrap font-black ${result.placement === 1 ? "text-accent-primary" : "text-text-tertiary"}`}
                  >
                    {result.placement}위
                  </span>
                  <span className="truncate font-semibold text-text-primary">
                    {result.teamName}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-3 whitespace-nowrap text-text-secondary">
                  <span className="flex items-center gap-1" title="킬">
                    <Crosshair className="h-3.5 w-3.5" aria-hidden />
                    <span className="sr-only">킬</span>
                    {result.kills}
                  </span>
                  <span
                    className="flex items-center gap-1 text-text-tertiary"
                    title="데스"
                  >
                    <Skull className="h-3.5 w-3.5" aria-hidden />
                    <span className="sr-only">데스</span>
                    {result.deaths}
                  </span>
                  <span
                    className={`w-12 text-right font-black tabular-nums ${pointTone(result.points)}`}
                  >
                    {result.points}점
                  </span>
                </span>
              </div>
            ))}
        </div>
      )}

      {editing && (
        <RoundResultForm
          roomId={roomId}
          roundNumber={round.roundNumber}
          teams={teams}
          pointRule={pointRule}
          existing={round.results}
          existingMatchId={round.pubgMatchId}
          onSubmitted={onSubmitted}
        />
      )}
    </div>
  );
}

/**
 * 라운드 결과 수동 입력.
 *
 * 자동 매칭이 붙기 전에는 유일한 경로다. 커스텀 매치 기록은 2주만 남으므로
 * 라운드가 끝나고 방치되면 결과를 영영 못 받는다.
 */
function RoundResultForm({
  roomId,
  roundNumber,
  teams,
  pointRule,
  existing,
  existingMatchId,
  onSubmitted,
}: {
  roomId: string;
  roundNumber: number;
  teams: { id: string; name: string }[];
  pointRule: PubgPointRule;
  existing: {
    damage?: number;
    teamId: string | null;
    placement: number;
    kills: number;
    deaths: number;
  }[];
  existingMatchId: string | null;
  onSubmitted: () => void;
}) {
  const { addToast } = useToast();
  const [matchId, setMatchId] = useState(existingMatchId ?? "");
  const [rows, setRows] = useState(() =>
    teams.map((team, index) => {
      const prev = existing.find((r) => r.teamId === team.id);
      return {
        teamId: team.id,
        teamName: team.name,
        placement: prev?.placement ?? index + 1,
        kills: prev?.kills ?? 0,
        deaths: prev?.deaths ?? 0,
        damage: prev?.damage ?? 0,
      };
    }),
  );
  const [saving, setSaving] = useState(false);

  // 사망 감점이 있는 규칙(킬내기)에서만 사망 칸을 띄운다.
  const tracksDeaths = true;

  const duplicatePlacements = useMemo(() => {
    const seen = new Set<number>();
    const dupes = new Set<number>();
    for (const row of rows) {
      if (seen.has(row.placement)) dupes.add(row.placement);
      seen.add(row.placement);
    }
    return dupes;
  }, [rows]);

  const submit = async () => {
    if (duplicatePlacements.size > 0) {
      addToast("순위가 중복됩니다. 확인해주세요.", "error");
      return;
    }
    setSaving(true);
    try {
      await scrimApi.submitRoundResult(roomId, roundNumber, {
        pubgMatchId: matchId.trim() || undefined,
        results: rows.map((row) => ({
          teamId: row.teamId,
          placement: row.placement,
          kills: row.kills,
          deaths: row.deaths,
          damage: row.damage,
        })),
      });
      addToast(`${roundNumber} 라운드 결과를 저장했습니다.`, "success");
      onSubmitted();
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || "결과 저장에 실패했습니다.",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-4 space-y-3 rounded-lg border border-bg-elevated bg-bg-secondary/50 p-3">
      <label className="block text-xs text-text-secondary">
        인게임 매치 ID (선택)
        <input
          value={matchId}
          onChange={(e) => setMatchId(e.target.value)}
          placeholder="알고 있으면 넣어두면 나중에 대조할 수 있습니다"
          className="mt-1.5 w-full input"
          maxLength={100}
        />
      </label>

      <div
        className={
          tracksDeaths
            ? "grid grid-cols-[1fr_4.5rem_4.5rem_4.5rem_3.5rem] gap-2 px-1 text-[11px] text-text-tertiary"
            : "grid grid-cols-[1fr_5rem_5rem_3.5rem] gap-2 px-1 text-[11px] text-text-tertiary"
        }
      >
        <span>팀</span>
        <span className="text-center">순위</span>
        <span className="text-center">킬</span>
        {tracksDeaths && <span className="text-center">사망</span>}
        <span className="text-right">점수</span>
      </div>

      <div className="space-y-1.5">
        {rows.map((row, index) => (
          <div
            key={row.teamId}
            className={
              tracksDeaths
                ? "grid grid-cols-[1fr_4.5rem_4.5rem_4.5rem_3.5rem] items-center gap-2"
                : "grid grid-cols-[1fr_5rem_5rem_3.5rem] items-center gap-2"
            }
          >
            <span className="truncate text-sm text-text-primary">
              {row.teamName}
            </span>
            <input
              type="number"
              min={1}
              max={100}
              value={row.placement}
              onChange={(e) =>
                setRows((current) =>
                  current.map((r, i) =>
                    i === index
                      ? { ...r, placement: Number(e.target.value) || 1 }
                      : r,
                  ),
                )
              }
              className={`input text-center ${
                duplicatePlacements.has(row.placement)
                  ? "border-accent-danger"
                  : ""
              }`}
              aria-label={`${row.teamName} 순위`}
            />
            <input
              type="number"
              min={0}
              max={200}
              value={row.kills}
              onChange={(e) =>
                setRows((current) =>
                  current.map((r, i) =>
                    i === index
                      ? {
                          ...r,
                          kills: Math.max(0, Number(e.target.value) || 0),
                        }
                      : r,
                  ),
                )
              }
              className="input text-center"
              aria-label={`${row.teamName} 킬`}
            />
            {/* 사망은 감점 규칙이 있을 때만 받는다 — 배틀로얄엔 없는 개념이다. */}
            {tracksDeaths && (
              <input
                type="number"
                min={0}
                max={100}
                value={row.deaths}
                onChange={(e) =>
                  setRows((current) =>
                    current.map((r, i) =>
                      i === index
                        ? {
                            ...r,
                            deaths: Math.max(0, Number(e.target.value) || 0),
                          }
                        : r,
                    ),
                  )
                }
                className="input text-center"
                aria-label={`${row.teamName} 사망`}
              />
            )}
            <span className="text-right text-sm font-bold text-accent-primary">
              {calculateScrimPoints(
                row.placement,
                row.kills,
                pointRule,
                row.deaths,
              )}
            </span>
          </div>
        ))}
      </div>

      <div className="flex justify-end">
        <details className="mr-auto text-xs text-text-secondary">
          <summary className="cursor-pointer">동점 판정용 팀 데미지</summary>
          {rows.map((row, index) => (
            <label key={row.teamId} className="mt-2 flex items-center gap-2">
              {row.teamName}
              <input
                type="number"
                min={0}
                max={100000}
                step="any"
                className="input w-28"
                value={row.damage}
                onChange={(event) =>
                  setRows((current) =>
                    current.map((r, i) =>
                      i === index
                        ? {
                            ...r,
                            damage: Math.max(
                              0,
                              Number(event.target.value) || 0,
                            ),
                          }
                        : r,
                    ),
                  )
                }
              />
            </label>
          ))}
        </details>
        <Button size="sm" onClick={submit} disabled={saving}>
          {saving ? "저장 중..." : "결과 저장"}
        </Button>
      </div>
    </div>
  );
}
