"use client";

import { useEffect, useState } from "react";
import {
  getChampionKoreanName,
  type LiveDraftPlayerView,
  type LiveDraftSideName,
  type LiveDraftView,
} from "@nexus/types";
import { CHAMPION_ID_TO_KEY } from "@/lib/ddragon-champion-ids";
import { getChampionIconUrl } from "@/app/[game]/tournaments/[id]/lobby/_components/icons";
import { playerDisplayName, sideColor, useBroadcastLook } from "./look";
import { StageBackground } from "./scenes";

/**
 * 롤 밴픽 장면(시안 B, 전체 화면) — docs/features/2026-12-07-live-draft-overlay-design.md
 *
 * 데스크톱 앱이 읽은 챔피언 선택 화면을 서버가 `broadcast-draft` 로 흘려 주면 그대로 그린다.
 * 양옆: 진영당 선수 5줄(챔피언 가로 그림 위에 라인·이름·챔피언). 가운데: 남은 시간, 지금 차례, 밴 5칸씩.
 * 왼쪽 강조 막대 금지(CLAUDE.md) — 차례인 줄은 진영 색 테두리 전체로 표시한다.
 */

const CSS = `
@keyframes draft-pick-flash { 0% { opacity: 0.85; } 100% { opacity: 0; } }
@keyframes draft-acting { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }
@keyframes draft-ban-strike { from { transform: scaleX(0); } to { transform: scaleX(1); } }
@keyframes draft-rise { from { opacity: 0; transform: translateY(18px); } to { opacity: 1; transform: none; } }
`;

const POSITION_KO: Record<string, string> = {
  TOP: "탑",
  JUNGLE: "정글",
  MIDDLE: "미드",
  MID: "미드",
  BOTTOM: "원딜",
  ADC: "원딜",
  UTILITY: "서폿",
  SUPPORT: "서폿",
};

const championKey = (id: number | null) =>
  id ? (CHAMPION_ID_TO_KEY[id] ?? null) : null;

/** 챔피언 가운데 맞춤 스플래시 — 버전 없는 주소라 패치가 지나도 그대로 쓴다 */
const splashUrl = (key: string) =>
  `https://ddragon.leagueoflegends.com/cdn/img/champion/centered/${key}_0.jpg`;

/** 받은 시각부터 스스로 줄어드는 남은 시간(초) */
function useCountdown(timeLeftMs: number, receivedAt: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);
  return Math.max(0, Math.ceil((timeLeftMs - (now - receivedAt)) / 1000));
}

export function DraftScene({
  snapshot,
  draft,
  receivedAt,
}: {
  snapshot: any;
  /** 진행 중인 밴픽 — 없으면 「밴픽 대기 중」(조작 패널에서 밴픽 장면을 직접 띄운 경우) */
  draft: LiveDraftView | null;
  receivedAt: number;
}) {
  const look = useBroadcastLook();
  const title = look.settings.title ?? snapshot?.room?.name ?? null;

  if (!draft) {
    return (
      <div className="relative h-full w-full overflow-hidden">
        <StageBackground accent={look.accent} />
        <div className="relative flex h-full flex-col items-center justify-center text-center">
          {title && (
            <p className="max-w-[1400px] truncate text-[32px] font-black text-white/70">
              {title}
            </p>
          )}
          <h1 className="mt-4 text-[80px] font-black leading-none text-white">
            밴픽 대기 중
          </h1>
          <p className="mt-6 text-[28px] font-bold text-white/50">
            챔피언 선택이 시작되면 바로 보여 드려요
          </p>
        </div>
      </div>
    );
  }

  const final = draft.phase === "GAME_STARTING";
  return (
    <div className="relative h-full w-full overflow-hidden">
      <style>{CSS}</style>
      <StageBackground accent={look.accent} />
      <div className="relative flex h-full flex-col px-12 pb-10 pt-8">
        <TopBar draft={draft} title={title} final={final} />
        <div className="mt-6 grid min-h-0 flex-1 grid-cols-[1fr_400px_1fr] gap-8">
          <SideColumn side="blue" draft={draft} />
          <CenterColumn draft={draft} receivedAt={receivedAt} final={final} />
          <SideColumn side="red" draft={draft} />
        </div>
      </div>
    </div>
  );
}

