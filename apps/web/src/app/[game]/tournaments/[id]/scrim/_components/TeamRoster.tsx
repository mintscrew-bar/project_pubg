"use client";

import { useRef, useState, type ReactNode } from "react";
import { Crown } from "lucide-react";
import { useCosmeticLoadouts } from "@/components/cosmetics/useCosmeticLoadouts";
import { PubgTierTag } from "@/components/pubg/PubgTierTag";
import { usePubgCards } from "@/components/pubg/usePubgCards";
import { PortraitParticipantCard } from "../../lobby/_components/PortraitParticipantCard";

export interface RosterParticipant {
  id?: string;
  userId: string;
  username: string;
  avatar?: string | null;
  teamId?: string | null;
  role?: string | null;
  pubgAccount?: {
    playerName: string;
    lastMatchShard: "STEAM" | "KAKAO" | null;
    nexusTier: string | null;
  } | null;
}

export interface RosterTeam {
  id: string;
  name: string;
  captainId?: string | null;
}

const noop = () => {};

/**
 * 팀 명단 (2026-12-26) — 팀이 확정된 뒤 경기가 시작되기 전까지 보여 준다.
 *
 * 예전에는 이 구간에 일반 참가자는 "아직 시작되지 않았습니다"만, 팀장은 팀·팀장 이름만 적힌
 * 준비 카드만 봐서 팀이 어떻게 짜였는지 볼 곳이 없었다.
 *
 * - 팀마다 칸 하나, 팀원은 대기실과 같은 카드(등급 태그 · 사진 · 닉네임 · 판·KDA·평딜)
 * - 내 팀은 강조색 바탕으로 맨 앞에. 팀장 준비 상태는 팀 칸 머리에
 * - PC 는 두 칸씩, 폰·태블릿은 팀별로 옆으로 넘긴다
 * - 아래 가운데에 붙는 칸(`footer`)에 준비 버튼이나 안내를 놓는다
 */
