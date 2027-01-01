"use client";

import { cn } from "@/lib/utils";
import {
  averageKda,
  lastResults,
  useMyRanking,
  useMyRecentMatches,
} from "./home-data";

function Stat({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col justify-between rounded-lg bg-bg-tertiary px-4 py-3">
      <span className="text-xs font-bold text-text-muted">{label}</span>
      <span className="text-[26px] font-extrabold leading-tight tabular-nums text-text-primary">
        {value}
      </span>
      <div className="min-h-[18px] text-xs text-text-secondary">{children}</div>
    </div>
  );
}

/** 앱 홈 숫자 블록 셋(시안 M2) — 내전 승률 · 평균 KDA · 최근 5판 */
export function StatBlocks() {
  const ranking = useMyRanking().data;
  const entries = useMyRecentMatches().data ?? [];
  const kda = averageKda(entries);
  const recent = lastResults(entries);
  const wins = recent.filter((r) => r === "WIN").length;

  return (
    <div className="grid h-[100px] shrink-0 grid-cols-3 gap-3" data-home-stats>
      <Stat
        label="게임 승률"
        value={ranking?.totalGames ? `${ranking.winRate.toFixed(1)}%` : "—"}
      >
        {ranking?.totalGames
          ? `${ranking.totalGames}전 ${ranking.wins}승 ${ranking.losses}패`
          : "아직 게임 기록이 없어요"}
      </Stat>
      <Stat label="평균 KDA" value={kda ? kda.ratio.toFixed(2) : "—"}>
        {kda ? `최근 ${kda.games}판` : ""}
      </Stat>
      <Stat
        label="최근 5판"
        value={recent.length ? `${wins}승 ${recent.length - wins}패` : "—"}
      >
        <span className="flex gap-1">
          {recent.map((r, i) => (
            <span
              key={i}
              className={cn(
                "grid h-[18px] w-[18px] place-items-center rounded-sm text-[10px] font-extrabold",
                r === "WIN"
                  ? "bg-[#4f8cff]/20 text-[#4f8cff]"
                  : "bg-accent-danger/20 text-accent-danger",
              )}
            >
              {r === "WIN" ? "승" : "패"}
            </span>
          ))}
        </span>
      </Stat>
    </div>
  );
}
