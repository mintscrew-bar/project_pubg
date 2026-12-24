"use client";

import {
  type CSSProperties,
  type ReactNode,
  type TouchEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  needsDetailedPoints,
  type PubgPointRule,
  type ScrimLeaderboardRow,
} from "@nexus/types";
import { SERIES_COLORS } from "./ScrimProgressChart";

/**
 * 킬내기 진행 화면 — 머리글 아래를 좌우로 넘기는 네 장으로 나눈다.
 *
 *  1. 현황      : 지금 1위·남은 시간 + 목표 점수 레이스(팀별 막대·스탯)
 *  2. 팀원 기록 : 팀마다 4명의 킬/사망/어시·KDA·딜·개인 점수
 *  3. 매치 기록 : 팀별로 치른 매치를 한 표에 — 치킨 강조, 넘치면 표 안에서 스크롤
 *  4. 점수 추이 : 매치가 끝난 시각 기준 누적 점수 그래프
 *
 * 예전에는 이 내용을 한 화면에 위에서 아래로 쌓아 한참 내려야 했다.
 * 장마다 화면 높이를 꽉 채워 쓰고, 탭·화살표·옆으로 밀기로 넘긴다.
 */

// ── 이 화면이 쓰는 스크림 모양 (page.tsx 의 Scrim 과 같은 서버 응답) ──
export type KillMatchResult = {
  teamId: string | null;
  teamName: string;
  placement: number;
  kills: number;
  deaths: number;
  points: number;
  /** 그 팀이 매치를 끝낸 시각 (자동 수집만 있음, 직접 입력은 null) */
  finishedAt?: string | null;
};

export type KillMatchRound = {
  id: string;
  roundNumber: number;
  status: string;
  /** PUBG 에서 자동 수집한 판이면 그 매치 ID — 상세 점수표에서는 이 판을 고칠 수 없다 */
  pubgMatchId?: string | null;
  /** "PROVISIONAL" 이면 팀이 직접 적은 수기 결과 — PUBG 기록이 오면 바뀐다 */
  resultSource?: string | null;
  results: KillMatchResult[];
};

export type KillMatchPlayer = {
  playerId: string;
  playerName: string;
  userId: string | null;
  kills: number;
  assists: number;
  damage: number;
  deaths: number;
  points: number;
};

export type KillMatchScrim = {
  status: string;
  startsAt: string | null;
  cutoffAt: string | null;
  lastCollectedAt: string | null;
  collectionError: string | null;
  pointRule: PubgPointRule;
  rounds: KillMatchRound[];
  leaderboard: ScrimLeaderboardRow[];
  targetPoints?: number | null;
  targetWinner?: { teamId: string; teamName: string; reachedAt: string } | null;
  teamPlayers?: { teamId: string; players: KillMatchPlayer[] }[];
  /** 제한시간 뒤 — 자동 확정 시각과 「마지막 판 끝남」 누른 팀 */
  finish?: { finishedTeamIds: string[]; finalizeAt: string } | null;
  /** 벽킬내기(협동) — 모든 스쿼드 합산과 성공/실패. 겨루는 킬내기면 null */
  coop?: KillMatchCoop | null;
};

export type KillMatchCoop = {
  totalPoints: number;
  totalKills: number;
  totalDeaths: number;
  targetPoints: number | null;
  /** PUBG 기록으로 합산 목표에 닿은 시각 */
  reachedAt: string | null;
  /** 성공 · 실패(벌칙) · 진행 중 */
  outcome: "SUCCESS" | "FAIL" | "PENDING";
};

export type KillMatchRoomTeam = {
  id: string;
  name: string;
  captainId?: string | null;
  members?: {
    id: string;
    userId?: string;
    user?: { id?: string; username?: string; nickname?: string };
  }[];
};

/** 팀원 한 사람 — 방 명단과 경기 기록을 이은 것. 기록이 없으면 player 가 null */
export type TeamMemberEntry<P extends KillMatchPlayer = KillMatchPlayer> = {
  key: string;
  name: string;
  /** 사이트 유저 ID — 사람별 사망 감점(deathPointsByUser)을 찾는 데 쓴다. 못 찾은 기록은 null */
  userId: string | null;
  /** 경기 당시 배그 닉네임 */
  pubgName?: string;
  player: P | null;
};

/**
 * 방의 팀원 명단에 경기 기록을 붙인다.
 *
 * 틀은 방의 명단(한 스쿼드 4명)으로 잡는다 — 첫 매치가 집계되기 전에도 4명이
 * 0점으로 보인다. 유저를 못 찾은 기록(계정이 바뀌었거나 팀원이 빠짐)도 버리지
 * 않고 뒤에 붙인다. 기록이 있는 사람이 위, 그 안에서 개인 점수 → 킬 순.
 */
export function mergeTeamMembers<P extends KillMatchPlayer>(
  members: NonNullable<KillMatchRoomTeam["members"]>,
  records: P[],
): TeamMemberEntry<P>[] {
  const left = [...records];
  const entries: TeamMemberEntry<P>[] = members.map((member) => {
    const userId = member.userId ?? member.user?.id;
    const found = left.findIndex(
      (record) => !!userId && record.userId === userId,
    );
    const player = found >= 0 ? left.splice(found, 1)[0] : null;
    return {
      key: member.id,
      userId: userId ?? player?.userId ?? null,
      name:
        member.user?.nickname ??
        member.user?.username ??
        player?.playerName ??
        "참가자",
      pubgName: player?.playerName,
      player,
    };
  });
  for (const record of left) {
    entries.push({
      key: record.playerId,
      userId: record.userId,
      name: record.playerName,
      pubgName: undefined,
      player: record,
    });
  }
  entries.sort(
    (a, b) =>
      Number(!!b.player) - Number(!!a.player) ||
      (b.player?.points ?? 0) - (a.player?.points ?? 0) ||
      (b.player?.kills ?? 0) - (a.player?.kills ?? 0),
  );
  return entries;
}

/** 팀 한 줄에 필요한 것을 한 번에 모아 둔다 */
type TeamView = {
  key: string;
  teamId: string | null;
  name: string;
  color: string;
  rank: number;
  row: ScrimLeaderboardRow;
  /** 이 팀이 치른 매치 — 끝난 순서대로 */
  matches: {
    roundNumber: number;
    result: KillMatchResult;
    /** 수기(임시) 결과 — PUBG 확인 전 */
    provisional: boolean;
    /** PUBG 에서 자동 수집한 판(매치 ID 있음) */
    auto: boolean;
  }[];
  chickens: number;
  reached: boolean;
  /** PUBG 확인 전 수기 결과가 섞여 있다 */
  hasProvisional: boolean;
};

/**
 * 목표까지 남은 점수 글.
 * 수기 점수로 목표를 넘었어도 PUBG 기록으로 확인되기 전에는 달성이 아니다 —
 * 「목표까지 -3점」 대신 확인 대기로 보여 준다.
 */
function targetGapText(target: number, total: number, short = false) {
  if (total < target) return `목표까지 ${target - total}점`;
  // 순위표 오른쪽 칸은 좁아서 짧게
  return short ? "PUBG 확인 대기" : "목표 넘음 · PUBG 확인 대기";
}

const TABS = ["현황", "팀원 기록", "매치 기록", "점수 추이"] as const;

/** 탭 한 장의 높이 — 화면에서 머리글·탭 줄을 뺀 만큼. 너무 낮은 창에서도 이 밑으로는 안 줄인다 */
const SLIDE_HEIGHT = "min-h-[max(30rem,calc(100dvh-17rem))]";

/** 점수 → 「+3」「-2」「0」 */
const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);

