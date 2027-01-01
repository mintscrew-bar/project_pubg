"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { statsApi } from "@/lib/api-client";
import { normalizeRole, ROLE_ORDER, type RoleKey } from "@/lib/role-icon";
import { formatKDA } from "./match-utils";
import type { NexusMatchHistory } from "./match-utils";

/**
 * 최근 전적 요약(큐별 최근 20판) 계산 — 「최근 전적 요약」 칸과 소환사 머리의
 * 플레이 지표 칸(킬 관여·분당 골드 등)이 같은 값을 쓴다(2026-12-10 시안 B).
 * 두 곳이 같은 queryKey 로 부르므로 React Query 가 한 번만 받아 온다.
 */

export type RecentTab =
  "all" | "soloRanked" | "flexRanked" | "normal" | "aram" | "nexus";

/** 탭 → 화면 이름(머리 칸 「솔로 랭크 20판」 같은 기준 표시에 쓴다) */
export const RECENT_TAB_LABEL: Record<RecentTab, string> = {
  all: "전체",
  soloRanked: "솔로 랭크",
  flexRanked: "자유 랭크",
  normal: "일반",
  aram: "칼바람",
  nexus: "게임",
};

export interface RecentGame {
  win: boolean;
  championName: string;
  kills: number;
  deaths: number;
  assists: number;
  csPerMin?: number;
  queueId?: number;
}

export interface RoleRow {
  role: RoleKey;
  games: number;
  wins: number;
}

export interface SummaryStats {
  wins: number;
  losses: number;
  winRate: number;
  avgKills: number;
  avgDeaths: number;
  avgAssists: number;
  avgKDA: string;
  avgCsPerMin?: number;
  /** 평균 게임 시간(초) — 시간 정보가 없으면 undefined */
  avgDurationSec?: number;
  /** 킬 관여(0~100) — 팀 킬이 0인 판은 뺀다 */
  killParticipation?: number;
  /** 분당 챔피언 딜량 */
  damagePerMin?: number;
  /** 팀 딜 비중(0~100) */
  teamDamageShare?: number;
  /** 분당 골드 */
  goldPerMin?: number;
  /** 분당 시야 점수 */
  visionPerMin?: number;
  /** 판당 솔로킬 — Riot challenges 가 있는 판만 */
  soloKillsPerGame?: number;
  /** 라인별 판수 — 탑→서폿 순, 한 판도 없는 라인 포함. 라인 정보가 없으면 빈 배열 */
  roles: RoleRow[];
  games: RecentGame[];
}

/** 값이 있는 것만 평균. 하나도 없으면 undefined */
function avgOf(values: (number | undefined)[]): number | undefined {
  const xs = values.filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined;
}

function roleRows(
  entries: { role?: string | null; win: boolean }[],
): RoleRow[] {
  const map = new Map<RoleKey, RoleRow>();
  for (const e of entries) {
    const key = normalizeRole(e.role);
    if (!key) continue;
    const row = map.get(key) ?? { role: key, games: 0, wins: 0 };
    row.games++;
    if (e.win) row.wins++;
    map.set(key, row);
  }
  if (map.size === 0) return []; // 칼바람처럼 라인이 없는 큐
  return ROLE_ORDER.map((r) => map.get(r) ?? { role: r, games: 0, wins: 0 });
}

function baseStats(games: RecentGame[]) {
  const total = games.length;
  const wins = games.filter((g) => g.win).length;
  const sum = (k: "kills" | "deaths" | "assists") =>
    games.reduce((a, g) => a + g[k], 0);
  const [k, d, a] = [sum("kills"), sum("deaths"), sum("assists")];
  return {
    wins,
    losses: total - wins,
    winRate: total > 0 ? Math.round((wins / total) * 100) : 0,
    avgKills: total > 0 ? k / total : 0,
    avgDeaths: total > 0 ? d / total : 0,
    avgAssists: total > 0 ? a / total : 0,
    avgKDA: total > 0 ? formatKDA(k, d, a) : "0.00",
  };
}

