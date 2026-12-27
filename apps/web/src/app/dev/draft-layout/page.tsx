"use client";

// 개발용 프리뷰 — 스네이크 드래프트 화면 확인 페이지
// 접속: http://localhost:3010/dev/draft-layout  (?staff=1 이면 운영자 화면)
//
// 실제 드래프트는 로그인 + 진행 중인 방이 있어야 보여서, 같은 컴포넌트
// (DraftBoard)에 가짜 데이터를 넣어 그린다.

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PubgPlayerCard, PubgTierBand } from "@nexus/types";
import { DraftBoard } from "@/components/domain/DraftBoard";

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
  ["새로온사람", null, null, 0, null, null, 0],
];

const player = (i: number) => ({
  id: `bot-${i}`,
  username: i === 15 ? "새로온사람" : `유저${i + 1}`,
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
// 팀장 4명(0~3) + 이미 뽑힌 3명(4~6) — 나머지 9명이 남은 선수
const TEAM_MEMBERS = [[0, 4], [1, 5], [2, 6], [3]];

export default function DraftLayoutPreview() {
  const queryClient = useQueryClient();
  const [staff, setStaff] = useState<boolean | null>(null);
  const [mountedAt] = useState(() => Date.now());
  useEffect(() => {
    const isStaff =
      new URLSearchParams(window.location.search).get("staff") === "1";
    const ids = ROWS.map((_, i) => `bot-${i}`).sort();
    queryClient.setQueryData(
      ["pubgCards", ids.join(",")],
      ROWS.map((_, i) => cardOf(i, isStaff)),
    );
    // 남은 선수 몇 명에게 상점 꾸미기를 입혀 본다
    const pool = ROWS.map((_, i) => i)
      .filter((i) => !TEAM_MEMBERS.flat().includes(i))
      .map((i) => `bot-${i}`)
      .sort();
    queryClient.setQueryData(["cosmeticLoadouts", pool.join(",")], {
      "bot-8": { CARD_FRAME: "FX_SAKURA", NAME_STYLE: "NM_GOLD" },
      "bot-14": { AVATAR_FRAME: "AV_CROWN" },
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStaff(isStaff);
  }, [queryClient]);
  if (staff === null) return null;

  const teams = TEAM_MEMBERS.map((members, t) => ({
    id: `team-${t}`,
    name: `${t + 1}팀`,
    captainId: `bot-${members[0]}`,
    color: COLORS[t],
    members: members.map(player),
  }));
  const picked = new Set(TEAM_MEMBERS.flat());
  // 스네이크 순서 — 1·2·3·4 → 4·3·2·1 → 1·2·3·4
  const order = [0, 1, 2, 3, 3, 2, 1, 0, 0, 1, 2, 3].map((t) => `team-${t}`);

  return (
    <div className="mx-auto w-full max-w-7xl p-4">
      <DraftBoard
        draftState={{
          roomId: "preview",
          teams,
          availablePlayers: ROWS.map((_, i) => i)
            .filter((i) => !picked.has(i))
            .map(player),
          pickOrder: order,
          currentPickIndex: 3,
          currentTeamId: "team-3",
          timerEnd: mountedAt + 30_000,
          status: "IN_PROGRESS",
        }}
        currentUserId="bot-3"
        onMakePick={() => {}}
      />
    </div>
  );
}