function sideTeamName(draft: LiveDraftView, side: LiveDraftSideName) {
  return draft[side].teamName ?? (side === "blue" ? "블루 팀" : "레드 팀");
}

function TopBar({
  draft,
  title,
  final,
}: {
  draft: LiveDraftView;
  title: string | null;
  final: boolean;
}) {
  const look = useBroadcastLook();
  const phaseLabel = final
    ? "FINAL DRAFT"
    : draft.phase === "PLANNING"
      ? "PLANNING"
      : draft.phase === "FINALIZATION"
        ? "FINALIZATION"
        : draft.actingType === "ban"
          ? "BAN PHASE"
          : "PICK PHASE";
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-8">
      {(["blue", "red"] as const).map((side) => (
        <p
          key={side}
          className={`truncate text-[44px] font-black leading-none ${
            side === "red" ? "order-3 text-right" : "order-1"
          }`}
          style={{ color: sideColor(look, side) }}
        >
          {sideTeamName(draft, side)}
        </p>
      ))}
      <div className="order-2 text-center">
        <p className="text-[18px] font-black tracking-[0.3em] text-white/55">
          {title ? title : "DROP.ing · DRAFT"}
        </p>
        <p className="mt-1 text-[34px] font-black leading-none tracking-[0.12em] text-white">
          {phaseLabel}
        </p>
      </div>
    </div>
  );
}

function SideColumn({
  side,
  draft,
}: {
  side: LiveDraftSideName;
  draft: LiveDraftView;
}) {
  const players = draft[side].players;
  // 칸이 5개 안 되게 와도(관전석 등) 줄 높이가 같게 빈 줄로 채운다
  const rows: (LiveDraftPlayerView | null)[] = [...players];
  while (rows.length < 5) rows.push(null);
  return (
    <div className="grid min-h-0 grid-rows-5 gap-3">
      {rows.slice(0, 5).map((player, i) => (
        <PlayerRow
          key={player?.cellId ?? `empty-${i}`}
          side={side}
          player={player}
        />
      ))}
    </div>
  );
}

function PlayerRow({
  side,
  player,
}: {
  side: LiveDraftSideName;
  player: LiveDraftPlayerView | null;
}) {
  const look = useBroadcastLook();
  const color = sideColor(look, side);
  const pickedKey = championKey(player?.championId ?? null);
  const intentKey = championKey(player?.intentId ?? null);
  // 확정 픽이 없으면 고르는 중(호버) 챔피언을 어둡게
  const shownKey = pickedKey ?? intentKey;
  const hovering = !pickedKey && !!intentKey;
  const name = player
    ? playerDisplayName(player, look.settings.nameDisplay) ||
      player.gameName ||
      "선수"
    : "";
  const position = player?.position
    ? POSITION_KO[player.position.toUpperCase()]
    : null;
  const red = side === "red";

  return (
    <div
      className="relative min-h-0 overflow-hidden rounded-xl bg-black/45"
      style={{
        boxShadow: player?.isActing
          ? `inset 0 0 0 3px ${color}`
          : "inset 0 0 0 1px rgba(255,255,255,0.08)",
      }}
    >
      {shownKey && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={shownKey}
          src={splashUrl(shownKey)}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          style={{
            objectPosition: "center 22%",
            opacity: hovering ? 0.35 : 1,
            filter: hovering ? "grayscale(0.6)" : undefined,
            // 레드는 그림을 좌우로 뒤집어 가운데를 보게
            transform: red ? "scaleX(-1)" : undefined,
          }}
        />
      )}
      {/* 이름이 읽히게 바깥쪽을 어둡게 */}
      <div
        className="absolute inset-0"
        style={{
          background: red
            ? "linear-gradient(270deg, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.35) 55%, rgba(0,0,0,0) 100%)"
            : "linear-gradient(90deg, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.35) 55%, rgba(0,0,0,0) 100%)",
        }}
      />
      {pickedKey && (
        // 픽이 확정되는 순간 한 번 번쩍
        <div
          key={`flash-${pickedKey}`}
          className="pointer-events-none absolute inset-0"
          style={{
            background: color,
            animation: "draft-pick-flash 700ms ease-out both",
          }}
        />
      )}
      {player?.isActing && (
        <div
          className="pointer-events-none absolute inset-0 rounded-xl"
          style={{
            boxShadow: `inset 0 0 40px ${color}`,
            animation: "draft-acting 1.2s ease-in-out infinite",
          }}
        />
      )}
      {player && (
        <div
          className={`relative flex h-full flex-col justify-center px-7 ${
            red ? "items-end text-right" : "items-start"
          }`}
        >
          <p className="flex items-center gap-3 text-[18px] font-black text-white/60">
            {position && <span style={{ color }}>{position}</span>}
            {player.tier && <span>{player.tier}</span>}
          </p>
          <p className="mt-1 max-w-[460px] truncate text-[34px] font-black leading-tight text-white">
            {name}
          </p>
          <p
            className="mt-1 text-[22px] font-bold"
            style={{
              color: pickedKey ? "#fff" : "rgba(255,255,255,0.5)",
            }}
          >
            {shownKey
              ? `${getChampionKoreanName(shownKey)}${hovering ? " (선택 중)" : ""}`
              : player.isActing
                ? "고르는 중…"
                : ""}
          </p>
        </div>
      )}
    </div>
  );
}

