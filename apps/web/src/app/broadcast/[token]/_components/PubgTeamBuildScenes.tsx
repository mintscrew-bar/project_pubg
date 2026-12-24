"use client";

import type { ReactNode } from "react";
import { pubgTierLabel } from "@nexus/types";
import { SERIES_COLORS } from "@/app/[game]/tournaments/[id]/scrim/_components/ScrimProgressChart";
import {
  RED,
  SQUAD_SIZE,
  Stage,
  YELLOW,
  pubgModeLabel,
  useNow,
  useTeamColors,
  type KillMatchSnapshot,
  type PubgLobbyPlayer,
  type SnapshotTeam,
} from "./KillMatchScenes";
import {
  useBroadcastAuction,
  type BroadcastAuctionData,
} from "../_live/useBroadcastAuction";
import {
  useBroadcastSnakeDraft,
  type BroadcastSnakeDraftData,
} from "../_live/useBroadcastSnakeDraft";
import { useAuctionSfx } from "./BroadcastAuctionLive";

/**
 * 배그 방 팀 구성 실시간 화면 — 경매·스네이크 드래프트.
 *
 * 롤 시절 화면(라인별 티어·챔피언·블루/레드)은 배그와 맞지 않아 따로 만들었다.
 * 선수 정보는 편성 등급(1티어~배린이)·편성 점수·항목별 점수(교전·오더·팀플·꾸준함·경험).
 * 팀은 4인 스쿼드 — 배틀로얄은 최대 25팀이라 팀 칸 수를 팀 수에 맞춰 바꾼다.
 *
 * 자동 배정·자유 구성은 실시간 이벤트가 없어 대기실 화면(PubgLobbyScene)이 단계별로 맡는다.
 */

/* ───────────────────────── 공통 ───────────────────────── */

type SquadMember = { id: string; name: string; tier?: string | null };
type Squad = {
  id: string;
  name: string;
  color: string;
  members: SquadMember[];
  /** 팀 칸 오른쪽 위 — 경매 남은 골드 등 */
  side?: ReactNode;
};

const idOf = (value: any): string =>
  String(value?.id ?? value?.userId ?? value ?? "");

/** 실시간 데이터의 사람 → 이름·등급 (배그 정보는 스냅샷 명단에서 찾는다) */
function useLookup(km: KillMatchSnapshot) {
  const byId = new Map((km.players ?? []).map((p) => [p.userId, p]));
  return (value: any): SquadMember & { player?: PubgLobbyPlayer } => {
    const id = idOf(value);
    const player = byId.get(id);
    return {
      id,
      name: value?.username ?? player?.username ?? "참가자",
      tier: player?.nexusTier ?? null,
      player,
    };
  };
}

/** 남은 초 — 0 아래로는 안 내려간다 */
function secondsLeft(timerEnd: number | null | undefined, now: number) {
  if (!timerEnd) return null;
  return Math.max(0, Math.ceil((timerEnd - now) / 1000));
}

/** 팀 수에 맞춘 칸 수 — 4팀 2칸, 8팀 4칸, 16팀 4칸, 그 이상 5칸 */
function squadColumns(count: number) {
  if (count <= 4) return 2;
  if (count <= 16) return 4;
  return 5;
}

