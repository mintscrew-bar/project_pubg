"use client";

import { motion } from "framer-motion";
import { Flag, Trophy } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui";
import type { ScrimLeaderboardRow } from "@nexus/types";
import { SERIES_COLORS } from "./ScrimProgressChart";

/**
 * 킬내기 레이스 트랙.
 *
 * 킬내기는 팀마다 각자 다른 판을 돈다. 같은 시간에 어떤 팀은 5판, 어떤 팀은
 * 3판을 치르므로 "1R·2R" 축에 맞춰 그리는 꺾은선은 실제와 어긋난다
 * (수집기가 찾은 순서로 번호를 매길 뿐이라 A팀 1판과 B팀 1판이 서로 다른 라운드다).
 *
 * 그래서 묻는 질문을 바꿨다 — "몇 라운드에 몇 점이었나"가 아니라
 * **"목표까지 누가 얼마나 왔나"**. 팀마다 한 줄, 막대가 깃발(목표 점수)에
 * 먼저 닿는 팀이 이긴다. 순위가 바뀌면 줄이 위아래로 자리를 바꾼다.
 *
 * 목표가 없는 시간제 방은 깃발 대신 지금 1위 점수를 트랙 끝으로 삼는다.
 */

/** 트랙에 필요한 판 정보. 페이지의 라운드 타입에서 이 부분만 쓴다. */
export type RaceRound = {
  id: string;
  status: string;
  endedAt?: string | null;
  /** 목표 달성 뒤에 끝나 점수에서 빠진 판 */
  afterGoal?: boolean;
  results: {
    teamId: string | null;
    teamName: string;
    placement: number;
    points: number;
  }[];
};

export type RaceGoal = {
  teamId: string | null;
  teamName: string;
  reachedAt: string | null;
  total: number;
} | null;

/** 결과 행이 이 리더보드 줄의 것인지. 방 팀이 지워진 기록은 이름으로 맞춘다. */
export const isRowResult = (
  row: Pick<ScrimLeaderboardRow, "teamId" | "teamName">,
  result: { teamId: string | null; teamName: string },
) =>
  row.teamId && result.teamId
    ? row.teamId === result.teamId
    : row.teamName === result.teamName;

/** 색이 떨어진 팀(9번째부터)의 막대색 — 색을 지어내지 않고 중립색으로 접는다. */
const NEUTRAL_BAR = "rgb(var(--color-text-muted))";

/** 축 끝을 깔끔한 수로 올린다 (시간제 방의 트랙 끝). */
function niceMax(value: number): number {
  if (value <= 10) return 10;
  const step = value <= 50 ? 10 : value <= 200 ? 25 : 50;
  return Math.ceil(value / step) * step;
}

