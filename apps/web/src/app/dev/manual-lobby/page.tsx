"use client";

// 개발용 프리뷰 — 수동 편성(자유 팀 선택) 방의 **실제 대기실 화면** 확인 페이지
// 접속: http://localhost:3010/dev/manual-lobby
//
// 실제 대기실은 소켓으로 방 데이터를 받는다. 여기서는 대기실 스토어에 가짜 방을
// 직접 넣고(연결 함수는 비워 둔다) 진짜 대기실 페이지 컴포넌트를 그대로 그린다.

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PubgPlayerCard, PubgTierBand } from "@nexus/types";
import TournamentLobbyPage from "@/app/[game]/tournaments/[id]/lobby/page";
import { useLobbyStore } from "@/stores/lobby-store";
import { useAuthStore } from "@/stores/auth-store";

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

export default function ManualLobbyPreview() {
  const queryClient = useQueryClient();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const ids = ROWS.map((_, i) => `bot-${i}`).sort();
    queryClient.setQueryData(
      ["pubgCards", ids.join(",")],
      ROWS.map(
        (row, i): PubgPlayerCard => ({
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
        }),
      ),
    );
    queryClient.setQueryData(["cosmeticLoadouts", ids.join(",")], {
      "bot-8": { CARD_FRAME: "FX_SAKURA", NAME_STYLE: "NM_GOLD" },
      "bot-11": { AVATAR_FRAME: "AV_CROWN" },
    });
    const participants = ROWS.map((row, i) => ({
      id: `p-${i}`,
      userId: `bot-${i}`,
      username: `유저${i + 1}`,
      avatar: null,
      isHost: i === 0,
      isReady: row[7],
      isCaptain: false,
      teamId: row[6] === null ? null : `team-${row[6]}`,
      role: "PLAYER",
      riotAccount: null,
      pubgAccount: {
        playerName: row[0],
        lastMatchShard: "STEAM",
        isPrimary: true,
        verificationStatus: "VERIFIED",
        pubgTier: null,
        nexusTier: row[1],
      },
    }));
    useAuthStore.setState({
      user: { id: "bot-3", username: "유저4", avatar: null, role: "USER" },
      isAuthenticated: true,
      isLoading: false,
    } as any);
    useLobbyStore.setState({
      // 소켓 없이 그린다 — 연결·해제는 아무 일도 하지 않게 비운다
      connect: () => {},
      disconnect: () => {},
      isConnected: true,
      error: null,
      gameStarting: false,
      messages: [],
      room: {
        id: "preview",
        name: "토요일 스쿼드 내전",
        code: "cmwc",
        hostId: "bot-0",
        status: "WAITING",
        teamMode: "MANUAL_TEAM",
        gameTitle: "PUBG",
        pubgGameMode: "BATTLE_ROYALE",
        maxParticipants: 16,
        allowSpectators: true,
        isPrivate: false,
        participants,
        teams: COLORS.map((color, t) => ({
          id: `team-${t}`,
          name: `${t + 1}팀`,
          color,
          members: [],
        })),
      },
    } as any);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReady(true);
  }, [queryClient]);
  if (!ready) return null;
  return <TournamentLobbyPage />;
}
