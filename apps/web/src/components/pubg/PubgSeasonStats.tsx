"use client";

import {
  formatPubgSurvival,
  pubgSeasonAverages,
  type PubgSeasonStats,
} from "@nexus/types";
import { cn } from "@/lib/utils";

/**
 * 배그 공식 시즌 지표 (평균 딜량 · KDA · 평균 생존 시간 …).
 *
 * 서버가 계정에 저장해 둔 시즌 합계를 받아 평균으로 바꿔 그린다. 공식 일반 경기
 * 기준이라 내전 성적과는 다른 값이다 — 머리글에 그렇게 적어 섞여 읽히지 않게 한다.
 *
 * 호버 프로필(좁다)·프로필·전적이 같은 수치를 보여야 해서 한 곳에서 계산한다.
 */

export interface PubgSeasonSnapshot {
  playerName: string;
  officialTier: string | null;
  stats: PubgSeasonStats | null;
  syncedAt: string | null;
}

/** 화면에 놓는 칸 목록. 순서가 곧 중요도다 — 좁은 곳은 앞에서부터 잘라 쓴다 */
export function pubgSeasonCells(stats: PubgSeasonStats | null | undefined) {
  const avg = pubgSeasonAverages(stats);
  if (!avg) return null;
  return [
    { label: "평균 딜량", value: avg.avgDamage.toLocaleString() },
    { label: "KDA", value: avg.kda.toFixed(2) },
    { label: "평균 생존", value: formatPubgSurvival(avg.avgSurvivalSec) },
    { label: "판당 킬", value: avg.avgKills.toFixed(2) },
    { label: "탑10", value: `${avg.top10Rate}%` },
    { label: "치킨", value: `${avg.winRate}%` },
    {
      label: "헤드샷",
      value: avg.headshotRate === null ? "–" : `${avg.headshotRate}%`,
    },
    { label: "최장 킬", value: `${avg.longestKill}m` },
  ];
}

function syncedLabel(syncedAt: string | null) {
  if (!syncedAt) return null;
  const date = new Date(syncedAt);
  return `${date.getMonth() + 1}월 ${date.getDate()}일 기준`;
}

/** 프로필·전적용 — 큰 칸 여덟 개 */
export function PubgSeasonStatsCard({
  season,
  className,
}: {
  season: PubgSeasonSnapshot | null | undefined;
  className?: string;
}) {
  // 등록한 계정이 없으면 보여줄 것이 없다
  if (!season) return null;
  const cells = pubgSeasonCells(season.stats);
  const rounds = season.stats?.rounds ?? 0;

  return (
    <section
      className={cn(
        "rounded-xl border border-bg-tertiary bg-bg-secondary p-3 sm:p-4",
        className,
      )}
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="whitespace-nowrap text-sm font-bold text-text-primary">
          이번 시즌 일반 경기
        </h3>
        <p className="text-[11px] text-text-tertiary">
          {season.playerName}
          {season.officialTier ? ` · 공식 ${season.officialTier}` : ""}
          {cells ? ` · ${rounds.toLocaleString()}판` : ""}
          {syncedLabel(season.syncedAt)
            ? ` · ${syncedLabel(season.syncedAt)}`
            : ""}
        </p>
      </div>
      {cells ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {cells.map((cell) => (
            <div
              key={cell.label}
              className="rounded-lg bg-bg-tertiary/50 px-3 py-2.5"
            >
              <p className="whitespace-nowrap text-[11px] text-text-tertiary">
                {cell.label}
              </p>
              <p className="mt-0.5 whitespace-nowrap text-lg font-black tabular-nums text-text-primary">
                {cell.value}
              </p>
            </div>
          ))}
        </div>
      ) : (
        // 아직 받아 오지 못했거나(처음 열면 뒤에서 받는다) 이번 시즌 기록이 없는 경우
        <p className="py-2 text-xs text-text-tertiary">
          {season.syncedAt
            ? "이번 시즌 일반 경기 기록이 없습니다."
            : "공식 기록을 불러오는 중입니다. 잠시 뒤 다시 열면 표시됩니다."}
        </p>
      )}
    </section>
  );
}

/** 호버 프로필·방 안 프로필 창용 — 작은 칸. 기록이 없으면 아무것도 그리지 않는다 */
export function PubgSeasonStatsCompact({
  season,
  count = 6,
  className,
}: {
  season: PubgSeasonSnapshot | null | undefined;
  /** 보여줄 칸 수 (앞에서부터) */
  count?: number;
  className?: string;
}) {
  const cells = pubgSeasonCells(season?.stats);
  if (!cells) return null;
  return (
    <div className={className}>
      <p className="mb-1.5 text-[10px] font-semibold text-text-muted">
        이번 시즌 일반 경기 · {(season?.stats?.rounds ?? 0).toLocaleString()}판
      </p>
      <div className="grid grid-cols-3 gap-1.5">
        {cells.slice(0, count).map((cell) => (
          <div
            key={cell.label}
            className="rounded-lg bg-bg-secondary px-2 py-1.5 text-center"
          >
            <p className="whitespace-nowrap text-[10px] text-text-tertiary">
              {cell.label}
            </p>
            <p className="whitespace-nowrap text-xs font-black tabular-nums text-text-primary">
              {cell.value}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