function CenterColumn({
  draft,
  receivedAt,
  final,
}: {
  draft: LiveDraftView;
  receivedAt: number;
  final: boolean;
}) {
  const look = useBroadcastLook();
  const seconds = useCountdown(draft.timeLeftMs, receivedAt);
  const acting = draft.actingSide;
  const actingColor = acting ? sideColor(look, acting) : "#fff";
  const actingLabel =
    final || !acting
      ? draft.phase === "PLANNING"
        ? "선택할 챔피언을 정하는 중"
        : final
          ? "게임 로딩 중"
          : "최종 정비"
      : `${sideTeamName(draft, acting)} ${draft.actingType === "ban" ? "밴" : "픽"} 차례`;

  return (
    <div className="flex min-h-0 flex-col items-center">
      <div className="flex h-[220px] flex-col items-center justify-center">
        <p
          className="font-mono text-[132px] font-black leading-none tabular-nums text-white"
          style={{ opacity: final ? 0.35 : 1 }}
        >
          {final ? "—" : seconds}
        </p>
        <p
          key={actingLabel}
          className="mt-3 max-w-[400px] truncate text-[26px] font-black"
          style={{
            color: actingColor,
            animation: "draft-rise 400ms ease-out both",
          }}
        >
          {actingLabel}
        </p>
      </div>
      <div className="mt-auto w-full space-y-5">
        {(["blue", "red"] as const).map((side) => (
          <BanRow key={side} side={side} bans={draft[side].bans} />
        ))}
      </div>
    </div>
  );
}

function BanRow({
  side,
  bans,
}: {
  side: LiveDraftSideName;
  bans: (number | null)[];
}) {
  const look = useBroadcastLook();
  const color = sideColor(look, side);
  return (
    <div>
      <p
        className="mb-2 text-center text-[16px] font-black tracking-[0.25em]"
        style={{ color }}
      >
        {side === "blue" ? "BLUE BANS" : "RED BANS"}
      </p>
      <div className="grid grid-cols-5 gap-2">
        {bans.slice(0, 5).map((id, i) => {
          const key = championKey(id);
          return (
            <div
              key={`${i}-${id ?? "empty"}`}
              className="relative aspect-square overflow-hidden rounded-lg bg-black/50"
              style={{ boxShadow: `inset 0 0 0 1px ${color}55` }}
            >
              {key && (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={getChampionIconUrl(key)}
                    alt=""
                    className="h-full w-full object-cover"
                    style={{ filter: "grayscale(1) brightness(0.7)" }}
                  />
                  {/* 밴 확정 — 사선이 그어진다(기울기는 바깥, 그어지는 움직임은 안쪽: transform 이 서로 덮지 않게) */}
                  <div className="absolute inset-0 flex rotate-45 items-center justify-center">
                    <div
                      className="h-[4px] w-[140%] shrink-0 origin-left"
                      style={{
                        background: "#ef4444",
                        animation: "draft-ban-strike 350ms ease-out both",
                      }}
                    />
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
