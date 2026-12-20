"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui";
import type { ScrimLeaderboardRow } from "@nexus/types";
import { SERIES_COLORS } from "./ScrimProgressChart";

/**
 * 킬내기 결과 화면의 세 영역 — 스코어보드 · 팀 스탯 · 매치 로그.
 *
 * 킬내기는 팀마다 각자 다른 매치를 돈다. 같은 시간에 어떤 팀은 5매치, 어떤 팀은
 * 3매치를 치르므로 "1R·2R" 축에 맞춘 꺾은선이나 라운드 표는 실제와 어긋난다
 * (수집기가 찾은 순서로 번호를 매길 뿐이라 A팀 1번과 B팀 1번은 서로 다른 매치다).
 *
 * 그래서 영역을 이렇게 나눴다.
 *  - 스코어보드: "목표까지 누가 얼마나 왔나". 팀마다 한 줄, 막대가 목표선에 먼저 닿으면 이긴다.
 *  - 팀 스탯: 스코어보드와 같은 줄 높이로 나란히 놓여, 같은 팀이 한 줄로 이어져 읽힌다.
 *  - 매치 로그: 엑셀 시트처럼 줄 = 그 팀의 N번째 매치, 칸 묶음 = 팀.
 *
 * 디자인 결정(사용자 2026-12-20): 테두리 없이 바탕색·간격으로만 나누고, 모서리는 각지게.
 */

/** 화면에 필요한 매치 정보. 페이지의 라운드 타입에서 이 부분만 쓴다. */
export type RaceRound = {
  id: string;
  roundNumber: number;
  status: string;
  endedAt?: string | null;
  /** 목표 달성 뒤에 끝나 점수에서 빠진 매치 */
  afterGoal?: boolean;
  results: {
    teamId: string | null;
    teamName: string;
    placement: number;
    kills: number;
    deaths: number;
    points: number;
  }[];
};

export type RaceGoal = {
  teamId: string | null;
  teamName: string;
  reachedAt: string | null;
  total: number;
} | null;

type TeamInfo = {
  id: string;
  name: string;
  members?: { id: string; user?: { username?: string; nickname?: string } }[];
};

/** 결과 행이 이 리더보드 줄의 것인지. 방 팀이 지워진 기록은 이름으로 맞춘다. */
export const isRowResult = (
  row: Pick<ScrimLeaderboardRow, "teamId" | "teamName">,
  result: { teamId: string | null; teamName: string },
) =>
  row.teamId && result.teamId
    ? row.teamId === result.teamId
    : row.teamName === result.teamName;

/** 색이 떨어진 팀(9번째부터)의 색 — 색을 지어내지 않고 중립색으로 접는다. */
const NEUTRAL_BAR = "rgb(var(--color-text-muted))";

/** 축 끝을 깔끔한 수로 올린다 (시간제 방의 트랙 끝). */
function niceMax(value: number): number {
  if (value <= 10) return 10;
  const step = value <= 50 ? 10 : value <= 200 ? 25 : 50;
  return Math.ceil(value / step) * step;
}

const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);

/** "testbot_03 팀" → "testbot_03". 영역 제목이 이미 팀 목록임을 말해 준다. */
const shortName = (name: string) => name.replace(/\s*팀$/, "");

/**
 * 색은 팀 정체성을 따라간다 — 순위가 바뀌어도 같은 팀은 같은 색.
 * 세 영역이 같은 함수를 써야 엠블럼·막대·시트 머리 색이 맞는다.
 */
function teamColorOf(leaderboard: ScrimLeaderboardRow[]) {
  const stableOrder = leaderboard
    .map((row) => row.teamId ?? row.teamName)
    .sort();
  return (row: Pick<ScrimLeaderboardRow, "teamId" | "teamName">) => {
    const slot = stableOrder.indexOf(row.teamId ?? row.teamName);
    return slot >= 0 && slot < SERIES_COLORS.length
      ? SERIES_COLORS[slot]
      : NEUTRAL_BAR;
  };
}

/**
 * 팀 이름 — 팀 색 엠블럼(이름 첫 글자) + 굵은 이름.
 * 세 영역에서 같은 모양으로 써서, 색 점 없이도 같은 팀임이 이어진다.
 */
