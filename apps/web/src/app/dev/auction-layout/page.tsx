"use client";

// 개발용 프리뷰 — 경매 화면 데스크톱 레이아웃 확인 페이지
// 접속: http://localhost:3010/dev/auction-layout
//
// 실제 경매는 로그인 + 진행 중인 경매가 있어야 보여서 화면 크기별 배치를
// 확인하기 어렵다. 경매 페이지와 같은 컴포넌트(AuctionDesktopLayout·패널·
// AuctionBoard)에 가짜 데이터를 넣어 그린다. AppShell 은 이 경로를 대시보드
// 화면으로 다뤄 실제 경매와 같은 높이 예산(헤더 + 뷰포트 고정)을 준다.

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  buildPubgAbilities,
  type PubgPlayerCard,
  type PubgTierBand,
} from "@nexus/types";
import { SAMPLE_PUBG_HISTORY } from "../pubg-stats/sample";
import { AuctionBoard } from "@/components/domain";
import { Badge, Button, HoldToEndButton } from "@/components/ui";
import {
  AuctionDesktopLayout,
  AuctionScaleFrame,
  RemainingPlayersPanel,
  TeamSummaryPanel,
} from "@/app/[game]/auction/[id]/_components/AuctionPanels";

// 배그 방 기준의 가짜 값 — [닉네임, 편성 등급, 상중하, 판, KDA, 평딜, 편성 점수]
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
  ["Nakhasan_KR", "7", "하", 16, 3.69, 382, 41],
  ["Sky_Diver", "8", "상", 14, 2.54, 246, 38],
  ["Kar98_Main", "8", "상", 16, 2.44, 204, 37],
  ["Pochinki_01", "9", "상", 14, 1.38, 127, 29],
  ["RedZone_Run", "9", "상", 16, 1.25, 145, 28],
  ["Smoke_Wall", "9", "중", 14, 3.0, 256, 25],
  ["FirstDrop_", "10", null, 14, 0.46, 39, 12],
  ["LongNickname_Sample", "10", null, 16, 0.19, 16, 9],
  ["Chicken_Hunter", "6", "상", 0, null, null, 58],
  ["Flare_Gun", "7", "중", 0, null, null, 45],
  ["Erangel_Kim", "8", "중", 22, 2.1, 231, 34],
  ["Miramar_Lee", "9", "하", 9, 0.9, 98, 21],
  ["Sanhok_Park", "9", "중", 12, 1.1, 120, 24],
  ["Vikendi_Choi", "8", "하", 18, 1.9, 188, 31],
  ["Taego_Jung", "7", "상", 31, 3.2, 340, 48],
  ["Deston_Han", "8", "중", 20, 2.2, 215, 35],
  ["새로온사람", null, null, 0, null, null, 0],
  ["chicken_dinner", "7", "중", 27, 2.8, 301, 44],
  ["bluezone", "9", "하", 11, 0.8, 91, 20],
  ["m416_love", "8", "상", 19, 2.6, 262, 39],
];

function mockPlayer(index: number) {
  const row = ROWS[index % ROWS.length];
  return {
    id: `bot-${index}`,
    username: row[0],
    // 배그는 라이엇 티어가 없다 — 서버가 tier 를 비우고 편성 등급을 싣는다
    tier: "",
    rank: "",
    mmr: row[6],
    nexusTier: row[1],
    pubgName: row[0],
  };
}

const cardOf = (index: number): PubgPlayerCard => {
  const row = ROWS[index % ROWS.length];
  return {
    userId: `bot-${index}`,
    username: row[0],
    avatar: null,
    playerName: row[0],
    tier: row[1],
    band: row[2],
    provisional: row[3] > 0 && row[3] < 30,
    streamer: false,
    games: row[3],
    kda: row[4],
    averageDamage: row[5],
  };
};

const CURRENT = mockPlayer(2);
const REMAINING = Array.from({ length: 12 }, (_, i) => mockPlayer(i + 2));

const TEAM_COLORS = ["#ef4444", "#22c55e", "#eab308", "#3b82f6", "#a855f7"];

