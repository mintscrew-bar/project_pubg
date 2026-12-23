"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { ScrimProgressChart } from "./_components/ScrimProgressChart";
import { KillMatchBoard, mergeTeamMembers } from "./_components/KillMatchBoard";
import { motion } from "framer-motion";
import { useParams, useRouter } from "next/navigation";
import {
  Crosshair,
  Download,
  Flag,
  ListOrdered,
  Play,
  Skull,
  Trophy,
  CheckCircle2,
} from "lucide-react";
import {
  PUBG_POINT_RULE_PRESETS,
  COOP_KILL_MATCH_NOTES,
  PUBG_SANHOK_MAP,
  killMatchPointRule,
  needsDetailedPoints,
  calculateScrimPoints,
  defaultPointRuleForMode,
  defaultPresetKeyForMode,
  type PubgPointRule,
  type ScrimLeaderboardRow,
} from "@nexus/types";
import { roomApi, scrimApi } from "@/lib/api-client";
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
  HoldToEndButton,
} from "@/components/ui";
import { useQuery } from "@tanstack/react-query";

type ScrimRound = {
  id: string;
  roundNumber: number;
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED";
  pubgMatchId: string | null;
  /** 결과를 어떻게 넣었는지. 자동으로 가져온 값과 손으로 넣은 값을 구분한다. */
  resultSource: string | null;
  results: {
    damage?: number;
    teamId: string | null;
    teamName: string;
    placement: number;
    kills: number;
    deaths: number;
    points: number;
    /** 그 팀이 매치를 끝낸 시각 (킬내기 자동 수집만 있음) */
    finishedAt?: string | null;
  }[];
};

type ScrimPlayerTotal = {
  playerId: string;
  playerName: string;
  userId: string | null;
  username: string | null;
  rounds: number;
  kills: number;
  assists: number;
  knocks: number;
  damage: number;
  deaths: number;
  /** 킬 점수 + 사망 점수 (순위 점수는 팀 몫이라 들어가지 않는다) */
  points: number;
};

