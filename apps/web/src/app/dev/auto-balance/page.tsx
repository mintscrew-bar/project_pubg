"use client";

// 개발용 프리뷰 — 자동 밸런스 편성 확인 화면(배그) 확인 페이지
// 접속: http://localhost:3010/dev/auto-balance  (?staff=1 운영자, ?host=0 참가자 화면)
//
// 실제 화면은 로그인 + 편성이 끝난 방이 있어야 보여서, 같은 컴포넌트
// (AutoBalanceReview)에 가짜 데이터를 넣어 그린다.

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PubgPlayerCard, PubgTierBand } from "@nexus/types";
import { AutoBalanceReview } from "@/app/[game]/tournaments/[id]/lobby/_components/AutoBalanceReview";

// [닉네임, 편성 등급, 상중하, 판, KDA, 평딜, 편성 점수]
type Row = [
  string,
  string | null,
  PubgTierBand | null,
  number,
  number | null,
  number | null,
  number,
];
const ROWS: Row[] = [
  ["psycopomp_AWM", "7", "하", 16, 3.69, 382, 41],
  ["SOOP_ciel", "8", "상", 14, 2.54, 246, 38],
  ["Psycopomp_M24", "8", "상", 16, 2.44, 204, 37],
  ["SR_JDJ_89", "9", "상", 14, 1.38, 127, 29],
  ["SOOP_Aru", "9", "상", 16, 1.25, 145, 28],
  ["seongho99", "9", "중", 14, 3.0, 256, 25],
  ["sssalbeee", "10", null, 14, 0.46, 39, 12],
  ["Tiiiiiiiiiiiiimo", "10", null, 16, 0.19, 16, 9],
  ["Mango-mint", "6", "상", 0, null, null, 58],
  ["vhgusdl", "7", "중", 0, null, null, 45],
  ["haru_kr", "8", "중", 22, 2.1, 231, 34],
  ["mint_cho", "9", "하", 9, 0.9, 98, 21],
  ["raccoon77", "9", "중", 12, 1.1, 120, 24],
  ["dduk_bae", "8", "하", 18, 1.9, 188, 31],
  ["noel_pubg", "7", "상", 31, 3.2, 340, 48],
  ["yuka_", "8", "중", 20, 2.2, 215, 35],
];
const COLORS = ["#E94D5F", "#4D9DE9", "#5FCB7A", "#E9B84D"];
// 팀별 구성 — 점수 합이 비슷하게
const TEAMS = [
  [8, 3, 11, 7],
  [14, 1, 12, 6],
  [9, 2, 4, 5],
  [0, 10, 15, 13],
];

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
  ...(staff ? { score: ROWS[i][6] } : {}),
});

export default function AutoBalancePreview() {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<{ staff: boolean; host: boolean } | null>(
    null,
  );
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const staff = q.get("staff") === "1";
    const ids = ROWS.map((_, i) => `bot-${i}`).sort();
    queryClient.setQueryData(
      ["pubgCards", ids.join(",")],
      ROWS.map((_, i) => cardOf(i, staff)),
    );
    queryClient.setQueryData(["cosmeticLoadouts", ids.join(",")], {
      "bot-8": { CARD_FRAME: "FX_SAKURA", NAME_STYLE: "NM_GOLD" },
      "bot-14": { AVATAR_FRAME: "AV_CROWN" },
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMode({ staff, host: q.get("host") !== "0" });
  }, [queryClient]);
  if (!mode) return null;

  return (
    <div className="mx-auto w-full max-w-[1400px] p-4">
      <AutoBalanceReview
        showRoles={false}
        isHost={mode.host}
        teams={TEAMS.map((members, t) => ({
          id: `team-${t}`,
          name: `${t + 1}팀`,
          color: COLORS[t],
          balanceTotal: members.reduce((sum, i) => sum + ROWS[i][6], 0),
          members: members.map((i) => ({
            userId: `bot-${i}`,
            username: `유저${i + 1}`,
            assignedRole: null,
            score: mode.staff ? ROWS[i][6] : null,
            scoresByRole: null,
            mainRole: null,
            subRole: null,
            registeredRoles: [],
            avatar: null,
            pubgTier: ROWS[i][1],
            pubgName: ROWS[i][0],
          })),
        }))}
        onReroll={async () => {}}
        onConfirm={async () => {}}
        onSwap={async () => {}}
        onUndo={async () => {}}
        undoDepth={1}
        rerollCount={2}
      />
    </div>
  );
}