export function computeRiotStats(matches: any[], puuid: string): SummaryStats {
  const games: RecentGame[] = [];
  const kp: (number | undefined)[] = [];
  const dpm: (number | undefined)[] = [];
  const share: (number | undefined)[] = [];
  const gpm: (number | undefined)[] = [];
  const vpm: (number | undefined)[] = [];
  const solo: (number | undefined)[] = [];
  const durations: number[] = [];
  const roleEntries: { role?: string; win: boolean }[] = [];
  let totalCs = 0;
  let totalMin = 0;

  for (const m of matches) {
    const ps: any[] | undefined = m?.info?.participants;
    if (!ps) continue;
    const p = ps.find((pp) => pp.puuid === puuid);
    if (!p) continue;
    // 2021 이전 경기는 gameDuration 이 밀리초다(gameEndTimestamp 가 없는 판)
    const rawDur: number = m.info.gameDuration || 0;
    const durSec = m.info.gameEndTimestamp ? rawDur : rawDur / 1000;
    const min = durSec / 60;
    const cs = (p.totalMinionsKilled || 0) + (p.neutralMinionsKilled || 0);
    games.push({
      win: p.win,
      championName: p.championName,
      kills: p.kills,
      deaths: p.deaths,
      assists: p.assists,
      csPerMin: min > 0 ? cs / min : undefined,
      queueId: m.info?.queueId,
    });
    roleEntries.push({ role: p.teamPosition, win: p.win });
    if (min > 0) {
      durations.push(durSec);
      totalCs += cs;
      totalMin += min;
    }

    // 같은 팀 합계 — 킬 관여·딜 비중
    const team = ps.filter((pp) => pp.teamId === p.teamId);
    const teamKills = team.reduce((a, pp) => a + (pp.kills || 0), 0);
    const teamDmg = team.reduce(
      (a, pp) => a + (pp.totalDamageDealtToChampions || 0),
      0,
    );
    const dmg = p.totalDamageDealtToChampions || 0;
    kp.push(
      teamKills > 0 ? ((p.kills + p.assists) / teamKills) * 100 : undefined,
    );
    share.push(teamDmg > 0 ? (dmg / teamDmg) * 100 : undefined);
    dpm.push(min > 0 ? dmg / min : undefined);
    gpm.push(min > 0 ? (p.goldEarned || 0) / min : undefined);
    // 칼바람(450)은 와드가 없어 시야 점수가 늘 0 — 평균에서 뺀다
    vpm.push(
      min > 0 && m.info?.queueId !== 450
        ? (p.visionScore || 0) / min
        : undefined,
    );
    solo.push(p.challenges?.soloKills);
  }

  return {
    ...baseStats(games),
    avgCsPerMin: totalMin > 0 ? totalCs / totalMin : 0,
    avgDurationSec: avgOf(durations),
    killParticipation: avgOf(kp),
    damagePerMin: avgOf(dpm),
    teamDamageShare: avgOf(share),
    goldPerMin: avgOf(gpm),
    visionPerMin: avgOf(vpm),
    soloKillsPerGame: avgOf(solo),
    roles: roleRows(roleEntries),
    games,
  };
}

/** 내전 — 팀 합계·골드·시야가 없어 딜량(시간 있을 때)·라인만 낸다 */
export function computeNexusStats(matches: NexusMatchHistory[]): SummaryStats {
  const games: RecentGame[] = matches.map(({ participant: p }) => ({
    win: p.win,
    championName: p.championName,
    kills: p.kills,
    deaths: p.deaths,
    assists: p.assists,
  }));
  const durations = matches
    .map((m) => m.match.gameDuration ?? undefined)
    .filter((d): d is number => !!d && d > 0);
  return {
    ...baseStats(games),
    avgDurationSec: avgOf(durations),
    damagePerMin: avgOf(
      matches.map(({ match, participant }) =>
        participant.damage != null && match.gameDuration
          ? participant.damage / (match.gameDuration / 60)
          : undefined,
      ),
    ),
    roles: roleRows(
      matches.map(({ participant }) => ({
        role: participant.position,
        win: participant.win,
      })),
    ),
    games,
  };
}

const STALE = 3 * 60 * 1000;

/**
 * 탭 하나의 최근 20판 요약. 탭이 바뀔 때만 그 큐를 받는다(불필요한 첫 호출 방지).
 * 일반은 일반(400)·드래프트(430)를 합쳐 최신 20판.
 */
export function useRecentStats({
  gameName,
  tagLine,
  puuid,
  nexusMatches,
  tab,
}: {
  gameName?: string;
  tagLine?: string;
  puuid?: string;
  nexusMatches?: NexusMatchHistory[];
  tab: RecentTab;
}): { stats: SummaryStats | null; isLoading: boolean } {
  const hasRiot = !!(gameName && tagLine && puuid);
  const riotTab = hasRiot && tab !== "nexus" ? tab : null;
  const queueId: Record<
    Exclude<RecentTab, "nexus" | "normal">,
    number | undefined
  > = {
    all: undefined,
    soloRanked: 420,
    flexRanked: 440,
    aram: 450,
  };
  // 예전 컴포넌트와 같은 queryKey — 다른 곳의 캐시와 그대로 맞물린다
  const key: Record<Exclude<RecentTab, "nexus">, string> = {
    all: "recentAllStats",
    soloRanked: "recentSoloRankedStats",
    flexRanked: "recentFlexRankedStats",
    normal: "recentNormalStats",
    aram: "recentAramStats",
  };

  const { data: matches, isLoading } = useQuery<unknown[]>({
    queryKey: [riotTab ? key[riotTab] : "recentNone", gameName, tagLine],
    queryFn: async () => {
      if (riotTab === "normal") {
        const [blind, draft] = await Promise.all([
          statsApi.getSummonerRiotMatches(gameName!, tagLine!, 20, 400),
          statsApi.getSummonerRiotMatches(gameName!, tagLine!, 20, 430),
        ]);
        // 두 큐를 시작 시간 내림차순으로 섞어 최신 20판
        return [...(blind || []), ...(draft || [])]
          .sort(
            (a, b) =>
              (b.info?.gameStartTimestamp || 0) -
              (a.info?.gameStartTimestamp || 0),
          )
          .slice(0, 20);
      }
      return statsApi.getSummonerRiotMatches(
        gameName!,
        tagLine!,
        20,
        queueId[riotTab as keyof typeof queueId],
      );
    },
    staleTime: STALE,
    retry: false,
    enabled: !!riotTab,
  });

  const stats = useMemo(() => {
    if (riotTab)
      return matches && puuid ? computeRiotStats(matches, puuid) : null;
    return nexusMatches ? computeNexusStats(nexusMatches) : null;
  }, [riotTab, matches, puuid, nexusMatches]);

  return { stats, isLoading: !!riotTab && isLoading };
}