/** 머리글 — 모드·단계, 방 이름, 오른쪽 숫자 칸 */
function Header({
  km,
  phase,
  title,
  stats,
}: {
  km: KillMatchSnapshot;
  phase: string;
  title: string;
  stats: [string, ReactNode][];
}) {
  return (
    <div className="flex items-end justify-between gap-10">
      <div className="min-w-0">
        <p className="text-lg font-extrabold" style={{ color: YELLOW }}>
          {pubgModeLabel(km.mode, km.rule?.winRule)} · {phase}
        </p>
        <h1 className="mt-1 truncate text-[44px] font-black leading-tight">
          {title}
        </h1>
      </div>
      <div className="flex flex-none gap-8">
        {stats.map(([label, value]) => (
          <div key={label} className="text-right">
            <small className="block text-sm font-bold text-[#9A9A9A]">
              {label}
            </small>
            <b className="text-[36px] font-black leading-none">{value}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 스쿼드 칸들 — 4자리, 빈 자리는 흐리게 */
function SquadGrid({
  squads,
  highlightId,
  viewerTeamId,
  height,
}: {
  squads: Squad[];
  highlightId?: string | null;
  viewerTeamId?: string | null;
  height: number;
}) {
  const cols = squadColumns(squads.length);
  const rows = Math.max(1, Math.ceil(squads.length / cols));
  const compact = rows > 3;
  return (
    <div
      className="grid gap-3"
      style={{
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridAutoRows: `${Math.floor((height - (rows - 1) * 12) / rows)}px`,
      }}
    >
      {squads.map((squad) => {
        const hot = squad.id === highlightId;
        const mine = squad.id === viewerTeamId;
        return (
          <div
            key={squad.id}
            className={`flex min-h-0 flex-col overflow-hidden rounded-md ${compact ? "px-3 py-2" : "px-5 py-3.5"}`}
            style={{
              background: hot ? "rgba(245,139,76,0.14)" : "#121212",
              boxShadow: hot
                ? `inset 0 0 0 2px ${YELLOW}`
                : mine
                  ? "inset 0 0 0 2px rgba(255,255,255,0.55)"
                  : undefined,
            }}
          >
            <div
              className={`flex items-center font-black ${compact ? "text-[15px]" : "text-xl"}`}
            >
              <i
                className={`mr-2 inline-block flex-none rounded-sm ${compact ? "h-3 w-3" : "h-4 w-4"}`}
                style={{ background: squad.color }}
              />
              <span className="truncate">{squad.name}</span>
              {mine && (
                <span className="ml-1.5 flex-none rounded-sm bg-[#EDEDED] px-1 text-[10px] font-black text-[#0B0B0B]">
                  MY
                </span>
              )}
              {squad.side && (
                <span className="ml-auto flex-none pl-2">{squad.side}</span>
              )}
            </div>
            <ul
              className={`grid flex-1 ${compact ? "mt-1 grid-cols-2 gap-x-2 text-[13px]" : "mt-2 text-base"}`}
            >
              {Array.from({ length: SQUAD_SIZE }).map((_, slot) => {
                const member = squad.members[slot];
                return (
                  <li
                    key={member?.id ?? `empty-${slot}`}
                    className="flex min-w-0 items-center justify-between gap-2 border-t border-white/[0.05] py-0.5 first:border-t-0"
                    style={compact && slot === 1 ? { borderTop: 0 } : undefined}
                  >
                    {member ? (
                      <>
                        <b className="truncate font-extrabold">{member.name}</b>
                        {!compact && (
                          <small className="flex-none text-xs text-[#9A9A9A]">
                            {member.tier ? pubgTierLabel(member.tier) : ""}
                          </small>
                        )}
                      </>
                    ) : (
                      <span className="text-[#4a4a4a]">빈 자리</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/** 남은 선수 줄 — 이름과 등급, 넘치면 +N */
function PoolStrip({
  label,
  members,
  limit,
}: {
  label: string;
  members: SquadMember[];
  limit: number;
}) {
  const shown = members.slice(0, limit);
  return (
    <div className="flex items-center gap-3 overflow-hidden rounded-md bg-[#121212] px-5 py-3">
      <span className="flex-none text-sm font-black text-[#9A9A9A]">
        {label} <b className="text-[#EDEDED]">{members.length}</b>
      </span>
      <div className="flex min-w-0 flex-1 gap-2 overflow-hidden">
        {shown.map((m) => (
          <span
            key={m.id}
            className="flex flex-none items-baseline gap-1.5 rounded bg-[#1c1c1c] px-2.5 py-1 text-[15px] font-bold"
          >
            {m.name}
            {m.tier && (
              <small className="text-xs text-[#9A9A9A]">
                {pubgTierLabel(m.tier)}
              </small>
            )}
          </span>
        ))}
        {members.length > shown.length && (
          <span className="flex-none px-1 text-[15px] font-bold text-[#777]">
            +{members.length - shown.length}
          </span>
        )}
      </div>
    </div>
  );
}

/** 선수 카드 — 경매 매물·드래프트 방금 뽑힌 사람 */
function PlayerCard({
  member,
}: {
  member: ReturnType<ReturnType<typeof useLookup>>;
}) {
  const p = member.player;
  const scoreRows: [string, number | null | undefined][] = [
    ["교전", p?.scores?.combat],
    ["오더", p?.scores?.igl],
    ["팀플", p?.scores?.teamplay],
    ["꾸준함", p?.scores?.consistency],
    ["경험", p?.scores?.experience],
  ];
  return (
    <div>
      <h2 className="truncate text-[64px] font-black leading-none">
        {member.name}
      </h2>
      <p className="mt-2 truncate text-lg text-[#9A9A9A]">
        {p?.pubgName ?? "배그 계정 미연동"}
      </p>
      <div className="mt-5 flex gap-3">
        <span
          className="rounded px-3 py-1.5 text-lg font-black text-[#0B0B0B]"
          style={{ background: YELLOW }}
        >
          {pubgTierLabel(p?.nexusTier)}
        </span>
        {typeof p?.nexusScore === "number" && (
          <span className="rounded bg-[#1c1c1c] px-3 py-1.5 text-lg font-black">
            {p.nexusScore}
            <small className="ml-1 text-sm text-[#9A9A9A]">점</small>
          </span>
        )}
        {p?.pubgTier && (
          <span className="rounded bg-[#1c1c1c] px-3 py-1.5 text-lg font-bold text-[#D0D0D0]">
            공식 {p.pubgTier}
          </span>
        )}
      </div>
      {scoreRows.some(([, v]) => typeof v === "number") && (
        <div className="mt-6 grid gap-2.5">
          {scoreRows.map(([label, value]) => (
            <div
              key={label}
              className="grid grid-cols-[72px_1fr_40px] items-center gap-3 text-base"
            >
              <span className="font-bold text-[#B4B4B4]">{label}</span>
              <span className="h-2.5 overflow-hidden rounded-full bg-[#222]">
                <i
                  className="block h-full rounded-full"
                  style={{
                    width: `${Math.max(0, Math.min(100, value ?? 0))}%`,
                    background: YELLOW,
                  }}
                />
              </span>
              <b className="text-right">{value ?? "–"}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 큰 초시계 + 줄어드는 막대 */
function Countdown({
  seconds,
  total,
}: {
  seconds: number | null;
  total: number;
}) {
  if (seconds === null) return null;
  const urgent = seconds <= 5;
  return (
    <div className="text-right">
      <b
        className="text-[88px] font-black leading-none"
        style={{ color: urgent ? RED : "#EDEDED" }}
      >
        {seconds}
      </b>
      <small className="ml-1 text-2xl font-bold text-[#9A9A9A]">초</small>
      <div className="ml-auto mt-3 h-2 w-[220px] overflow-hidden rounded-full bg-[#222]">
        <i
          className="block h-full rounded-full"
          style={{
            width: `${Math.min(100, (seconds / total) * 100)}%`,
            background: urgent ? RED : YELLOW,
          }}
        />
      </div>
    </div>
  );
}

/* ───────────────────────── 경매 ───────────────────────── */

export function PubgAuctionScene({
  token,
  roomId,
  km,
  teams,
  title,
}: {
  token: string;
  roomId: string;
  km: KillMatchSnapshot;
  teams: SnapshotTeam[];
  title: string;
}) {
  const data = useBroadcastAuction(token, roomId);
  useAuctionSfx(data);
  return <PubgAuctionView data={data} km={km} teams={teams} title={title} />;
}

export function PubgAuctionView({
  data,
  km,
  teams,
  title,
}: {
  data: BroadcastAuctionData;
  km: KillMatchSnapshot;
  teams: SnapshotTeam[];
  title: string;
}) {
  const now = useNow();
  const lookup = useLookup(km);
  const colors = useTeamColors(teams);
  const state = data.auctionState;
  const lot = state?.currentPlayer ? lookup(state.currentPlayer) : null;
  const bidderId = state?.currentHighestBidder ?? null;
  const liveTeams = data.teams ?? [];
  const bidder = liveTeams.find((t: any) => t.id === bidderId);
  const left = secondsLeft(state?.timerEnd ?? data.captainPhase?.timerEnd, now);
  const lotId = lot?.id;
  // 지금 매물은 남은 선수 줄에서 뺀다
  const pool = (data.players ?? []).map(lookup).filter((m) => m.id !== lotId);
  const bids = (data.bidHistory ?? [])
    .filter((b: any) => !b.isSeparator)
    .slice(-6)
    .reverse();
  const filled = liveTeams.reduce(
    (sum: number, t: any) => sum + (t.members?.length ?? 0),
    0,
  );

  const squads: Squad[] = liveTeams.map((team: any, index: number) => {
    const gold = team.remainingGold ?? team.remainingBudget ?? 0;
    return {
      id: team.id,
      name: team.name,
      color: colors.get(team.id) ?? SERIES_COLORS[index % SERIES_COLORS.length],
      members: (team.members ?? []).map(lookup),
      side: (
        <span className="text-sm font-black" style={{ color: YELLOW }}>
          {Number(gold).toLocaleString()}
          <small className="ml-0.5 text-[11px] text-[#9A9A9A]">G</small>
        </span>
      ),
    };
  });

  const captainPhase = data.captainPhase;
  const volunteers: any[] = captainPhase?.volunteers ?? [];

  return (
    <Stage>
      <div className="absolute inset-0 flex flex-col gap-6 px-16 pb-12 pt-12">
        <Header
          km={km}
          phase="경매"
          title={title}
          stats={[
            ["TEAMS", liveTeams.length || teams.length],
            [
              "SLOTS",
              `${filled}/${(liveTeams.length || teams.length) * SQUAD_SIZE}`,
            ],
            ["POOL", data.players?.length ?? 0],
          ]}
        />
        <div className="grid min-h-0 flex-1 grid-cols-[640px_1fr] gap-6">
          {/* 매물 + 입찰 */}
          <div className="flex min-h-0 flex-col gap-4">
            <div className="flex-1 rounded-md bg-[#121212] px-8 py-7">
              {captainPhase && !lot ? (
                <div>
                  <p className="text-lg font-black" style={{ color: YELLOW }}>
                    팀장 모집 중
                  </p>
                  <h2 className="mt-2 text-[56px] font-black leading-none">
                    지원자 {volunteers.length}
                    <span className="text-[30px] text-[#777]">
                      {" "}
                      / {captainPhase.requiredCount ?? "?"}명
                    </span>
                  </h2>
                  <div className="mt-6 flex flex-wrap gap-2">
                    {volunteers.map((v: any) => {
                      const m = lookup(v);
                      return (
                        <span
                          key={m.id}
                          className="rounded bg-[#1c1c1c] px-3 py-1.5 text-lg font-bold"
                        >
                          {m.name}
                        </span>
                      );
                    })}
                  </div>
                  <div className="mt-8">
                    <Countdown seconds={left} total={30} />
                  </div>
                </div>
              ) : lot ? (
                <>
                  <div className="flex items-start justify-between">
                    <span
                      className="rounded-sm px-2 py-0.5 text-sm font-black text-[#0B0B0B]"
                      style={{ background: YELLOW }}
                    >
                      경매 중
                    </span>
                  </div>
                  <div className="mt-4">
                    <PlayerCard member={lot} />
                  </div>
                </>
              ) : (
                <div className="flex h-full flex-col justify-center">
                  <p className="text-lg font-black" style={{ color: YELLOW }}>
                    {data.status === "COMPLETED" ? "경매 끝" : "경매 준비 중"}
                  </p>
                  <h2 className="mt-2 text-[48px] font-black">
                    {data.status === "COMPLETED"
                      ? "팀이 모두 정해졌습니다"
                      : "곧 첫 선수가 나옵니다"}
                  </h2>
                </div>
              )}
            </div>
            {lot && (
              <div className="flex items-end justify-between rounded-md bg-[#121212] px-8 py-6">
                <div className="min-w-0">
                  <small className="text-base font-bold text-[#9A9A9A]">
                    현재 입찰가
                  </small>
                  <b
                    className="block text-[80px] font-black leading-none"
                    style={{ color: YELLOW }}
                  >
                    {Number(state?.currentHighestBid ?? 0).toLocaleString()}
                    <small className="ml-1 text-3xl">G</small>
                  </b>
                  <p className="mt-2 flex items-center gap-2 truncate text-xl font-extrabold">
                    {bidder ? (
                      <>
                        <i
                          className="inline-block h-4 w-4 rounded-sm"
                          style={{
                            background: colors.get(bidder.id) ?? YELLOW,
                          }}
                        />
                        {bidder.name}
                      </>
                    ) : (
                      <span className="text-[#777]">아직 입찰 없음</span>
                    )}
                  </p>
                </div>
                <Countdown seconds={left} total={15} />
              </div>
            )}
            {bids.length > 0 && (
              <div className="rounded-md bg-[#121212] px-6 py-4">
                <h4 className="mb-2 text-sm font-black text-[#9A9A9A]">
                  BID LOG
                </h4>
                {bids.map((b: any, i: number) => (
                  <div
                    key={`${b.timestamp}-${i}`}
                    className="flex justify-between border-t border-white/[0.05] py-1.5 text-lg first:border-t-0"
                    style={{ opacity: i === 0 ? 1 : 0.6 }}
                  >
                    <span className="truncate font-bold">{b.username}</span>
                    <b style={{ color: YELLOW }}>
                      {Number(b.amount).toLocaleString()}G
                    </b>
                  </div>
                ))}
              </div>
            )}
          </div>
          {/* 팀 */}
          <div className="flex min-h-0 flex-col gap-4">
            <div className="min-h-0 flex-1">
              <SquadGrid
                squads={squads}
                highlightId={bidderId}
                viewerTeamId={km.viewerTeamId}
                height={795}
              />
            </div>
            <PoolStrip label="남은 선수" members={pool} limit={12} />
          </div>
        </div>
      </div>
    </Stage>
  );
}

/* ───────────────────────── 스네이크 드래프트 ───────────────────────── */

export function PubgSnakeDraftScene({
  token,
  roomId,
  km,
  teams,
  title,
}: {
  token: string;
  roomId: string;
  km: KillMatchSnapshot;
  teams: SnapshotTeam[];
  title: string;
}) {
  const draft = useBroadcastSnakeDraft(token, roomId);
  return (
    <PubgSnakeDraftView draft={draft} km={km} teams={teams} title={title} />
  );
}

export function PubgSnakeDraftView({
  draft,
  km,
  teams,
  title,
}: {
  draft: BroadcastSnakeDraftData;
  km: KillMatchSnapshot;
  teams: SnapshotTeam[];
  title: string;
}) {
  const now = useNow();
  const lookup = useLookup(km);
  const colors = useTeamColors(teams);
  const teamById = new Map(draft.teams.map((t) => [t.id, t]));
  const colorOf = (id: string, index: number) =>
    colors.get(id) ??
    draft.teams[index]?.color ??
    SERIES_COLORS[index % SERIES_COLORS.length];
  const current = draft.currentTeamId
    ? teamById.get(draft.currentTeamId)
    : null;
  const currentIndex = draft.teams.findIndex((t) => t.id === current?.id);
  const left = secondsLeft(draft.timerEnd, now);
  // 지금까지 뽑은 수 = 팀원 합 - 팀장 수 → 픽 순서에서 지금 위치
  const picked =
    draft.teams.reduce((sum, t) => sum + t.members.length, 0) -
    draft.teams.filter((t) => t.captainId).length;
  const upcoming = draft.pickOrder.slice(picked + 1, picked + 9);
  const last = draft.lastPick ? lookup(draft.lastPick.player) : null;
  const lastTeam = draft.lastPick ? teamById.get(draft.lastPick.teamId) : null;

  const squads: Squad[] = draft.teams.map((team, index) => ({
    id: team.id,
    name: team.name,
    color: colorOf(team.id, index),
    members: team.members.map(lookup),
  }));
  const pool = draft.availablePlayers.map(lookup);

  return (
    <Stage>
      <div className="absolute inset-0 flex flex-col gap-6 px-16 pb-12 pt-12">
        <Header
          km={km}
          phase="스네이크 드래프트"
          title={title}
          stats={[
            ["TEAMS", draft.teams.length],
            ["PICK", `${Math.max(0, picked)}/${draft.pickOrder.length}`],
            ["POOL", pool.length],
          ]}
        />
        <div className="grid min-h-0 flex-1 grid-cols-[560px_1fr] gap-6">
          <div className="flex min-h-0 flex-col gap-4">
            {/* 지금 뽑는 팀 */}
            <div className="rounded-md bg-[#121212] px-8 py-7">
              {current ? (
                <>
                  <span
                    className="rounded-sm px-2 py-0.5 text-sm font-black text-[#0B0B0B]"
                    style={{ background: YELLOW }}
                  >
                    지금 뽑는 팀
                  </span>
                  <h2 className="mt-4 flex items-center text-[52px] font-black leading-none">
                    <i
                      className="mr-4 inline-block h-12 w-12 flex-none rounded"
                      style={{ background: colorOf(current.id, currentIndex) }}
                    />
                    <span className="truncate">{current.name}</span>
                  </h2>
                  <div className="mt-6 flex items-end justify-between">
                    <p className="text-lg text-[#B4B4B4]">
                      {current.members.length} / {SQUAD_SIZE}명
                    </p>
                    <Countdown seconds={left} total={30} />
                  </div>
                </>
              ) : (
                <>
                  <p className="text-lg font-black" style={{ color: YELLOW }}>
                    {draft.status === "COMPLETED"
                      ? "드래프트 끝"
                      : "드래프트 준비 중"}
                  </p>
                  <h2 className="mt-2 text-[44px] font-black">
                    {draft.status === "COMPLETED"
                      ? "팀이 모두 정해졌습니다"
                      : "곧 첫 픽이 시작됩니다"}
                  </h2>
                </>
              )}
            </div>
            {/* 방금 뽑힌 사람 */}
            {last && (
              <div className="flex-1 rounded-md bg-[#121212] px-8 py-6">
                <p className="mb-3 text-base font-black text-[#9A9A9A]">
                  방금 뽑음 ·{" "}
                  <span className="text-[#EDEDED]">{lastTeam?.name ?? ""}</span>
                </p>
                <PlayerCard member={last} />
              </div>
            )}
            {/* 다음 순서 */}
            {upcoming.length > 0 && (
              <div className="rounded-md bg-[#121212] px-6 py-4">
                <h4 className="mb-2.5 text-sm font-black text-[#9A9A9A]">
                  다음 순서
                </h4>
                <div className="flex flex-wrap gap-2">
                  {upcoming.map((teamId, i) => {
                    const index = draft.teams.findIndex((t) => t.id === teamId);
                    const team = draft.teams[index];
                    return (
                      <span
                        key={`${teamId}-${i}`}
                        className="flex items-center gap-1.5 rounded bg-[#1c1c1c] px-2.5 py-1 text-[15px] font-bold"
                      >
                        <i
                          className="inline-block h-3 w-3 rounded-sm"
                          style={{ background: colorOf(teamId, index) }}
                        />
                        {team?.name ?? "팀"}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
          <div className="flex min-h-0 flex-col gap-4">
            <div className="min-h-0 flex-1">
              <SquadGrid
                squads={squads}
                highlightId={current?.id}
                viewerTeamId={km.viewerTeamId}
                height={795}
              />
            </div>
            <PoolStrip label="남은 선수" members={pool} limit={12} />
          </div>
        </div>
      </div>
    </Stage>
  );
}