export function TeamRoster({
  teams,
  participants,
  meId,
  readyByTeam,
  footer,
}: {
  teams: RosterTeam[];
  participants: RosterParticipant[];
  meId: string | undefined;
  /** 팀장 준비 현황(팀 ID → 준비 여부). 준비 단계가 아니면 넘기지 않는다 */
  readyByTeam?: Map<string, boolean>;
  /** 화면 아래 가운데에 붙는 칸의 내용 */
  footer?: ReactNode;
}) {
  const players = participants.filter((p) => p.role !== "SPECTATOR");
  const ids = players.map((p) => p.userId);
  const pubgCards = usePubgCards(ids);
  const loadouts = useCosmeticLoadouts(ids);
  const rail = useRef<HTMLDivElement>(null);
  const [slide, setSlide] = useState(0);

  const myTeamId = players.find((p) => p.userId === meId)?.teamId ?? null;
  // 내 팀을 맨 앞으로. 나머지는 방에서 정한 순서 그대로
  const ordered = [...teams].sort(
    (a, b) => Number(b.id === myTeamId) - Number(a.id === myTeamId),
  );
  const rows = ordered
    .map((team) => {
      const members = players
        .filter((p) => p.teamId === team.id)
        // 팀장이 맨 앞
        .sort(
          (a, b) =>
            Number(b.userId === team.captainId) -
            Number(a.userId === team.captainId),
        );
      return { team, members };
    })
    .filter((row) => row.members.length > 0);
  if (rows.length === 0) return null;
  const multi = rows.length > 1;

  // 폰에서 옆으로 넘길 때 지금 보는 팀 — 아래 점이 따라간다
  const handleScroll = () => {
    const el = rail.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    const step = el.scrollWidth / rows.length;
    setSlide(
      Math.min(rows.length - 1, Math.max(0, Math.round(el.scrollLeft / step))),
    );
  };

  return (
    <div className="w-full">
      <div
        ref={rail}
        onScroll={handleScroll}
        className={`flex snap-x snap-mandatory gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] lg:grid lg:gap-4 lg:overflow-visible lg:px-0 lg:pb-0 ${multi ? "lg:grid-cols-2" : ""}`}
      >
        {rows.map(({ team, members }) => {
          const mine = team.id === myTeamId;
          const ready = readyByTeam?.get(team.id);
          return (
            <section
              key={team.id}
              className={`m-no-bleed flex-none snap-center rounded-xl p-3 sm:p-4 lg:w-auto lg:border ${multi ? "w-[88%]" : "w-full"} ${
                mine
                  ? "bg-accent-primary/[0.10] lg:border-accent-primary/50"
                  : "bg-bg-secondary lg:border-bg-tertiary"
              }`}
            >
              <div className="mb-3 flex items-center gap-2">
                <h2 className="truncate text-lg font-black text-text-primary">
                  {team.name}
                </h2>
                {mine && (
                  <span className="whitespace-nowrap rounded-md bg-accent-primary px-1.5 py-0.5 text-[11px] font-black text-accent-on">
                    내 팀
                  </span>
                )}
                {/* 팀 등급 구성 — 높은 등급부터. 폰은 자리가 좁아 숨긴다 */}
                <span className="ml-1 hidden min-w-0 items-center gap-1 overflow-hidden sm:flex">
                  {[...members]
                    .sort(
                      (a, b) =>
                        Number(a.pubgAccount?.nexusTier ?? 99) -
                        Number(b.pubgAccount?.nexusTier ?? 99),
                    )
                    .map((member) => (
                      <PubgTierTag
                        key={member.userId}
                        tier={member.pubgAccount?.nexusTier}
                        band={pubgCards.get(member.userId)?.band ?? null}
                        tone="tint"
                      />
                    ))}
                </span>
                {ready !== undefined && (
                  <span
                    className={`ml-auto whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-bold ${
                      ready
                        ? "bg-accent-success/15 text-accent-success"
                        : "bg-bg-tertiary text-text-tertiary"
                    }`}
                  >
                    {ready ? "준비" : "대기"}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 sm:gap-3">
                {members.map((member) => (
                  <div key={member.userId} className="relative min-w-0">
                    <PortraitParticipantCard
                      // 명단에서는 사람별 준비가 없다 — 흑백으로 눌리지 않게 켜 둔다
                      p={{ ...member, isReady: true, isHost: false }}
                      size="lg"
                      roster
                      isCurrentUserHost={false}
                      isSelf={member.userId === meId}
                      // 친구 추가·강퇴는 대기실에서만 — 여기서는 버튼을 띄우지 않는다
                      isFriend
                      isSent={false}
                      addingFriend={null}
                      setHoveredPlayer={noop}
                      scheduleHoverClose={noop}
                      cancelHoverClose={noop}
                      handleAddFriend={noop}
                      setKickTarget={noop}
                      frameCode={loadouts[member.userId]?.CARD_FRAME}
                      avatarFrameCode={loadouts[member.userId]?.AVATAR_FRAME}
                      nameStyleCode={loadouts[member.userId]?.NAME_STYLE}
                      nameTint={loadouts[member.userId]?.nameTint}
                      pubgCard={pubgCards.get(member.userId)}
                    />
                    {member.userId === team.captainId && (
                      <span
                        className="absolute right-1.5 top-1.5 z-10 flex items-center gap-0.5 rounded-md bg-accent-gold/20 px-1.5 py-0.5 text-[10px] font-black text-accent-gold"
                        title="팀장"
                      >
                        <Crown className="h-3 w-3" />
                        {/* 폰은 카드가 좁아 등급 태그와 겹친다 — 왕관만 */}
                        <span className="hidden sm:inline">팀장</span>
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>

      {/* 폰 — 지금 보는 팀 위치 */}
      {multi && (
        <div className="mt-2 flex justify-center gap-1.5 lg:hidden" aria-hidden>
          {rows.map(({ team }, index) => (
            <span
              key={team.id}
              className={`h-1.5 rounded-full transition-all ${index === slide ? "w-4 bg-accent-primary" : "w-1.5 bg-white/25"}`}
            />
          ))}
        </div>
      )}

      {footer && (
        <div className="sticky bottom-0 z-10 mt-4 flex justify-center px-4 pb-4 pt-2 lg:px-0">
          <div className="m-keep-border flex w-full max-w-md flex-col items-center gap-1.5 rounded-2xl bg-bg-elevated/95 p-3 shadow-lg ring-1 ring-white/10 backdrop-blur">
            {footer}
          </div>
        </div>
      )}
    </div>
  );
}