function mockTeams(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const captain = mockPlayer(14 + i);
    const extra = i === 1 ? [mockPlayer(19)] : [];
    return {
      id: `team-${i}`,
      name: `${captain.username} 팀`,
      captainId: captain.id,
      captainName: captain.username,
      color: TEAM_COLORS[i % TEAM_COLORS.length],
      members: [captain, ...extra],
      remainingGold: i === 1 ? 150 : 1000,
    };
  });
}

/** 매물 상세·목록이 여는 조회를 가짜 응답으로 채운다 (API 없이 그림). `staff` 면 편성 점수·능력치 숫자까지 */
function useSeedQueries(staff: boolean) {
  const queryClient = useQueryClient();
  const [seeded, setSeeded] = useState<boolean | null>(null);
  if (seeded !== staff) {
    const ids = Array.from({ length: 20 }, (_, i) => `bot-${i}`);
    // 남은 매물 목록이 묻는 사람들(키가 같아야 가짜 응답이 쓰인다)
    queryClient.setQueryData(
      [
        "pubgCards",
        REMAINING.map((player) => player.id)
          .sort()
          .join(","),
      ],
      ids.map((_, i) => cardOf(i)),
    );
    // 팀 요약·남은 매물의 작은 카드 — 몇 사람에게만 예시 꾸미기를 입힌다
    const SAMPLE_LOADOUTS: Record<string, object> = {
      "bot-3": { CARD_FRAME: "FX_FIRE", AVATAR_FRAME: "AV_FIRE_RING" },
      "bot-5": { CARD_FRAME: "FX_GHOST" },
      "bot-6": { CARD_FRAME: "FX_LIGHTNING", AVATAR_FRAME: "AV_HALO" },
      "bot-14": { CARD_FRAME: "FX_DRAGON", AVATAR_FRAME: "AV_DRAGON" },
      "bot-15": { CARD_FRAME: "FX_SAKURA", AVATAR_FRAME: "AV_CROWN" },
      "bot-19": { CARD_FRAME: "FX_SWORD" },
      "bot-2": { CARD_FRAME: "FX_SAKURA", AVATAR_FRAME: "AV_CROWN" },
    };
    const seedGroup = (groupIds: string[]) => {
      const key = [...new Set(groupIds)].sort().join(",");
      queryClient.setQueryData(
        ["pubgCards", key],
        groupIds.map((id) => cardOf(Number(id.slice(4)))),
      );
      queryClient.setQueryData(
        ["cosmeticLoadouts", key],
        Object.fromEntries(
          groupIds
            .filter((id) => SAMPLE_LOADOUTS[id])
            .map((id) => [id, SAMPLE_LOADOUTS[id]]),
        ),
      );
    };
    seedGroup(REMAINING.map((player) => player.id));
    for (const count of [4, 5]) {
      seedGroup(
        mockTeams(count).flatMap((team) =>
          team.members.map((member) => member.id),
        ),
      );
    }
    // 현재 매물의 카드 — 등급 카드와 장착한 꾸미기(?plain=1 이면 꾸미기 없음)
    queryClient.setQueryData(["pubgCards", CURRENT.id], [cardOf(2)]);
    queryClient.setQueryData(
      ["cosmeticLoadouts", CURRENT.id],
      typeof window !== "undefined" &&
        new URLSearchParams(window.location.search).get("plain") === "1"
        ? {}
        : {
            [CURRENT.id]: {
              CARD_FRAME: "FX_SAKURA",
              AVATAR_FRAME: "AV_CROWN",
              NAME_STYLE: "NM_GOLD",
            },
          },
    );
    queryClient.setQueryData(["hoverProfile", CURRENT.id, "PUBG"], {
      username: CURRENT.username,
      avatar: null,
      riotAccount: null,
      pubgAccount: {
        playerName: CURRENT.username,
        lastMatchShard: "STEAM",
        pubgTier: null,
        nexusTier: "8",
        nexusBand: "상",
        provisional: true,
        nexusScore: staff ? 37 : null,
        nexusTierSource: "AUTO",
      },
      clan: null,
      streamerProfiles: [],
      streamerLinks: [],
      stats: { wins: 0, losses: 0, winRate: 0 },
      kda: null,
      reputation: {
        overallAverage: 0,
        totalRatings: 0,
        commendations: {
          total: 9,
          topTags: [
            { tag: "CARRY", count: 5 },
            { tag: "MANNER", count: 3 },
          ],
        },
      },
    });
    queryClient.setQueryData(["pubgHistory", CURRENT.id], {
      ...SAMPLE_PUBG_HISTORY,
      stats: {
        ...SAMPLE_PUBG_HISTORY.stats,
        ALL: {
          ...SAMPLE_PUBG_HISTORY.stats!.ALL,
          games: 16,
          wins: 1,
          top10: 7,
          kda: 2.44,
          averageDamage: 204,
          averageKills: 1.8,
          headshotRate: 24,
        },
      },
      abilities: buildPubgAbilities(
        {
          kills: 27,
          damage: 27,
          survival: 56,
          ops: 60,
          comms: 70,
          teamplay: 33,
        },
        staff,
      ),
    });
    setSeeded(staff);
  }
}

