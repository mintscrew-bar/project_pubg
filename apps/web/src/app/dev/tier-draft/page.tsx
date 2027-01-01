"use client";

// 개발용 프리뷰 — 티어 드래프트 화면 확인 페이지
// 접속: http://localhost:3010/dev/tier-draft  (?teams=2 면 2팀, ?staff=1 이면 운영자 화면)
//
// 실제 드래프트는 로그인 + 진행 중인 방이 있어야 보여서, 같은 컴포넌트
// (DraftBoard)에 가짜 데이터를 넣어 그린다. 이름은 모두 지어낸 것이다.

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PubgPlayerCard, PubgTierBand } from "@nexus/types";
import { DraftBoard } from "@/components/domain/DraftBoard";

// [배그 닉네임, 편성 등급, 상중하, 판, KDA, 평딜, 편성 점수]
type Row = [
  string,
  string | null,
  PubgTierBand | null,
  number,
  number | null,
  number | null,
  number,
];
// 앞 4명은 팀장, 나머지 12명은 등급순(위 묶음부터)
const ROWS: Row[] = [
  ["Captain_Ash", "7", "상", 31, 3.2, 340, 48],
  ["Captain_Birch", "7", "중", 24, 2.9, 301, 45],
  ["Captain_Cedar", "8", "상", 18, 2.4, 262, 39],
  ["Captain_Dune", "8", "중", 22, 2.1, 231, 35],
  ["Maple_07", "7", "하", 16, 3.69, 382, 41],
  ["Sandbar", "8", "상", 14, 2.54, 246, 38],
  ["NorthGate", "8", "상", 16, 2.44, 204, 37],
  ["Tin_Whistle", "8", "중", 20, 2.2, 228, 34],
  ["Lantern_K", "8", "하", 18, 1.9, 188, 31],
  ["Pebble22", "9", "상", 14, 1.38, 127, 29],
  ["Harbor_Cat", "9", "상", 16, 1.25, 145, 28],
  ["QuietRain", "9", "중", 14, 3.0, 256, 25],
  ["Mossy_Oak", "9", "중", 12, 1.1, 120, 24],
  ["Paper_Kite", "9", "하", 9, 0.9, 98, 21],
  ["Tumbleweed", "10", null, 14, 0.46, 39, 12],
  ["FirstDrop", null, null, 0, null, null, 0],
];

const player = (i: number) => ({
  id: `bot-${i}`,
  username: `유저${i + 1}`,
  nexusTier: ROWS[i][1],
  pubgName: ROWS[i][0],
  mmr: null,
});

const cardOf = (i: number, staff: boolean): PubgPlayerCard => ({
  userId: `bot-${i}`,
  username: `유저${i + 1}`,
  avatar: null,
  playerName: ROWS[i][0],
  tier: ROWS[i][1],
  band: ROWS[i][2],
  provisional: false,
  streamer: false,
  games: ROWS[i][3],
  kda: ROWS[i][4],
  averageDamage: ROWS[i][5],
  ...(staff ? { score: ROWS[i][1] ? ROWS[i][6] : null } : {}),
});

const COLORS = ["#E94D5F", "#4D9DE9", "#5FCB7A", "#E9B84D"];

export default function TierDraftPreview() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<{ staff: boolean; teams: number } | null>(
    null,
  );
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const staff = params.get("staff") === "1";
    const ids = ROWS.map((_, i) => `bot-${i}`).sort();
    queryClient.setQueryData(
      ["pubgCards", ids.join(",")],
      ROWS.map((_, i) => cardOf(i, staff)),
    );
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setView({ staff, teams: params.get("teams") === "2" ? 2 : 4 });
  }, [queryClient]);
  if (!view) return null;

  const n = view.teams;
  // 팀장 n명 + 나머지를 n명씩 세 묶음
  const captains = Array.from({ length: n }, (_, t) => t);
  const pool = ROWS.map((_, i) => i)
    .slice(4)
    .slice(0, n * 3);
  const groups = [0, 1, 2].map((g) => pool.slice(g * n, (g + 1) * n));
  // 순서 — 묶음마다 시작을 한 칸씩 민다 (1234 → 2341 → 3412)
  const order = [0, 1, 2].flatMap((g) =>
    Array.from({ length: n }, (_, i) => (g + i) % n),
  );
  // 1묶음은 끝났고, 2묶음에서 첫 팀장이 한 명 고른 상태
  const done = n + 1;
  const taken: number[][] = captains.map((c) => [c]);
  for (let pick = 0; pick < done; pick += 1) {
    taken[order[pick]].push(groups[Math.floor(pick / n)][pick % n]);
  }
  const picked = new Set(taken.flat());
  const current = order[done];

  const sortedIds = (list: number[]) => list.map((i) => `bot-${i}`).sort();
  queryClient.setQueryData(
    [
      "cosmeticLoadouts",
      sortedIds(pool.filter((i) => !picked.has(i))).join(","),
    ],
    {
      [`bot-${groups[1][2]}`]: {
        CARD_FRAME: "FX_SAKURA",
        NAME_STYLE: "NM_GOLD",
      },
    },
  );

  return (
    <div className="mx-auto w-full max-w-7xl p-4">
      <DraftBoard
        draftState={{
          roomId: "preview",
          teams: taken.map((members, t) => ({
            id: `team-${t}`,
            name: `${t + 1}팀`,
            captainId: `bot-${members[0]}`,
            color: COLORS[t],
            members: members.map(player),
          })),
          availablePlayers: pool.filter((i) => !picked.has(i)).map(player),
          pickOrder: order.map((t) => `team-${t}`),
          currentPickIndex: done,
          currentTeamId: `team-${current}`,
          timerEnd: 0,
          status: "IN_PROGRESS",
          tierGroups: groups.map((g) => g.map((i) => `bot-${i}`)),
        }}
        currentUserId={`bot-${current}`}
        onMakePick={() => {}}
      />
    </div>
  );
}
