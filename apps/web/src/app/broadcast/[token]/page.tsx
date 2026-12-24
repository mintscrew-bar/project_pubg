"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { broadcastApi } from "@/lib/api-client";
import {
  connectBroadcastSocket,
  connectBroadcastRoleSocket,
} from "@/lib/socket-client";
import { BroadcastShell } from "./_components/BroadcastShell";
import { LowerThird } from "./_components/LowerThird";
import { SideSwapScene } from "./_components/SideSwapScene";
import { PlayerSpotlightCard } from "./_components/LotProfilePanel";
import {
  RpsBroadcastScene,
  type BroadcastRpsLive,
} from "./_components/RpsBroadcastScene";
import {
  RoomScene,
  MatchScene,
  MatchIntroScene,
  LineupOverlayScene,
  MatchResultScene,
  IdleScene,
  BreakScene,
  BracketScene,
  TournamentSummaryScene,
  RoleSelectionScene,
  TeamRevealScene,
} from "./_components/scenes";
import { BroadcastAuctionLive } from "./_components/BroadcastAuctionLive";
import { BroadcastSnakeDraftLive } from "./_components/BroadcastSnakeDraftLive";
import { DraftScene } from "./_components/DraftScene";
import {
  KillMatchBoardScene,
  KillMatchHud,
  KillMatchResultScene,
  PubgLobbyScene,
  killMatchViewOf,
  pubgModeLabel,
  type KillMatchSnapshot,
} from "./_components/KillMatchScenes";
import {
  PubgAuctionScene,
  PubgSnakeDraftScene,
} from "./_components/PubgTeamBuildScenes";
import { DEFAULT_BROADCAST_SETTINGS } from "@nexus/types";
import type { LiveDraftView, LiveGameView } from "@nexus/types";
import { LiveGameHud } from "./_components/LiveGameHud";
import { LIVE_STALE_MS, shouldShowLiveHud } from "./_live/live-game-rules";
import {
  draftStillLive,
  receiveDraft,
  shouldHydrateFromSnapshot,
  shouldShowDraftScene,
  type HeldDraft,
} from "./_live/live-draft-rules";

const SCENE_TRANSITIONS: Record<
  string,
  {
    label: string;
    subLabel?: string;
    eyebrow?: string;
    tone?: "phase" | "match" | "result";
  }
> = {
  idle: {
    label: "STANDBY",
    subLabel: "방송 대기",
    eyebrow: "DROP.ing LIVE",
    tone: "phase",
  },
  break: {
    label: "BREAK",
    subLabel: "잠시 휴식",
    eyebrow: "BE RIGHT BACK",
    tone: "phase",
  },
  waiting: {
    label: "WAITING ROOM",
    subLabel: "내전 대기",
    eyebrow: "ROOM STATUS",
    tone: "phase",
  },
  auction: {
    label: "AUCTION DRAFT",
    subLabel: "경매 드래프트",
    eyebrow: "NEXT PHASE",
    tone: "phase",
  },
  "role-selection": {
    label: "ROLE SELECTION",
    subLabel: "포지션 선택",
    eyebrow: "NEXT PHASE",
    tone: "phase",
  },
  draft: {
    label: "DRAFT PHASE",
    subLabel: "드래프트 진행",
    eyebrow: "NEXT PHASE",
    tone: "phase",
  },
  teams: {
    label: "TEAMS LOCKED",
    subLabel: "팀 확정",
    eyebrow: "ROSTER REVEAL",
    tone: "phase",
  },
  bracket: {
    label: "BRACKET",
    subLabel: "대진표",
    eyebrow: "TOURNAMENT",
    tone: "phase",
  },
  match: {
    label: "MATCH READY",
    subLabel: "경기 전환",
    eyebrow: "MATCH STATUS",
    tone: "match",
  },
  "match-intro": {
    label: "MATCH INTRO",
    subLabel: "선수 소개",
    eyebrow: "STARTING LINEUP",
    tone: "match",
  },
  lineup: {
    label: "LINEUP",
    subLabel: "밴픽 라인업",
    eyebrow: "MATCH GUIDE",
    tone: "match",
  },
  result: {
    label: "RESULT",
    subLabel: "경기 결과",
    eyebrow: "RESULT CONFIRMED",
    tone: "result",
  },
  "side-swap": {
    label: "진영 교대",
    subLabel: "다음 세트",
    tone: "match",
  },
  summary: {
    label: "TOURNAMENT COMPLETE",
    subLabel: "전체 결과",
    eyebrow: "FINAL STANDINGS",
    tone: "result",
  },
};