/** 시작부터 몇 분 지났나 */
const minutesFrom = (startMs: number, iso: string) =>
  Math.max(0, Math.round((Date.parse(iso) - startMs) / 60_000));

/** 남은 시간 「43:12」 / 한 시간이 넘으면 「1:43:12」 */
function formatRemaining(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("ko-KR", {
    hour: "numeric",
    minute: "2-digit",
  });

export function KillMatchBoard({
  scrim,
  teams,
  now,
  winRule,
  collectorEnabled,
  canEdit,
  editingRound,
  onEditRound,
  renderEditor,
  onRemoveProvisional,
}: {
  scrim: KillMatchScrim;
  teams: KillMatchRoomTeam[];
  now: number;
  winRule: string;
  collectorEnabled: boolean;
  /** 방장이고 아직 확정 전이면 매치 기록 줄을 눌러 결과를 고칠 수 있다 */
  canEdit: boolean;
  /** 수기 결과 지우기 — 그 팀 팀원이나 방장만 넘긴다(팀 id 로 판단) */
  onRemoveProvisional?: (teamId: string | null, roundNumber: number) => void;
  editingRound: number | null;
  onEditRound: (roundNumber: number | null) => void;
  /** 고치는 중인 매치의 입력창 (page.tsx 의 RoundResultForm) */
  renderEditor: (roundNumber: number) => ReactNode;
}) {
  const [tab, setTab] = useState(0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  // 팀 색은 방의 팀 순서로 고정한다 — 순위가 바뀔 때마다 색이 바뀌면 헷갈린다
  const views = useMemo<TeamView[]>(() => {
    const colorOf = new Map(
      teams.map((team, index) => [
        team.id,
        SERIES_COLORS[index % SERIES_COLORS.length],
      ]),
    );
    return scrim.leaderboard.map((row, index) => {
      const matches = scrim.rounds
        .flatMap((round) =>
          round.results
            .filter((result) =>
              row.teamId
                ? result.teamId === row.teamId
                : result.teamName === row.teamName,
            )
            .map((result) => ({
              roundNumber: round.roundNumber,
              result,
              provisional: round.resultSource === "PROVISIONAL",
              auto: !!round.pubgMatchId,
            })),
        )
        .sort((a, b) => {
          // 수기 결과는 PUBG 로 확인된 매치 뒤에, 적은 순서대로
          if (a.provisional !== b.provisional) return a.provisional ? 1 : -1;
          const at = a.result.finishedAt ? Date.parse(a.result.finishedAt) : 0;
          const bt = b.result.finishedAt ? Date.parse(b.result.finishedAt) : 0;
          return at - bt || a.roundNumber - b.roundNumber;
        });
      return {
        key: row.teamId ?? row.teamName,
        teamId: row.teamId,
        name: row.teamName,
        color:
          (row.teamId && colorOf.get(row.teamId)) ||
          SERIES_COLORS[index % SERIES_COLORS.length],
        rank: index + 1,
        row,
        matches,
        chickens: matches.filter((m) => m.result.placement === 1).length,
        reached: !!row.targetReachedAt,
        hasProvisional: matches.some((match) => match.provisional),
      };
    });
  }, [scrim.leaderboard, scrim.rounds, teams]);

  const go = (next: number) =>
    setTab(Math.max(0, Math.min(TABS.length - 1, next)));

  // 폰: 옆으로 밀어 넘기기. 표·그래프처럼 그 안에서 옆으로 스크롤하는 곳은 제외
  const onTouchStart = (event: TouchEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-no-swipe]")) {
      touchStart.current = null;
      return;
    }
    const touch = event.touches[0];
    touchStart.current = { x: touch.clientX, y: touch.clientY };
  };
  const onTouchEnd = (event: TouchEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    // 세로 스크롤과 헷갈리지 않게 — 옆으로 충분히, 세로보다 많이 밀었을 때만
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      go(tab + (dx < 0 ? 1 : -1));
    }
  };

  return (
    <section
      aria-label={scrim.coop ? "벽킬내기 진행 현황" : "킬내기 진행 현황"}
    >
      <div className="flex items-center gap-1.5 border-b border-bg-tertiary pb-2">
        <div className="flex min-w-0 gap-1.5 overflow-x-auto" role="tablist">
          {TABS.map((label, index) => (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={tab === index}
              onClick={() => go(index)}
              className={`whitespace-nowrap rounded px-3 py-1.5 text-sm font-bold transition-colors ${
                tab === index
                  ? "bg-accent-primary text-accent-on"
                  : "text-text-tertiary hover:text-text-primary"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <div className="hidden gap-1.5 sm:flex">
          <button
            type="button"
            aria-label="이전 장"
            disabled={tab === 0}
            onClick={() => go(tab - 1)}
            className="flex h-8 w-8 items-center justify-center rounded bg-bg-tertiary text-text-primary disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="다음 장"
            disabled={tab === TABS.length - 1}
            onClick={() => go(tab + 1)}
            className="flex h-8 w-8 items-center justify-center rounded bg-bg-tertiary text-text-primary disabled:opacity-35"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 지금 장만 그린다 — 안 보이는 장까지 높이를 차지하지 않게 */}
      <div className="mt-3" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {tab === 0 &&
          (scrim.coop ? (
            <CoopStatusSlide
              scrim={scrim}
              coop={scrim.coop}
              views={views}
              teams={teams}
              now={now}
            />
          ) : (
            <StatusSlide
              scrim={scrim}
              views={views}
              now={now}
              winRule={winRule}
              collectorEnabled={collectorEnabled}
            />
          ))}
        {tab === 1 && (
          <MembersSlide
            scrim={scrim}
            views={views}
            teams={teams}
            coop={!!scrim.coop}
          />
        )}
        {tab === 2 && (
          <MatchesSlide
            scrim={scrim}
            views={views}
            canEdit={canEdit}
            editingRound={editingRound}
            onEditRound={onEditRound}
            renderEditor={renderEditor}
            onRemoveProvisional={onRemoveProvisional}
          />
        )}
        {tab === 3 && (
          <TrendSlide
            scrim={scrim}
            views={views}
            now={now}
            coop={!!scrim.coop}
          />
        )}
      </div>

      <div className="mt-3 flex justify-center gap-1.5" aria-hidden>
        {TABS.map((label, index) => (
          <span
            key={label}
            className={`h-1.5 rounded-full transition-all ${
              tab === index ? "w-5 bg-accent-primary" : "w-1.5 bg-bg-elevated"
            }`}
          />
        ))}
      </div>
    </section>
  );
}

/** 팀 머리글자 칩 */
function TeamChip({ view, size = 20 }: { view: TeamView; size?: number }) {
  return (
    <span
      className="mr-2 inline-flex flex-none items-center justify-center rounded-sm text-[11px] font-black text-black"
      style={{ background: view.color, width: size, height: size }}
      aria-hidden
    >
      {view.name.slice(0, 1)}
    </span>
  );
}

/** 바깥 상자 — 탭 한 장 */
function Slide({
  title,
  note,
  children,
  className = "",
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-col rounded-xl border border-bg-tertiary bg-bg-secondary p-3 sm:p-4 ${SLIDE_HEIGHT} ${className}`}
    >
      <div className="mb-3 flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
        <h3 className="text-base font-extrabold text-text-primary">{title}</h3>
        {note && (
          <p className="break-keep text-xs text-text-tertiary sm:text-right">
            {note}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────
// 1. 현황
// ────────────────────────────────────────────────────────────────────────

/**
 * 벽킬내기 현황 — 상대가 없으니 순위 대신 「모두 합쳐 목표까지 얼마」를 크게.
 *
 * 맨 위는 합산 점수/목표와 남은 시간, 아래는 스쿼드별로 얼마나 보탰는지.
 * 성공 판정은 PUBG 기록으로만 한다(수기는 합계에만 먼저 보인다).
 */
function CoopStatusSlide({
  scrim,
  coop,
  views,
  teams,
  now,
}: {
  scrim: KillMatchScrim;
  coop: KillMatchCoop;
  views: TeamView[];
  teams: KillMatchRoomTeam[];
  now: number;
}) {
  // 팀 칸 안에 팀원별 기록을 같이 그린다 — 팀 한 줄만 두면 장 아래가 통째로 비었다
  const recordsByTeam = new Map(
    (scrim.teamPlayers ?? []).map((team) => [team.teamId, team.players]),
  );
  const membersByTeam = new Map(
    teams.map((team) => [team.id, team.members ?? []]),
  );
  const target = coop.targetPoints;
  const cutoffMs = scrim.cutoffAt ? Date.parse(scrim.cutoffAt) : null;
  const done = scrim.status === "COMPLETED";
  const running = !done && cutoffMs !== null && now < cutoffMs;
  const left = target !== null ? target - coop.totalPoints : null;
  const fill =
    target && target > 0
      ? Math.max(0, Math.min(100, (coop.totalPoints / target) * 100))
      : 0;
  const provisional = views.some((view) => view.hasProvisional);
  const headline =
    coop.outcome === "SUCCESS"
      ? "목표 달성 · 성공"
      : coop.outcome === "FAIL"
        ? "목표 실패 · 벌칙"
        : left !== null && left <= 0
          ? "목표 넘음 · PUBG 확인 대기"
          : left !== null
            ? `목표까지 ${left}점`
            : "합산 점수";

  return (
    <Slide
      title={target ? `벽킬내기 · 목표 ${target}점` : "벽킬내기"}
      note={`모든 스쿼드 점수를 합칩니다${
        scrim.pointRule.top10SurvivorNoDeathPenalty
          ? " · 개인 생존 10명 안 사망은 감점 없음"
          : ""
      }`}
    >
      <div
        className={`m-keep-border mb-4 rounded-lg border p-4 sm:p-5 ${
          coop.outcome === "FAIL"
            ? "border-accent-danger/40 bg-accent-danger/[0.08]"
            : "border-accent-primary/30 bg-accent-primary/[0.07]"
        }`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p
              className={`text-xs font-extrabold ${
                coop.outcome === "FAIL"
                  ? "text-accent-danger"
                  : "text-accent-primary"
              }`}
            >
              {headline}
            </p>
            <p className="mt-1 whitespace-nowrap font-black tabular-nums text-text-primary">
              <span className="text-4xl sm:text-5xl">{coop.totalPoints}</span>
              {target !== null && (
                <span className="ml-1 text-xl text-text-tertiary">
                  / {target}점
                </span>
              )}
            </p>
            <p className="mt-1 break-keep text-xs text-text-secondary sm:text-sm">
              {coop.totalKills}킬 · {coop.totalDeaths}사망
              {coop.reachedAt &&
                ` · ${clockTime(coop.reachedAt)}에 끝난 매치에서 목표 돌파`}
              {provisional && " · 수기 점수 포함(PUBG 확인 전)"}
            </p>
          </div>
          <div className="flex flex-none items-baseline gap-3 rounded-md bg-black/30 px-4 py-2.5 sm:block sm:text-right">
            {done ? (
              <>
                <p className="whitespace-nowrap text-xs text-text-tertiary">
                  상태
                </p>
                <p className="text-2xl font-black text-text-primary">
                  집계 확정
                </p>
              </>
            ) : running ? (
              <>
                <p className="whitespace-nowrap text-xs text-text-tertiary">
                  남은 시간
                </p>
                <p className="text-3xl font-black tabular-nums text-text-primary sm:text-4xl">
                  {formatRemaining(cutoffMs! - now)}
                </p>
                <p className="text-xs text-text-tertiary">
                  {clockTime(scrim.cutoffAt!)} 전에 시작한 매치까지
                </p>
              </>
            ) : scrim.finish ? (
              <>
                <p className="whitespace-nowrap text-xs text-text-tertiary">
                  최종 집계 · 자동 확정까지
                </p>
                <p className="text-3xl font-black tabular-nums text-text-primary sm:text-4xl">
                  {formatRemaining(
                    Math.max(0, Date.parse(scrim.finish.finalizeAt) - now),
                  )}
                </p>
                <p className="whitespace-nowrap text-xs text-text-tertiary">
                  {clockTime(scrim.finish.finalizeAt)} 확정
                </p>
              </>
            ) : (
              <>
                <p className="whitespace-nowrap text-xs text-text-tertiary">
                  마감
                </p>
                <p className="text-2xl font-black text-text-primary sm:text-3xl">
                  {scrim.cutoffAt ? clockTime(scrim.cutoffAt) : "-"}
                </p>
              </>
            )}
          </div>
        </div>
        {target !== null && (
          <div
            className="mt-4 h-3 overflow-hidden rounded-full bg-black/30"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={target}
            aria-valuenow={Math.max(0, coop.totalPoints)}
          >
            <div
              className={`h-full rounded-full ${
                coop.outcome === "FAIL"
                  ? "bg-accent-danger"
                  : "bg-accent-primary"
              }`}
              style={{ width: `${fill}%` }}
            />
          </div>
        )}
      </div>

      {/*
        스쿼드별 기여 — 넓은 화면에서는 한 줄에 네 칸으로 나눈다. 한 줄을 통째로 쓰면
        이름(왼쪽 끝)과 점수(오른쪽 끝)가 너무 멀어 눈으로 잇기 어려웠다(사용자 지적 2026-12-24).
        팀이 하나여도 칸 하나 너비만 쓴다.
      */}
      <div className="flex flex-1 flex-col">
        <div className="grid flex-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {views.map((view) => {
            const entries = view.teamId
              ? mergeTeamMembers(
                  membersByTeam.get(view.teamId) ?? [],
                  recordsByTeam.get(view.teamId) ?? [],
                )
              : [];
            return (
              <div
                key={view.key}
                className="flex min-w-0 flex-col rounded-lg bg-bg-tertiary/40 px-3 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <TeamChip view={view} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-text-primary">
                      {view.name}
                    </p>
                    {/* 한 줄로 두되 좁으면 말줄임 — 오른쪽 점수와 겹치지 않게 */}
                    <p className="truncate text-xs text-text-tertiary">
                      {view.matches.length}매치 · {view.row.totalKills}킬 ·{" "}
                      {view.row.totalDeaths}사망
                      {view.chickens > 0 ? ` · 치킨 ${view.chickens}` : ""}
                      {view.hasProvisional ? " · 수기" : ""}
                    </p>
                  </div>
                  <p className="shrink-0 whitespace-nowrap text-lg font-black tabular-nums text-text-primary">
                    {view.row.totalPoints > 0 ? "+" : ""}
                    {view.row.totalPoints}
                    <span className="ml-0.5 text-xs text-text-tertiary">
                      점
                    </span>
                  </p>
                </div>
                {/* 팀원별 킬/사망과 개인 점수 — 넓은 화면에서는 남는 높이에 고르게 편다 */}
                {entries.length > 0 && (
                  <ul className="mt-2 flex flex-1 flex-col justify-evenly gap-1 border-t border-white/5 pt-2">
                    {entries.map((entry) => (
                      <li
                        key={entry.key}
                        className="flex items-center gap-2 text-sm"
                      >
                        <span className="min-w-0 flex-1 truncate text-text-secondary">
                          {entry.name}
                        </span>
                        <span className="whitespace-nowrap tabular-nums text-text-tertiary">
                          {entry.player ? (
                            <>
                              <b className="font-bold text-text-primary">
                                {entry.player.kills}
                              </b>
                              킬 ·{" "}
                              <span
                                className={
                                  entry.player.deaths > 0
                                    ? "text-accent-danger"
                                    : ""
                                }
                              >
                                {entry.player.deaths}
                              </span>
                              사망
                            </>
                          ) : (
                            "–"
                          )}
                        </span>
                        <b
                          className={`w-9 text-right font-black tabular-nums ${
                            !entry.player
                              ? "text-text-tertiary"
                              : entry.player.points < 0
                                ? "text-accent-danger"
                                : "text-text-primary"
                          }`}
                        >
                          {entry.player ? signed(entry.player.points) : 0}
                        </b>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
        {scrim.rounds.length === 0 && (
          <p className="px-1 pt-2 break-keep text-xs text-text-secondary">
            4명이 같은 스쿼드로 플레이한 매치를 1분마다 자동으로 가져옵니다.
            PUBG 반영에 10~15분 걸립니다.
          </p>
        )}
      </div>
    </Slide>
  );
}

function StatusSlide({
  scrim,
  views,
  now,
  winRule,
  collectorEnabled,
}: {
  scrim: KillMatchScrim;
  views: TeamView[];
  now: number;
  winRule: string;
  collectorEnabled: boolean;
}) {
  const target = scrim.targetPoints ?? null;
  const lead = scrim.rounds.length > 0 ? views[0] : undefined;
  const second = views[1];
  const cutoffMs = scrim.cutoffAt ? Date.parse(scrim.cutoffAt) : null;
  const done = scrim.status === "COMPLETED";
  const running = !done && cutoffMs !== null && now < cutoffMs;

  // 막대 눈금 범위 — 0 과 목표가 늘 들어가고, 감점 팀이 있으면 아래로 넓힌다
  const totals = views.map((view) => view.row.totalPoints);
  const lo = Math.min(-10, Math.floor(Math.min(0, ...totals) / 10) * 10);
  const top = Math.max(target ?? 0, ...totals, 10);
  const hi = Math.ceil((top + (top - lo) * 0.08) / 10) * 10;
  const pct = (value: number) =>
    ((Math.max(lo, Math.min(hi, value)) - lo) / (hi - lo)) * 100;
  const step = hi - lo > 80 ? 20 : 10;
  const ticks: number[] = [];
  for (let value = lo; value <= hi; value += step) {
    if (target === null || Math.abs(value - target) >= step / 2)
      ticks.push(value);
  }

  return (
    <Slide
      title={target ? `목표 ${target}점 레이스` : "팀 순위"}
      note={
        target
          ? `막대 = 지금 점수 · 노란 선 = 목표 ${target}점 · 감점이면 0 왼쪽으로`
          : "막대 = 지금 점수 · 감점이면 0 왼쪽으로"
      }
    >
      {/* 맨 위: 지금 1위(또는 목표 달성 팀)와 남은 시간 */}
      <div className="m-keep-border mb-4 flex flex-col gap-3 rounded-lg border border-accent-primary/30 bg-accent-primary/[0.07] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="min-w-0">
          {scrim.targetWinner ? (
            <>
              <p className="text-xs font-extrabold text-accent-primary">
                {done ? "최종 우승 · " : ""}목표 {target}점 먼저 달성
              </p>
              <LeadName
                view={views.find(
                  (view) => view.teamId === scrim.targetWinner!.teamId,
                )}
                fallback={scrim.targetWinner.teamName}
              />
              <p className="mt-1 break-keep text-xs text-text-secondary sm:text-sm">
                {clockTime(scrim.targetWinner.reachedAt)}에 끝난 매치에서 목표
                돌파 · 이후 시작한 매치는 점수 제외
                {!done &&
                  " · 그 전에 시작한 매치가 남았으면 반영을 기다린 뒤 확정"}
              </p>
            </>
          ) : lead ? (
            <>
              <p className="text-xs font-extrabold text-text-secondary">
                {done ? "최종 우승" : "지금 1위"}
              </p>
              <LeadName view={lead} />
              <p className="mt-1 break-keep text-xs text-text-secondary sm:text-sm">
                {[
                  target !== null && !lead.reached
                    ? targetGapText(target, lead.row.totalPoints)
                    : null,
                  `${lead.matches.length}매치`,
                  `${lead.row.totalKills}킬 ${lead.row.totalDeaths}사망`,
                  second
                    ? `2위와 ${lead.row.totalPoints - second.row.totalPoints}점 차`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </>
          ) : (
            <>
              <p className="text-xs font-extrabold text-text-secondary">
                지금 1위
              </p>
              <p className="mt-1 text-xl font-black text-text-primary">
                아직 기록된 매치가 없습니다
              </p>
              <p className="mt-1 text-xs text-text-secondary sm:text-sm">
                4명이 같은 스쿼드로 플레이한 매치를 1분마다 자동으로 가져옵니다.
                PUBG 반영에 10~15분 걸립니다.
              </p>
            </>
          )}
        </div>
        <div className="flex flex-none items-baseline gap-3 rounded-md bg-black/30 px-4 py-2.5 sm:block sm:text-right">
          {done ? (
            <>
              <p className="whitespace-nowrap text-xs text-text-tertiary">
                상태
              </p>
              <p className="text-2xl font-black text-text-primary">집계 확정</p>
            </>
          ) : running && !scrim.targetWinner ? (
            <>
              <p className="whitespace-nowrap text-xs text-text-tertiary">
                {winRule === "TARGET" ? "최대 남은 시간" : "남은 시간"}
              </p>
              <p className="text-3xl font-black tabular-nums text-text-primary sm:text-4xl">
                {formatRemaining(cutoffMs! - now)}
              </p>
              <p className="text-xs text-text-tertiary">
                {clockTime(scrim.cutoffAt!)} 전에 시작한 매치까지
              </p>
            </>
          ) : scrim.finish ? (
            // 제한시간 뒤 — 마지막 판이 PUBG 에 올라올 때까지 받고 자동 확정한다
            <>
              <p className="whitespace-nowrap text-xs text-text-tertiary">
                최종 집계 · 자동 확정까지
              </p>
              <p className="text-3xl font-black tabular-nums text-text-primary sm:text-4xl">
                {formatRemaining(
                  Math.max(0, Date.parse(scrim.finish.finalizeAt) - now),
                )}
              </p>
              <p className="whitespace-nowrap text-xs text-text-tertiary">
                {clockTime(scrim.finish.finalizeAt)} 확정 · 팀장 끝남{" "}
                {scrim.finish.finishedTeamIds.length}/{views.length}
              </p>
            </>
          ) : (
            <>
              <p className="whitespace-nowrap text-xs text-text-tertiary">
                마감
              </p>
              <p className="text-2xl font-black text-text-primary sm:text-3xl">
                {scrim.cutoffAt ? clockTime(scrim.cutoffAt) : "-"}
              </p>
              <p className="text-xs text-text-tertiary">
                {scrim.targetWinner
                  ? "목표 달성으로 일찍 마감"
                  : "마지막 매치 결과 수집 중"}
              </p>
            </>
          )}
        </div>
      </div>

      {/* 팀별 레이스 — 눈금은 한 번만, 폰에서는 팀마다 세 줄로 쌓인다 */}
      <div className="grid gap-x-4 px-3 sm:grid-cols-[2rem_minmax(8rem,12rem)_1fr_minmax(14rem,20rem)_6.5rem]">
        <div className="col-span-full mb-1 grid sm:col-start-3 sm:col-end-4">
          <div className="relative h-4">
            {ticks.map((value) => (
              <span
                key={value}
                className={`absolute -translate-x-1/2 whitespace-nowrap text-[11px] tabular-nums ${
                  value === 0
                    ? "font-bold text-text-secondary"
                    : "text-text-tertiary"
                }`}
                style={{ left: `${pct(value)}%` }}
              >
                {value}
              </span>
            ))}
            {target !== null && (
              <span
                className="absolute -translate-x-1/2 whitespace-nowrap text-[11px] font-extrabold text-accent-primary"
                style={{ left: `${pct(target)}%` }}
              >
                목표 {target}
              </span>
            )}
          </div>
        </div>
      </div>
      <ol className="flex flex-1 flex-col justify-around gap-1.5">
        {views.map((view) => {
          const total = view.row.totalPoints;
          const zero = pct(0);
          const value = pct(total);
          const [from, to] = total >= 0 ? [zero, value] : [value, zero];
          const isLead =
            lead?.key === view.key ||
            (scrim.targetWinner && view.teamId === scrim.targetWinner.teamId);
          const perMatch =
            view.matches.length > 0 ? total / view.matches.length : 0;
          return (
            <li
              key={view.key}
              className={`grid grid-cols-[1.5rem_1fr_auto] items-center gap-x-3 gap-y-2 rounded-lg px-3 py-3 sm:grid-cols-[2rem_minmax(8rem,12rem)_1fr_minmax(14rem,20rem)_6.5rem] sm:gap-x-4 sm:py-4 ${
                isLead ? "bg-accent-primary/[0.12]" : ""
              }`}
            >
              <span
                className={`text-lg font-black tabular-nums ${isLead ? "text-accent-primary" : "text-text-tertiary"}`}
              >
                {scrim.rounds.length > 0 ? view.rank : "-"}
              </span>
              <span className="flex min-w-0 items-center text-base font-extrabold text-text-primary">
                <TeamChip view={view} size={22} />
                <span className="truncate">{view.name}</span>
              </span>
              {/* 막대 — 폰에서는 이름 아래 한 줄을 다 쓴다 */}
              <div className="relative col-span-full row-start-2 h-6 bg-bg-tertiary sm:col-span-1 sm:col-start-3 sm:row-start-1">
                <i
                  className="absolute inset-y-0"
                  style={{
                    left: `${from}%`,
                    width: `${to - from}%`,
                    background: view.color,
                    opacity: isLead ? 1 : 0.72,
                  }}
                />
                <u
                  className="absolute -inset-y-1 w-0.5 bg-text-tertiary"
                  style={{ left: `${zero}%` }}
                />
                {target !== null && (
                  <s
                    className="absolute -inset-y-1.5 w-[3px] bg-accent-primary"
                    style={{ left: `${pct(target)}%` }}
                  />
                )}
                {/* 지금 점수 — 감점 팀은 0 선 오른쪽 빈칸에 둬서 화면 밖으로 안 나가게 */}
                <em
                  className={`absolute top-1/2 -translate-y-1/2 whitespace-nowrap px-2 text-[13px] font-black not-italic ${
                    total < 0 ? "text-accent-danger" : "text-text-primary"
                  }`}
                  style={{ left: `${total >= 0 ? value : zero}%` }}
                >
                  {total}점
                </em>
              </div>
              <div className="col-span-full row-start-3 grid grid-cols-5 text-[11px] text-text-tertiary sm:col-span-1 sm:col-start-4 sm:row-start-1 sm:text-right">
                {[
                  [view.matches.length, "매치"],
                  [view.row.totalKills, "킬"],
                  [view.row.totalDeaths, "사망"],
                  [view.chickens, "치킨"],
                ].map(([num, label]) => (
                  <span key={label as string}>
                    <b
                      className={`block text-base font-extrabold tabular-nums ${
                        label === "치킨" && (num as number) > 0
                          ? "text-accent-primary"
                          : "text-text-primary"
                      }`}
                    >
                      {num}
                    </b>
                    {label}
                  </span>
                ))}
                <span>
                  <b
                    className={`block text-base font-extrabold tabular-nums ${perMatch < 0 ? "text-accent-danger" : "text-text-primary"}`}
                  >
                    {perMatch > 0 ? "+" : ""}
                    {perMatch.toFixed(1)}
                  </b>
                  매치당
                </span>
              </div>
              <div className="col-start-3 row-start-1 text-right sm:col-start-5">
                <b
                  className={`block text-2xl font-black leading-none tabular-nums sm:text-3xl ${total < 0 ? "text-accent-danger" : "text-text-primary"}`}
                >
                  {total}
                </b>
                <small className="whitespace-nowrap text-[11px] text-text-tertiary">
                  {view.reached
                    ? "목표 달성"
                    : target !== null
                      ? targetGapText(target, total, true)
                      : `${view.matches.length}매치`}
                </small>
              </div>
            </li>
          );
        })}
      </ol>

      {done ? (
        <p className="mt-3 break-keep text-xs text-text-tertiary">
          방장이 확정한 최종 결과입니다 · 팀원·매치 기록과 점수 추이는 옆 장에서
          볼 수 있습니다
        </p>
      ) : (
        <p className="mt-3 break-keep text-xs text-text-tertiary">
          {scrim.lastCollectedAt
            ? `마지막 조회 ${new Date(scrim.lastCollectedAt).toLocaleTimeString("ko-KR")}`
            : "첫 매치 기록을 기다리고 있습니다."}{" "}
          · 4명이 같은 스쿼드로 플레이한 매치만 셉니다 · 마지막 매치까지 반영된
          뒤 방장이 확정해주세요
        </p>
      )}
      {!done && (!collectorEnabled || scrim.collectionError) && (
        <p className="mt-1 text-xs text-accent-warning">
          {scrim.collectionError ??
            "자동 수집 연결을 사용할 수 없습니다. 운영자에게 문의해주세요."}
        </p>
      )}
    </Slide>
  );
}

function LeadName({
  view,
  fallback,
}: {
  view: TeamView | undefined;
  fallback?: string;
}) {
  return (
    <p className="mt-1 flex min-w-0 items-center text-2xl font-black text-text-primary sm:text-3xl">
      {view && <TeamChip view={view} size={28} />}
      <span className="truncate">{view?.name ?? fallback}</span>
      {view && (
        <b className="ml-3 whitespace-nowrap text-accent-primary">
          {view.row.totalPoints}점
        </b>
      )}
    </p>
  );
}

// ────────────────────────────────────────────────────────────────────────
// 2. 팀원 기록
// ────────────────────────────────────────────────────────────────────────

function MembersSlide({
  scrim,
  views,
  teams,
  coop,
}: {
  scrim: KillMatchScrim;
  views: TeamView[];
  teams: KillMatchRoomTeam[];
  /** 벽킬내기 — 모두 한편이라 「N위」와 1위 강조를 뺀다 */
  coop: boolean;
}) {
  const recordsByTeam = new Map(
    (scrim.teamPlayers ?? []).map((team) => [team.teamId, team.players]),
  );
  const membersByTeam = new Map(
    teams.map((team) => [team.id, team.members ?? []]),
  );
  const started = scrim.rounds.length > 0;
  const rule = scrim.pointRule;
  // 사람별 사망 감점표 — 빈 표({})는 모두 기본값이라 없는 것으로 본다
  const byUser =
    rule.deathPointsByUser && Object.keys(rule.deathPointsByUser).length > 0
      ? rule.deathPointsByUser
      : null;
  /** 이 사람이 죽으면 깎이는 점수(음수 또는 0). 표에 없으면 기본값 */
  const penaltyOf = (userId: string | null) =>
    (userId ? byUser?.[userId] : undefined) ?? rule.deathPoints ?? 0;
  const deathNote = byUser
    ? " · 사망 감점은 사람마다 달라요(이름 아래 표시)"
    : (rule.deathPoints ?? 0) !== 0
      ? ` · 사망 ${signed(rule.deathPoints ?? 0)}`
      : "";
  return (
    <Slide
      title="팀원 기록"
      note={`킬/사망/어시스트 · 개인 점수 = 킬 ${signed(rule.killPoints)}${deathNote}${
        rule.top10SurvivorNoDeathPenalty
          ? " · 개인 생존 10명 안에서 죽으면 감점 없음"
          : ""
      } (치킨 보너스는 팀 점수에만)`}
    >
      <div className="grid flex-1 auto-rows-fr gap-3 lg:grid-cols-2">
        {views
          .filter((view) => !!view.teamId)
          .map((view) => {
            const entries = mergeTeamMembers(
              membersByTeam.get(view.teamId!) ?? [],
              recordsByTeam.get(view.teamId!) ?? [],
            );
            // 벽킬내기는 순위가 없다 — 1위 강조를 하지 않는다
            const first = !coop && started && view.rank === 1;
            return (
              <div
                key={view.key}
                className={`m-keep-border flex flex-col rounded-lg border p-3 ${
                  first
                    ? "border-accent-primary/40 bg-accent-primary/[0.08]"
                    : "border-transparent bg-bg-primary/40"
                }`}
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="flex min-w-0 items-center font-extrabold text-text-primary">
                    {(!coop || !started) && (
                      <span className="mr-1.5 whitespace-nowrap text-xs text-text-tertiary">
                        {started ? `${view.rank}위` : "대기"}
                      </span>
                    )}
                    <TeamChip view={view} />
                    <span className="truncate">{view.name}</span>
                  </p>
                  <p className="whitespace-nowrap text-xs text-text-tertiary">
                    {view.row.totalKills}킬 · {view.row.totalDeaths}사망 ·{" "}
                    <b
                      className={`text-sm ${view.row.totalPoints < 0 ? "text-accent-danger" : "text-text-primary"}`}
                    >
                      {view.row.totalPoints}점
                    </b>
                  </p>
                </div>
                <ul className="grid flex-1 auto-rows-fr gap-1">
                  {entries.map((entry) => (
                    <MemberRow
                      key={entry.key}
                      entry={entry}
                      deathPenalty={byUser ? penaltyOf(entry.userId) : null}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
      </div>
    </Slide>
  );
}

function MemberRow({
  entry,
  deathPenalty,
}: {
  entry: TeamMemberEntry;
  /** 사람별 감점이 있는 방에서만 — 이 사람이 죽으면 깎이는 점수(음수 또는 0) */
  deathPenalty: number | null;
}) {
  const player = entry.player;
  const kda = player
    ? (player.kills + player.assists) / Math.max(1, player.deaths)
    : 0;
  return (
    <li className="grid grid-cols-[1fr_auto_2.75rem] items-center gap-3 rounded bg-black/20 px-3 py-2 sm:grid-cols-[1fr_auto_4.5rem_3rem]">
      <span className="min-w-0">
        <span className="block truncate">
          <b className="text-sm text-text-primary">{entry.name}</b>
          {entry.pubgName && entry.pubgName !== entry.name && (
            <span className="ml-1.5 text-[11px] text-text-tertiary">
              {entry.pubgName}
            </span>
          )}
        </span>
        {/* 사람별 감점 — 이름 아래 작은 글자로 「데스 −3」 */}
        {deathPenalty !== null && (
          <span className="block truncate text-[11px] leading-tight text-text-tertiary">
            {deathPenalty === 0
              ? "데스 감점 없음"
              : `데스 −${Math.abs(deathPenalty)}`}
          </span>
        )}
      </span>
      <span className="whitespace-nowrap text-sm tabular-nums text-text-secondary">
        {player ? (
          <>
            <b className="text-text-primary">{player.kills}</b>/
            <span className="text-accent-danger">{player.deaths}</span>/
            {player.assists}
            <small className="ml-2 hidden text-[11px] text-text-tertiary sm:inline">
              KDA {kda.toFixed(1)}
            </small>
          </>
        ) : (
          <span className="text-xs text-text-tertiary">기록 대기</span>
        )}
      </span>
      <span className="hidden whitespace-nowrap text-right text-[11px] text-text-tertiary sm:block">
        {player ? `딜 ${Math.round(player.damage).toLocaleString()}` : ""}
      </span>
      <b
        className={`text-right text-sm font-black tabular-nums ${
          !player
            ? "text-text-tertiary"
            : player.points < 0
              ? "text-accent-danger"
              : "text-accent-primary"
        }`}
      >
        {player ? signed(player.points) : 0}
      </b>
    </li>
  );
}

// ────────────────────────────────────────────────────────────────────────
// 3. 매치 기록
// ────────────────────────────────────────────────────────────────────────

function MatchesSlide({
  scrim,
  views,
  canEdit,
  editingRound,
  onEditRound,
  renderEditor,
  onRemoveProvisional,
}: {
  scrim: KillMatchScrim;
  views: TeamView[];
  canEdit: boolean;
  editingRound: number | null;
  onEditRound: (roundNumber: number | null) => void;
  renderEditor: (roundNumber: number) => ReactNode;
  onRemoveProvisional?: (teamId: string | null, roundNumber: number) => void;
}) {
  const startMs = scrim.startsAt ? Date.parse(scrim.startsAt) : null;
  const rows = Math.max(0, ...views.map((view) => view.matches.length));
  // 팀 색 바탕 — 머리줄은 진하게, 칸은 옅게, 합계는 그 사이
  const tint = (view: TeamView, percent: number) => ({
    background: `color-mix(in srgb, ${view.color} ${percent}%, rgb(var(--color-bg-secondary)))`,
  });
  // 폰에서는 팀 하나에 152px(칸 38px)만 쓰므로 칸 여백·글자를 줄인다
  const cell =
    "h-10 whitespace-nowrap border-b border-r border-white/5 px-1 text-right text-xs tabular-nums sm:px-2.5 sm:text-[13px]";
  // 상세 점수표(맵별 치킨·사람별 감점·탑텐 면제)에서는 서버가 PUBG 자동 수집 판의
  // 수정을 거절한다 — 그 줄은 눌러도 편집기를 열지 않는다
  const detailedRule = needsDetailedPoints(scrim.pointRule);
  const editable = (match: TeamView["matches"][number]) =>
    canEdit && !match.provisional && !(detailedRule && match.auto);
  // 고칠 수 있는 줄이 하나라도 있을 때만 「줄을 누르면 결과 수정」을 적는다
  const anyEditable = views.some((view) => view.matches.some(editable));

  return (
    <Slide
      title="매치 기록"
      note={`노란 칸 = 치킨 · 줄 = 팀이 치른 N번째 매치 · 수기 = PUBG 기록이 오면 바뀜${anyEditable ? " · 줄을 누르면 결과 수정" : ""}`}
      className="h-[max(30rem,calc(100dvh-17rem))]"
    >
      {
        // 기록이 없어도 표를 그린다 — 팀 칸이 먼저 보여야 어느 팀 자리가 어디인지 안다
        // 표 안에서만 스크롤한다 — 팀 이름 줄·합계 줄은 고정
        <div className="min-h-0 flex-1 overflow-auto" data-no-swipe>
          {/*
            칸 너비를 고정한다 — 자동 너비면 「수기」 배지·긴 팀 이름이 든 팀만 칸이 넓어져
            팀마다 간격이 달라 보였다. # 칸만 좁게 두고 나머지는 모두 같은 너비로 나눈다.
          */}
          {/*
            최소 폭은 팀 수에 맞춘다 — 예전엔 팀 수와 무관하게 896px 고정이라 한 팀이어도
            폰에서 옆으로 스크롤했다. 폰은 팀당 9.5rem(2팀 = 328px, 360px 화면에 들어간다),
            넓은 화면은 팀당 14rem~22rem. 팀이 적을 때 표가 화면 폭을 다 채우면 칸이 지나치게
            벌어져 읽기 불편해서 위쪽도 막는다(사용자 지적 2026-12-24).
          */}
          <table
            className="h-full w-full min-w-[calc(1.5rem+var(--km-teams)*9.5rem)] table-fixed border-collapse text-[13px] sm:min-w-[calc(2rem+var(--km-teams)*14rem)] sm:max-w-[calc(2rem+var(--km-teams)*22rem)]"
            style={{ "--km-teams": views.length } as CSSProperties}
          >
            <colgroup>
              <col className="w-6 sm:w-8" />
              {views.flatMap((view) =>
                [0, 1, 2, 3].map((index) => (
                  <col key={`${view.key}-${index}`} />
                )),
              )}
            </colgroup>
            <thead>
              <tr>
                <th className="sticky left-0 top-0 z-20 w-6 bg-bg-secondary sm:w-8" />
                {views.map((view) => (
                  <th
                    key={view.key}
                    colSpan={4}
                    className="sticky top-0 z-10 h-10 px-1.5 text-left sm:px-2.5"
                    style={tint(view, 28)}
                  >
                    <span className="flex items-center text-sm font-extrabold text-text-primary">
                      <TeamChip view={view} />
                      <span className="min-w-0 truncate">{view.name}</span>
                      <small className="ml-auto shrink-0 pl-2 text-[11px] font-semibold text-text-secondary">
                        {view.matches.length}매치
                      </small>
                    </span>
                  </th>
                ))}
              </tr>
              <tr className="text-[11px] font-semibold text-text-tertiary">
                <th className="sticky left-0 top-10 z-20 bg-bg-secondary px-1 text-left sm:px-2">
                  #
                </th>
                {views.map((view) =>
                  ["종료", "순위", "킬/사망", "점수"].map((label) => (
                    <th
                      key={`${view.key}-${label}`}
                      className="sticky top-10 z-10 h-7 whitespace-nowrap border-r border-white/5 px-1 text-right sm:px-2.5"
                      style={tint(view, 12)}
                    >
                      {/* 폰 칸(38px)에는 「킬/사망」이 안 들어가 K/D 로 줄인다 */}
                      {label === "킬/사망" ? (
                        <>
                          <span className="sm:hidden">K/D</span>
                          <span className="hidden sm:inline">{label}</span>
                        </>
                      ) : (
                        label
                      )}
                    </th>
                  )),
                )}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, index) => (
                <tr key={index}>
                  <td className="sticky left-0 z-10 h-10 bg-bg-secondary px-1 text-xs text-text-tertiary sm:px-2">
                    {index + 1}
                  </td>
                  {views.map((view) => {
                    const match = view.matches[index];
                    if (!match)
                      return (
                        <td
                          key={view.key}
                          colSpan={4}
                          className="h-10 border-b border-white/5"
                          style={tint(view, 9)}
                        />
                      );
                    const { result, roundNumber, provisional } = match;
                    const chicken = result.placement === 1;
                    const editing = editingRound === roundNumber;
                    const style = chicken
                      ? {
                          background:
                            "color-mix(in srgb, rgb(var(--color-accent-primary)) 30%, rgb(var(--color-bg-secondary)))",
                        }
                      : tint(view, 9);
                    // 수기 결과는 위 입력창에서 고친다 — 누르면 그 판이 채워진 채로 열린다(지우기도 거기서)
                    const click = provisional
                      ? onRemoveProvisional
                        ? {
                            onClick: () =>
                              onRemoveProvisional(view.teamId, roundNumber),
                            role: "button",
                            title: "수기 결과 — 눌러서 고치기",
                          }
                        : {}
                      : editable(match)
                        ? {
                            onClick: () =>
                              onEditRound(editing ? null : roundNumber),
                            role: "button",
                            title: "눌러서 이 매치 결과 수정",
                          }
                        : canEdit && detailedRule && match.auto
                          ? {
                              title:
                                "PUBG에서 자동으로 가져온 매치는 이 점수표에서 고칠 수 없습니다",
                            }
                          : {};
                    // 눌러서 뭔가 되는 칸만 손가락 커서
                    const base = `${cell} ${"onClick" in click ? "cursor-pointer" : ""} ${
                      editing
                        ? "outline outline-1 -outline-offset-1 outline-accent-primary"
                        : ""
                    }`;
                    return [
                      <td
                        key={`${view.key}-t`}
                        className={`${base} text-text-secondary`}
                        style={style}
                        {...click}
                      >
                        {provisional ? (
                          <span
                            className="rounded-sm bg-white/10 px-1 py-px text-[10px] font-bold text-text-secondary"
                            title="팀이 직접 적은 결과 — PUBG 기록이 들어오면 바뀝니다"
                          >
                            수기
                          </span>
                        ) : startMs !== null && result.finishedAt ? (
                          `${minutesFrom(startMs, result.finishedAt)}분`
                        ) : (
                          "–"
                        )}
                      </td>,
                      <td
                        key={`${view.key}-p`}
                        className={`${base} ${chicken ? "font-black text-accent-primary" : "text-text-secondary"}`}
                        style={style}
                        {...click}
                      >
                        {/* 폰 칸에는 배지가 안 들어간다 — 노란 칸과 굵은 글자로 치킨을 알린다 */}
                        {chicken && (
                          <span className="mr-1.5 hidden rounded-sm bg-accent-primary px-1 py-px align-[1px] text-[10px] font-black text-accent-on sm:inline">
                            치킨
                          </span>
                        )}
                        #{result.placement}
                      </td>,
                      <td
                        key={`${view.key}-k`}
                        className={`${base} text-text-primary`}
                        style={style}
                        {...click}
                      >
                        {result.kills}
                        <span className="sm:mx-1">/</span>
                        {result.deaths}
                      </td>,
                      <td
                        key={`${view.key}-s`}
                        className={`${base} font-extrabold ${result.points < 0 ? "text-accent-danger" : "text-text-primary"}`}
                        style={style}
                        {...click}
                      >
                        {signed(result.points)}
                      </td>,
                    ];
                  })}
                </tr>
              ))}
              {/* 남는 높이는 이 빈 줄이 받는다 — 팀 색 바탕이 아래까지 이어진다 */}
              <tr className="h-full">
                <td className="sticky left-0 bg-bg-secondary" />
                {views.map((view) => (
                  <td
                    key={view.key}
                    colSpan={4}
                    className="border-r border-white/5 text-center align-top text-xs text-text-tertiary"
                    style={tint(view, 9)}
                  >
                    {/* 아직 한 판도 없는 팀 — 칸은 지키고 기다리는 중임을 적는다 */}
                    {view.matches.length === 0 && (
                      <span className="block pt-4">기록 대기</span>
                    )}
                  </td>
                ))}
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <td className="sticky bottom-0 left-0 z-20 bg-bg-secondary" />
                {views.map((view) => (
                  <td
                    key={view.key}
                    colSpan={4}
                    className="sticky bottom-0 z-10 h-10 whitespace-nowrap px-1.5 text-right sm:px-2.5"
                    style={tint(view, 18)}
                  >
                    <small className="mr-1.5 text-[11px] text-text-tertiary sm:mr-2.5">
                      치킨 {view.chickens}회
                    </small>
                    <small className="mr-1.5 text-[11px] text-text-tertiary sm:mr-2">
                      합계
                    </small>
                    <b
                      className={`text-base font-black tabular-nums ${
                        view.row.totalPoints < 0
                          ? "text-accent-danger"
                          : "text-text-primary"
                      }`}
                    >
                      {signed(view.row.totalPoints)}
                    </b>
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      }
      {editingRound !== null && (
        <div className="mt-3">{renderEditor(editingRound)}</div>
      )}
    </Slide>
  );
}

// ────────────────────────────────────────────────────────────────────────
// 4. 점수 추이
// ────────────────────────────────────────────────────────────────────────

function TrendSlide({
  scrim,
  views,
  now,
  coop,
}: {
  scrim: KillMatchScrim;
  views: TeamView[];
  now: number;
  /** 벽킬내기 — 목표는 모두 합친 점수 기준이라 스쿼드별 선에 목표 점선을 긋지 않는다 */
  coop: boolean;
}) {
  const startMs = scrim.startsAt ? Date.parse(scrim.startsAt) : null;
  const target = coop ? null : (scrim.targetPoints ?? null);

  // 팀마다 (분, 누적 점수) — 종료 시각이 없는 직접 입력 매치는 앞 매치 시각을 잇는다
  const series = views.map((view) => {
    let total = 0;
    let lastMin = 0;
    const points: [number, number][] = [[0, 0]];
    for (const { result } of view.matches) {
      total += result.points;
      if (startMs !== null && result.finishedAt)
        lastMin = minutesFrom(startMs, result.finishedAt);
      points.push([lastMin, total]);
    }
    return { view, points };
  });

  // 가로축: 제한 시간까지. 목표만 있는 방(최대 6시간)은 마지막 매치 + 여유까지만
  const lastMinute = Math.max(
    0,
    ...series.flatMap((s) => s.points.map(([m]) => m)),
  );
  const nowMin =
    startMs !== null && scrim.status !== "COMPLETED"
      ? Math.max(
          0,
          (Math.min(now, scrim.cutoffAt ? Date.parse(scrim.cutoffAt) : now) -
            startMs) /
            60_000,
        )
      : null;
  const planned =
    startMs !== null && scrim.cutoffAt && !scrim.targetWinner
      ? (Date.parse(scrim.cutoffAt) - startMs) / 60_000
      : 0;
  const span = Math.max(
    30,
    planned <= 120 ? planned : 0,
    lastMinute + 10,
    (nowMin ?? 0) + 5,
  );
  const xStep = span > 150 ? 30 : span > 60 ? 10 : 5;
  const maxX = Math.ceil(span / xStep) * xStep;

  const values = series.flatMap((s) => s.points.map(([, v]) => v));
  const yLo = Math.min(-10, Math.floor(Math.min(0, ...values) / 10) * 10);
  const yHi = Math.max(
    10,
    Math.ceil(Math.max(target ?? 0, ...values) / 10) * 10 + 10,
  );
  const yStep = yHi - yLo > 80 ? 20 : 10;

  const W = 1200;
  const H = 440;
  const PAD = { l: 46, r: 120, t: 16, b: 30 };
  const x = (m: number) => PAD.l + (m / maxX) * (W - PAD.l - PAD.r);
  const y = (v: number) =>
    H - PAD.b - ((v - yLo) / (yHi - yLo)) * (H - PAD.t - PAD.b);

  // 끝 이름표가 겹치지 않게 세로로 밀어낸다
  const placed: { x: number; y: number }[] = [];
  const labels = series.map(({ view, points }) => {
    const [m, v] = points[points.length - 1];
    let ly = y(v) + 4;
    while (
      placed.some((p) => Math.abs(p.y - ly) < 16 && Math.abs(p.x - x(m)) < 110)
    )
      ly += 16;
    placed.push({ x: x(m), y: ly });
    return { view, cx: x(m), cy: y(v), ly, value: v };
  });

  const yTicks: number[] = [];
  for (let v = yLo; v <= yHi; v += yStep) yTicks.push(v);
  const xTicks: number[] = [];
  for (let m = 0; m <= maxX; m += xStep) xTicks.push(m);

  return (
    <Slide
      title="점수 추이"
      note={
        coop
          ? "매치 종료 시각 기준 스쿼드별 누적 점수 · 목표는 모두 합친 점수 기준(현황 장)"
          : `매치 종료 시각 기준 누적 점수${target ? ` · 점선 = 목표 ${target}점` : ""}`
      }
    >
      {startMs === null ? (
        <p className="flex flex-1 items-center justify-center text-sm text-text-tertiary">
          시작 시각이 없어 그래프를 그릴 수 없습니다.
        </p>
      ) : (
        <div className="flex flex-1 items-center overflow-x-auto" data-no-swipe>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="h-auto w-[47.5rem] max-w-none sm:w-full"
            role="img"
            aria-label="팀별 누적 점수 추이"
          >
            {yTicks.map((v) => (
              <g key={v}>
                <line
                  x1={PAD.l}
                  x2={W - PAD.r}
                  y1={y(v)}
                  y2={y(v)}
                  stroke={
                    v === 0 ? "rgba(255,255,255,.3)" : "rgba(255,255,255,.06)"
                  }
                />
                <text
                  x={PAD.l - 8}
                  y={y(v) + 4}
                  textAnchor="end"
                  className="fill-text-tertiary text-[12px]"
                >
                  {v}
                </text>
              </g>
            ))}
            {xTicks.map((m) => (
              <text
                key={m}
                x={x(m)}
                y={H - 8}
                textAnchor="middle"
                className="fill-text-tertiary text-[12px]"
              >
                {m}분
              </text>
            ))}
            {target !== null && (
              <>
                <line
                  x1={PAD.l}
                  x2={W - PAD.r}
                  y1={y(target)}
                  y2={y(target)}
                  stroke="rgb(var(--color-accent-primary))"
                  strokeDasharray="6 5"
                />
                <text
                  x={W - PAD.r + 6}
                  y={y(target) + 4}
                  className="fill-accent-primary text-[12px] font-bold"
                >
                  목표 {target}
                </text>
              </>
            )}
            {nowMin !== null && (
              <>
                <line
                  x1={x(nowMin)}
                  x2={x(nowMin)}
                  y1={PAD.t}
                  y2={H - PAD.b}
                  stroke="rgba(255,255,255,.3)"
                  strokeDasharray="2 4"
                />
                <text
                  x={x(nowMin)}
                  y={PAD.t + 10}
                  textAnchor="middle"
                  className="fill-text-secondary text-[12px]"
                >
                  지금
                </text>
              </>
            )}
            {series.map(({ view, points }) => (
              <polyline
                key={view.key}
                points={points.map(([m, v]) => `${x(m)},${y(v)}`).join(" ")}
                fill="none"
                stroke={view.color}
                strokeWidth={!coop && view.rank === 1 ? 3 : 2}
                strokeLinejoin="round"
              />
            ))}
            {labels.map(({ view, cx, cy, ly, value }) => (
              <g key={view.key}>
                <circle cx={cx} cy={cy} r={4} fill={view.color} />
                <text
                  x={cx + 8}
                  y={ly}
                  className="fill-text-primary text-[12px] font-bold"
                >
                  {view.name.length > 6
                    ? `${view.name.slice(0, 5)}…`
                    : view.name}{" "}
                  {value}
                </text>
              </g>
            ))}
          </svg>
        </div>
      )}
    </Slide>
  );
}