function TeamName({
  name,
  color,
  small = false,
  stacked = false,
}: {
  name: string;
  color: string;
  small?: boolean;
  /** 엠블럼 아래에 이름을 둔다 (폰의 좁은 시트 머리 칸) */
  stacked?: boolean;
}) {
  const label = shortName(name);
  return (
    <span
      className={`flex min-w-0 items-center ${stacked ? "flex-col gap-0.5" : "gap-2"}`}
    >
      <span
        aria-hidden
        className={`grid shrink-0 place-items-center font-black text-[#0c0c0c] ${small ? "h-5 w-5 text-[11px]" : "h-6 w-6 text-xs"}`}
        style={{ background: color }}
      >
        {[...label][0]?.toUpperCase() ?? "?"}
      </span>
      <span
        className={`min-w-0 truncate font-extrabold text-text-primary ${stacked ? "max-w-[68px] text-[10px]" : "text-sm"}`}
      >
        {label}
      </span>
    </span>
  );
}

/** 영역 상자 — 테두리 없이 바탕색만. 폰에서는 앱 셸 규칙이 화면 양끝까지 펼친다. */
const SECTION =
  "min-w-0 rounded-none border border-transparent bg-bg-secondary p-3 sm:p-4";
/** 줄 높이. 스코어보드와 팀 스탯이 같은 값을 써야 좌우 줄이 맞는다. */
const ROW_H = "sm:h-[52px]";

function SectionHead({ title, note }: { title: string; note?: string }) {
  return (
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 className="whitespace-nowrap text-base font-bold text-text-primary">
        {title}
      </h3>
      {note && <p className="text-xs text-text-tertiary">{note}</p>}
    </div>
  );
}

/**
 * 지금 1위 — 화면을 열자마자 "누가 이기고 있나"가 보이게 맨 위에 둔다.
 *
 * 예전엔 이 자리에 요약 타일 네 개(총 매치·최다 킬·최고 매치·최다 치킨)가 있었는데,
 * 세 개는 팀 스탯에 이미 있는 숫자였다. 킬내기에서 제일 궁금한 건 지금 선두다.
 */
export function KillMatchLeader({
  leaderboard,
  targetScore,
  goal,
}: {
  leaderboard: ScrimLeaderboardRow[];
  targetScore: number | null;
  goal: RaceGoal;
}) {
  const leader = leaderboard[0];
  // 기록이 하나도 없으면 1위라고 부를 팀이 없다
  if (
    !leader ||
    leaderboard.every((row) => row.roundPoints.every((p) => p === null))
  )
    return null;

  const color = teamColorOf(leaderboard)(leader);
  const label = shortName(leader.teamName);
  const tied = leaderboard.filter(
    (row) => row.totalPoints === leader.totalPoints,
  ).length;
  const second = leaderboard[1];
  const games = leader.roundPoints.filter((p) => p !== null).length;
  const reached =
    !!goal || (!!targetScore && leader.totalPoints >= targetScore);

  return (
    <div className="m-no-bleed flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-none bg-bg-secondary px-3 py-3 sm:px-5 sm:py-4">
      <div className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden
          className="grid h-11 w-11 shrink-0 place-items-center text-xl font-black text-[#0c0c0c] sm:h-12 sm:w-12"
          style={{ background: color }}
        >
          {[...label][0]?.toUpperCase() ?? "?"}
        </span>
        <div className="min-w-0">
          <p className="whitespace-nowrap text-xs font-bold text-accent-primary">
            {reached ? "승리" : tied > 1 ? `공동 1위 · ${tied}팀` : "현재 1위"}
          </p>
          <p className="truncate text-xl font-black text-text-primary sm:text-2xl">
            {label}
          </p>
          <p className="break-keep text-xs text-text-secondary">
            {games}매치 · {leader.totalKills}킬 {leader.totalDeaths}데스
            {leader.wins > 0 && ` · 치킨 ${leader.wins}회`}
          </p>
        </div>
      </div>
      <div className="ml-auto text-right">
        <p className="whitespace-nowrap text-3xl font-black leading-none tabular-nums text-text-primary sm:text-4xl">
          {leader.totalPoints}
          <span className="ml-0.5 text-base font-bold text-text-secondary">
            점
          </span>
        </p>
        <p className="mt-1 whitespace-nowrap text-xs text-text-secondary">
          {/* 목표가 있으면 남은 점수, 그리고 2위와의 차이 */}
          {targetScore &&
            (reached
              ? `목표 ${targetScore}점 달성`
              : `목표까지 ${targetScore - leader.totalPoints}점`)}
          {second &&
            tied === 1 &&
            `${targetScore ? " · " : ""}2위와 ${leader.totalPoints - second.totalPoints}점 차`}
        </p>
      </div>
    </div>
  );
}

