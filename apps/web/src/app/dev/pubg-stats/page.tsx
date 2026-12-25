"use client";

import { PubgMatchHistory } from "@/components/pubg/PubgMatchHistory";
import type { PubgHistoryResponse, PubgPlayerStats } from "@/lib/api-client";

/**
 * 배그 전적 화면 미리보기 — 실제 컴포넌트에 예시 값을 넣어 본다.
 * 숫자는 모두 예시다. 판 목록은 서버에서 읽으므로 로그인 없이는 불러오지 못한다.
 */
const stats = (over: Partial<PubgPlayerStats>): PubgPlayerStats => ({
  games: 148,
  wins: 11,
  top10: 61,
  averageRank: 6.8,
  kills: 414,
  deaths: 137,
  assists: 133,
  kd: 3.02,
  kda: 3.99,
  averageDamage: 386,
  averageKills: 2.8,
  averageAssists: 0.9,
  averageKnocks: 2.4,
  averageSurvivedSec: 1062,
  mostKills: 11,
  headshotRate: 24,
  longestKill: 312,
  averageRevives: 0.6,
  averageMoveDistance: 4300,
  ...over,
});

const HISTORY: PubgHistoryResponse = {
  profile: {
    id: "preview-user",
    username: "유카",
    avatar: null,
    playerName: "psycopomp_AWM",
    platform: "STEAM",
    nexusTier: "3",
    nexusScore: 78,
    tierSampleSize: 148,
  },
  stats: {
    ALL: stats({}),
    BATTLE_ROYALE: stats({ games: 42, wins: 5, top10: 20 }),
    KILL_MATCH: stats({ games: 58, wins: 4, top10: 22 }),
    // 세부 스탯을 저장하기 전 판만 있는 경우 — 줄표로 나온다
    COOP: stats({
      games: 48,
      wins: 2,
      top10: 19,
      headshotRate: null,
      longestKill: null,
      averageRevives: null,
      averageMoveDistance: null,
    }),
  },
  summary: {
    scrimCount: 6,
    killMatchCount: 9,
    averageScrimRank: 4.2,
    averageKillsPerRound: 9.1,
    killMatchWins: 6,
    coopKillMatchCount: 6,
    coopKillMatchSuccesses: 4,
    coopKillMatchFails: 2,
  },
  season: null,
  items: [
    {
      mode: "KILL_MATCH",
      scrimId: "preview-coop",
      roomId: null,
      roomName: "벽킬내기",
      pubgPlatform: "STEAM",
      teamName: "Team 2",
      finalRank: null,
      totalTeams: 2,
      totalPoints: 23,
      totalKills: 87,
      totalDeaths: 64,
      rounds: 16,
      completedAt: "2026-12-25T00:27:17.000Z",
      killMatchWinRule: "COOP",
      coopOutcome: "SUCCESS",
      coopTotalPoints: 43,
      coopTargetPoints: 40,
    },
    {
      mode: "KILL_MATCH",
      scrimId: "preview-km",
      roomId: "preview-room",
      roomName: "금요 킬내기",
      pubgPlatform: "STEAM",
      teamName: "BLUE",
      finalRank: 1,
      totalTeams: 2,
      totalPoints: 24,
      totalKills: 31,
      totalDeaths: 20,
      rounds: 7,
      completedAt: "2026-12-19T12:00:00.000Z",
      killMatchWinRule: "TOTAL",
    },
    {
      mode: "BATTLE_ROYALE",
      scrimId: "preview-br",
      roomId: "preview-room-2",
      roomName: "주말 스크림",
      pubgPlatform: "STEAM",
      teamName: "3팀",
      finalRank: 3,
      totalTeams: 16,
      totalPoints: 52,
      totalKills: 28,
      totalDeaths: 16,
      rounds: 5,
      completedAt: "2026-12-13T12:00:00.000Z",
    },
  ],
};

export default function PubgStatsPreviewPage() {
  return (
    <div className="mx-auto max-w-6xl py-4 sm:px-4 sm:py-6">
      <PubgMatchHistory history={HISTORY} />
    </div>
  );
}