type Scrim = {
  startsAt: string | null;
  cutoffAt: string | null;
  lastCollectedAt: string | null;
  collectionError: string | null;
  id: string;
  totalRounds: number;
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
  pointRule: PubgPointRule;
  rounds: ScrimRound[];
  leaderboard: ScrimLeaderboardRow[];
  /** 킬내기 목표 점수 (시간제만이면 null) */
  targetPoints?: number | null;
  /** 목표에 가장 먼저 닿은 팀 */
  targetWinner?: { teamId: string; teamName: string; reachedAt: string } | null;
  /**
   * 팀별 구성원 누적 기록. 자동 수집한 경기만 개인 기록이 있다 —
   * 직접 입력한 라운드나 이 기능 이전에 수집한 경기는 비어 있다.
   */
  teamPlayers?: { teamId: string; players: ScrimPlayerTotal[] }[];
  /** 제한시간 뒤 — 자동 확정 시각과 「마지막 판 끝남」 누른 팀 */
  finish?: { finishedTeamIds: string[]; finalizeAt: string } | null;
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
  // 방 정보는 서버에서 직접 받는다. 예전에는 로비 스토어의 방에만 기댔는데,
  //  - 경매·드래프트 화면은 로비 연결을 끊으며 방을 비워서, 그 길로 오거나
  //    새로고침하면 방이 없어 방장도 방장으로 인식되지 않았고
  //    (「아직 스크림이 시작되지 않았습니다」에서 시작 버튼 없이 멈춤),
  //  - 로비에서 곧장 넘어온 경우(자동 밸런스·자유 팀 선택)에는 로비를 떠난 뒤
  //    갱신이 멈춘 옛 방(편성 전 팀·상태)을 그대로 썼다.
  // 스토어의 방은 응답이 오기 전 잠깐 보여줄 값으로만 쓴다.
  const storeRoom = useLobbyStore((state) => state.room);
  const roomQuery = useQuery({
    queryKey: ["scrim-room", roomId],
    queryFn: () => roomApi.getRoom(roomId),
    enabled: !!roomId,
    staleTime: 10_000,
    // 방장이 종료하면 방이 「대기」로 돌아간다. 스크림 소켓으로는 그 알림이
    // 오지 않아서, 진행 중에는 15초마다 방 상태를 다시 본다.
    // 결과 화면(COMPLETED)에서는 누가 먼저 로비로 돌렸는지 5초마다 본다.
    refetchInterval: (query) => {
      const status = (query.state.data as { status?: string } | undefined)
        ?.status;
      if (status === "IN_PROGRESS") return 15_000;
      if (status === "COMPLETED") return 5_000;
      return false;
    },
  });
  // 직접 불러온 방도 스토어의 방과 같은 모양이다(같은 서버 응답)
  const room: typeof storeRoom =
    (roomQuery.data as typeof storeRoom | undefined) ??
    (storeRoom?.id === roomId ? storeRoom : null);

  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState(false);
  const [editingRound, setEditingRound] = useState<number | null>(null);
  // 자동 수집은 커스텀 매치 판별이 실측되기 전까지 서버에서 꺼둔다.
  const [collectorEnabled, setCollectorEnabled] = useState(false);
  const [ruleOpen, setRuleOpen] = useState(false);
  // 처음 값은 한 번만 잡는다(초기값 함수) — 이후엔 1초 타이머가 갱신한다
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const isHost = !!user && !!room && room.hostId === user.id;
  const isKillMatch = room?.pubgGameMode === "KILL_MATCH";
  const winRule = room?.killMatchWinRule ?? "TARGET_OR_TIME";
  // 벽킬내기(협동) — 팀끼리 겨루지 않으므로 「킬내기」·승패 문구를 쓰지 않는다
  const isCoop = isKillMatch && winRule === "COOP";
  // 방 종류에 맞춰 「벽킬내기 종료」·「킬내기 종료」·「스크림 종료」
  const modeName = isCoop ? "벽킬내기" : isKillMatch ? "킬내기" : "스크림";
  const endLabel = `${modeName} 종료`;
  // 「목표 20점 선착 · 제한 60분」처럼 한 줄로
  const winRuleText = isCoop
    ? `벽킬내기 · 모든 스쿼드 합산 ${room?.killMatchTargetPoints ?? 20}점 · 제한 ${room?.killMatchDurationMinutes ?? 60}분 안에 채우면 성공, 못 채우면 벌칙`
    : winRule === "TIME"
      ? `진행시간 ${room?.killMatchDurationMinutes ?? 60}분 · 끝났을 때 점수가 높은 팀 승리`
      : winRule === "TARGET"
        ? `목표 ${room?.killMatchTargetPoints ?? 20}점 먼저 달성한 팀 승리 · 시간 제한 없음(최대 6시간)`
        : `목표 ${room?.killMatchTargetPoints ?? 20}점 먼저 달성한 팀 승리 · 제한 ${room?.killMatchDurationMinutes ?? 60}분(그때까지 못 채우면 점수로)`;

  const roomStatus = (roomQuery.data as { status?: string } | undefined)
    ?.status;

  /**
   * 길게 눌러 종료 — 진행 중이면 중단, 확정까지 끝났으면 대기실로 복귀.
   * 다른 진행 화면(경매·드래프트·대진표)과 같은 버튼이다.
   */
  const handleEnd = async () => {
    if (!room) return;
    setEnding(true);
    try {
      if (room.status === "COMPLETED") await roomApi.returnToLobby(roomId);
      else await roomApi.abortToLobby(roomId);
      addToast(`${endLabel} — 대기실로 돌아갑니다.`, "success");
      // 남겨 둔 로비 연결은 「진행 중」 상태라 버리고 새로 연결한다
      useLobbyStore.getState().disconnect({ skipLeave: true });
      router.push(`${gamePrefix}/tournaments/${roomId}/lobby`);
    } catch (err: any) {
      addToast(
        err?.response?.data?.message || `${endLabel}에 실패했습니다.`,
        "error",
      );
      setEnding(false);
    }
  };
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
  const scrimDone = scrim?.status === "COMPLETED";

  // 방이 대기실로 돌아갔으면 모두 로비로 보낸다 — 방장이 종료했거나,
  // 결과 화면 카운트다운이 끝나 누군가 먼저 돌려놓은 경우다.
  // (직접 돌린 사람은 handleEnd·returnAfterResult 에서 바로 이동한다)
  useEffect(() => {
    if (roomStatus !== "WAITING" || ending) return;
    addToast(
      scrimDone
        ? "결과 보기 시간이 끝나 로비로 이동합니다."
        : `방장이 ${endLabel}했습니다. 로비로 이동합니다.`,
      scrimDone ? "info" : "warning",
    );
    useLobbyStore.getState().disconnect({ skipLeave: true });
    router.push(`${gamePrefix}/tournaments/${roomId}/lobby`);
  }, [
    roomStatus,
    ending,
    scrimDone,
    endLabel,
    addToast,
    router,
    gamePrefix,
    roomId,
  ]);

  /**
   * 결과 화면 카운트다운이 끝나면(또는 「지금 로비로」) 방을 대기실로 돌린다.
   * 넥서스 결과 화면과 같다 — 방장이 아니어도 참가자면 누구나 돌릴 수 있고,
   * 여럿이 동시에 불러도 서버가 두 번째부터는 성공으로 넘긴다.
   */
  const returnAfterResult = useCallback(async () => {
    if (ending) return;
    setEnding(true);
    try {
      await roomApi.returnToLobby(roomId);
    } catch {
      /* 이미 다른 사람이 돌렸거나 방 상태가 바뀌었어도 이동은 계속한다 */
    }
    useLobbyStore.getState().disconnect({ skipLeave: true });
    router.push(`${gamePrefix}/tournaments/${roomId}/lobby`);
  }, [ending, roomId, router, gamePrefix]);

  /** 결과 화면에서 「나가기」 — 방을 떠나 내전 목록으로 (넥서스 결과 화면과 같다) */
  const leaveAfterResult = useCallback(async () => {
    if (ending) return;
    setEnding(true);
    try {
      await roomApi.leaveRoom(roomId);
    } catch {
      /* 이미 나갔거나 방이 정리됐어도 이동은 계속한다 */
    }
    useLobbyStore.getState().disconnect({ skipLeave: true });
    router.push(`${gamePrefix}/tournaments`);
  }, [ending, roomId, router, gamePrefix]);
  // 방 정보가 오기 전에 설정 화면을 그리면 경기 모드가 기본값(배틀로얄)으로 잡힌다
  const loading = scrimQuery.isLoading || (!room && roomQuery.isLoading);
  useEffect(() => {
    if (scrimQuery.isError)
      addToast("스크림 정보를 불러오지 못했습니다.", "error");
  }, [scrimQuery.isError, addToast]);
  // 처리 뒤·소켓 알림 뒤 새로고침 — 예전 이름 그대로 둔다
  const refetchScrim = scrimQuery.refetch;
  const refetchRoom = roomQuery.refetch;
  const load = useCallback(async () => {
    // 팀·방 상태도 함께 다시 받는다 (경기 시작·완료로 바뀐다)
    await Promise.all([refetchScrim(), refetchRoom()]);
  }, [refetchScrim, refetchRoom]);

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
    socket.on("scrim-updated", refresh);
    socket.on("scrim-completed", refresh);
    return () => {
      socket.emit("leave-scrim", { roomId });
      disconnectScrimSocket();
    };
  }, [roomId, load]);

  const handleCreate = async (rule: PubgPointRule, totalRounds: number) => {
    setBusy(true);
    try {
      await scrimApi.createScrim(roomId, { totalRounds, pointRule: rule });
      await load();
    } catch (err: any) {
      addToast(
        err?.response?.data?.message ||
          `${isCoop ? "벽킬내기를" : "스크림을"} 시작하지 못했습니다.`,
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

  // 팀장 「마지막 판 끝남」 — 모든 팀이 누르면 20분 더 받아 보고 자동 확정된다
  const handleFinished = async () => {
    if (
      !window.confirm(
        "우리 팀이 제한시간 안에 시작한 판이 모두 끝났나요? 아직 진행 중인 판이 있는데 누르면, 그 판은 확정 뒤에 들어와 빠질 수 있습니다.",
      )
    )
      return;
    setBusy(true);
    try {
      await scrimApi.markFinished(roomId);
      addToast("마지막 판 끝남을 알렸습니다.", "success");
      await load();
    } catch (err: any) {
      addToast(err?.response?.data?.message || "알리지 못했습니다.", "error");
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
        `${modeName}${isKillMatch ? "를" : "을"} 확정했습니다.`,
        "success",
      );
      await load();
    } catch (err: any) {
      addToast(err?.response?.data?.message || "확정하지 못했습니다.", "error");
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
        killMatchRuleText={winRuleText}
        coop={isCoop}
        killMatchRule={
          isKillMatch
            ? killMatchPointRule(winRule, {
                killPoints: room?.killMatchKillPoints,
                chickenPoints: room?.killMatchChickenPoints,
                sanhokChickenPoints: room?.killMatchSanhokChickenPoints,
              })
            : null
        }
        players={(room?.participants ?? [])
          .filter((p) => p.role !== "SPECTATOR")
          .map((p) => ({
            userId: p.userId,
            username: p.username,
            teamId: p.teamId ?? null,
          }))}
        teams={room?.teams ?? []}
        configuredRounds={room?.battleRoyaleRounds ?? 3}
        onCreate={handleCreate}
        // 진행 중에는 로비로 갈 일이 없다 — 방장만 길게 눌러 종료로 대기실에 돌아간다
        onEnd={handleEnd}
        ending={ending}
        endLabel={endLabel}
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
  // 내가 속한 팀 — 수기 결과는 자기 팀 것만 적고 지운다(방장은 모든 팀)
  const myTeamId =
    (
      teams as {
        id: string;
        members?: { userId?: string; user?: { id?: string } }[];
      }[]
    ).find((team) =>
      team.members?.some(
        (member) => !!user && (member.userId ?? member.user?.id) === user.id,
      ),
    )?.id ?? null;
  // 내가 팀장인 팀 — 제한시간 뒤 「마지막 판 끝남」을 누를 수 있다
  const myCaptainTeamId =
    (teams as { id: string; captainId?: string | null }[]).find(
      (team) => !!user && team.captainId === user.id,
    )?.id ?? null;
  const runningRound = scrim.rounds.find(
    (round) => round.status === "IN_PROGRESS",
  );
  const nextPending = scrim.rounds.find((round) => round.status === "PENDING");
  const roundStatus = isTimed
    ? completedRounds > 0
      ? {
          message: `${completedRounds}판 기록됨 · 지금 총점입니다`,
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

  // 킬내기 머리글 한 줄: 승부 방식 · 점수 규칙 · 집계 방식
  const killPts = (value: number) => (value > 0 ? `+${value}` : `${value}`);
  const coopRule = isCoop;
  // 맵별 치킨·사람별 감점·탑텐 면제가 있는 점수표 — 서버가 시작 뒤 규칙 변경과
  // PUBG 자동 수집 판의 수정을 거절한다(400). 누를 수 없는 버튼은 아예 띄우지 않는다.
  const detailedRule = needsDetailedPoints(scrim.pointRule);
  const killMatchRuleLine = coopRule
    ? [
        `벽킬내기 · 모두 합쳐 목표 ${scrim.targetPoints ?? room?.killMatchTargetPoints ?? 20}점 · 제한 ${room?.killMatchDurationMinutes ?? 60}분`,
        ...pointRuleChips(scrim.pointRule),
        "1분마다 전적 자동 집계",
      ].join(" · ")
    : [
        winRule === "TIME"
          ? `진행시간 ${room?.killMatchDurationMinutes ?? 60}분 · 끝났을 때 점수 높은 팀 승리`
          : winRule === "TARGET"
            ? `목표 ${scrim.targetPoints ?? room?.killMatchTargetPoints ?? 20}점 선착 · 시간 제한 없음`
            : `목표 ${scrim.targetPoints ?? room?.killMatchTargetPoints ?? 20}점 선착 · 제한 ${room?.killMatchDurationMinutes ?? 60}분`,
        `킬 ${killPts(scrim.pointRule.killPoints)}`,
        (scrim.pointRule.deathPoints ?? 0) !== 0
          ? `사망 ${killPts(scrim.pointRule.deathPoints ?? 0)}`
          : null,
        `치킨 ${killPts(scrim.pointRule.placementPoints[0] ?? 0)}`,
        scrim.pointRule.chickenPointsByMap?.[PUBG_SANHOK_MAP] !== undefined
          ? `사녹 치킨 ${killPts(scrim.pointRule.chickenPointsByMap[PUBG_SANHOK_MAP])}`
          : null,
        "1분마다 전적 자동 집계",
      ]
        .filter(Boolean)
        .join(" · ");

  return (
    <div
      className={`flex-grow px-5 py-8 sm:px-6 md:py-10 lg:px-8 ${scrimDone && roomStatus === "COMPLETED" ? "pb-44" : ""}`}
    >
      <div
        className={`mx-auto space-y-6 ${isTimed ? "max-w-[80rem]" : "max-w-5xl"}`}
      >
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            {/* 진행 단계는 따로 한 줄(상자)을 차지하던 것을 「킬내기」 옆 작은 줄로 줄였다 */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <p className="text-sm font-semibold text-accent-primary">
                {coopRule
                  ? "벽킬내기"
                  : isKillMatch
                    ? "킬내기"
                    : "배틀로얄 스크림"}
              </p>
              <ScrimFlowStepper
                mode={room?.pubgGameMode ?? "BATTLE_ROYALE"}
                currentStep={getScrimFlowStep(
                  scrim,
                  room?.pubgGameMode ?? "BATTLE_ROYALE",
                  completedRounds,
                  runningRound,
                  now,
                )}
              />
            </div>
            <h1 className="mt-1 text-2xl font-bold text-text-primary">
              {room?.name ?? "스크림"}
            </h1>
            <p className="mt-1 break-keep text-sm text-text-secondary">
              {/* 벽킬내기는 팀장 준비 단계(마감 시각이 아직 없음)에도 협동 문구로 — 「선착」을 쓰지 않는다 */}
              {scrim.cutoffAt || coopRule ? (
                killMatchRuleLine
              ) : (
                <>
                  {scrim.cutoffAt
                    ? `${completedRounds}경기 자동 집계`
                    : `${completedRounds}/${scrim.totalRounds} 라운드 완료`}{" "}
                  · {room?.pubgGameMode === "KILL_MATCH" ? "치킨" : "1위"}{" "}
                  {scrim.pointRule.placementPoints[0] ?? 0}점 · 킬{" "}
                  {scrim.pointRule.killPoints}점
                  {(scrim.pointRule.deathPoints ?? 0) !== 0 &&
                    ` · 사망 ${scrim.pointRule.deathPoints}점`}
                  {scrim.targetPoints
                    ? ` · 목표 ${scrim.targetPoints}점 선착`
                    : ""}
                </>
              )}
            </p>
          </div>
          {/* 폰에서는 버튼 셋이 한 줄에 안 들어가 화면을 옆으로 밀었다 — 줄을 바꾼다 */}
          <div className="flex flex-wrap items-center gap-2">
            {/* 결과 단계에서는 길게 눌러 종료가 필요 없다 — 아래 띠의 「로비로 돌아가기」·「나가기」로 */}
            {isHost && !scrimDone && (
              <HoldToEndButton
                onConfirm={handleEnd}
                isBusy={ending}
                label={`길게 눌러 ${endLabel}`}
                shortLabel={endLabel}
                title={`1초 동안 누르고 있으면 ${endLabel}하고 대기실로 돌아갑니다. 확정하지 않은 기록은 남지 않습니다.`}
              />
            )}
            {isHost && scrim.status !== "COMPLETED" && (
              <>
                {/* 상세 점수표는 시작한 뒤 바꿀 수 없다(서버가 거절) — 버튼을 숨긴다 */}
                {!detailedRule && (
                  <Button
                    variant="ghost"
                    onClick={() => setRuleOpen((open) => !open)}
                  >
                    포인트 규칙
                  </Button>
                )}
                {/* 시간제 킬내기는 최종 집계가 끝나면 자동 확정된다 — 방장 확정 버튼이 없다 */}
                {!scrim.cutoffAt && (
                  <Button onClick={handleComplete} disabled={busy}>
                    <Flag className="mr-1.5 h-4 w-4" />
                    {modeName} 확정
                  </Button>
                )}
              </>
            )}
          </div>
        </header>

        {ruleOpen && isHost && !detailedRule && (
          <Card>
            <CardHeader>
              <CardTitle>포인트 규칙 변경</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <p className="text-xs text-text-tertiary">
                이미 입력된 라운드 결과의 점수도 함께 다시 계산됩니다.
              </p>
              {PUBG_POINT_RULE_PRESETS.map((option) => (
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

        {scrimDone && roomStatus === "COMPLETED" && (
          <ResultReturnCountdown
            seconds={RESULT_RETURN_SECONDS}
            busy={ending}
            onExpire={returnAfterResult}
            onLeave={leaveAfterResult}
          />
        )}
        {/* 킬내기는 현황 장 맨 위 카드가 최종 결과를 보여주므로 시상대를 겹쳐 띄우지 않는다 */}
        {!scrim.ready && !isTimed && <FinalResultSummary scrim={scrim} />}
        {/* 킬내기: 현황·팀원 기록·매치 기록·점수 추이를 좌우로 넘기는 화면 */}
        {/* 판 끝나자마자 수기 입력 — PUBG 기록(10~15분 뒤)이 오면 그 값으로 바뀐다 */}
        {!scrim.ready &&
          isTimed &&
          scrim.status === "IN_PROGRESS" &&
          (myTeamId || isHost) && (
            <ProvisionalEntry
              roomId={roomId}
              teams={teams}
              myTeamId={myTeamId}
              isHost={isHost}
              coop={coopRule}
              onSaved={load}
            />
          )}
        {/* 제한시간 뒤 팀장에게만 — 「마지막 판 끝남」 */}
        {!scrim.ready &&
          isTimed &&
          myCaptainTeamId &&
          scrim.finish &&
          !scrim.finish.finishedTeamIds.includes(myCaptainTeamId) && (
            <div className="m-keep-border flex flex-col gap-3 rounded-lg border border-accent-primary/40 bg-accent-primary/[0.07] p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="break-keep text-sm text-text-secondary">
                제한시간이 끝났습니다. 우리 팀이 시간 안에 시작한 판이 모두
                끝났으면 눌러주세요. 모든 팀이 누르면 20분 뒤, 아니면 종료 60분
                뒤 자동으로 확정됩니다.
              </p>
              <Button
                onClick={handleFinished}
                disabled={busy}
                className="whitespace-nowrap"
              >
                마지막 판 끝남
              </Button>
            </div>
          )}
        {!scrim.ready && isTimed && (
          <KillMatchBoard
            scrim={scrim}
            teams={teams}
            now={now}
            winRule={winRule}
            collectorEnabled={collectorEnabled}
            canEdit={isHost && scrim.status !== "COMPLETED"}
            onRemoveProvisional={
              scrim.status === "IN_PROGRESS"
                ? async (teamId, roundNumber) => {
                    if (!isHost && teamId !== myTeamId) {
                      addToast(
                        "자기 팀 수기 결과만 지울 수 있습니다.",
                        "error",
                      );
                      return;
                    }
                    if (!window.confirm("이 수기 결과를 지울까요?")) return;
                    try {
                      await scrimApi.removeProvisional(roomId, roundNumber);
                      await load();
                    } catch (err: any) {
                      addToast(
                        err?.response?.data?.message || "지우지 못했습니다.",
                        "error",
                      );
                    }
                  }
                : undefined
            }
            editingRound={editingRound}
            onEditRound={setEditingRound}
            renderEditor={(roundNumber) => {
              const round = scrim.rounds.find(
                (r) => r.roundNumber === roundNumber,
              );
              if (!round) return null;
              // PUBG 자동 수집 판 + 상세 점수표는 서버가 수정을 거절한다 — 편집기를 열지 않는다
              if (detailedRule && round.pubgMatchId) return null;
              return (
                <RoundResultForm
                  key={round.id}
                  roomId={roomId}
                  roundNumber={round.roundNumber}
                  teams={teams.filter((team) =>
                    round.results.some((result) => result.teamId === team.id),
                  )}
                  pointRule={scrim.pointRule}
                  existing={round.results}
                  existingMatchId={round.pubgMatchId}
                  onSubmitted={async () => {
                    setEditingRound(null);
                    await load();
                  }}
                />
              );
            }}
          />
        )}
        {!scrim.ready && !isTimed && (
          <TeamPlayerScores scrim={scrim} teams={teams} />
        )}
        {!scrim.ready && !isTimed && (
          <Leaderboard
            scrim={scrim}
            lastRoundIndex={lastRoundIndex}
            teams={teams}
          />
        )}
        {/* 표가 정본이고 그림은 흐름을 읽는 용도라 표 뒤에 둔다. */}
        {!scrim.ready && !isTimed && (
          <ScrimProgressChart
            rounds={scrim.rounds}
            leaderboard={scrim.leaderboard}
          />
        )}
        {!isTimed && (
          <Card>
            <CardHeader>
              <CardTitle>라운드</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {scrim.rounds.map((round) => (
                <RoundRow
                  key={round.id}
                  round={round}
                  isHost={isHost && scrim.status !== "COMPLETED"}
                  busy={busy}
                  canCollect={collectorEnabled && !scrim.cutoffAt}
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

/** 방의 팀과 팀원 — 구성원 칸의 틀(기록 전에도 4명이 보이게)을 여기서 잡는다 */
type ScrimRoomTeam = {
  id: string;
  name: string;
  members?: {
    id: string;
    userId?: string;
    user?: { id?: string; username?: string; nickname?: string };
  }[];
};

/**
 * 구성원 한 줄 — 이름, 개인 점수, 킬·어시·사망, 딜량.
 * 아직 기록이 없으면 0으로 두고 「기록 대기」로 적는다.
 */
function PlayerScoreRow({
  name,
  pubgName,
  player,
}: {
  name: string;
  /** 경기 당시 배그 닉네임. 사이트 이름과 다를 때만 옆에 적는다 */
  pubgName?: string;
  player: ScrimPlayerTotal | null;
}) {
  const points = player?.points ?? 0;
  return (
    <li className="flex items-center justify-between gap-3 rounded-lg bg-bg-primary/50 px-3 py-2">
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-text-primary">
          {name}
          {pubgName && pubgName !== name && (
            <span className="ml-1.5 text-xs font-normal text-text-tertiary">
              {pubgName}
            </span>
          )}
        </span>
        <span className="block whitespace-nowrap text-[11px] text-text-tertiary">
          {player
            ? `${player.kills}킬 · ${player.assists}어시 · ${player.deaths}사망 · 딜 ${player.damage.toLocaleString()}`
            : "0킬 · 0어시 · 0사망 · 기록 대기"}
        </span>
      </span>
      <span
        className={`whitespace-nowrap text-sm font-black tabular-nums ${
          !player
            ? "text-text-tertiary"
            : points < 0
              ? "text-accent-danger"
              : "text-accent-primary"
        }`}
      >
        {points > 0 ? `+${points}` : points}점
      </span>
    </li>
  );
}

/**
 * 팀별 구성원 점수.
 *
 * 팀 합계만 보면 누가 점수를 벌고 누가 깎았는지 알 수 없다. 순위대로 팀을 놓고
 * 그 안에서 개인 점수가 높은 순으로 적는다. 개인 점수는 킬·사망만 센다 —
 * 순위 점수(치킨 보너스)는 팀이 받는 것이라 나누지 않는다.
 *
 * 틀은 방의 팀원 명단으로 잡는다(한 스쿼드 4명). 첫 경기가 집계되기 전에도
 * 4명이 0점으로 보이고, 기록이 들어오면 그 사람 자리에 채워진다.
 */
function TeamPlayerScores({
  scrim,
  teams,
}: {
  scrim: Scrim;
  teams: ScrimRoomTeam[];
}) {
  const recordsByTeam = new Map(
    (scrim.teamPlayers ?? []).map((team) => [team.teamId, team.players]),
  );
  const membersByTeam = new Map(
    teams.map((team) => [team.id, team.members ?? []]),
  );
  const rows = scrim.leaderboard.filter((row) => !!row.teamId);
  if (rows.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>팀별 구성원 점수</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          {rows.map((row, index) => {
            const rank = index + 1;
            // 방 명단(4명)에 기록을 잇는다 — 킬내기 화면과 같은 함수
            const entries = mergeTeamMembers(
              membersByTeam.get(row.teamId!) ?? [],
              recordsByTeam.get(row.teamId!) ?? [],
            );
            return (
              <div
                key={row.teamId}
                className={`rounded-xl border p-3 ${
                  rank === 1 && scrim.rounds.length > 0
                    ? "border-accent-warning/50 bg-accent-warning/[0.08]"
                    : "border-bg-tertiary bg-bg-secondary/50"
                }`}
              >
                <div className="mb-2 flex items-baseline justify-between gap-2">
                  <p className="min-w-0 truncate font-bold text-text-primary">
                    <span className="mr-1.5 text-xs text-text-tertiary">
                      {scrim.rounds.length > 0 ? `${rank}위` : "대기"}
                    </span>
                    {row.teamName}
                  </p>
                  <p className="whitespace-nowrap text-sm font-black text-text-primary">
                    {row.totalPoints}점
                  </p>
                </div>
                <ul className="space-y-1.5">
                  {entries.map((entry) => (
                    <PlayerScoreRow
                      key={entry.key}
                      name={entry.name}
                      pubgName={entry.pubgName}
                      player={entry.player}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
        <p className="text-xs text-text-tertiary">
          개인 점수는 킬 {scrim.pointRule.killPoints}점
          {(scrim.pointRule.deathPoints ?? 0) !== 0 &&
            ` · 사망 ${scrim.pointRule.deathPoints}점`}
          으로 계산합니다. 순위 점수는 팀 점수에만 들어갑니다. 자동 집계한
          경기만 개인 기록이 있습니다.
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
        ) : ready.requiredCount > 0 &&
          ready.readyCount === ready.requiredCount ? (
          // 팀장이 전부 테스트 봇인 방 — 봇은 누를 수 없어 방장이 대신 시작한다
          // (방장이 아니면 서버가 거절한다)
          <Button className="w-full" disabled={busy} onClick={toggle}>
            경기 시작 (방장)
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
  now: number,
) {
  if (scrim.status === "COMPLETED") return 4;
  if (mode === "KILL_MATCH") {
    if (scrim.ready) return 1;
    // 판이 기록됐다고 「결과 검토」가 아니다 — 시간이 끝나거나 목표에 닿아
    // 마감이 지나야 검토 단계다. 그 전까지는 경기 중이다.
    return scrim.cutoffAt && now >= Date.parse(scrim.cutoffAt) ? 3 : 2;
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
      ? ["설정", "팀장 준비", "매치 진행", "결과 검토", "결과"]
      : ["설정", "라운드 시작", "경기 진행", "누적 순위", "결과"];
  // 상자 없이 작은 한 줄 — 머리글 「킬내기」 옆에 붙는다.
  // 폰(360px)에서는 지난·다음 단계 글자를 빼고 동그라미와 지금 단계 글자만 남긴다.
  return (
    <ol className="flex items-center gap-1.5" aria-label="스크림 진행 단계">
      {labels.map((label, index) => (
        <li
          key={label}
          className="flex items-center gap-1.5"
          aria-current={index === currentStep ? "step" : undefined}
        >
          <span
            className={
              index <= currentStep
                ? "flex h-5 w-5 items-center justify-center rounded-full bg-accent-primary text-[11px] font-bold text-accent-on"
                : "flex h-5 w-5 items-center justify-center rounded-full border border-bg-elevated text-[11px] font-bold text-text-tertiary"
            }
          >
            {index < currentStep ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              index + 1
            )}
          </span>
          <span
            className={`whitespace-nowrap text-xs ${
              index === currentStep
                ? "font-bold text-text-primary"
                : index < currentStep
                  ? "hidden font-semibold text-accent-primary sm:inline"
                  : "hidden text-text-tertiary sm:inline"
            }`}
          >
            {label}
          </span>
          {index < labels.length - 1 && (
            <span
              aria-hidden
              className={`h-px w-3 sm:w-5 ${index < currentStep ? "bg-accent-primary" : "bg-bg-elevated"}`}
            />
          )}
        </li>
      ))}
    </ol>
  );
}

/** 스크림 시작 전 — 라운드 수와 포인트표를 고른다. */
function ScrimSetup({
  configuredRounds,
  killMatchRuleText,
  coop,
  killMatchRule,
  players,
  teams,
  isHost,
  busy,
  mode,
  onCreate,
  onEnd,
  ending,
  endLabel,
}: {
  configuredRounds: number;
  /** 킬내기 승부 방식 한 줄 (방 설정에서) */
  killMatchRuleText: string;
  /** 벽킬내기(협동) — 점수표 대신 사람별 사망 감점을 고른다 */
  coop: boolean;
  /** 킬내기 — 방에서 정한 킬·치킨 점수로 만든 점수표. 킬내기가 아니면 null */
  killMatchRule: PubgPointRule | null;
  players: { userId: string; username: string; teamId: string | null }[];
  teams: { id: string; name: string }[];
  isHost: boolean;
  busy: boolean;
  mode: "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH";
  onCreate: (rule: PubgPointRule, totalRounds: number) => void;
  onEnd: () => void;
  ending: boolean;
  endLabel: string;
}) {
  const [preset, setPreset] = useState(() => defaultPresetKeyForMode(mode));
  // 벽킬내기 사람별 사망 감점(유저 ID → −1/−2/−3). 기본 −1 은 표에 넣지 않는다
  // 사람별로 적은 데스 감점(글자 그대로). 비워 두면 기본 1점
  const [deathByUser, setDeathByUser] = useState<Record<string, string>>({});
  const totalRounds = configuredRounds;
  // 킬내기 점수는 방 설정이 기준(서버도 방 값으로 다시 만든다). 벽킬내기만 사람별 감점을 더한다
  const rule: PubgPointRule = killMatchRule
    ? coop
      ? { ...killMatchRule, deathPointsByUser: parseDeathInputs(deathByUser) }
      : killMatchRule
    : (PUBG_POINT_RULE_PRESETS.find((p) => p.key === preset)?.rule ??
      defaultPointRuleForMode(mode));

  if (!isHost) {
    return (
      <div className="flex flex-1 items-center justify-center px-5 py-20">
        <EmptyState
          icon={Trophy}
          title={
            coop
              ? "아직 벽킬내기가 시작되지 않았습니다"
              : "아직 스크림이 시작되지 않았습니다"
          }
          description={
            coop
              ? "방장이 시작하면 매치별 결과와 모든 스쿼드 합산 점수가 표시됩니다."
              : "방장이 시작하면 경기별 결과와 누적 팀 순위가 표시됩니다."
          }
        />
      </div>
    );
  }

  return (
    <div className="flex-grow px-5 py-10">
      {/* 벽킬내기는 스쿼드별 칸을 옆으로 늘어놓아 한 화면에 들어오게 넓힌다 */}
      <div className={`mx-auto space-y-6 ${coop ? "max-w-5xl" : "max-w-2xl"}`}>
        <ScrimFlowStepper mode={mode} currentStep={0} />
        <header>
          <h1 className="text-2xl font-bold text-text-primary">
            {coop ? "벽킬내기 설정" : "스크림 설정"}
          </h1>
          <p className="mt-2 text-sm text-text-secondary">
            {mode === "KILL_MATCH"
              ? "시작 버튼을 누르면 제한시간이 흐르고, 참가 계정을 기준으로 경기 결과를 자동 수집합니다."
              : `모든 팀이 탈락 없이 ${totalRounds}판에 참가합니다. 매 판 킬·순위 점수를 합산하며 데스는 통계로 기록합니다.`}
          </p>
        </header>

        <Card>
          <CardContent className="space-y-5 pt-5">
            {/* 벽킬내기는 아래 칩에 규칙을 모아 보여 준다 */}
            {!coop && (
              <label className="block text-sm text-text-secondary">
                {mode === "KILL_MATCH"
                  ? `${killMatchRuleText} · 경기 수 제한 없음`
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
            )}

            {coop ? (
              <CoopRuleSetup
                ruleText={killMatchRuleText}
                rule={rule}
                players={players}
                teams={teams}
                deathByUser={deathByUser}
                onChange={setDeathByUser}
              />
            ) : killMatchRule ? (
              <div>
                <p className="text-sm text-text-secondary">포인트 규칙</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {pointRuleChips(killMatchRule).map((chip) => (
                    <span
                      key={chip}
                      className="rounded-md bg-bg-tertiary px-2 py-1 text-xs text-text-secondary"
                    >
                      {chip}
                    </span>
                  ))}
                </div>
                <p className="mt-1.5 text-xs text-text-tertiary">
                  점수는 방 설정에서 바꿉니다.
                </p>
              </div>
            ) : (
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
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <HoldToEndButton
                onConfirm={onEnd}
                isBusy={ending}
                label={`길게 눌러 ${endLabel}`}
                shortLabel={endLabel}
                title={`1초 동안 누르고 있으면 ${endLabel}하고 대기실로 돌아갑니다.`}
              />
              <Button
                onClick={() => onCreate(rule, totalRounds)}
                disabled={busy}
              >
                {coop ? "벽킬내기 시작" : "스크림 시작"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** 데스 감점 한 칸의 상한 */
const DEATH_PENALTY_MAX = 99;

/**
 * 데스 감점 칸에 친 글자를 0~99 정수 글자로 다듬는다.
 *
 * 예전에는 「1.5」→1, 「150」→99, 「-3」→3 으로 저장할 때 조용히 바뀌어, 칸에 보이는 값과
 * 실제 점수표가 달랐다. 치는 순간 숫자 아닌 글자를 지우고 99 를 넘으면 99 로 고쳐
 * 칸에 보이는 값이 곧 저장되는 값이 되게 한다. 빈 칸은 그대로 빈 칸(기본 1점).
 */
function sanitizeDeathInput(raw: string) {
  const digits = raw.replace(/\D/g, "");
  if (digits === "") return "";
  return String(Math.min(DEATH_PENALTY_MAX, Number.parseInt(digits, 10)));
}

/**
 * 사람별 데스 감점 입력(글자)을 점수표로 바꾼다.
 * 칸에는 0~99 정수만 들어온다(sanitizeDeathInput). 빈 칸은 기본(1점)이라 표에서 빼고,
 * 「0」은 감점 없음으로 넣는다.
 */
function parseDeathInputs(inputs: Record<string, string>) {
  const out: Record<string, number> = {};
  for (const [userId, raw] of Object.entries(inputs)) {
    const text = sanitizeDeathInput(raw);
    if (text === "") continue;
    const value = Number.parseInt(text, 10);
    // −0 이 아니라 0 으로 — JSON 으로는 같지만 화면 비교에서 헷갈리지 않게
    out[userId] = value === 0 ? 0 : -value;
  }
  return out;
}

/** 점수표를 짧은 칩 글자로 — 「킬 +1」「치킨 +12 · 사녹 +10」「사망 −3」 */
function pointRuleChips(rule: PubgPointRule): string[] {
  const sanhok = rule.chickenPointsByMap?.[PUBG_SANHOK_MAP];
  const chicken = rule.placementPoints[0] ?? 0;
  return [
    `킬 +${rule.killPoints}`,
    sanhok !== undefined
      ? `치킨 +${chicken} · 사녹 +${sanhok}`
      : `치킨 +${chicken}`,
    // 빈 표({})는 모두 기본값이라 「사람별」로 적지 않는다
    rule.deathPointsByUser && Object.keys(rule.deathPointsByUser).length > 0
      ? `사망 사람별 감점(기본 ${rule.deathPoints ?? 0})`
      : `사망 ${rule.deathPoints ?? 0}`,
    ...(rule.top10SurvivorNoDeathPenalty
      ? ["개인 생존 10명 안 사망은 감점 없음"]
      : []),
  ];
}

/**
 * 벽킬내기 시작 전 — 규칙 요약과 사람별 데스 감점.
 *
 * 잘하는 사람일수록 죽으면 더 깎는 밸런스 규칙이라 방장이 사람마다 숫자로 적는다.
 * 비워 두면 1점. 스쿼드별 칸을 옆으로 늘어놓아(PC 3칸) 스크롤 없이 한 화면에 보이게 했다.
 * 시작한 뒤에는 바꿀 수 없다(서버가 막는다).
 */
function CoopRuleSetup({
  ruleText,
  rule,
  players,
  teams,
  deathByUser,
  onChange,
}: {
  ruleText: string;
  rule: PubgPointRule;
  players: { userId: string; username: string; teamId: string | null }[];
  teams: { id: string; name: string }[];
  deathByUser: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) {
  // 방의 팀 순서대로 묶는다. 팀이 없는 사람은 맨 뒤 「팀 없음」 칸
  const groups = [
    ...teams.map((team) => ({
      key: team.id,
      name: team.name,
      players: players.filter((player) => player.teamId === team.id),
    })),
    {
      key: "none",
      name: "팀 없음",
      players: players.filter(
        (player) =>
          !player.teamId || !teams.some((team) => team.id === player.teamId),
      ),
    },
  ].filter((group) => group.players.length > 0);

  return (
    <div className="space-y-4">
      <div>
        <p className="break-keep text-sm font-semibold text-text-primary">
          {ruleText}
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {[
            ...pointRuleChips(rule),
            "모든 스쿼드 합산",
            ...COOP_KILL_MATCH_NOTES,
          ].map((chip) => (
            <span
              key={chip}
              className="rounded-md bg-bg-tertiary px-2 py-1 text-xs text-text-secondary"
            >
              {chip}
            </span>
          ))}
        </div>
      </div>
      <div>
        <p className="text-sm font-semibold text-text-primary">
          데스 감점{" "}
          <span className="font-normal text-text-tertiary">
            · 죽으면 깎을 점수(0~99) · 비우면 1점 · 0은 감점 없음
          </span>
        </p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {groups.map((group) => (
            <div
              key={group.key}
              className="m-keep-border rounded-lg border border-bg-tertiary p-2.5"
            >
              <p className="mb-1.5 truncate text-xs font-bold text-text-tertiary">
                {group.name}
              </p>
              <div className="space-y-1">
                {group.players.map((player) => (
                  <label
                    key={player.userId}
                    className="flex items-center gap-2"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm text-text-primary">
                      {player.username}
                    </span>
                    <span className="text-sm font-bold text-text-tertiary">
                      −
                    </span>
                    {/*
                      type="number" 는 「1.5」「-3」「1e2」를 받아 주고 값을 비워 돌려주기도 해서
                      글자 칸으로 두고 직접 거른다 — 0~99 정수만 남는다.
                    */}
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={3}
                      autoComplete="off"
                      placeholder="1"
                      aria-label={`${player.username} 데스 감점 (0~99)`}
                      value={deathByUser[player.userId] ?? ""}
                      onChange={(event) =>
                        onChange({
                          ...deathByUser,
                          [player.userId]: sanitizeDeathInput(
                            event.target.value,
                          ),
                        })
                      }
                      className="h-8 w-14 rounded-md bg-bg-tertiary px-2 text-center text-sm font-bold tabular-nums text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-accent-primary"
                    />
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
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
  if (delta === 0) {
    return <span className="ml-1 text-[10px] text-text-tertiary">–</span>;
  }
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

function Leaderboard({
  scrim,
  lastRoundIndex,
  teams,
}: {
  scrim: Scrim;
  lastRoundIndex: number;
  teams: {
    id: string;
    name: string;
    members?: { id: string; user?: { username?: string; nickname?: string } }[];
  }[];
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const before = previousRanks(scrim, lastRoundIndex);
  const teamMembers = new Map(
    teams.map((team) => [team.id, team.members ?? []]),
  );
  const teamPlayers = new Map(
    (scrim.teamPlayers ?? []).map((team) => [team.teamId, team.players]),
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>누적 리더보드</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-sm">
            <thead>
              <tr className="border-b border-bg-tertiary text-left text-xs text-text-tertiary">
                <th className="py-2 pr-3">#</th>
                <th className="py-2 pr-3">팀</th>
                {scrim.rounds.map((round, i) => (
                  <th
                    key={round.id}
                    className={`py-2 pr-3 text-center ${i === lastRoundIndex ? "text-accent-primary" : ""}`}
                  >
                    {round.roundNumber}R
                  </th>
                ))}
                <th className="py-2 pr-3 text-right">킬</th>
                <th className="py-2 pr-3 text-right">데스</th>
                <th className="py-2 text-right">총점</th>
              </tr>
            </thead>
            <tbody>
              {scrim.leaderboard.map((row, index) => {
                const key = row.teamId ?? row.teamName;
                const members = teamMembers.get(row.teamId ?? "") ?? [];
                const isOpen = expanded === key;
                return (
                  <Fragment key={key}>
                    <tr className="border-b border-bg-tertiary/50">
                      <td className="py-2.5 pr-3 font-bold text-text-tertiary">
                        {index + 1}
                        <RankDelta
                          delta={
                            before.size === 0
                              ? null
                              : (before.get(key) ?? index + 1) - (index + 1)
                          }
                        />
                      </td>
                      <td className="py-2.5 pr-3">
                        <button
                          type="button"
                          onClick={() => setExpanded(isOpen ? null : key)}
                          aria-expanded={isOpen}
                          className="text-left font-semibold text-text-primary hover:text-accent-primary"
                        >
                          {row.teamName}
                          <span className="ml-2 text-xs text-text-tertiary">
                            {isOpen ? "접기" : "팀원 보기"}
                          </span>
                        </button>
                        {row.wins > 0 && (
                          <Badge variant="primary" className="ml-2">
                            치킨 {row.wins}회
                          </Badge>
                        )}
                      </td>
                      {row.roundPoints.map((points, i) => (
                        <td
                          key={i}
                          className={`py-2.5 pr-3 text-center ${i === lastRoundIndex ? "font-bold text-accent-primary" : "text-text-secondary"}`}
                        >
                          {points === null ? "–" : points}
                        </td>
                      ))}
                      <td className="py-2.5 pr-3 text-right text-text-secondary">
                        {row.totalKills}
                      </td>
                      <td className="py-2.5 pr-3 text-right text-text-secondary">
                        {row.totalDeaths}
                      </td>
                      <td className="py-2.5 text-right font-black">
                        {row.totalPoints}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-bg-tertiary">
                        <td
                          colSpan={scrim.rounds.length + 5}
                          className="bg-bg-primary p-3"
                        >
                          {(teamPlayers.get(row.teamId ?? "")?.length ?? 0) >
                          0 ? (
                            <ul className="grid gap-2 sm:grid-cols-2">
                              {teamPlayers
                                .get(row.teamId ?? "")!
                                .map((player) => (
                                  <PlayerScoreRow
                                    key={player.playerId}
                                    name={player.playerName}
                                    player={player}
                                  />
                                ))}
                            </ul>
                          ) : (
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
                                      개인 기록 없음
                                    </span>
                                  </div>
                                ))
                              ) : (
                                <p className="px-2 py-3 text-xs text-text-tertiary">
                                  팀원 정보가 아직 없습니다.
                                </p>
                              )}
                            </div>
                          )}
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
          팀 행을 클릭하면 팀원별 킬·어시·사망·딜량이 펼쳐집니다. 자동 집계한
          경기만 개인 기록이 있습니다.
        </p>
      </CardContent>
    </Card>
  );
}

function RoundRow({
  round,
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
        <div className="flex items-center gap-2">
          <span className="font-bold text-text-primary">
            {round.roundNumber} 라운드
          </span>
          <Badge
            variant={round.status === "COMPLETED" ? "primary" : "secondary"}
          >
            {statusLabel}
          </Badge>
          {round.pubgMatchId && (
            <span className="text-[11px] text-text-tertiary">
              매치 {round.pubgMatchId.slice(0, 12)}…
            </span>
          )}
          {round.resultSource && (
            <span className="text-[11px] text-text-tertiary">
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
        <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
          {round.results.map((result) => (
            <div
              key={`${result.teamId ?? result.teamName}`}
              className="flex items-center justify-between rounded-lg bg-bg-tertiary/50 px-3 py-1.5 text-xs"
            >
              <span className="truncate text-text-primary">
                <span className="mr-2 font-bold text-text-tertiary">
                  {result.placement}위
                </span>
                {result.teamName}
              </span>
              <span className="flex items-center gap-2 text-text-secondary">
                <Crosshair className="h-3 w-3" />
                {result.kills}
                {result.deaths > 0 && (
                  <span className="text-text-tertiary">
                    <Skull className="mr-0.5 inline h-3 w-3" />
                    {result.deaths}
                  </span>
                )}
                <span className="font-bold text-accent-primary">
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

/** 결과 화면을 보여 주는 시간 — 킬내기는 볼 장이 넷이라 넥서스(30초)보다 길게 60초 */
const RESULT_RETURN_SECONDS = 60;

/**
 * 「N초 후 로비로 돌아갑니다」 띠.
 * 이 띠가 처음 그려진 때부터 센다 — 결과를 늦게 연 사람도 끝까지 본다.
 * 시간이 다 되거나 「로비로 돌아가기」를 누르면 onExpire, 「나가기」는 onLeave.
 */
function ResultReturnCountdown({
  seconds,
  busy,
  onExpire,
  onLeave,
}: {
  seconds: number;
  busy: boolean;
  onExpire: () => void;
  onLeave: () => void;
}) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const timer = setInterval(
      () => setLeft((prev) => Math.max(0, prev - 1)),
      1000,
    );
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (left === 0) onExpire();
  }, [left, onExpire]);

  // 화면 아래 가운데에 떠 있다 — 탭을 넘기거나 내려 봐도 늘 보인다.
  // 바깥 층은 클릭을 통과시키고 안쪽 상자만 누를 수 있다.
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="m-keep-border m-no-bleed pointer-events-auto w-full max-w-md rounded-2xl border border-bg-elevated bg-bg-secondary/95 px-4 py-3 shadow-2xl backdrop-blur">
        <p className="break-keep text-center text-sm text-text-secondary">
          <span className="font-mono font-bold tabular-nums text-accent-primary">
            {left}초
          </span>{" "}
          후 모두 로비로 돌아갑니다
        </p>
        {/* 남은 시간 막대 */}
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-bg-tertiary">
          <div
            className="h-full rounded-full bg-accent-primary transition-[width] duration-1000 ease-linear"
            style={{ width: `${(left / seconds) * 100}%` }}
          />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button
            variant="leave"
            disabled={busy}
            onClick={onLeave}
            className="whitespace-nowrap"
          >
            나가기
          </Button>
          <Button
            disabled={busy}
            onClick={onExpire}
            className="whitespace-nowrap"
          >
            로비로 돌아가기
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * 킬내기 수기 결과 입력 — 판이 끝나자마자 순위·킬·사망을 적는다.
 *
 * PUBG 공개 API 는 판이 끝나고 10~15분 뒤에야 기록을 줘서, 그동안 점수가 멈춰
 * 보였다. 적은 값은 「수기 · 확인 대기」로 바로 점수에 오르고, PUBG 기록이 들어오면
 * 그 값으로 바뀐다. 끝까지 확인되지 않은 수기 결과는 확정 때 빠지고, 목표 선착·동점
 * 판정에는 쓰지 않는다(PUBG 기록 시각으로만 가린다).
 */
function ProvisionalEntry({
  roomId,
  teams,
  myTeamId,
  isHost,
  coop = false,
  onSaved,
}: {
  roomId: string;
  teams: { id: string; name: string }[];
  myTeamId: string | null;
  isHost: boolean;
  /** 벽킬내기 — 수기 점수가 어림값이라는 안내를 붙인다 */
  coop?: boolean;
  onSaved: () => Promise<unknown> | void;
}) {
  const { addToast } = useToast();
  const [teamId, setTeamId] = useState(myTeamId ?? teams[0]?.id ?? "");
  const [placement, setPlacement] = useState("");
  const [kills, setKills] = useState("");
  const [deaths, setDeaths] = useState("0");
  const [saving, setSaving] = useState(false);
  const valid =
    /^\d+$/.test(placement) &&
    Number(placement) >= 1 &&
    Number(placement) <= 100 &&
    /^\d+$/.test(kills) &&
    Number(kills) <= 100;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    setSaving(true);
    try {
      await scrimApi.addProvisional(roomId, {
        // 방장이 다른 팀을 고른 경우만 팀을 보낸다 — 팀원은 서버가 내 팀으로 잡는다
        ...(isHost && teamId !== myTeamId ? { teamId } : {}),
        placement: Number(placement),
        kills: Number(kills),
        deaths: Number(deaths),
      });
      addToast(
        "수기 결과를 올렸습니다. PUBG 기록이 오면 그 값으로 바뀝니다.",
        "success",
      );
      setPlacement("");
      setKills("");
      setDeaths("0");
      await onSaved();
    } catch (err: any) {
      addToast(err?.response?.data?.message || "올리지 못했습니다.", "error");
    } finally {
      setSaving(false);
    }
  };

  const field = "input h-10 w-full text-center tabular-nums sm:w-20";
  return (
    <form
      onSubmit={submit}
      className="m-keep-border flex flex-col gap-3 rounded-lg border border-bg-tertiary bg-bg-secondary p-4 lg:flex-row lg:items-end lg:justify-between"
    >
      <div className="min-w-0">
        <p className="text-sm font-bold text-text-primary">
          방금 끝난 판 바로 올리기
        </p>
        <p className="mt-0.5 break-keep text-xs text-text-tertiary">
          PUBG 기록은 10~15분 뒤에 들어옵니다. 먼저 적으면 점수에 바로 오르고,
          기록이 오면 그 값으로 바뀝니다. 확인되지 않은 수기 결과는 확정 때
          빠집니다.
        </p>
        {/* 벽킬내기 수기 점수는 서버가 「치킨 기본 점수 + 킬 − 사망×1」로만 어림한다 */}
        {coop && (
          <p className="mt-1 break-keep text-xs text-accent-warning">
            수기 점수는 어림값이에요. PUBG 기록이 오면 사람별 감점·탑텐
            면제·사녹 치킨을 반영해 바뀌어요.
          </p>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2 sm:flex sm:flex-wrap sm:items-end">
        {isHost && (
          <label className="col-span-3 flex flex-col text-xs text-text-secondary sm:col-span-1">
            팀
            <select
              value={teamId}
              onChange={(e) => setTeamId(e.target.value)}
              className="input mt-1 h-10 w-full sm:w-40"
            >
              {teams.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex flex-col text-xs text-text-secondary">
          순위
          <input
            inputMode="numeric"
            value={placement}
            onChange={(e) => setPlacement(e.target.value.replace(/\D/g, ""))}
            placeholder="#"
            className={`mt-1 ${field}`}
          />
        </label>
        <label className="flex flex-col text-xs text-text-secondary">
          팀 킬
          <input
            inputMode="numeric"
            value={kills}
            onChange={(e) => setKills(e.target.value.replace(/\D/g, ""))}
            placeholder="0"
            className={`mt-1 ${field}`}
          />
        </label>
        <label className="flex flex-col text-xs text-text-secondary">
          사망
          <select
            value={deaths}
            onChange={(e) => setDeaths(e.target.value)}
            className={`mt-1 ${field}`}
          >
            {[0, 1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}명
              </option>
            ))}
          </select>
        </label>
        <Button
          type="submit"
          disabled={!valid || saving}
          className="col-span-3 h-10 whitespace-nowrap sm:col-span-1"
        >
          올리기
        </Button>
      </div>
    </form>
  );
}