/** 조작 패널에서 띄운 선수 카드를 보여 주는 시간 */
const PLAYER_SPOTLIGHT_MS = 12_000;

/** 진영이 확정된 뒤 공개 화면을 유지하는 시간 */
const RPS_DONE_HOLD_MS = 5000;

function sceneKeyOf({
  idle,
  scene,
  status,
  teamMode,
  isAuctionRoom,
  matchStatus,
}: {
  idle?: boolean;
  scene: string;
  status?: string;
  teamMode?: string;
  isAuctionRoom: boolean;
  matchStatus?: string;
}) {
  if (idle) return "idle";
  if (scene === "idle") return "idle";
  if (scene === "break") return "break";
  if (scene === "bracket") return "bracket";
  if (scene === "match-intro") return "match-intro";
  if (scene === "lineup") return "lineup";
  if (scene === "auction") return "auction";
  if (scene === "role-selection") return "role-selection";
  if (scene === "draft") return "draft";
  if (scene === "teams") return "teams";
  if (scene === "result") return "result";
  if (scene === "side-swap") return "side-swap";
  if (scene === "summary") return "summary";
  if (scene === "room") return "waiting";
  if (scene === "match") {
    return matchStatus === "COMPLETED" ? "result" : "match";
  }
  if (isAuctionRoom) return "auction";
  if (status === "ROLE_SELECTION") return "role-selection";
  if (status === "DRAFT" && teamMode !== "AUCTION") return "draft";
  if (status === "DRAFT_COMPLETED") return "teams";
  return "waiting";
}

/**
 * /broadcast/[token] — OBS 브라우저 소스용 읽기전용 방송 오버레이.
 * 로그인 불필요(토큰 인증). 스냅샷 hydrate + 소켓 이벤트로 갱신.
 */
