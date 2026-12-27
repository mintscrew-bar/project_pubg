"use client";

// 개발용 프리뷰 — 팀장 선정 화면(배그) 확인 페이지
// 접속: http://localhost:3010/dev/captain-select
//   ?mode=manual  방장 지명 (기본은 자원 모집)
//   ?host=0       참가자 화면
//   ?staff=1      운영자 화면(편성 점수 표시)

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PubgPlayerCard, PubgTierBand } from "@nexus/types";
import { CaptainSelectionPanel } from "@/components/domain/CaptainSelectionPanel";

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

export default function CaptainSelectPreview() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<{
    manual: boolean;
    host: boolean;
  } | null>(null);
  const [mountedAt] = useState(() => Date.now());
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const ids = ROWS.map((_, i) => `bot-${i}`).sort();
    queryClient.setQueryData(
      ["pubgCards", ids.join(",")],
      ROWS.map((_, i) => cardOf(i, q.get("staff") === "1")),
    );
    queryClient.setQueryData(["cosmeticLoadouts", ids.join(",")], {
      "bot-8": { CARD_FRAME: "FX_SAKURA", NAME_STYLE: "NM_GOLD" },
      "bot-14": { AVATAR_FRAME: "AV_CROWN" },
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setView({
      manual: q.get("mode") === "manual",
      host: q.get("host") !== "0",
    });
  }, [queryClient]);
  if (!view) return null;

  return (
    <CaptainSelectionPanel
      phase={{
        mode: view.manual ? "MANUAL" : "VOLUNTEER",
        requiredCount: 4,
        volunteers: view.manual ? [] : ["bot-0", "bot-8"],
        timerEnd: view.manual ? null : mountedAt + 40_000,
        participants: ROWS.map((row, i) => ({
          id: `bot-${i}`,
          username: i === 15 ? "새로온사람" : `유저${i + 1}`,
          nexusTier: row[1],
          pubgName: row[0],
          mmr: null,
        })),
        hostId: "bot-3",
      }}
      currentUserId="bot-3"
      isHost={view.host}
      helpMode="SNAKE_DRAFT"
      onVolunteer={() => {}}
      onFinalizeVolunteers={() => {}}
      onSelectManual={() => {}}
    />
  );
}
