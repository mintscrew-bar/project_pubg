import type { PubgPlayerStats } from "@/lib/api-client";

const dash = (value: number | null | undefined, unit = "") =>
  value === null || value === undefined ? "–" : `${value}${unit}`;

const minSec = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined
    ? "–"
    : `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

/** 세부 스탯 12칸 — 전적 화면의 「전적 요약」과 같은 항목 */
export function pubgStatTiles(stats: PubgPlayerStats): [string, string][] {
  const { games, wins, top10 } = stats;
  const percent = (count: number) =>
    games > 0 ? `${Math.round((count / games) * 1000) / 10}%` : "–";
  return [
    ["승률", percent(wins)],
    ["Top 10", percent(top10)],
    ["평균 순위", dash(stats.averageRank, "위")],
    ["평균 킬", dash(stats.averageKills)],
    ["평균 어시", dash(stats.averageAssists)],
    ["평균 기절", dash(stats.averageKnocks)],
    ["헤드샷", dash(stats.headshotRate, "%")],
    ["최다 킬", games > 0 ? String(stats.mostKills) : "–"],
    ["저격", dash(stats.longestKill, "m")],
    ["평균 생존", minSec(stats.averageSurvivedSec)],
    ["부활", dash(stats.averageRevives)],
    [
      "이동",
      stats.averageMoveDistance === null
        ? "–"
        : `${Math.round(stats.averageMoveDistance / 100) / 10}km`,
    ],
  ];
}
