"use client";

// 개발용 프리뷰 — 수동 편성(자유 팀 선택) 대기실의 팀 칸 확인 페이지
// 접속: http://localhost:3010/dev/manual-team
//
// 실제 대기실은 로그인 + 방이 있어야 보여서, 같은 컴포넌트
// (LobbyParticipantsList, 카드 배치)에 가짜 데이터를 넣어 그린다.
// 폭은 실제 대기실 왼쪽 칸(채팅 옆)과 비슷하게 잡았다.

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PubgPlayerCard, PubgTierBand } from "@nexus/types";
import { LobbyParticipantsList } from "@/app/[game]/tournaments/[id]/lobby/_components/LobbyParticipantsList";

// [닉네임, 편성 등급, 상중하, 판, KDA, 평딜, 팀 번호(없으면 대기석), 준비]
type Row = [
  string,
  string | null,
  PubgTierBand | null,
  number,
  number | null,
  number | null,
  number | null,
  boolean,
];
const ROWS: Row[] = [
  ["psycopomp_AWM", "7", "하", 16, 3.69, 382, 0, true],
  ["SOOP_ciel", "8", "상", 14, 2.54, 246, 0, true],
  ["Psycopomp_M24", "8", "상", 16, 2.44, 204, 0, false],
  ["SR_JDJ_89", "9", "상", 14, 1.38, 127, 1, false],
  ["SOOP_Aru", "9", "상", 16, 1.25, 145, 1, true],
  ["seongho99", "9", "중", 14, 3.0, 256, 2, true],
  ["sssalbeee", "10", null, 14, 0.46, 39, 2, true],
  ["Tiiiiiiiiiiiiimo", "10", null, 16, 0.19, 16, 2, true],
  ["Mango-mint", "6", "상", 0, null, null, 2, true],
  ["vhgusdl", "7", "중", 0, null, null, null, false],
  ["haru_kr", "8", "중", 22, 2.1, 231, null, false],
  ["noel_pubg", "7", "상", 31, 3.2, 340, null, false],
];
const COLORS = ["#E94D5F", "#4D9DE9", "#5FCB7A", "#E9B84D"];

export default function ManualTeamPreview() {
  const queryClient = useQueryClient();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const ids = ROWS.map((_, i) => `bot-${i}`).sort();
    queryClient.setQueryData(
      ["pubgCards", ids.join(",")],
      ROWS.map((row, i): PubgPlayerCard => ({
        userId: `bot-${i}`,
        username: `유저${i + 1}`,
        avatar: null,
        playerName: row[0],
        tier: row[1],
        band: row[2],
        provisional: false,
        streamer: false,
        games: row[3],
        kda: row[4],
        averageDamage: row[5],
      })),
    );
    queryClient.setQueryData(["cosmeticLoadouts", ids.join(",")], {
      "bot-8": { CARD_FRAME: "FX_SAKURA", NAME_STYLE: "NM_GOLD" },
      "bot-11": { AVATAR_FRAME: "AV_CROWN" },
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReady(true);
  }, [queryClient]);
  if (!ready) return null;

  const players = ROWS.map((row, i) => ({
    id: `p-${i}`,
    userId: `bot-${i}`,
    username: `유저${i + 1}`,
    avatar: null,
    isHost: i === 0,
    isReady: row[7],
    teamId: row[6] === null ? null : `team-${row[6]}`,
    role: "PLAYER",
    pubgAccount: {
      playerName: row[0],
      lastMatchShard: "STEAM",
      nexusTier: row[1],
    },
  }));
  const me = players[3];

  return (
    <div className="mx-auto w-full max-w-[900px] p-4">
      <div className="border border-bg-tertiary bg-bg-secondary p-4">
        <LobbyParticipantsList
          room={{
            teamMode: "MANUAL_TEAM",
            status: "WAITING",
            gameTitle: "PUBG",
            pubgGameMode: "BATTLE_ROYALE",
            maxParticipants: 16,
            allowSpectators: true,
            teams: COLORS.map((color, t) => ({
              id: `team-${t}`,
              name: `${t + 1}팀`,
              color,
            })),
          }}
          currentUser={{ id: me.userId }}
          currentUserParticipant={me}
          currentUserIsSpectator={false}
          players={players}
          spectators={[]}
          emptySlots={4}
          isCurrentUserHost={false}
          friendUserIds={new Set(players.map((p) => p.userId))}
          sentFriendIds={new Set()}
          addingFriend={null}
          setHoveredPlayer={() => {}}
          scheduleHoverClose={() => {}}
          cancelHoverClose={() => {}}
          handleAddFriend={() => {}}
          setKickTarget={() => {}}
          toggleSpectator={() => {}}
          selectTeam={() => {}}
          addToast={() => {}}
          layout="cards"
        />
      </div>
    </div>
  );
}
