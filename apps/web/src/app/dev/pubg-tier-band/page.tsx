"use client";

import type { PubgPlayerCard } from "@nexus/types";
import {
  PORTRAIT_GRID_COLS,
  EmptyPortraitSlot,
  PortraitParticipantCard,
} from "@/app/[game]/tournaments/[id]/lobby/_components/PortraitParticipantCard";
import { PubgTierTag } from "@/components/pubg/PubgTierTag";

/**
 * 개발용 미리보기 — 대기실 참가자 카드의 배그 모양(왼쪽 위 등급 태그 + 아래 내전 기록 칸)과
 * 등급 태그를 실제 부품으로 그려 본다. 값은 예시다.
 */
const card = (
  userId: string,
  tier: string | null,
  band: PubgPlayerCard["band"],
  games: number,
  kda: number | null,
  averageDamage: number | null,
): PubgPlayerCard => ({
  userId,
  username: userId,
  avatar: null,
  playerName: userId,
  tier,
  band,
  provisional: games > 0 && games < 30,
  streamer: false,
  games,
  kda,
  averageDamage,
});

const PEOPLE = [
  {
    name: "psycopomp_AWM",
    shard: "STEAM",
    ready: true,
    host: true,
    c: card("a", "7", "하", 16, 3.69, 382),
  },
  {
    name: "SOOP_ciel",
    shard: "STEAM",
    ready: true,
    c: card("b", "8", "상", 14, 2.54, 246),
  },
  {
    name: "Psycopomp_M24",
    shard: "STEAM",
    ready: false,
    c: card("c", "8", "상", 16, 2.44, 204),
  },
  {
    name: "Tiiiiiiiiiiiiimo",
    shard: "KAKAO",
    ready: true,
    c: card("d", "10", null, 16, 0.19, 16),
  },
  {
    name: "새로온사람",
    shard: null,
    ready: false,
    c: card("e", null, null, 0, null, null),
  },
];

const noop = () => {};

export default function PubgTierBandPreviewPage() {
  return (
    <div className="mx-auto max-w-[1000px] space-y-8 px-4 py-6">
      <section>
        <h1 className="mb-4 text-xl font-bold text-text-primary">
          대기실 카드 (배그)
        </h1>
        <div className={`grid gap-3 ${PORTRAIT_GRID_COLS.lg}`}>
          {PEOPLE.map((person) => (
            <PortraitParticipantCard
              key={person.name}
              p={{
                id: person.c.userId,
                userId: person.c.userId,
                username: person.name,
                avatar: null,
                isReady: person.ready,
                isHost: person.host ?? false,
                inVoice: true,
                pubgAccount: {
                  playerName: person.name,
                  lastMatchShard: person.shard,
                  nexusTier: person.c.tier,
                },
              }}
              size="lg"
              isCurrentUserHost={false}
              isSelf={false}
              isFriend
              isSent={false}
              addingFriend={null}
              setHoveredPlayer={noop}
              scheduleHoverClose={noop}
              cancelHoverClose={noop}
              handleAddFriend={noop}
              setKickTarget={noop}
              pubgCard={person.c}
            />
          ))}
          <EmptyPortraitSlot size="lg" index={6} />
        </div>
      </section>
      <section>
        <h1 className="mb-4 text-xl font-bold text-text-primary">등급 태그</h1>
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-bg-secondary p-4">
          <PubgTierTag tier="7" band="상" />
          <PubgTierTag tier="7" band="중" />
          <PubgTierTag tier="7" band="하" />
          <PubgTierTag tier="10" band={null} />
          <PubgTierTag tier={null} band={null} />
          <PubgTierTag tier="8" band="상" tone="tint" />
          <PubgTierTag tier={null} band={null} tone="tint" />
        </div>
      </section>
    </div>
  );
}