export function KillMatchRaceTrack({
  leaderboard,
  rounds,
  targetScore,
  goal,
  finished,
  teams = [],
}: {
  leaderboard: ScrimLeaderboardRow[];
  rounds: RaceRound[];
  /** 목표 점수. 없으면 시간제. */
  targetScore: number | null;
  goal: RaceGoal;
  /** 확정된 킬내기인지. 확정 뒤에는 "직전 매치" 표시를 뺀다. */
  finished: boolean;
  /** 방의 팀 목록 — 팀 스탯에서 팀원을 보여줄 때 쓴다. */
  teams?: TeamInfo[];
}) {
  // 팀 스탯에서 팀원을 펼쳐 볼 팀. 줄 높이를 지키려고 표 아래 한 줄에 보여준다.
  const [openTeam, setOpenTeam] = useState<string | null>(null);
  if (leaderboard.length === 0) return null;

  const colorOf = teamColorOf(leaderboard);
  const counted = rounds.filter(
    (round) => round.status === "COMPLETED" && !round.afterGoal,
  );
  /** 이 팀이 가장 최근에 끝낸 매치 */
  const lastGameOf = (row: ScrimLeaderboardRow) => {
    let last: { points: number; placement: number; at: number } | null = null;
    for (const round of counted) {
      const result = round.results.find((r) => isRowResult(row, r));
      if (!result) continue;
      const at = round.endedAt ? Date.parse(round.endedAt) : 0;
      if (!last || at >= last.at)
        last = { points: result.points, placement: result.placement, at };
    }
    return last;
  };

  const totals = leaderboard.map((row) => row.totalPoints);
  const top = Math.max(0, ...totals);
  // 트랙 오른쪽 끝: 목표가 있으면 목표, 없으면 지금 1위 점수를 올림한 값
  const end = targetScore ?? niceMax(top);
  // 트랙 왼쪽 끝: 마이너스로 내려간 팀이 있으면 그만큼 0점 선을 안쪽으로 민다
  const low = Math.floor(Math.min(0, ...totals) / 10) * 10;
  const pct = (value: number) =>
    ((Math.max(low, Math.min(end, value)) - low) / (end - low)) * 100;
  const zero = pct(0);

  const isWinnerRow = (row: ScrimLeaderboardRow) =>
    !!goal &&
    (goal.teamId && row.teamId
      ? goal.teamId === row.teamId
      : goal.teamName === row.teamName);
  /** 승리 팀 줄만 옅은 바탕 — 양쪽 영역에서 같은 줄에 깔린다. */
  const rowTone = (row: ScrimLeaderboardRow) =>
    isWinnerRow(row) ? "bg-accent-primary/[0.1]" : "";

  const opened = leaderboard.find(
    (row) => (row.teamId ?? row.teamName) === openTeam,
  );
  const openedMembers = opened
    ? (teams.find((team) => team.id === opened.teamId)?.members ?? [])
    : [];

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      {/* ── 스코어보드 ── */}
      <section className={SECTION}>
        <SectionHead
          title="스코어보드"
          note={
            targetScore
              ? `먼저 ${targetScore}점을 넘기면 승리`
              : "시간이 끝났을 때 총점이 높은 팀이 승리"
          }
        />
        {/* 칸 제목 — 폰에서는 트랙이 아래 줄로 내려가 제목 줄이 맞지 않으므로 뺀다 */}
        <div className="hidden h-6 grid-cols-[20px_minmax(100px,170px)_minmax(0,1fr)_72px] items-center gap-3 px-2 text-[11px] font-semibold text-text-tertiary sm:grid">
          <span className="text-center">#</span>
          <span>팀</span>
          <span>{targetScore ? `0점 ← → 목표 ${targetScore}점` : "총점"}</span>
          <span className="text-right">총점</span>
        </div>
        <ol>
          {leaderboard.map((row, index) => {
            const key = row.teamId ?? row.teamName;
            const color = colorOf(row);
            const value = pct(row.totalPoints);
            const last = finished ? null : lastGameOf(row);
            const reached = !!targetScore && row.totalPoints >= targetScore;
            // 막대 끝이 오른쪽에 붙으면 직전 매치 칩을 막대 안쪽으로 넣는다
            const chipInside = value > 72;
            return (
              // 순위가 바뀌면 줄이 위아래로 미끄러진다
              <motion.li
                key={key}
                layout
                transition={{ type: "spring", stiffness: 380, damping: 34 }}
                className={`grid grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 px-2 py-2 sm:grid-cols-[20px_minmax(100px,170px)_minmax(0,1fr)_72px] sm:gap-x-3 sm:py-0 ${ROW_H} ${rowTone(row)}`}
              >
                <span
                  className={`text-center text-base font-black ${index === 0 ? "text-accent-primary" : "text-text-tertiary"}`}
                >
                  {index + 1}
                </span>
                <TeamName name={row.teamName} color={color} />

                {/* 트랙 — 폰에서는 이름·총점 아래 줄로 내려 전체 폭을 쓴다 */}
                <span
                  className="relative order-last col-span-3 block h-4 sm:order-none sm:col-span-1 sm:h-[22px]"
                  role="img"
                  aria-label={`${row.teamName} ${row.totalPoints}점${targetScore ? `, 목표 ${targetScore}점` : ""}`}
                >
                  <span className="absolute inset-0 bg-bg-tertiary" />
                  {/* 0점 아래 구역 */}
                  {zero > 0 && (
                    <span
                      className="absolute inset-y-0 left-0 bg-accent-danger/[0.16]"
                      style={{ width: `${zero}%` }}
                    />
                  )}
                  <motion.span
                    className="absolute inset-y-0"
                    style={{ background: color }}
                    initial={false}
                    animate={{
                      left: `${Math.min(zero, value)}%`,
                      width: `${Math.max(Math.abs(value - zero), 0.8)}%`,
                    }}
                    transition={{ duration: 0.6, ease: "easeOut" }}
                  />
                  {zero > 0 && (
                    <span
                      className="absolute -inset-y-1 w-px bg-text-muted"
                      style={{ left: `${zero}%` }}
                    />
                  )}
                  {last && (
                    <span
                      className={`absolute top-1/2 hidden -translate-y-1/2 whitespace-nowrap bg-bg-primary/90 px-1.5 py-0.5 text-[11px] font-black sm:block ${last.points < 0 ? "text-accent-danger" : "text-text-primary"}`}
                      style={
                        chipInside
                          ? { right: `calc(${100 - value}% + 4px)` }
                          : { left: `calc(${Math.max(value, zero)}% + 6px)` }
                      }
                      title="직전 매치 점수"
                    >
                      {signed(last.points)}
                      {last.placement === 1 ? " 치킨" : ""}
                    </span>
                  )}
                  {/* 목표선 */}
                  {targetScore && (
                    <span className="absolute -inset-y-1 right-0 w-0.5 bg-accent-primary" />
                  )}
                </span>

                <span className="text-right">
                  <span
                    className={`block text-lg font-black leading-tight tabular-nums sm:text-xl ${row.totalPoints < 0 ? "text-accent-danger" : "text-text-primary"}`}
                  >
                    {row.totalPoints}
                  </span>
                  <span className="block whitespace-nowrap text-[11px] text-text-tertiary">
                    {targetScore
                      ? reached
                        ? "목표 달성"
                        : `목표까지 ${targetScore - row.totalPoints}`
                      : index === 0
                        ? "선두"
                        : `선두와 ${top - row.totalPoints}점 차`}
                  </span>
                </span>
              </motion.li>
            );
          })}
        </ol>
      </section>

      {/* ── 팀 스탯 ── */}
      <section className={SECTION}>
        <SectionHead title="팀 스탯" note="매치당 = 한 매치 평균 점수" />
        <div className="grid h-6 grid-cols-[minmax(0,1fr)_28px_28px_28px_30px_44px] items-center gap-1.5 px-2 text-right text-[11px] font-semibold text-text-tertiary sm:grid-cols-[minmax(0,1fr)_34px_34px_34px_40px_52px] sm:gap-2.5">
          <span className="text-left">팀</span>
          <span>매치</span>
          <span>킬</span>
          <span>데스</span>
          <span>치킨</span>
          <span className="whitespace-nowrap">매치당</span>
        </div>
        <ul>
          {leaderboard.map((row) => {
            const key = row.teamId ?? row.teamName;
            const games = row.roundPoints.filter((p) => p !== null).length;
            const average = games > 0 ? row.totalPoints / games : 0;
            return (
              <motion.li
                key={key}
                layout
                transition={{ type: "spring", stiffness: 380, damping: 34 }}
              >
                <button
                  type="button"
                  onClick={() => setOpenTeam(openTeam === key ? null : key)}
                  aria-expanded={openTeam === key}
                  title="누르면 팀원을 봅니다"
                  className={`grid h-[46px] w-full grid-cols-[minmax(0,1fr)_28px_28px_28px_30px_44px] items-center gap-1.5 px-2 text-right text-sm tabular-nums text-text-secondary transition-colors hover:bg-bg-tertiary/60 sm:grid-cols-[minmax(0,1fr)_34px_34px_34px_40px_52px] sm:gap-2.5 ${ROW_H} ${rowTone(row)}`}
                >
                  <TeamName name={row.teamName} color={colorOf(row)} />
                  <span>{games}</span>
                  <span>{row.totalKills}</span>
                  <span>{row.totalDeaths}</span>
                  <span
                    className={
                      row.wins > 0 ? "font-extrabold text-accent-primary" : ""
                    }
                  >
                    {row.wins > 0 ? row.wins : "–"}
                  </span>
                  <span
                    className={`whitespace-nowrap ${average < 0 ? "text-accent-danger" : ""}`}
                  >
                    {games > 0
                      ? `${average > 0 ? "+" : ""}${average.toFixed(1)}`
                      : "–"}
                  </span>
                </button>
              </motion.li>
            );
          })}
        </ul>
        {opened && (
          <p className="mt-2 break-keep bg-bg-tertiary/60 px-3 py-2 text-xs text-text-secondary">
            <span className="font-bold text-text-primary">
              {shortName(opened.teamName)}
            </span>{" "}
            ·{" "}
            {openedMembers.length > 0
              ? openedMembers
                  .map(
                    (member) =>
                      member.user?.nickname ?? member.user?.username ?? "?",
                  )
                  .join(" · ")
              : "팀원 정보가 없습니다"}
          </p>
        )}
      </section>
    </div>
  );
}

