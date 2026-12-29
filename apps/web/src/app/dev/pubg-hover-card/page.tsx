"use client";

// 개발용 미리보기 — 배그 호버 프로필 (운영 빌드에서는 404)
// 접속: http://localhost:3010/dev/pubg-hover-card

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PlayerHoverCard } from "@/components/domain/PlayerHoverCard";

const ABILITY_LABELS = [
  ["평균 킬", 0.62],
  ["평균 딜", 0.7],
  ["생존", 0.55],
  ["운영", 0.48],
  ["소통", 0.8],
  ["팀 기여", 0.66],
] as const;

const stats = {
  games: 48,
  wins: 5,
  top10: 21,
  averageRank: 6.8,
  kills: 132,
  deaths: 43,
  assists: 38,
  kd: 3.07,
  kda: 3.95,
  averageDamage: 386,
  averageKills: 2.8,
  averageAssists: 0.8,
  averageKnocks: 2.4,
  averageSurvivedSec: 1062,
  mostKills: 11,
  headshotRate: 24,
  longestKill: 312,
  averageRevives: 0.6,
  averageMoveDistance: 4300,
};

/** 세 가지 경우 — 일반 유저가 보는 모습 / 운영자가 보는 모습 / 등급 산정 전 */
const CASES = [
  { id: "sample-user", title: "일반 유저가 볼 때", score: null, full: true },
  { id: "sample-staff", title: "운영자가 볼 때", score: 78, full: true },
  { id: "sample-new", title: "기록이 없는 사람", score: null, full: false },
];

export default function PubgHoverCardPreview() {
  const client = useQueryClient();
  const [ready] = useState(() => {
    for (const item of CASES) {
      client.setQueryData(["hoverProfile", item.id, "PUBG"], {
        username: item.full ? "낙하산" : "새로온사람",
        avatar: null,
        riotAccount: null,
        pubgAccount: {
          playerName: item.full ? "Nakhasan_KR" : "Newbie_0001",
          lastMatchShard: "STEAM",
          pubgTier: null,
          nexusTier: item.full ? "7" : null,
          nexusBand: item.full ? "상" : null,
          provisional: false,
          nexusScore: item.score,
          nexusTierSource: item.full ? "AUTO" : "NONE",
        },
        clan: item.full ? { name: "치킨클럽", tag: "CHKN" } : null,
        streamerProfiles: [],
        streamerLinks: [],
        stats: { wins: 0, losses: 0, winRate: 0 },
        kda: null,
        reputation: {
          commendations: item.full
            ? {
                total: 9,
                topTags: [
                  { tag: "CARRY", count: 4 },
                  { tag: "TEAMWORK", count: 3 },
                ],
              }
            : { total: 0, topTags: [] },
        },
      });
      client.setQueryData(["pubgHistory", item.id], {
        stats: item.full ? { ALL: stats } : undefined,
        abilities: item.full
          ? ABILITY_LABELS.map(([label, ratio], index) => ({
              key: `k${index}`,
              label,
              ratio,
            }))
          : null,
        items: [],
      });
    }
    return true;
  });

  if (!ready) return null;
  return (
    <div className="min-h-[760px] p-6">
      <div className="flex gap-[330px]">
        {CASES.map((item, index) => (
          <div key={item.id} className="w-[10px]">
            <p className="w-[300px] whitespace-nowrap text-sm font-bold text-text-secondary">
              {item.title}
            </p>
            <PlayerHoverCard
              userId={item.id}
              anchorRect={
                {
                  top: 130,
                  left: 24 + index * 340,
                  right: 16 + index * 340,
                  bottom: 130,
                  width: 0,
                  height: 0,
                } as DOMRect
              }
              onOpenProfile={() => {}}
              onMouseEnter={() => {}}
              onMouseLeave={() => {}}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