export default function BroadcastPage() {
  const params = useParams();
  const search = useSearchParams();
  const queryClient = useQueryClient();

  const token = params.token as string;
  const scene = (search?.get("scene") ?? "control") as string;
  const bg = (search?.get("bg") === "opaque" ? "opaque" : "transparent") as
    "opaque" | "transparent";
  const matchId = search?.get("matchId") ?? undefined;
  // 방송 PC 한 대로 인코딩까지 돌리는 환경(프릭샷 등)을 위한 저사양 모드.
  // ?fx=low 를 붙이면 장식용 무한 애니메이션을 멈춘다. 정보 표시에는 영향이 없다.
  const lowFx = search?.get("fx") === "low";
  // 조작 패널 미리보기(iframe) — 방송인 PC 에서 효과음이 OBS 와 겹쳐 두 번 나지 않게 끈다
  const previewMode = search?.get("preview") === "1";

  const queryKey = useMemo(
    () => ["broadcastSnapshot", token, scene, matchId],
    [token, scene, matchId],
  );

  // 롤 밴픽 라이브(데스크톱 앱 → 서버 → "broadcast-draft"). 스냅샷에도 실려 새로고침해도 복원된다.
  const [liveDraft, setLiveDraft] = useState<{
    view: LiveDraftView;
    held: HeldDraft;
  } | null>(null);

  // 롤 경기 중 실시간(데스크톱 앱 관전 → 서버 → "broadcast-live", 1초마다). 스냅샷에도 실린다.
  const [liveGame, setLiveGame] = useState<{
    view: LiveGameView;
    receivedAt: number;
  } | null>(null);

  const { data: snapshot, isError } = useQuery({
    queryKey,
    queryFn: async () => {
      const data = await broadcastApi.getSnapshot(token, { scene, matchId });
      // 진행 중인 밴픽은 스냅샷으로 복원(소켓으로 막 받은 게 있으면 그쪽이 더 새롭다)
      const fromSnapshot = (data?.liveDraft ?? null) as LiveDraftView | null;
      if (fromSnapshot) {
        setLiveDraft((prev) =>
          shouldHydrateFromSnapshot(
            prev?.held ?? null,
            fromSnapshot.phase,
            Date.now(),
          )
            ? {
                view: fromSnapshot,
                held: receiveDraft(null, fromSnapshot.phase, Date.now())!,
              }
            : prev,
        );
      }
      // 관전 중인 경기 — 소켓이 3초 넘게 조용할 때만 스냅샷으로 채운다
      const gameFromSnapshot = (data?.liveGame ?? null) as LiveGameView | null;
      if (gameFromSnapshot) {
        setLiveGame((prev) =>
          prev && Date.now() - prev.receivedAt <= 3_000
            ? prev
            : { view: gameFromSnapshot, receivedAt: Date.now() },
        );
      }
      return data;
    },
    enabled: Boolean(token),
    // 룸 status 전환(대기→경매 등)은 룸 네임스페이스 미구독이라 폴백 폴링으로 커버
    refetchInterval: 5000,
    staleTime: 2000,
  });

  const roomId = snapshot?.room?.id as string | undefined;
  const status = snapshot?.room?.status;
  const teamMode = snapshot?.room?.teamMode;
  const controlScene =
    scene === "control" ? (snapshot?.broadcast?.scene ?? "auto") : scene;
  const snapshotScene = (snapshot?.scene ?? controlScene) as string;
  // "AUCTION"/"ROLE_SELECT"는 RoomStatus enum에 없는 값 — DRAFT + teamMode 및
  // ROLE_SELECTION 상태로만 판별한다.
  const isAuctionRoom =
    controlScene === "auction" ||
    (controlScene === "auto" && status === "DRAFT" && teamMode === "AUCTION");
  const isSnakeDraftRoom =
    controlScene === "auto" && status === "DRAFT" && teamMode === "SNAKE_DRAFT";
  const isRoleSelectionRoom =
    controlScene === "role-selection" ||
    (controlScene === "auto" &&
      status === "ROLE_SELECTION" &&
      teamMode !== "AUTO_BALANCE");
  // 팀 확정 직후(DRAFT_COMPLETED) — 자동배정/수동편성 모드의 유일한 팀 소개 구간
  const isTeamRevealRoom =
    controlScene === "auto" &&
    (status === "DRAFT_COMPLETED" ||
      (teamMode === "AUTO_BALANCE" && status === "ROLE_SELECTION"));
  const displayScene = isAuctionRoom
    ? "auction"
    : isSnakeDraftRoom
      ? "draft"
      : isRoleSelectionRoom
        ? "role-selection"
        : isTeamRevealRoom
          ? "teams"
          : snapshotScene;
  const broadcastSceneKey = sceneKeyOf({
    idle: snapshot?.idle,
    scene: displayScene,
    status,
    teamMode,
    isAuctionRoom,
    matchStatus: snapshot?.match?.status,
  });
  const transition =
    SCENE_TRANSITIONS[broadcastSceneKey] ?? SCENE_TRANSITIONS.waiting;
  const draftTransition = {
    label: "CHAMPION SELECT",
    subLabel: "밴픽",
    eyebrow: "LIVE DRAFT",
    tone: "match" as const,
  };
  const liveTransition = {
    label: "LIVE",
    subLabel: "경기 중",
    eyebrow: "IN GAME",
    tone: "match" as const,
  };
  const rpsTransition = {
    label: "SIDE SELECT",
    subLabel: "진영 결정",
    eyebrow: "ROCK PAPER SCISSORS",
    tone: "match" as const,
  };

  // 1세트 진영 결정(가위바위보) 라이브 — 서버가 bracket 방에 "broadcast-rps" 로 흘려 준다.
  // 진영이 확정되면 공개 화면을 몇 초 보여 준 뒤 원래 장면으로 돌아간다.
  const [rpsLive, setRpsLive] = useState<BroadcastRpsLive | null>(null);
  const rpsFinished = !!rpsLive?.done || rpsLive?.state?.phase === "done";
  useEffect(() => {
    if (!rpsFinished) return;
    const timer = setTimeout(() => setRpsLive(null), RPS_DONE_HOLD_MS);
    return () => clearTimeout(timer);
  }, [rpsFinished]);

  // 경기 상태가 5초 넘게 안 오면(게임 끝·앱 끊김) 경기 중 화면을 내린다
  useEffect(() => {
    if (!liveGame) return;
    const timer = window.setTimeout(
      () => setLiveGame(null),
      Math.max(0, liveGame.receivedAt + LIVE_STALE_MS + 50 - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [liveGame]);

  // 앱이 끊기거나(15초) 최종 밴픽 유지 시간(10초)이 지나면 원래 장면으로
  useEffect(() => {
    if (!liveDraft) return;
    const timer = window.setInterval(() => {
      if (!draftStillLive(liveDraft.held, Date.now())) setLiveDraft(null);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [liveDraft]);

  // 즉석 연출(조작 패널 → "broadcast-cue"): 결과 다시 보기 · 선수 카드
  const [replayNonce, setReplayNonce] = useState(0);
  const [spotlight, setSpotlight] = useState<{
    userId: string;
    at: number;
  } | null>(null);
  useEffect(() => {
    if (!spotlight) return;
    const timer = setTimeout(() => setSpotlight(null), PLAYER_SPOTLIGHT_MS);
    return () => clearTimeout(timer);
  }, [spotlight]);

  // 방송 소켓: bracket 룸 구독 → 경기 시작/결과/focus 변경 시 즉시 스냅샷 갱신
  useEffect(() => {
    if (!token || !roomId) return;
    const socket = connectBroadcastSocket(token);
    const refetch = () => queryClient.invalidateQueries({ queryKey });

    const subscribe = () => socket.emit("join-bracket", { roomId });
    socket.on("connect", subscribe);
    if (socket.connected) subscribe();

    socket.on("match-started", refetch);
    socket.on("match-result", refetch);
    socket.on("bracket-generated", refetch);
    socket.on("bracket-updated", refetch);
    socket.on("bracket-complete", refetch);
    socket.on("tournament-completed", refetch);
    socket.on("broadcast-focus-updated", refetch);
    socket.on("broadcast-control-updated", refetch);
    socket.on("broadcast-cue", (cue: any) => {
      if (cue?.type === "replay-result") {
        // 결과 장면을 새로 마운트해 타이포그래피 연출을 처음부터 다시 재생한다
        setReplayNonce((n) => n + 1);
        refetch();
      } else if (cue?.type === "player" && typeof cue.userId === "string") {
        setSpotlight({ userId: cue.userId, at: Number(cue.at) || Date.now() });
      } else if (cue?.type === "clear-player") {
        setSpotlight(null);
      }
    });
    socket.on("broadcast-live", (view: LiveGameView) => {
      setLiveGame({ view, receivedAt: Date.now() });
    });
    socket.on("broadcast-draft", (view: LiveDraftView) => {
      setLiveDraft((prev) => {
        const held = receiveDraft(prev?.held ?? null, view.phase, Date.now());
        return held ? { view, held } : null;
      });
    });
    socket.on("broadcast-rps", (event: any) => {
      setRpsLive((prev) => {
        if (event.kind === "state") {
          // 새 판(다른 매치)이면 공개 기록을 비운다
          const sameMatch = prev?.state?.matchId === event.matchId;
          return {
            state: event,
            reveal: sameMatch ? (prev?.reveal ?? null) : null,
            done: sameMatch ? (prev?.done ?? null) : null,
          };
        }
        if (!prev?.state || prev.state.matchId !== event.matchId) return prev;
        if (event.kind === "reveal") return { ...prev, reveal: event };
        if (event.kind === "done") return { ...prev, done: event };
        return prev;
      });
    });

    return () => {
      socket.off("connect", subscribe);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [token, roomId, queryClient, queryKey]);

  // 롤 선택 장면은 스냅샷 기반이라 5초 폴링만으로는 픽 반영이 늦다.
  // /role-selection을 read-only 구독해 선택/취소/완료 즉시 스냅샷을 갱신한다.
  // (timer-tick은 1초마다 와서 구독하지 않는다 — 진행률 표시에 불필요)
  useEffect(() => {
    if (!token || !roomId || !isRoleSelectionRoom) return;
    const socket = connectBroadcastRoleSocket(token);
    const refetch = () => queryClient.invalidateQueries({ queryKey });

    const subscribe = () => socket.emit("join-room", { roomId });
    socket.on("connect", subscribe);
    if (socket.connected) subscribe();

    socket.on("role-selected", refetch);
    socket.on("role-cancelled", refetch);
    socket.on("role-selection-started", refetch);
    socket.on("role-selection-completed", refetch);
    socket.on("role-selection-timeout", refetch);

    return () => {
      socket.off("connect", subscribe);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [token, roomId, isRoleSelectionRoom, queryClient, queryKey]);

  // auto 모드의 시간 기반 장면 전환(결과 12초, 시작 직후 대진표 8초 등)은
  // 5초 폴링만으로는 최대 5초까지 늦어진다. 서버가 알려준 전환 시각에 맞춰 즉시 갱신한다.
  const sceneNextChangeAt = snapshot?.sceneNextChangeAt as
    number | null | undefined;
  useEffect(() => {
    if (!sceneNextChangeAt) return;
    const delay = sceneNextChangeAt - Date.now();
    if (delay <= 0) return;
    // 서버 경계를 확실히 넘긴 뒤 요청되도록 약간의 여유를 둔다.
    const timer = setTimeout(
      () => queryClient.invalidateQueries({ queryKey }),
      delay + 150,
    );
    return () => clearTimeout(timer);
  }, [sceneNextChangeAt, queryClient, queryKey]);

  if (isError) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-transparent">
        <p className="text-3xl font-bold text-white/50">
          유효하지 않은 방송 링크입니다
        </p>
      </div>
    );
  }

  if (!snapshot) {
    return <div className="fixed inset-0 bg-transparent" />;
  }

  // 배그 방(킬내기·배틀로얄·자유 매치) — 롤 장면 대신 배그 화면(대기실·HUD·현황·결과)만 그린다.
  // killMatch 는 첫 배포 때 이름 — 배포가 엇갈린 동안에도 읽게 둔다
  const killMatch = (snapshot.pubg ??
    snapshot.killMatch ??
    null) as KillMatchSnapshot | null;
  const killMatchView = killMatch
    ? killMatchViewOf(killMatch, controlScene, status)
    : null;
  const killMatchTitle =
    snapshot.settings?.title ||
    snapshot.room?.name ||
    pubgModeLabel(killMatch?.mode, killMatch?.rule?.winRule);
  const killMatchNode = killMatch ? (
    killMatchView === "auction" && token && roomId ? (
      <PubgAuctionScene
        token={token}
        roomId={roomId}
        km={killMatch}
        teams={snapshot.teams ?? []}
        title={killMatchTitle}
      />
    ) : killMatchView === "draft" && token && roomId ? (
      <PubgSnakeDraftScene
        token={token}
        roomId={roomId}
        km={killMatch}
        teams={snapshot.teams ?? []}
        title={killMatchTitle}
      />
    ) : killMatchView === "lobby" ||
      killMatchView === "auction" ||
      killMatchView === "draft" ? (
      <PubgLobbyScene
        km={killMatch}
        teams={snapshot.teams ?? []}
        title={killMatchTitle}
        roomStatus={snapshot.room?.status}
        maxParticipants={snapshot.room?.maxParticipants}
      />
    ) : killMatchView === "hud" ? (
      <KillMatchHud
        km={killMatch}
        teams={snapshot.teams ?? []}
        look={
          snapshot.settings?.killMatchHud ??
          DEFAULT_BROADCAST_SETTINGS.killMatchHud
        }
      />
    ) : killMatchView === "result" ? (
      <KillMatchResultScene
        km={killMatch}
        teams={snapshot.teams ?? []}
        title={killMatchTitle}
      />
    ) : (
      <KillMatchBoardScene
        km={killMatch}
        teams={snapshot.teams ?? []}
        title={killMatchTitle}
      />
    )
  ) : null;

  const rpsActive = !killMatch && !!rpsLive?.state;
  // 롤 밴픽 — 자동 전환(설정)이면 지금 장면 위로, 조작 패널에서 「밴픽」을 골랐으면 늘
  const draftActive =
    !rpsActive &&
    !snapshot.idle &&
    shouldShowDraftScene(
      controlScene,
      snapshot.settings?.draft?.autoShow !== false,
      !!liveDraft,
    );
  // 롤 경기 중(관전) — 자동이나 「경기 HUD」 장면일 때 실시간 데이터가 있으면 관전 화면 위 HUD 로
  const liveActive =
    !rpsActive &&
    !draftActive &&
    !snapshot.idle &&
    !!liveGame &&
    // 5초 끊김은 위 타이머가 liveGame 을 비워 처리한다(그리는 중에 시계를 읽지 않게)
    shouldShowLiveHud(controlScene, true);
  const sceneNode = killMatchNode ? (
    killMatchNode
  ) : rpsActive ? (
    <RpsBroadcastScene snapshot={snapshot} rps={rpsLive!} />
  ) : liveActive ? (
    <LiveGameHud game={liveGame!.view} receivedAt={liveGame!.receivedAt} />
  ) : draftActive ? (
    <DraftScene
      snapshot={snapshot}
      draft={liveDraft?.view ?? null}
      receivedAt={liveDraft?.held.receivedAt ?? 0}
    />
  ) : snapshot.idle || displayScene === "idle" ? (
    <IdleScene snapshot={snapshot} />
  ) : displayScene === "break" ? (
    <BreakScene snapshot={snapshot} />
  ) : displayScene === "bracket" ? (
    <BracketScene snapshot={snapshot} />
  ) : displayScene === "summary" ? (
    <TournamentSummaryScene snapshot={snapshot} />
  ) : displayScene === "match-intro" ? (
    <MatchIntroScene snapshot={snapshot} />
  ) : displayScene === "lineup" ? (
    <LineupOverlayScene snapshot={snapshot} />
  ) : displayScene === "side-swap" ? (
    <SideSwapScene snapshot={snapshot} />
  ) : displayScene === "result" ? (
    <MatchResultScene key={`result-${replayNonce}`} snapshot={snapshot} />
  ) : displayScene === "match" ? (
    <MatchScene snapshot={snapshot} />
  ) : isAuctionRoom && token && roomId ? (
    // 경매 단계는 정적 스냅샷 대신 기존 경매 화면(AuctionBoard)을 라이브로 중계
    <BroadcastAuctionLive token={token} roomId={roomId} />
  ) : isSnakeDraftRoom && token && roomId ? (
    // 스네이크 드래프트도 /snake-draft 게이트웨이를 read-only 구독해 라이브 중계
    <BroadcastSnakeDraftLive
      token={token}
      roomId={roomId}
      snapshot={snapshot}
    />
  ) : displayScene === "teams" ? (
    <TeamRevealScene snapshot={snapshot} />
  ) : isRoleSelectionRoom || broadcastSceneKey === "role-selection" ? (
    <RoleSelectionScene snapshot={snapshot} />
  ) : (
    <RoomScene snapshot={snapshot} />
  );

  // 킬내기 진행 중(HUD)에는 왼쪽 패널만 — 공지·선수 카드도 띄우지 않는다
  const hudOnly =
    killMatchView === "hud" &&
    (killMatch?.mode ?? "KILL_MATCH") === "KILL_MATCH";
  const sceneOverlay = hudOnly ? null : killMatch ? (
    // 배그 방은 하단바를 쓰지 않는다(게임 화면을 덜 가리게). 공지만 띄운다
    <BroadcastAnnouncement text={snapshot?.broadcast?.announcement} />
  ) : rpsActive ||
    draftActive ||
    liveActive ||
    snapshot?.broadcast?.lowerThirdVisible === false ||
    displayScene === "match" ||
    displayScene === "match-intro" ||
    displayScene === "lineup" ||
    displayScene === "result" ||
    displayScene === "side-swap" ||
    displayScene === "summary" ? null : (
    <>
      <LowerThird snapshot={snapshot} bg={bg} />
      <BroadcastAnnouncement text={snapshot?.broadcast?.announcement} />
    </>
  );
  // 선수 카드는 장면과 상관없이 맨 위에 잠깐 올라온다
  const persistent = (
    <>
      {sceneOverlay}
      {spotlight && token && !hudOnly && (
        <div className="absolute bottom-20 left-1/2 z-30 w-[1560px] -translate-x-1/2">
          <PlayerSpotlightCard
            key={spotlight.at}
            token={token}
            userId={spotlight.userId}
            teams={snapshot?.teams ?? []}
          />
        </div>
      )}
    </>
  );
  // 미리보기에서는 효과음을 끈다 (설정 자체는 그대로)
  const shellSettings =
    previewMode && snapshot.settings
      ? {
          ...snapshot.settings,
          sfx: { ...snapshot.settings.sfx, enabled: false },
        }
      : snapshot.settings;

  return (
    <>
      {/*
        저사양 모드: 장식용 무한 애니메이션만 정지시킨다.
        OBS 계열 브라우저 소스는 화면이 정지해 있어도 설정 FPS 로 계속 렌더하므로,
        16초/9초짜리 배경 팬·스캔 같은 무한 루프는 방송 내내 GPU 를 점유한다.
        전환 효과처럼 한 번 재생하고 끝나는 애니메이션은 건드리지 않는다.
      */}
      {lowFx && (
        <style
          dangerouslySetInnerHTML={{
            __html: `[style*="infinite"],.animate-pulse,.animate-ping{animation:none !important;}`,
          }}
        />
      )}
      <BroadcastShell
        bg={bg}
        theme={snapshot.theme}
        settings={shellSettings}
        scene={sceneNode}
        persistent={persistent}
        transitionKey={
          killMatchView
            ? `kill-match-${killMatchView}`
            : rpsActive
              ? "rps"
              : draftActive
                ? "champ-select"
                : liveActive
                  ? "live-game"
                  : broadcastSceneKey
        }
        transition={
          killMatchView
            ? {
                label:
                  killMatchView === "result"
                    ? "FINAL RESULT"
                    : killMatchView === "board"
                      ? "STANDINGS"
                      : killMatchView === "lobby"
                        ? "WAITING ROOM"
                        : killMatchView === "auction"
                          ? "LIVE AUCTION"
                          : killMatchView === "draft"
                            ? "SNAKE DRAFT"
                            : "MATCH LIVE",
                subLabel:
                  killMatchView === "result"
                    ? "최종 결과"
                    : killMatchView === "board"
                      ? "현황"
                      : killMatchView === "lobby"
                        ? "대기실"
                        : killMatchView === "auction"
                          ? "경매"
                          : killMatchView === "draft"
                            ? "스네이크 드래프트"
                            : pubgModeLabel(
                                killMatch?.mode,
                                killMatch?.rule?.winRule,
                              ),
                eyebrow: "DROP.ing · PUBG",
                tone: "phase" as const,
              }
            : rpsActive
              ? rpsTransition
              : draftActive
                ? draftTransition
                : liveActive
                  ? liveTransition
                  : transition
        }
      />
    </>
  );
}

function BroadcastAnnouncement({ text }: { text?: string | null }) {
  if (!text) return null;
  return (
    <div className="pointer-events-none absolute left-24 right-24 top-24 flex justify-center">
      <div className="max-w-[1280px] border-y border-white/18 bg-black/72 px-8 py-4 text-center text-2xl font-black text-white shadow-[0_20px_80px_rgba(0,0,0,0.42)]">
        {text}
      </div>
    </div>
  );
}