/** 시트에서 한 번에 보이는 줄 수. 넘으면 시트 안에서 스크롤한다. */
const VISIBLE_ROWS = 10;
const SHEET_ROW_PX = 32;

/**
 * 매치 로그 — 엑셀 시트처럼 한 표로 본다.
 * 줄 = 그 팀이 치른 N번째 매치, 칸 묶음 = 팀(경과 · 순위 · K / D · 점수).
 * 폰에서는 팀마다 점수 한 칸만 남기고, 칸을 누르면 아래에 그 매치 상세가 뜬다.
 */
export function KillMatchGameSheet({
  leaderboard,
  rounds,
  startsAt,
  canEdit,
  editingRound,
  onEdit,
}: {
  leaderboard: ScrimLeaderboardRow[];
  rounds: RaceRound[];
  /** 킬내기 시작 시각 — "경과 N분"의 기준 */
  startsAt: string | null;
  /** 방장이고 아직 확정 전인지 */
  canEdit: boolean;
  editingRound: number | null;
  onEdit: (roundNumber: number) => void;
}) {
  // 고른 칸 (팀 키 + 매치 번호). 상세 줄과 수정 버튼이 이 칸을 가리킨다.
  const [picked, setPicked] = useState<{ team: string; round: number } | null>(
    null,
  );
  const done = rounds.filter((round) => round.status === "COMPLETED");
  if (done.length === 0 || leaderboard.length === 0) return null;

  const colorOf = teamColorOf(leaderboard);
  const startMs = startsAt ? Date.parse(startsAt) : null;
  const endMs = (round: RaceRound) =>
    round.endedAt ? Date.parse(round.endedAt) : Infinity;

  // 팀별로 그 팀이 치른 매치를 끝난 순서대로 세운다
  const columns = leaderboard.map((row) => {
    const games = done
      .filter((round) => round.results.some((r) => isRowResult(row, r)))
      .sort((a, b) => endMs(a) - endMs(b) || a.roundNumber - b.roundNumber)
      .map((round) => {
        const result = round.results.find((r) => isRowResult(row, r))!;
        return {
          round,
          result,
          minutes:
            startMs !== null && round.endedAt
              ? Math.max(0, Math.round((endMs(round) - startMs) / 60_000))
              : null,
        };
      });
    return { row, key: row.teamId ?? row.teamName, color: colorOf(row), games };
  });
  const rowCount = Math.max(...columns.map((column) => column.games.length));

  const pickedColumn = columns.find((column) => column.key === picked?.team);
  const pickedIndex =
    pickedColumn?.games.findIndex(
      (game) => game.round.roundNumber === picked?.round,
    ) ?? -1;
  const pickedGame = pickedIndex >= 0 ? pickedColumn!.games[pickedIndex] : null;

  // 머리 칸 바탕은 불투명해야 스크롤되는 줄이 비치지 않는다
  const HEAD_BG = "rgb(var(--color-bg-tertiary))";
  const tint = (color: string) =>
    `color-mix(in srgb, ${color} 18%, ${HEAD_BG})`;

  return (
    <section className={SECTION}>
      <SectionHead
        title="매치 로그"
        note={`줄 = 팀이 치른 N번째 매치 · 칸을 누르면 상세${canEdit ? "·수정" : ""}`}
      />
      <div
        className="overflow-auto bg-bg-tertiary/40"
        // 머리 두 줄 + 10줄 + 총점 줄
        style={{ maxHeight: 34 + 26 + VISIBLE_ROWS * SHEET_ROW_PX + 36 }}
      >
        <table className="w-full border-separate border-spacing-0 text-xs tabular-nums">
          <thead>
            <tr>
              <th
                className="sticky left-0 top-0 z-30 w-9 sm:w-10"
                style={{ background: HEAD_BG }}
              />
              {/*
                폰에서는 팀마다 점수 한 칸만 남는다. 숨긴 칸을 colSpan 으로 묶으면
                열이 어긋나므로 PC용(4칸 묶음)과 폰용(1칸) 머리 칸을 따로 그린다.
              */}
              {columns.map((column) => [
                <th
                  key={`${column.key}-pc`}
                  colSpan={4}
                  className="sticky top-0 z-20 hidden h-[34px] px-2 text-left sm:table-cell"
                  style={{ background: tint(column.color) }}
                >
                  <span className="flex items-center gap-2">
                    <TeamName
                      name={column.row.teamName}
                      color={column.color}
                      small
                    />
                    <span className="ml-auto whitespace-nowrap text-[11px] font-semibold text-text-secondary">
                      {column.games.filter((g) => !g.round.afterGoal).length}
                      매치
                    </span>
                  </span>
                </th>,
                <th
                  key={`${column.key}-m`}
                  className="sticky top-0 z-20 h-[50px] px-1 sm:hidden"
                  style={{ background: tint(column.color) }}
                >
                  <span className="flex justify-center">
                    <TeamName
                      name={column.row.teamName}
                      color={column.color}
                      small
                      stacked
                    />
                  </span>
                </th>,
              ])}
            </tr>
            <tr className="hidden sm:table-row">
              <th
                className="sticky left-0 top-[34px] z-30 h-[26px] text-center text-[11px] font-semibold text-text-tertiary"
                style={{ background: HEAD_BG }}
              >
                #
              </th>
              {columns.map((column) =>
                ["경과", "순위", "K / D", "점수"].map((label, i) => (
                  <th
                    key={`${column.key}-${label}`}
                    className={`sticky top-[34px] z-20 h-[26px] whitespace-nowrap px-2 text-right text-[11px] font-semibold text-text-tertiary ${i === 0 ? "pl-4" : ""}`}
                    style={{ background: HEAD_BG }}
                  >
                    {label}
                  </th>
                )),
              )}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rowCount }, (_, index) => (
              <tr key={index}>
                <td
                  className="sticky left-0 z-10 text-center text-text-tertiary"
                  style={{ background: HEAD_BG, height: SHEET_ROW_PX }}
                >
                  {index + 1}
                </td>
                {columns.map((column) => {
                  const game = column.games[index];
                  // 격자선 대신 줄마다 번갈아 옅은 바탕
                  const zebra = index % 2 === 1 ? "bg-white/[0.03]" : "";
                  if (!game)
                    return [
                      <td
                        key={`${column.key}-pc`}
                        colSpan={4}
                        className={`hidden sm:table-cell ${zebra}`}
                        aria-hidden
                      />,
                      <td
                        key={`${column.key}-m`}
                        className={`sm:hidden ${zebra}`}
                        aria-hidden
                      />,
                    ];
                  const { round, result, minutes } = game;
                  const chicken = result.placement === 1 && !round.afterGoal;
                  const isPicked =
                    picked?.team === column.key &&
                    picked.round === round.roundNumber;
                  const tone = round.afterGoal ? "opacity-40 line-through" : "";
                  const cell = `cursor-pointer whitespace-nowrap px-2 text-right ${
                    isPicked
                      ? "bg-accent-primary/25"
                      : chicken
                        ? "bg-accent-primary/[0.12]"
                        : zebra
                  } ${tone}`;
                  const pick = () =>
                    setPicked(
                      isPicked
                        ? null
                        : { team: column.key, round: round.roundNumber },
                    );
                  const pointColor =
                    result.points < 0
                      ? "text-accent-danger"
                      : chicken
                        ? "text-accent-primary"
                        : "text-text-primary";
                  return [
                    <td
                      key={`${column.key}-t`}
                      onClick={pick}
                      className={`hidden pl-4 text-text-secondary sm:table-cell ${cell}`}
                    >
                      {minutes !== null ? `${minutes}분` : "–"}
                    </td>,
                    <td
                      key={`${column.key}-p`}
                      onClick={pick}
                      className={`hidden sm:table-cell ${cell} ${chicken ? "font-bold text-accent-primary" : "text-text-secondary"}`}
                    >
                      {result.placement}위
                    </td>,
                    <td
                      key={`${column.key}-k`}
                      onClick={pick}
                      className={`hidden text-text-secondary sm:table-cell ${cell}`}
                    >
                      {result.kills} / {result.deaths}
                    </td>,
                    // 점수 칸은 폰에서도 남는다 — 폰은 팀마다 이 칸 하나뿐이라 4칸 폭을 쓴다
                    <td
                      key={`${column.key}-s`}
                      onClick={pick}
                      className={`text-[13px] font-black ${cell} ${pointColor}`}
                    >
                      {signed(result.points)}
                    </td>,
                  ];
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td
                className="sticky bottom-0 left-0 z-30 h-9 whitespace-nowrap px-1 text-center text-[10px] font-semibold text-text-tertiary sm:text-[11px]"
                style={{ background: HEAD_BG }}
              >
                총점
              </td>
              {columns.map((column) =>
                // 머리 칸과 같은 이유로 PC용·폰용 칸을 따로 둔다
                [
                  ["pc", 4, "hidden sm:table-cell"] as const,
                  ["m", 1, "sm:hidden"] as const,
                ].map(([suffix, span, show]) => (
                  <td
                    key={`${column.key}-${suffix}`}
                    colSpan={span}
                    className={`sticky bottom-0 z-20 h-9 px-2 text-right text-sm font-black ${show} ${
                      column.row.totalPoints < 0
                        ? "text-accent-danger"
                        : "text-text-primary"
                    }`}
                    style={{ background: HEAD_BG }}
                  >
                    {column.row.totalPoints}
                  </td>
                )),
              )}
            </tr>
          </tfoot>
        </table>
      </div>

      {/* 고른 칸 상세 — 폰은 시트에 점수만 보여서 여기서 순위·K/D를 읽는다 */}
      {pickedGame && pickedColumn && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 bg-bg-tertiary/60 px-3 py-2 text-xs text-text-secondary">
          <p className="break-keep">
            <span className="font-bold text-text-primary">
              {shortName(pickedColumn.row.teamName)} {pickedIndex + 1}번째 매치
            </span>
            {pickedGame.minutes !== null && ` · 경과 ${pickedGame.minutes}분`}
            {` · ${pickedGame.result.placement}위 · ${pickedGame.result.kills}킬 ${pickedGame.result.deaths}데스 · ${signed(pickedGame.result.points)}점`}
            {pickedGame.round.afterGoal && " · 목표 달성 뒤라 점수 제외"}
          </p>
          {canEdit && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onEdit(pickedGame.round.roundNumber)}
            >
              <Pencil className="mr-1 h-3.5 w-3.5" />
              {editingRound === pickedGame.round.roundNumber
                ? "수정 닫기"
                : "결과 수정"}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