export default function AuctionLayoutPreviewPage() {
  // ?staff=1 — 운영자(관리자·부운영자)가 볼 때
  const [staff, setStaff] = useState(false);
  useSeedQueries(staff);
  // ?teams=5 처럼 팀 수를 바꿔 볼 수 있다. 서버 렌더와 어긋나지 않게 마운트 뒤에 읽는다.
  const [teamCount, setTeamCount] = useState(4);
  useEffect(() => {
    const n = Number(new URLSearchParams(window.location.search).get("teams"));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (n >= 2 && n <= 8) setTeamCount(n);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStaff(new URLSearchParams(window.location.search).get("staff") === "1");
  }, []);
  // 목업 타이머 기준 시각 — 처음 한 번만 잡는다(그릴 때마다 Date.now() 면 시계가 되돌아간다)
  const [mountedAt] = useState(() => Date.now());
  const teams = mockTeams(teamCount);
  const auctionState = {
    currentPlayer: CURRENT,
    currentPlayerIndex: 0,
    currentHighestBid: 0,
    currentHighestBidder: null,
    timerEnd: mountedAt + 27_000,
    status: "IN_PROGRESS" as const,
    yuchalCount: 0,
    maxYuchalCycles: 2,
    bidIncrement: 50,
  };

  return (
    <div className="flex h-full flex-col overflow-hidden p-4">
      <AuctionScaleFrame>
        <div className="mx-auto flex w-full max-w-[1720px] flex-1 flex-col min-h-0">
          {/* 헤더 — 경매 페이지와 같은 높이 */}
          <div className="mb-3 flex h-12 shrink-0 items-center justify-between">
            <h1 className="flex items-center gap-2 text-xl font-bold text-text-primary">
              경매 진행 중
              <span className="text-sm font-normal text-text-secondary ml-2">
                ({REMAINING.length}명 남음)
              </span>
            </h1>
            <div className="flex items-center gap-2">
              <Badge variant="success">● 연결됨</Badge>
              <HoldToEndButton
                size="sm"
                shortLabel="종료"
                onConfirm={() => console.log("auction-abort")}
              />
            </div>
          </div>

          <AuctionDesktopLayout
            teams={
              <TeamSummaryPanel
                teams={teams}
                currentUserId="team-0"
                auctionState={auctionState}
              />
            }
            board={
              <AuctionBoard
                auctionState={auctionState}
                teams={teams}
                players={REMAINING}
                currentUserId={teams[0].captainId}
                onPlaceBid={() => undefined}
                bidHistory={[]}
                hideTeams
                className="flex-1"
                onVoteItemSkip={() => undefined}
              />
            }
            players={
              <RemainingPlayersPanel
                players={REMAINING}
                currentPlayerId={CURRENT.id}
                onExpandPlayers={() => undefined}
              />
            }
            // 채팅은 소켓이 필요해 같은 크기의 빈 패널로 대신한다
            chat={
              <div className="flex h-full flex-col rounded-lg border border-bg-tertiary bg-bg-secondary">
                <div className="flex h-10 shrink-0 items-center border-b border-bg-tertiary px-3 text-sm font-semibold text-text-primary">
                  채팅
                </div>
                <div className="flex flex-1 items-center justify-center text-sm text-text-tertiary">
                  아직 메시지가 없습니다
                </div>
                <div className="h-14 shrink-0 border-t border-bg-tertiary" />
              </div>
            }
          />
        </div>
      </AuctionScaleFrame>
    </div>
  );
}