export function KillMatchRaceTrack({
  leaderboard,
  rounds,
  targetScore,
  goal,
  finished,
}: {
  leaderboard: ScrimLeaderboardRow[];
  rounds: RaceRound[];
  /** 목표 점수. 없으면 시간제. */
  targetScore: number | null;
  goal: RaceGoal;
  /** 확정된 킬내기인지. 확정 뒤에는 "직전 판" 표시를 뺀다. */
  finished: boolean;
}) {
  if (leaderboard.length === 0) return null;

  // 색은 팀 정체성을 따라간다 — 순위가 바뀌어도 같은 팀은 같은 색(꺾은선과 같은 규칙).
  const stableOrder = leaderboard
    .map((row) => row.teamId ?? row.teamName)
    .sort();
  const colorOf = (row: ScrimLeaderboardRow) => {
    const slot = stableOrder.indexOf(row.teamId ?? row.teamName);
    return slot < SERIES_COLORS.length ? SERIES_COLORS[slot] : NEUTRAL_BAR;
  };

  const counted = rounds.filter(
    (round) => round.status === "COMPLETED" && !round.afterGoal,
  );
  /** 이 팀이 가장 최근에 끝낸 판 */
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

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle>{targetScore ? "목표까지" : "지금 순위"}</CardTitle>
          <p className="whitespace-nowrap text-xs text-text-tertiary">
            {targetScore
              ? `목표 ${targetScore}점 · 먼저 넘기면 승리`
              : "시간이 끝났을 때 총점이 높은 팀이 승리"}
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {goal && (
          <div className="flex items-center gap-2 rounded-xl bg-accent-primary/[0.12] px-3 py-2.5 text-sm font-bold text-accent-primary sm:px-4">
            <Trophy className="h-4 w-4 shrink-0" aria-hidden />
            <span className="break-keep">
              {goal.teamName} 승리 — 목표 {targetScore}점을 먼저 넘겼습니다 (
              {goal.total}점)
            </span>
          </div>
        )}

        <ol className="space-y-1">
          {leaderboard.map((row, index) => {
            const key = row.teamId ?? row.teamName;
            const color = colorOf(row);
            const value = pct(row.totalPoints);
            const games = row.roundPoints.filter((p) => p !== null).length;
            const last = finished ? null : lastGameOf(row);
            const reached = !!targetScore && row.totalPoints >= targetScore;
            const isWinner =
              !!goal &&
              (goal.teamId && row.teamId
                ? goal.teamId === row.teamId
                : goal.teamName === row.teamName);
            // 막대 끝이 오른쪽에 붙으면 직전 판 칩을 막대 안쪽으로 넣는다
            const chipInside = value > 72;
            return (
              // 순위가 바뀌면 줄이 위아래로 미끄러진다
              <motion.li
                key={key}
                layout
                transition={{ type: "spring", stiffness: 380, damping: 34 }}
                className="grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 py-1.5 sm:grid-cols-[30px_minmax(96px,170px)_minmax(0,1fr)_84px] sm:gap-x-3"
              >
                <span
                  className={`text-center text-base font-black sm:text-lg ${index === 0 ? "text-accent-primary" : "text-text-tertiary"}`}
                >
                  {index + 1}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-bold text-text-primary">
                    {row.teamName}
                  </span>
                  <span className="block whitespace-nowrap text-xs text-text-tertiary">
                    {games}판 · {row.totalKills}킬 {row.totalDeaths}데스
                  </span>
                </span>

                {/* 트랙 — 폰에서는 이름·점수 아래 줄로 내려 전체 폭을 쓴다 */}
                <span
                  className="relative order-last col-span-3 block h-6 sm:order-none sm:col-span-1 sm:h-7"
                  role="img"
                  aria-label={`${row.teamName} ${row.totalPoints}점${targetScore ? `, 목표 ${targetScore}점` : ""}`}
                >
                  <span
                    className={`absolute inset-0 rounded-md bg-bg-tertiary/70 ${isWinner ? "ring-2 ring-accent-primary" : ""}`}
                  />
                  {/* 0점 아래 구역 */}
                  {zero > 0 && (
                    <span
                      className="absolute inset-y-0 left-0 rounded-l-md bg-accent-danger/[0.08]"
                      style={{ width: `${zero}%` }}
                    />
                  )}
                  <motion.span
                    className="absolute inset-y-0 rounded-md"
                    style={{ background: color }}
                    initial={false}
                    animate={{
                      left: `${Math.min(zero, value)}%`,
                      width: `${Math.max(Math.abs(value - zero), 0.8)}%`,
                      opacity: row.totalPoints < 0 ? 0.55 : 1,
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
                      className={`absolute top-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-bg-primary/90 px-1.5 py-0.5 text-[11px] font-black ${last.points < 0 ? "text-accent-danger" : "text-text-primary"}`}
                      style={
                        chipInside
                          ? { right: `calc(${100 - value}% + 4px)` }
                          : {
                              left: `calc(${Math.max(value, zero)}% + 6px)`,
                            }
                      }
                      title="직전 판 점수"
                    >
                      {last.points > 0 ? `+${last.points}` : last.points}
                      {last.placement === 1 ? " 치킨" : ""}
                    </span>
                  )}
                  {/* 목표 깃발 */}
                  {targetScore && (
                    <>
                      <span className="absolute -inset-y-1.5 right-0 w-0.5 bg-accent-primary" />
                      {/* 폰에서는 트랙 바로 위에 점수가 있어 깃발이 겹친다. 목표선만 남긴다. */}
                      {index === 0 && (
                        <Flag
                          className="absolute -top-4 right-[-5px] hidden h-3.5 w-3.5 text-accent-primary sm:block"
                          aria-hidden
                        />
                      )}
                    </>
                  )}
                </span>

                <span className="text-right">
                  <span
                    className={`block text-lg font-black tabular-nums sm:text-xl ${row.totalPoints < 0 ? "text-accent-danger" : "text-text-primary"}`}
                  >
                    {row.totalPoints}
                  </span>
                  <span className="hidden whitespace-nowrap text-[11px] text-text-tertiary sm:block">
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
        <p className="text-xs text-text-tertiary">
          막대 옆 숫자는 직전 판 점수입니다. 팀마다 판 수가 달라 이름 아래에
          치른 판 수를 함께 적습니다.
        </p>
      </CardContent>
    </Card>
  );
}
