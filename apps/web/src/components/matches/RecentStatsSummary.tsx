"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { getChampionKoreanName } from "@nexus/types";
import { getRoleLabel } from "@/lib/role-icon";
import { getQueueTypeName } from "./match-utils";
import type { NexusMatchHistory } from "./match-utils";
import {
  RECENT_TAB_LABEL,
  useRecentStats,
  type RecentGame,
  type RecentTab,
  type SummaryStats,
} from "./recent-stats";

interface RecentStatsSummaryProps {
  gameName?: string;
  tagLine?: string;
  puuid?: string;
  nexusMatches?: NexusMatchHistory[];
  /** 큐 탭을 바깥(소환사 머리의 지표 칸)과 맞출 때 — 없으면 혼자 들고 있는다 */
  tab?: RecentTab;
  onTabChange?: (tab: RecentTab) => void;
}

/** 초 → 「26분 41초」 */
export function formatDuration(sec: number) {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}분 ${s % 60}초`;
}

function WinRateDonut({
  winRate,
  size = 64,
}: {
  winRate: number;
  size?: number;
}) {
  const r = (size - 8) / 2;
  const circumference = 2 * Math.PI * r;
  const winArc = (winRate / 100) * circumference;

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.1"
          strokeWidth="6"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={
            winRate >= 60 ? "#22c55e" : winRate >= 50 ? "#6366f1" : "#ef4444"
          }
          strokeWidth="6"
          strokeDasharray={`${winArc} ${circumference - winArc}`}
          strokeDashoffset={circumference / 4}
          strokeLinecap="round"
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="text-sm font-bold text-text-primary">{winRate}%</span>
      </div>
    </div>
  );
}

/**
 * 최근 판 추세 — 선은 값(KDA·CS/분), 점 색은 승패.
 * 예전엔 viewBox 300×80 을 칸 폭에 맞춰 늘려 칸이 넓으면 그래프가 커지고 좁으면
 * 글자가 7px 까지 작아졌다. 이제 실제 폭을 재서 그 픽셀 그대로 그린다 — 높이·글자 고정.
 * (승패 추이 그래프는 점 색으로 합쳤다 — 2026-12-10 시안 B)
 */
function TrendChart({
  games,
  values,
  name,
  digits,
  height,
}: {
  /** 오래된 판 → 최근 판 순 */
  games: RecentGame[];
  values: number[];
  name: string;
  digits: number;
  height: number;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(0);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) =>
      setW(Math.floor(e.contentRect.width)),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const H = height;
  const padL = 34,
    padR = 10,
    padT = 10,
    padB = 22;
  const cW = Math.max(0, W - padL - padR);
  const cH = H - padT - padB;
  // 눈금 상단은 올림한 정수 — 0·절반·위 세 줄
  const maxV = Math.max(1, Math.ceil(Math.max(...values)));
  const n = games.length;
  const toX = (i: number) => padL + (n > 1 ? (i / (n - 1)) * cW : cW / 2);
  const toY = (v: number) => padT + cH - (v / maxV) * cH;
  const pathD = values
    .map(
      (v, i) =>
        `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(v).toFixed(1)}`,
    )
    .join(" ");
  const g = hoverIdx !== null ? games[hoverIdx] : null;

  return (
    <div ref={wrapRef} className="relative w-full" style={{ height: H }}>
      {W > 0 && (
        <svg
          width={W}
          height={H}
          className="block cursor-crosshair overflow-visible"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const idx = Math.round(
              ((e.clientX - rect.left - padL) / (cW || 1)) * (n - 1),
            );
            setHoverIdx(Math.max(0, Math.min(n - 1, idx)));
          }}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {[0, maxV / 2, maxV].map((v) => (
            <g key={v}>
              <line
                x1={padL}
                x2={padL + cW}
                y1={toY(v)}
                y2={toY(v)}
                stroke="currentColor"
                strokeOpacity="0.08"
              />
              <text
                x={padL - 8}
                y={toY(v) + 4}
                textAnchor="end"
                fontSize="11"
                fill="currentColor"
                fillOpacity="0.45"
              >
                {Number.isInteger(v) ? v : v.toFixed(1)}
              </text>
            </g>
          ))}
          <text
            x={padL}
            y={H - 4}
            fontSize="11"
            fill="currentColor"
            fillOpacity="0.45"
          >
            {n}판 전
          </text>
          <text
            x={padL + cW}
            y={H - 4}
            textAnchor="end"
            fontSize="11"
            fill="currentColor"
            fillOpacity="0.45"
          >
            최근
          </text>
          {hoverIdx !== null && (
            <line
              x1={toX(hoverIdx)}
              x2={toX(hoverIdx)}
              y1={padT}
              y2={padT + cH}
              stroke="currentColor"
              strokeOpacity="0.2"
              strokeDasharray="3,3"
            />
          )}
          <path
            d={pathD}
            fill="none"
            className="stroke-accent-primary"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          {values.map((v, i) => (
            <circle
              key={i}
              cx={toX(i)}
              cy={toY(v)}
              r={hoverIdx === i ? 6 : 4}
              className={
                games[i].win ? "fill-accent-success" : "fill-accent-danger"
              }
              stroke={hoverIdx === i ? "white" : "none"}
              strokeWidth="1.5"
            />
          ))}
        </svg>
      )}
      {g && hoverIdx !== null && W > 0 && (
        <div
          className="pointer-events-none absolute top-0 z-20"
          style={{
            left: Math.max(70, Math.min(W - 70, toX(hoverIdx))),
            transform: "translateX(-50%)",
          }}
        >
          <div className="rounded-lg border border-bg-elevated bg-bg-secondary/95 px-2.5 py-1.5 text-[11px] shadow-xl backdrop-blur-sm">
            <div className="text-text-tertiary">
              {getChampionKoreanName(g.championName)}
              {g.queueId !== undefined && (
                <span className="ml-1 text-text-muted">
                  · {getQueueTypeName(g.queueId)}
                </span>
              )}
            </div>
            <div className="font-bold text-text-primary">
              {name} {values[hoverIdx].toFixed(digits)}
            </div>
            <div className="text-text-secondary">
              <span
                className={g.win ? "text-accent-success" : "text-accent-danger"}
              >
                {g.win ? "승리" : "패배"}
              </span>{" "}
              · {g.kills}/{g.deaths}/{g.assists}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const CHART_TABS: { key: "kda" | "cs"; label: string }[] = [
  { key: "kda", label: "KDA 추세" },
  { key: "cs", label: "CS/분 추세" },
];

function StatsDisplay({
  stats,
  showCsPerMin,
}: {
  stats: SummaryStats;
  showCsPerMin: boolean;
}) {
  const [chartTab, setChartTab] = useState<"kda" | "cs">("kda");

  if (stats.games.length === 0) {
    return (
      <div className="py-8 text-center text-sm text-text-tertiary">
        최근 전적이 없습니다
      </div>
    );
  }

  // 그래프는 오래된 판 → 최근 판(왼→오). 받아 온 목록은 최근 판이 앞이다.
  const chrono = [...stats.games].reverse();
  const hasChart = chrono.length >= 2;
  const hasCs = showCsPerMin && chrono.some((g) => (g.csPerMin ?? 0) > 0);
  const tab = chartTab === "cs" && !hasCs ? "kda" : chartTab;
  const totalRoleGames = stats.roles.reduce((a, r) => a + r.games, 0);

  return (
    // 넓은 칸: 왼쪽 숫자·라인별 | 오른쪽 그래프(칸 높이에 맞춤). 좁은 화면은 위→아래.
    // 「최근 플레이 챔피언」은 오른쪽 「챔피언 통계」와 겹쳐 뺐다(2026-12-10 시안 B).
    <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-5">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex items-center gap-4">
          <WinRateDonut winRate={stats.winRate} />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-sm">
              <span className="font-bold text-accent-success">
                {stats.wins}승
              </span>
              <span className="mx-1 text-text-tertiary">/</span>
              <span className="font-bold text-accent-danger">
                {stats.losses}패
              </span>
            </div>
            <div className="text-sm tabular-nums">
              <span className="text-text-secondary">평균 </span>
              <span className="font-bold text-text-primary">
                {stats.avgKills.toFixed(1)} /{" "}
                <span className="text-accent-danger">
                  {stats.avgDeaths.toFixed(1)}
                </span>{" "}
                / {stats.avgAssists.toFixed(1)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-text-tertiary tabular-nums">
              <span className="whitespace-nowrap">
                KDA{" "}
                <span className="font-bold text-text-secondary">
                  {stats.avgKDA}
                </span>
              </span>
              {showCsPerMin && !!stats.avgCsPerMin && (
                <span className="whitespace-nowrap">
                  CS/분{" "}
                  <span className="font-bold text-text-secondary">
                    {stats.avgCsPerMin.toFixed(1)}
                  </span>
                </span>
              )}
              {stats.avgDurationSec != null && (
                <span className="whitespace-nowrap">
                  평균{" "}
                  <span className="font-bold text-text-secondary">
                    {formatDuration(stats.avgDurationSec)}
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 라인별 판수·승률 — 칼바람처럼 라인이 없는 큐는 숨긴다 */}
        {totalRoleGames > 0 && (
          <div>
            <p className="mb-2 text-xs font-medium text-text-tertiary">
              라인별
            </p>
            <div className="space-y-1.5">
              {stats.roles.map((r) => (
                <div
                  key={r.role}
                  className="grid grid-cols-[2.5rem_minmax(0,1fr)_4.5rem] items-center gap-2.5 text-xs"
                >
                  <span className="font-medium text-text-secondary">
                    {getRoleLabel(r.role)}
                  </span>
                  <div className="h-1.5 overflow-hidden rounded-full bg-bg-tertiary">
                    <div
                      className="h-full rounded-full bg-accent-primary"
                      style={{ width: `${(r.games / totalRoleGames) * 100}%` }}
                    />
                  </div>
                  <span className="whitespace-nowrap text-right text-[11px] tabular-nums text-text-tertiary">
                    {r.games > 0
                      ? `${r.games}판 ${Math.round((r.wins / r.games) * 100)}%`
                      : "—"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {hasChart && (
        <div className="flex min-w-0 flex-col rounded-xl bg-bg-tertiary/20 p-3">
          <div className="mb-2 flex items-center gap-1">
            {CHART_TABS.filter((t) => t.key === "kda" || hasCs).map((t) => (
              <button
                key={t.key}
                onClick={() => setChartTab(t.key)}
                className={`whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                  tab === t.key
                    ? "bg-bg-elevated text-text-primary shadow-sm"
                    : "text-text-tertiary hover:text-text-secondary"
                }`}
              >
                {t.label}
              </button>
            ))}
            <span className="ml-auto flex items-center gap-2 whitespace-nowrap text-[11px] text-text-muted">
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-accent-success" />승
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-accent-danger" />패
              </span>
            </span>
          </div>
          {tab === "kda" ? (
            <TrendChart
              games={chrono}
              values={chrono.map(
                (g) => (g.kills + g.assists) / Math.max(g.deaths, 1),
              )}
              name="KDA"
              digits={2}
              height={200}
            />
          ) : (
            <TrendChart
              games={chrono}
              values={chrono.map((g) => g.csPerMin ?? 0)}
              name="CS/분"
              digits={1}
              height={200}
            />
          )}
        </div>
      )}
    </div>
  );
}

const TABS: RecentTab[] = [
  "all",
  "soloRanked",
  "flexRanked",
  "normal",
  "aram",
  "nexus",
];

const EMPTY_TEXT: Record<RecentTab, string> = {
  all: "최근 전적이 없습니다",
  soloRanked: "솔로 랭크 전적이 없습니다",
  flexRanked: "자유 랭크 전적이 없습니다",
  normal: "일반 게임 전적이 없습니다",
  aram: "칼바람 전적이 없습니다",
  nexus: "DROP.ing 내전 전적이 없습니다",
};

export default function RecentStatsSummary({
  gameName,
  tagLine,
  puuid,
  nexusMatches,
  tab: tabProp,
  onTabChange,
}: RecentStatsSummaryProps) {
  const [ownTab, setOwnTab] = useState<RecentTab>("soloRanked");
  const activeTab = tabProp ?? ownTab;
  const setTab = (t: RecentTab) =>
    onTabChange ? onTabChange(t) : setOwnTab(t);

  const hasRiot = !!(gameName && tagLine && puuid);
  const effectiveTab: RecentTab = hasRiot ? activeTab : "nexus";
  const { stats, isLoading } = useRecentStats({
    gameName,
    tagLine,
    puuid,
    nexusMatches,
    tab: effectiveTab,
  });

  return (
    <div className="rounded-xl border border-bg-tertiary bg-bg-secondary p-3 sm:p-5">
      <div className="mb-3 flex flex-col gap-2 sm:mb-4 sm:flex-row sm:items-center sm:justify-between sm:gap-0">
        <h2 className="whitespace-nowrap text-sm font-bold text-text-primary sm:text-lg">
          최근 전적 요약
        </h2>
        <div className="flex gap-0.5 overflow-x-auto rounded-lg bg-bg-tertiary/50 p-0.5 sm:gap-1">
          {TABS.filter((t) => hasRiot || t === "nexus").map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors sm:px-3 sm:py-1.5 sm:text-xs ${
                effectiveTab === t
                  ? "bg-accent-primary text-accent-on"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              {RECENT_TAB_LABEL[t]}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-text-tertiary">
          <Loader2 className="h-4 w-4 animate-spin" />
          {effectiveTab === "all" ? "" : `${RECENT_TAB_LABEL[effectiveTab]} `}
          전적 불러오는 중...
        </div>
      ) : stats ? (
        <StatsDisplay
          stats={stats}
          showCsPerMin={effectiveTab !== "aram" && effectiveTab !== "nexus"}
        />
      ) : (
        <div className="py-8 text-center text-sm text-text-tertiary">
          {EMPTY_TEXT[effectiveTab]}
        </div>
      )}
    </div>
  );
}
