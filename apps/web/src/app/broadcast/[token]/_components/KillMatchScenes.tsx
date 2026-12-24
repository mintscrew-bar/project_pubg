"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  PUBG_SANHOK_MAP,
  pubgTierLabel,
  type PubgPointRule,
  type ScrimLeaderboardRow,
} from "@nexus/types";
import {
  mergeTeamMembers,
  type KillMatchCoop,
  type KillMatchPlayer,
  type KillMatchScrim,
} from "@/app/[game]/tournaments/[id]/scrim/_components/KillMatchBoard";
import { SERIES_COLORS } from "@/app/[game]/tournaments/[id]/scrim/_components/ScrimProgressChart";

/**
 * 배그 방송 오버레이 — 킬내기·배틀로얄·자유 매치 공통.
 *
 *  - 대기실        : 시작 전. 방 이름·규칙·인원과 스쿼드(팀 배정 전이면 참가자) 명단
 *
 *  - 게임 위 HUD   : 진행 중. 배경 투명, 왼쪽(또는 오른쪽) 가운데에 작게 —
 *                    배그 화면은 위 가운데(나침반)·오른쪽 위(킬 로그)·왼쪽 아래(팀원 체력)·
 *                    오른쪽 아래(미니맵)를 쓴다. 자리·크기는 방송 「꾸미기」에서 맞춘다.
 *  - 전체 현황     : 시작 전이나 조작 패널에서 「휴식」 등을 골랐을 때. 목표 점수 레이스 + 개인 킬 순위 + 최근 매치
 *  - 최종 결과     : 확정 뒤. 우승팀과 팀원 기록, 2위 이하
 *
 * 스트리머 킬내기는 팀마다 스트리머가 자기 링크로 자기 팀 기준 화면을 띄운다 —
 * 링크 주인의 팀(viewerTeamId)이 「MY」 와 내 팀 칸이 된다.
 *
 * 글자는 K·D·A·PTS·WWCD 처럼 배그 방송에서 쓰는 말을 그대로 쓴다(사망·치킨 같은 억지 한글 X).
 */

export type PubgMode = "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH";

/** 대기실 명단 한 사람 */
export type PubgLobbyPlayer = {
  userId: string;
  username: string | null;
  /** 대표 배그 닉네임 — 연동 안 했으면 null */
  pubgName: string | null;
  teamId: string | null;
  isReady: boolean;
  isCaptain: boolean;
  /** 편성 등급 "1"~"10" — 없으면 산정 전 */
  nexusTier?: string | null;
  nexusScore?: number | null;
  /** 배그 공식 랭크 */
  pubgTier?: string | null;
  /** 항목별 점수(0~100) — 교전·오더·팀플·꾸준함·경험 */
  scores?: {
    combat: number | null;
    igl: number | null;
    teamplay: number | null;
    consistency: number | null;
    experience: number | null;
  } | null;
};

/** 스쿼드 인원 — 배그 방은 4인 스쿼드다 */
export const SQUAD_SIZE = 4;

export type KillMatchSnapshot = {
  /** 팀 구성 방식 — 경매·스네이크·자동 배정·자유 구성 */
  teamMode?: "AUCTION" | "SNAKE_DRAFT" | "AUTO_BALANCE" | "MANUAL_TEAM";
  /** 자동 배정을 다시 돌린 횟수 */
  autoBalanceRerollCount?: number;
  /** 없으면 킬내기로 본다(첫 배포 때의 응답) */
  mode?: PubgMode;
  /** 대기실 명단 */
  players?: PubgLobbyPlayer[];
  scrim:
    | (KillMatchScrim & {
        status: string;
        totalRounds?: number;
        /** 시간제 킬내기 시작 전 — 팀장 준비 현황 */
        ready?: {
          captains: { teamId: string; userId: string; ready: boolean }[];
          readyCount: number;
          requiredCount: number;
        } | null;
        /** 킬내기 종료 뒤 — 자동 확정 시각과 「마지막 판 끝남」 누른 팀 */
        finish?: { finishedTeamIds: string[]; finalizeAt: string } | null;
      })
    | null;
  rule: {
    winRule: string;
    targetPoints: number | null;
    durationMinutes: number | null;
  };
  viewerTeamId: string | null;
};

export type SnapshotTeam = {
  id: string;
  name: string;
  members?: { userId: string; username: string | null }[];
};

export type KillMatchHudLook = {
  side: "left" | "right";
  top: number;
  scale: number;
  showMyTeam: boolean;
};

type KillMatchView = "lobby" | "auction" | "draft" | "hud" | "board" | "result";

/** 모드 이름 — 화면 머리글에 쓴다 */
/** 모드 이름 — 벽킬내기는 킬내기 방의 승부 방식이지만 화면에서는 따로 부른다 */
export function pubgModeLabel(mode: PubgMode | undefined, winRule?: string) {
  if (winRule === "COOP" && mode !== "BATTLE_ROYALE") return "벽킬내기";
  return mode === "BATTLE_ROYALE"
    ? "배틀로얄"
    : mode === "FREE_MATCH"
      ? "자유 매치"
      : "킬내기";
}

/** 지금 그릴 장면 — 조작 패널의 장면 선택(controlScene)을 배그 장면에 맞춰 읽는다 */
export function killMatchViewOf(
  km: KillMatchSnapshot,
  controlScene: string,
  roomStatus?: string,
): KillMatchView {
  const scrim = km.scrim;
  // 킬내기는 시작하면 끝날 때까지 게임 위 왼쪽 패널(HUD)만 — 조작 패널에서 휴식·결과 등을
  // 골라도 바꾸지 않는다(사용자 결정 2026-12-21). 경기 화면을 가리지 않는 게 먼저다.
  if (
    (km.mode ?? "KILL_MATCH") === "KILL_MATCH" &&
    scrim?.status === "IN_PROGRESS"
  ) {
    return "hud";
  }
  // 팀 구성 중 — 경매·스네이크 드래프트는 실시간 화면으로
  if (controlScene === "auction" && km.teamMode === "AUCTION") return "auction";
  if (controlScene === "auto" || controlScene === "control") {
    if (roomStatus === "DRAFT" && km.teamMode === "AUCTION") return "auction";
    if (roomStatus === "DRAFT" && km.teamMode === "SNAKE_DRAFT") return "draft";
  }
  const status = scrim?.status ?? "PENDING";
  // 집계된 매치가 하나라도 있어야 현황·결과를 그릴 수 있다
  const hasRecords = (scrim?.leaderboard.length ?? 0) > 0;
  // 조작 패널에서 결과·요약을 고르면 결과, 휴식·대진표를 고르면 전체 현황, 대기를 고르면 대기실
  if ((controlScene === "result" || controlScene === "summary") && hasRecords) {
    return "result";
  }
  if (["break", "bracket"].includes(controlScene) && hasRecords) {
    return "board";
  }
  if (["idle", "room"].includes(controlScene)) return "lobby";
  if (!scrim) return "lobby";
  if (status === "COMPLETED") return hasRecords ? "result" : "lobby";
  if (status === "IN_PROGRESS") return "hud";
  return "lobby";
}

// 이름은 YELLOW 지만 값은 DROP.ing 로고 주황(2026-12-24, 예전 배그 노랑 #F2A900)
export const YELLOW = "#F58B4C";
export const RED = "#ff5c5c";

const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);

/** 남은 시간 mm:ss (1시간 넘으면 h:mm:ss) */
export function clock(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 1초마다 지금 시각 — 남은 시간 표시용 */
export function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** 팀 색은 방의 팀 순서로 — 사이트 킬내기 화면과 같은 색 */
export function useTeamColors(teams: SnapshotTeam[]) {
  return useMemo(
    () =>
      new Map(
        teams.map((team, index) => [
          team.id,
          SERIES_COLORS[index % SERIES_COLORS.length] as string,
        ]),
      ),
    [teams],
  );
}

function colorFor(
  colors: Map<string, string>,
  row: { teamId: string | null },
  index: number,
) {
  return (
    (row.teamId && colors.get(row.teamId)) ||
    SERIES_COLORS[index % SERIES_COLORS.length]
  );
}

/** PUBG 확인 전 수기 결과가 섞인 팀 id — 방송에서 점수 옆에 「수기」를 붙인다 */
function provisionalTeamsOf(km: KillMatchSnapshot) {
  const ids = new Set<string>();
  for (const round of km.scrim?.rounds ?? []) {
    if (round.resultSource !== "PROVISIONAL") continue;
    for (const result of round.results)
      if (result.teamId) ids.add(result.teamId);
  }
  return ids;
}

/**
 * 목표 글 — 달성은 PUBG 기록으로 확인된 때만.
 * 수기 점수로 넘었으면 「확인 대기」, 아니면 남은 점수.
 */
function targetText(row: ScrimLeaderboardRow, target: number) {
  if (row.targetReachedAt) return "목표 달성";
  if (row.totalPoints >= target) return "확인 대기";
  return `목표까지 ${target - row.totalPoints}`;
}

/** 수기 점수 표시 — 점수 옆 작은 글자 */
function ProvisionalMark() {
  return (
    <small
      className="ml-1 inline-block rounded-[3px] bg-white/15 px-1 align-[3px] text-[10px] font-extrabold leading-[14px] text-[#D0D0D0]"
      title="팀이 직접 적은 점수 — PUBG 기록이 오면 바뀝니다"
    >
      수기
    </small>
  );
}

/** 목표 점수 — 시간제(TIME)는 없다 */
function targetOf(km: KillMatchSnapshot) {
  if (km.rule.winRule === "TIME") return null;
  return km.scrim?.targetPoints ?? km.rule.targetPoints ?? null;
}

/** 남은 시간(ms). 시작 전이면 진행시간 전체, 끝났으면 null. 배틀로얄은 시간이 아니라 매치 수로 간다 */
function remainingOf(km: KillMatchSnapshot, now: number) {
  const scrim = km.scrim;
  if (km.mode && km.mode !== "KILL_MATCH") return null;
  if (scrim?.status === "COMPLETED") return null;
  if (scrim?.cutoffAt && scrim.status === "IN_PROGRESS") {
    // 제한시간이 지나면 남은 시간 대신 「최종 집계」로 (finalizingOf)
    const left = Date.parse(scrim.cutoffAt) - now;
    return left > 0 ? left : null;
  }
  if (km.rule.winRule === "TARGET") return null;
  return (km.rule.durationMinutes ?? 60) * 60_000;
}

/**
 * 제한시간이 끝나고 자동 확정을 기다리는 중이면 확정까지 남은 시간(ms).
 * PUBG 는 판이 끝나고 10~15분 뒤에야 기록을 줘서, 마지막 판을 받아 우승자를 정할
 * 때까지 결과가 바뀔 수 있다 — 시청자가 그걸 알 수 있게 띄운다.
 */
function finalizingOf(km: KillMatchSnapshot, now: number) {
  const scrim = km.scrim;
  if (!scrim?.cutoffAt || scrim.status !== "IN_PROGRESS") return null;
  if (Date.parse(scrim.cutoffAt) > now || !scrim.finish) return null;
  return Math.max(0, Date.parse(scrim.finish.finalizeAt) - now);
}

/** 배틀로얄 진행 — 끝난 매치 수 / 정한 매치 수 */
function roundProgress(km: KillMatchSnapshot) {
  const rounds = km.scrim?.rounds ?? [];
  const done = rounds.filter((round) => round.results.length > 0).length;
  return { done, total: km.scrim?.totalRounds ?? rounds.length };
}

/** 사람별 사망 감점표가 실제로 있는지 — 빈 표({})는 모두 기본값이라 없는 것으로 본다 */
function hasDeathByUser(rule: PubgPointRule | null | undefined) {
  return (
    !!rule?.deathPointsByUser && Object.keys(rule.deathPointsByUser).length > 0
  );
}

/** 사망 감점이 있는 규칙(킬내기)에서만 D 칸을 보여준다 — 배틀로얄은 어차피 거의 다 죽는다 */
function showDeathsOf(km: KillMatchSnapshot) {
  const rule = km.scrim?.pointRule;
  return !!rule?.deathPoints || hasDeathByUser(rule);
}

/** 벽킬내기(협동) 방인지 — 스크림을 만들기 전(coop 데이터 없음)에도 방 규칙으로 안다 */
function isCoopOf(km: KillMatchSnapshot) {
  return (
    !!km.scrim?.coop ||
    ((km.mode ?? "KILL_MATCH") === "KILL_MATCH" && km.rule?.winRule === "COOP")
  );
}

/** 규칙 줄의 사망 감점 — 사람별 감점이 있으면 「D 사람별」, 아니면 「D -1」 */
function deathRuleText(rule: PubgPointRule | null | undefined) {
  if (hasDeathByUser(rule)) return "D 사람별";
  return rule?.deathPoints ? `D ${rule.deathPoints}` : null;
}

/** 규칙 줄의 치킨 점수 — 사녹이 다르면 「WWCD +12 · 사녹 +10」 */
function chickenRuleText(rule: PubgPointRule | null | undefined) {
  const chicken = rule?.placementPoints?.[0];
  if (!chicken) return null;
  const sanhok = rule?.chickenPointsByMap?.[PUBG_SANHOK_MAP];
  return sanhok !== undefined && sanhok !== chicken
    ? `WWCD +${chicken} · 사녹 +${sanhok}`
    : `WWCD +${chicken}`;
}

/**
 * 벽킬내기 한 줄 상태 — 성공·실패는 서버 판정(PUBG 기록 기준)만 쓴다.
 * 수기 점수로 목표를 넘었으면 「확인 대기」, 아니면 목표까지 남은 점수.
 * HUD 와 전체 현황이 같은 글을 쓴다.
 */
function coopStatusText(coop: KillMatchCoop) {
  if (coop.outcome === "SUCCESS") return "성공";
  if (coop.outcome === "FAIL") return "실패 · 벌칙";
  if (coop.targetPoints === null) return null;
  const left = coop.targetPoints - coop.totalPoints;
  return left <= 0 ? "확인 대기" : `목표까지 ${left}`;
}

/** 링크 주인 팀의 팀원 — 방 명단(4명 틀)에 경기 기록을 붙인다 */
function myMembers(km: KillMatchSnapshot, teams: SnapshotTeam[]) {
  const team = teams.find((t) => t.id === km.viewerTeamId);
  if (!team) return [];
  const records =
    km.scrim?.teamPlayers?.find((t) => t.teamId === team.id)?.players ?? [];
  return mergeTeamMembers(
    (team.members ?? []).map((m) => ({
      id: m.userId,
      userId: m.userId,
      user: { id: m.userId, username: m.username ?? undefined },
    })),
    records,
  );
}

/**
 * 새 매치가 반영되면 팀별 점수 증감을 10초 동안 보여준다.
 * 처음 불러온 값은 비교 대상만 되고 띄우지 않는다.
 */
function useMatchFlash(rows: ScrimLeaderboardRow[], roundCount: number) {
  const prev = useRef<{ totals: Map<string, number>; rounds: number } | null>(
    null,
  );
  const [flash, setFlash] = useState<{
    deltas: Map<string, number>;
    rounds: number;
  } | null>(null);

  useEffect(() => {
    const totals = new Map(
      rows.map((row) => [row.teamId ?? row.teamName, row.totalPoints]),
    );
    const before = prev.current;
    prev.current = { totals, rounds: roundCount };
    if (!before || roundCount <= before.rounds) return;
    const deltas = new Map<string, number>();
    for (const [key, total] of totals) {
      const diff = total - (before.totals.get(key) ?? 0);
      if (diff !== 0) deltas.set(key, diff);
    }
    if (deltas.size === 0) return;
    // 효과 안에서 바로 상태를 바꾸지 않는다 (react-hooks/set-state-in-effect) — 다음 틱에
    const show = setTimeout(() => setFlash({ deltas, rounds: roundCount }), 0);
    const hide = setTimeout(() => setFlash(null), 10_000);
    return () => {
      clearTimeout(show);
      clearTimeout(hide);
    };
  }, [rows, roundCount]);

  return flash;
}

/* ───────────────────────── 게임 위 HUD ───────────────────────── */

export function KillMatchHud({
  km,
  teams,
  look,
}: {
  km: KillMatchSnapshot;
  teams: SnapshotTeam[];
  look: KillMatchHudLook;
}) {
  const now = useNow();
  const colors = useTeamColors(teams);
  const rows = km.scrim?.leaderboard ?? [];
  const target = targetOf(km);
  const remaining = remainingOf(km, now);
  const finalizing = finalizingOf(km, now);
  // 배틀로얄은 라운드를 미리 다 만들어 둔다 — 결과가 들어온 라운드 수로 새 매치를 잰다
  const flash = useMatchFlash(rows, roundProgress(km).done);
  const members = myMembers(km, teams);
  const myIndex = rows.findIndex((row) => row.teamId === km.viewerTeamId);
  const myRow = myIndex >= 0 ? rows[myIndex] : null;
  const leader = rows[0];
  const provisional = provisionalTeamsOf(km);

  // 벽킬내기(협동) — 순위 대신 모두 합친 점수가 핵심이다
  const coop = km.scrim?.coop ?? null;
  const coopStatus = coop ? coopStatusText(coop) : null;

  // 내 팀 칸 아래 한 줄 — 목표까지·1위와 차 (벽킬내기는 모두 합친 기준)
  const gapLine = coop
    ? coopStatus
    : myRow
      ? [
          target !== null ? targetText(myRow, target) : null,
          myIndex === 0
            ? rows[1]
              ? `2위와 ${myRow.totalPoints - rows[1].totalPoints}점 차`
              : null
            : `1위 ${leader.teamName}과 ${leader.totalPoints - myRow.totalPoints}점 차`,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;

  const showDeaths = showDeathsOf(km);
  const grid = showDeaths
    ? "22px minmax(0,1fr) 24px 30px 26px 40px 40px"
    : "22px minmax(0,1fr) 24px 30px 40px 40px";
  const memberGrid = showDeaths
    ? "1fr 30px 30px 30px 40px"
    : "1fr 30px 30px 40px";
  const progress = roundProgress(km);
  // 팀이 많으면(배틀로얄 16팀 등) 위 8팀만 — 내 팀이 밖이면 맨 아래에 붙인다
  const HUD_ROWS = 8;
  const shown = rows
    .map((row, index) => ({ row, index }))
    .filter(({ index }) => index < HUD_ROWS || index === myIndex);

  return (
    <div
      className="absolute flex w-[340px] flex-col gap-2.5 text-[#EDEDED]"
      style={{
        top: look.top,
        [look.side]: 18,
        transform: look.scale !== 1 ? `scale(${look.scale})` : undefined,
        transformOrigin: `top ${look.side}`,
        fontVariantNumeric: "tabular-nums",
      }}
    >
      {/* 목표·남은 시간 */}
      <div className="flex h-[42px] items-center overflow-hidden rounded-md bg-[rgba(10,10,10,0.9)] text-[15px]">
        <div
          className="flex h-full items-center px-3.5 font-black text-[#0B0B0B]"
          style={{ background: YELLOW }}
        >
          {target !== null
            ? `목표 ${target}`
            : pubgModeLabel(km.mode, km.rule?.winRule)}
        </div>
        {km.mode === "BATTLE_ROYALE" ? (
          <div className="flex-1 px-3.5 text-[15px] font-bold text-[#D0D0D0]">
            <b className="mr-1 text-[23px] font-black text-[#EDEDED]">
              {progress.done}
            </b>
            / {progress.total} 매치
          </div>
        ) : finalizing !== null ? (
          <>
            <div className="px-3.5 text-sm font-black text-[#EDEDED]">
              최종 집계
            </div>
            <div className="flex-1 text-sm text-[#D0D0D0]">
              확정까지 {clock(finalizing)}
            </div>
          </>
        ) : remaining !== null ? (
          <>
            <div className="px-3.5 text-[23px] font-black">
              {clock(remaining)}
            </div>
            <div className="flex-1 text-sm text-[#D0D0D0]">
              {km.scrim?.status === "IN_PROGRESS" ? "남음" : "제한"}
            </div>
          </>
        ) : (
          <div className="flex-1 px-3.5 text-sm font-bold text-[#D0D0D0]">
            {km.scrim?.status === "COMPLETED" ? "집계 확정" : "시간 제한 없음"}
          </div>
        )}
        <div className="flex items-center gap-1.5 px-2.5 text-[11px] font-black text-[#B4B4B4]">
          <i
            className="inline-block h-2.5 w-2.5 rounded-full"
            style={{ background: YELLOW }}
          />
          DROP.ing
        </div>
      </div>

      {/* 벽킬내기 — 모든 스쿼드 합산 / 목표 */}
      {coop && (
        <div className="rounded-md bg-[rgba(10,10,10,0.9)] px-3 pb-3 pt-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-extrabold tracking-wide text-[#A8A8A8]">
              벽킬내기 · 모두 합산
            </span>
            {coopStatus && (
              <span
                className="whitespace-nowrap text-[13px] font-black"
                style={{
                  color: coop.outcome === "FAIL" ? "#FF6B6B" : YELLOW,
                }}
              >
                {coopStatus}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5 whitespace-nowrap">
            <b className="text-[34px] font-black leading-none">
              {coop.totalPoints}
            </b>
            {coop.targetPoints !== null && (
              <span className="text-base font-bold text-[#A8A8A8]">
                / {coop.targetPoints}
              </span>
            )}
            <span className="ml-auto text-xs font-bold text-[#A8A8A8]">
              {coop.totalKills}K · {coop.totalDeaths}D
            </span>
          </div>
          {coop.targetPoints !== null && coop.targetPoints > 0 && (
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.max(0, Math.min(100, (coop.totalPoints / coop.targetPoints) * 100))}%`,
                  background: coop.outcome === "FAIL" ? "#FF6B6B" : YELLOW,
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* 전체 순위 */}
      <div className="overflow-hidden rounded-md bg-[rgba(10,10,10,0.9)]">
        {flash && (
          <div
            className="flex items-center justify-between px-3 py-1.5 text-[13px] font-black text-[#0B0B0B]"
            style={{ background: YELLOW }}
          >
            {flash.rounds}번째 매치 반영
            <span className="font-bold opacity-75">PTS 옆 = 이번 매치</span>
          </div>
        )}
        <div
          className="grid gap-[5px] border-b border-white/[0.08] px-3 pb-1.5 pt-2 text-xs font-extrabold tracking-wide text-[#A8A8A8]"
          style={{ gridTemplateColumns: grid }}
        >
          <span>#</span>
          <span>TEAM</span>
          <span className="text-right">W</span>
          <span className="text-right">K</span>
          {showDeaths && <span className="text-right">D</span>}
          <span />
          <span className="text-right">PTS</span>
        </div>
        {rows.length === 0 && (
          <p className="px-3 py-3 text-sm text-[#B4B4B4]">
            {coop
              ? "첫 매치가 끝나면 점수가 나옵니다"
              : "첫 매치가 끝나면 순위가 나옵니다"}
          </p>
        )}
        {shown.map(({ row, index }) => {
          const mine = !!row.teamId && row.teamId === km.viewerTeamId;
          const delta = flash?.deltas.get(row.teamId ?? row.teamName);
          return (
            <div
              key={row.teamId ?? row.teamName}
              className="grid min-h-[38px] items-center gap-[5px] border-t border-white/[0.06] px-3 py-2 text-base first-of-type:border-t-0"
              style={{
                gridTemplateColumns: grid,
                // 벽킬내기는 모두 한편 — 1위 줄 강조를 하지 않는다
                background:
                  index === 0 && !coop ? "rgba(245,139,76,0.16)" : undefined,
                boxShadow: mine
                  ? "inset 0 0 0 2px rgba(255,255,255,0.7)"
                  : undefined,
              }}
            >
              <span
                className="text-center font-black"
                style={{ color: index === 0 && !coop ? YELLOW : "#8a8a8a" }}
              >
                {index + 1}
              </span>
              <span className="flex min-w-0 items-center font-extrabold">
                <i
                  className="mr-2 inline-block h-3 w-3 flex-none rounded-sm"
                  style={{ background: colorFor(colors, row, index) }}
                />
                <span className="truncate">{row.teamName}</span>
                {mine && (
                  <span className="ml-1.5 flex-none rounded-sm bg-[#EDEDED] px-1 text-[11px] font-black leading-4 text-[#0B0B0B]">
                    MY
                  </span>
                )}
              </span>
              <span
                className="text-right"
                style={
                  row.wins
                    ? { color: YELLOW, fontWeight: 900 }
                    : { color: "#555" }
                }
              >
                {row.wins}
              </span>
              <span className="text-right text-[#E0E0E0]">
                {row.totalKills}
              </span>
              {showDeaths && (
                <span className="text-right text-[#E0E0E0]">
                  {row.totalDeaths}
                </span>
              )}
              <span className="text-right">
                {delta !== undefined && (
                  <span
                    className="rounded-[3px] px-1 text-xs font-black leading-[18px]"
                    style={
                      delta < 0
                        ? {
                            background: "rgba(255,92,92,0.18)",
                            color: "#ff7a7a",
                          }
                        : { background: "rgba(245,139,76,0.2)", color: YELLOW }
                    }
                  >
                    {signed(delta)}
                  </span>
                )}
                {/* 비어 있는 증감 칸에 「수기」 — 점수 칸·팀 이름 칸을 줄이지 않는다 */}
                {delta === undefined &&
                  row.teamId &&
                  provisional.has(row.teamId) && <ProvisionalMark />}
              </span>
              <span
                className="text-right text-[19px] font-black"
                style={{ color: row.totalPoints < 0 ? RED : undefined }}
              >
                {row.totalPoints}
              </span>
            </div>
          );
        })}
      </div>

      {/* 내 팀 — 링크 주인이 참가자일 때만 */}
      {look.showMyTeam && myRow && (
        <div className="overflow-hidden rounded-md bg-[rgba(10,10,10,0.9)]">
          <div className="flex items-center justify-between px-3 py-2 text-base font-black">
            <span className="flex min-w-0 items-center">
              <i
                className="mr-2 inline-block h-3 w-3 flex-none rounded-sm"
                style={{ background: colorFor(colors, myRow, myIndex) }}
              />
              <span className="truncate">{myRow.teamName}</span>
            </span>
            <span className="flex-none">
              {/* 벽킬내기는 순위를 겨루지 않는다 */}
              {!coop && (
                <small className="mr-1.5 text-xs font-extrabold text-[#B4B4B4]">
                  {myIndex + 1}위
                </small>
              )}
              <b
                className="text-[22px]"
                style={{ color: myRow.totalPoints < 0 ? RED : undefined }}
              >
                {myRow.totalPoints}
              </b>
              <small className="ml-1 text-xs font-extrabold text-[#B4B4B4]">
                PTS
              </small>
              {myRow.teamId && provisional.has(myRow.teamId) && (
                <ProvisionalMark />
              )}
            </span>
          </div>
          <div
            className="grid gap-1.5 px-3 py-1.5 text-xs font-extrabold tracking-wide text-[#A8A8A8]"
            style={{ gridTemplateColumns: memberGrid }}
          >
            <span>PLAYER</span>
            <span className="text-right">K</span>
            {showDeaths && <span className="text-right">D</span>}
            <span className="text-right">A</span>
            <span className="text-right">PTS</span>
          </div>
          {members.map((member) => (
            <div
              key={member.key}
              className="grid gap-1.5 border-t border-white/[0.05] px-3 py-1.5 text-[15px]"
              style={{ gridTemplateColumns: memberGrid }}
            >
              <b className="truncate font-extrabold">{member.name}</b>
              <span className="text-right">{member.player?.kills ?? 0}</span>
              {showDeaths && (
                <span className="text-right" style={{ color: "#ff7a7a" }}>
                  {member.player?.deaths ?? 0}
                </span>
              )}
              <span className="text-right">{member.player?.assists ?? 0}</span>
              <span
                className="text-right"
                style={{
                  color: (member.player?.points ?? 0) < 0 ? "#ff7a7a" : YELLOW,
                }}
              >
                {signed(member.player?.points ?? 0)}
              </span>
            </div>
          ))}
          {gapLine && (
            <div className="border-t border-white/[0.07] px-3 pb-2.5 pt-2 text-[13px] text-[#D0D0D0]">
              {gapLine}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── 전체 화면 공통 바탕 ───────────────────────── */

export function Stage({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="absolute inset-0 overflow-hidden text-[#EDEDED]"
      style={{
        background:
          "radial-gradient(1400px 800px at 80% -10%, rgba(245,139,76,0.13), transparent 60%), radial-gradient(1000px 700px at -10% 110%, rgba(245,139,76,0.06), transparent 60%), #0B0B0B",
        fontVariantNumeric: "tabular-nums",
      }}
    >
      {children}
    </div>
  );
}

/* ───────────────────────── 전체 현황 ───────────────────────── */

export function KillMatchBoardScene({
  km,
  teams,
  title,
}: {
  km: KillMatchSnapshot;
  teams: SnapshotTeam[];
  title: string;
}) {
  const now = useNow();
  const colors = useTeamColors(teams);
  const scrim = km.scrim;
  const rows = scrim?.leaderboard ?? [];
  // 벽킬내기(협동) — 목표는 모두 합친 점수 기준이다. 팀별 막대에는 목표를 긋지 않고
  // 합산 칸 하나에서만 보여 준다(HUD·결과 장면과 같은 coop 데이터).
  const isCoop = isCoopOf(km);
  const coop = scrim?.coop ?? null;
  const goal = targetOf(km);
  const coopGoal = coop?.targetPoints ?? goal;
  // 팀별 막대·눈금·「목표까지 N」에 쓰는 목표 — 벽킬내기에서는 없다
  const target = isCoop ? null : goal;
  const remaining = remainingOf(km, now);
  const rule = scrim?.pointRule;
  const coopStatus = coop ? coopStatusText(coop) : null;
  const coopFailed = coop?.outcome === "FAIL";

  // 눈금 — 0·목표·점수를 모두 담는 범위
  const values = [
    0,
    ...(target !== null ? [target] : []),
    ...rows.map((r) => r.totalPoints),
  ];
  const span = Math.max(...values) - Math.min(...values) || 10;
  const step = span > 60 ? 20 : 10;
  const lo = Math.floor(Math.min(...values) / step) * step;
  const hi = Math.ceil((Math.max(...values) + step / 2) / step) * step;
  const pct = (v: number) => ((v - lo) / (hi - lo || 1)) * 100;
  const ticks: number[] = [];
  for (let v = lo; v <= hi; v += step) ticks.push(v);

  // 개인 킬 순위
  const fraggers = (scrim?.teamPlayers ?? [])
    .flatMap((team) =>
      team.players.map((player: KillMatchPlayer) => ({
        ...player,
        teamId: team.teamId,
      })),
    )
    .sort((a, b) => b.kills - a.kills || b.points - a.points)
    .slice(0, 5);

  // 최근 끝난 매치 — 팀별 결과를 끝난 시각순으로
  const startsAt = scrim?.startsAt ? Date.parse(scrim.startsAt) : null;
  const recent = (scrim?.rounds ?? [])
    .flatMap((round) => round.results)
    .filter((result) => result.finishedAt)
    .sort((a, b) => Date.parse(b.finishedAt!) - Date.parse(a.finishedAt!))
    .slice(0, 5);

  const progress = roundProgress(km);
  // 팀이 많으면 줄 높이를 줄인다 — 5팀까지 150px, 그 뒤로는 판 높이를 나눠 쓴다
  // 벽킬내기는 맨 위 합산 칸(약 150px)만큼 줄 자리를 덜 쓴다
  const rowsArea = isCoop ? 550 : 730;
  const rowH = Math.min(
    150,
    Math.floor(rowsArea / Math.max(1, rows.length)) - 8,
  );
  const roomy = rowH >= 96;
  const ruleLine = [
    km.mode === "BATTLE_ROYALE" ? `${progress.total}매치` : null,
    km.mode === "BATTLE_ROYALE" && rule?.placementPoints?.[0]
      ? `1위 +${rule.placementPoints[0]}`
      : null,
    // 벽킬내기는 겨루지 않는다 — 「선착」 대신 모두 합친 목표
    isCoop
      ? coopGoal !== null
        ? `합산 목표 ${coopGoal}점`
        : null
      : target !== null
        ? `목표 ${target}점 선착`
        : null,
    km.rule.winRule !== "TARGET" && km.rule.durationMinutes
      ? `제한 ${km.rule.durationMinutes}분`
      : null,
    rule ? `K +${rule.killPoints}` : null,
    deathRuleText(rule),
    km.mode !== "BATTLE_ROYALE" ? chickenRuleText(rule) : null,
    isCoop && rule?.top10SurvivorNoDeathPenalty
      ? "생존 10명 안 사망은 감점 없음"
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Stage>
      <div className="absolute inset-0 px-20 py-16">
        <div className="flex items-end justify-between">
          <div>
            <p className="text-xl font-extrabold" style={{ color: YELLOW }}>
              {pubgModeLabel(km.mode, km.rule?.winRule)} ·{" "}
              {scrim?.status === "IN_PROGRESS"
                ? "현황"
                : scrim?.status === "COMPLETED"
                  ? "결과"
                  : "시작 전"}
            </p>
            <h1 className="mt-1 text-[52px] font-black">{title}</h1>
            <p className="mt-2 text-xl text-[#B4B4B4]">{ruleLine}</p>
          </div>
          {/* 배틀로얄 매치 수는 규칙 줄(「3매치」)과 게임 위 HUD 에 있어 큰 카드는 두지 않는다 */}
          {remaining !== null && (
            <div className="rounded-md bg-[#141414] px-6 py-4 text-right">
              <small className="block text-base font-bold text-[#9A9A9A]">
                {scrim?.status === "IN_PROGRESS" ? "남은 시간" : "진행 시간"}
              </small>
              <b className="text-[64px] font-black leading-none">
                {clock(remaining)}
              </b>
            </div>
          )}
        </div>

        <div className="mt-11 grid grid-cols-[1fr_520px] gap-10">
          <div className="h-[770px] rounded-md bg-[#121212] px-8 pb-5 pt-7">
            {/* 벽킬내기 — 모두 합친 점수 / 목표를 한 번만. 팀별 줄에는 목표를 적지 않는다 */}
            {isCoop && (
              <div className="mb-6 rounded-md bg-black/35 px-6 pb-5 pt-4">
                <div className="flex items-end justify-between gap-6">
                  <div className="flex items-baseline gap-3 whitespace-nowrap">
                    <span className="text-lg font-extrabold text-[#A8A8A8]">
                      모두 합산
                    </span>
                    <b className="text-[56px] font-black leading-none">
                      {coop?.totalPoints ??
                        rows.reduce((sum, row) => sum + row.totalPoints, 0)}
                    </b>
                    {coopGoal !== null && (
                      <span className="text-[26px] font-bold text-[#A8A8A8]">
                        / {coopGoal}점
                      </span>
                    )}
                  </div>
                  <div className="flex items-baseline gap-5 whitespace-nowrap">
                    {coop && (
                      <span className="text-lg font-bold text-[#A8A8A8]">
                        {coop.totalKills}K · {coop.totalDeaths}D
                      </span>
                    )}
                    {coopStatus && (
                      <span
                        className="text-[28px] font-black"
                        style={{ color: coopFailed ? "#FF6B6B" : YELLOW }}
                      >
                        {coopStatus}
                      </span>
                    )}
                  </div>
                </div>
                {coopGoal !== null && coopGoal > 0 && (
                  <div className="mt-3.5 h-3.5 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.max(0, Math.min(100, ((coop?.totalPoints ?? 0) / coopGoal) * 100))}%`,
                        background: coopFailed ? "#FF6B6B" : YELLOW,
                      }}
                    />
                  </div>
                )}
              </div>
            )}
            {/* 눈금 */}
            <div className="grid grid-cols-[294px_1fr_150px] text-[15px] text-[#777]">
              <div />
              <div className="relative h-[18px]">
                {ticks.map((v) => (
                  <span
                    key={v}
                    className="absolute -translate-x-1/2"
                    style={{
                      left: `${pct(v)}%`,
                      color: v === target ? YELLOW : undefined,
                    }}
                  >
                    {v === target ? `목표 ${v}` : v}
                  </span>
                ))}
                {target !== null && !ticks.includes(target) && (
                  <span
                    className="absolute -translate-x-1/2"
                    style={{ left: `${pct(target)}%`, color: YELLOW }}
                  >
                    목표 {target}
                  </span>
                )}
              </div>
              <div />
            </div>
            {rows.length === 0 && (
              <p className="mt-10 text-2xl text-[#9A9A9A]">
                {isCoop
                  ? "첫 매치가 끝나면 스쿼드별 점수가 나옵니다"
                  : "첫 매치가 끝나면 순위가 나옵니다"}
              </p>
            )}
            {rows.map((row, index) => {
              const color = colorFor(colors, row, index);
              const zero = pct(0);
              const at = pct(row.totalPoints);
              const mine = !!row.teamId && row.teamId === km.viewerTeamId;
              // 벽킬내기는 모두 한편 — 순위 숫자와 1위 강조를 뺀다
              const top = index === 0 && !isCoop;
              return (
                <div
                  key={row.teamId ?? row.teamName}
                  className="mt-2 grid grid-cols-[44px_250px_1fr_150px] items-center rounded pr-3"
                  style={{
                    height: rowH,
                    background: top
                      ? "linear-gradient(90deg, rgba(245,139,76,0.16), rgba(245,139,76,0.03))"
                      : undefined,
                    boxShadow: mine
                      ? "inset 0 0 0 2px rgba(255,255,255,0.5)"
                      : undefined,
                  }}
                >
                  <span
                    className={`text-center font-black ${roomy ? "text-[34px]" : "text-2xl"}`}
                    style={{ color: top ? YELLOW : "#777" }}
                  >
                    {isCoop ? "" : index + 1}
                  </span>
                  <span
                    className={`flex min-w-0 items-center font-black ${roomy ? "text-[26px]" : "text-xl"}`}
                  >
                    <i
                      className={`mr-3 inline-block flex-none rounded ${roomy ? "h-8 w-8" : "h-5 w-5"}`}
                      style={{ background: color }}
                    />
                    <span className="truncate">{row.teamName}</span>
                    {mine && (
                      <span className="ml-2 flex-none rounded-sm bg-[#EDEDED] px-1.5 text-sm font-black text-[#0B0B0B]">
                        MY
                      </span>
                    )}
                  </span>
                  <div>
                    <div
                      className={`relative mx-[22px] ml-1.5 rounded bg-[#1b1b1b] ${roomy ? "h-[34px]" : "h-[22px]"}`}
                    >
                      <i
                        className="absolute bottom-0 top-0 rounded"
                        style={{
                          left: `${Math.min(zero, at)}%`,
                          width: `${Math.abs(at - zero)}%`,
                          background: color,
                        }}
                      />
                      <u
                        className="absolute -bottom-1.5 -top-1.5 w-0.5 bg-[#666]"
                        style={{ left: `${zero}%` }}
                      />
                      {target !== null && (
                        <s
                          className="absolute -bottom-2.5 -top-2.5 w-1 rounded-sm"
                          style={{
                            left: `${pct(target)}%`,
                            background: YELLOW,
                          }}
                        />
                      )}
                      <em
                        className="absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-lg font-black not-italic"
                        style={{
                          left: `calc(${row.totalPoints >= 0 ? at : zero}% + 12px)`,
                          color: row.totalPoints < 0 ? RED : undefined,
                        }}
                      >
                        {row.totalPoints}점
                      </em>
                    </div>
                    <div
                      className="ml-2 mt-2 flex gap-6 text-base text-[#B4B4B4]"
                      hidden={!roomy}
                    >
                      <span>
                        <b className="text-lg text-[#EDEDED]">
                          {row.roundPoints.filter((p) => p !== null).length}
                        </b>{" "}
                        매치
                      </span>
                      <span>
                        <b className="text-lg text-[#EDEDED]">
                          {row.totalKills}
                        </b>{" "}
                        K
                      </span>
                      {showDeathsOf(km) && (
                        <span>
                          <b className="text-lg text-[#EDEDED]">
                            {row.totalDeaths}
                          </b>{" "}
                          D
                        </span>
                      )}
                      <span style={{ color: YELLOW }}>
                        <b className="text-lg">{row.wins}</b> WWCD
                      </span>
                    </div>
                  </div>
                  <div className="text-right">
                    <b
                      className={`block font-black leading-none ${roomy ? "text-[52px]" : "text-[30px]"}`}
                      style={{ color: row.totalPoints < 0 ? RED : undefined }}
                    >
                      {row.totalPoints}
                    </b>
                    {target !== null && roomy && (
                      <small className="text-[15px] text-[#9A9A9A]">
                        {targetText(row, target)}
                      </small>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex h-[770px] flex-col gap-6">
            <div className="rounded-md bg-[#121212] px-6 py-5">
              <h4 className="mb-3 flex items-baseline justify-between text-[19px] font-black">
                TOP FRAGGERS
                <span className="text-sm font-semibold text-[#9A9A9A]">
                  개인 킬
                </span>
              </h4>
              {fraggers.length === 0 && (
                <p className="py-3 text-base text-[#9A9A9A]">
                  아직 기록이 없습니다
                </p>
              )}
              {fraggers.map((player, index) => (
                <div
                  key={player.playerId}
                  className="grid grid-cols-[34px_1fr_auto_auto] items-center gap-3 border-t border-[#1d1d1d] py-3.5 text-lg first-of-type:border-t-0"
                >
                  <span
                    className="text-center font-black"
                    style={{ color: index === 0 ? YELLOW : "#777" }}
                  >
                    {index + 1}
                  </span>
                  <span className="truncate font-extrabold">
                    {player.playerName}
                  </span>
                  <i
                    className="inline-block h-5 w-5 rounded-sm"
                    style={{ background: colors.get(player.teamId) ?? "#555" }}
                  />
                  <span className="text-[22px] font-black">
                    {player.kills}
                    <small className="ml-0.5 text-[13px] font-semibold text-[#9A9A9A]">
                      K
                    </small>
                  </span>
                </div>
              ))}
            </div>
            <div className="flex-1 rounded-md bg-[#121212] px-6 py-5">
              <h4 className="mb-3 flex items-baseline justify-between text-[19px] font-black">
                최근 매치
                <span className="text-sm font-semibold text-[#9A9A9A]">
                  끝난 시각
                </span>
              </h4>
              {recent.length === 0 && (
                <p className="py-3 text-base text-[#9A9A9A]">
                  아직 끝난 매치가 없습니다
                </p>
              )}
              {recent.map((result, index) => (
                <div
                  key={`${result.teamId}-${result.finishedAt}-${index}`}
                  className="grid grid-cols-[64px_1fr_auto] items-center gap-3 border-t border-[#1d1d1d] py-4 text-[17px] first-of-type:border-t-0"
                >
                  <span className="text-[15px] text-[#9A9A9A]">
                    {startsAt
                      ? `${Math.max(0, Math.round((Date.parse(result.finishedAt!) - startsAt) / 60_000))}분`
                      : "–"}
                  </span>
                  <span className="flex min-w-0 items-center gap-2 font-extrabold">
                    <i
                      className="inline-block h-5 w-5 flex-none rounded-sm"
                      style={{
                        background:
                          (result.teamId && colors.get(result.teamId)) ||
                          "#555",
                      }}
                    />
                    <span className="truncate">{result.teamName}</span>
                    <span className="flex-none text-[15px] font-medium text-[#9A9A9A]">
                      {result.placement === 1 ? "WWCD" : `#${result.placement}`}{" "}
                      · {result.kills}K
                    </span>
                  </span>
                  <span
                    className="text-xl font-black"
                    style={{ color: result.points < 0 ? RED : YELLOW }}
                  >
                    {signed(result.points)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </Stage>
  );
}

/* ───────────────────────── 최종 결과 ───────────────────────── */

export function KillMatchResultScene({
  km,
  teams,
  title,
}: {
  km: KillMatchSnapshot;
  teams: SnapshotTeam[];
  title: string;
}) {
  const colors = useTeamColors(teams);
  const scrim = km.scrim;
  const rows = scrim?.leaderboard ?? [];
  const winner = rows[0];
  if (!scrim || !winner) {
    return (
      <Stage>
        <p className="absolute inset-0 flex items-center justify-center text-3xl text-[#9A9A9A]">
          결과가 아직 없습니다
        </p>
      </Stage>
    );
  }
  const target = targetOf(km);
  const winnerTeam = teams.find((t) => t.id === winner.teamId);
  const records =
    scrim.teamPlayers?.find((t) => t.teamId === winner.teamId)?.players ?? [];
  const members = mergeTeamMembers(
    (winnerTeam?.members ?? []).map((m) => ({
      id: m.userId,
      userId: m.userId,
      user: { id: m.userId, username: m.username ?? undefined },
    })),
    records,
  );
  // 벽킬내기(협동) — 우승 팀 대신 모두 합친 결과
  const coop = scrim.coop ?? null;
  // 벽킬내기는 우승팀이 없다 — 팀원 칸에는 모든 스쿼드를 통틀어 개인 점수 위 4명을 적는다
  const shownMembers = coop
    ? teams
        .flatMap((team) =>
          mergeTeamMembers(
            (team.members ?? []).map((m) => ({
              id: m.userId,
              userId: m.userId,
              user: { id: m.userId, username: m.username ?? undefined },
            })),
            scrim.teamPlayers?.find((t) => t.teamId === team.id)?.players ?? [],
          ),
        )
        .sort(
          (a, b) =>
            Number(!!b.player) - Number(!!a.player) ||
            (b.player?.points ?? 0) - (a.player?.points ?? 0) ||
            (b.player?.kills ?? 0) - (a.player?.kills ?? 0),
        )
        .slice(0, 4)
    : members;
  // MVP — 우승팀(벽킬내기는 전체)에서 개인 점수, 같으면 킬이 가장 높은 사람
  const mvpKey = shownMembers.find((m) => m.player)?.key ?? null;
  const reached = scrim.targetWinner?.teamId === winner.teamId;
  // 오른쪽 칸 — 겨루기는 2위부터 4팀, 벽킬내기는 순위 없이 스쿼드 5팀까지
  const sideRows = coop ? rows.slice(0, 5) : rows.slice(1, 5);
  const totalKills = rows.reduce((sum, row) => sum + row.totalKills, 0);
  const finishes = scrim.rounds
    .flatMap((round) => round.results)
    .map((result) => (result.finishedAt ? Date.parse(result.finishedAt) : 0))
    .filter(Boolean);
  const minutes =
    scrim.startsAt && finishes.length
      ? Math.round(
          (Math.max(...finishes) - Date.parse(scrim.startsAt)) / 60_000,
        )
      : null;

  return (
    <Stage>
      <div className="absolute inset-0 grid grid-cols-[1fr_600px] gap-12 px-[90px] py-[70px]">
        <div
          className="flex flex-col rounded-lg px-12 py-11"
          style={{
            background:
              "linear-gradient(160deg, rgba(245,139,76,0.18), rgba(245,139,76,0.03) 60%), #121212",
          }}
        >
          <p
            className="text-[22px] font-black tracking-wide"
            style={{ color: coop?.outcome === "FAIL" ? "#FF6B6B" : YELLOW }}
          >
            {coop
              ? "벽킬내기 최종 결과"
              : `${pubgModeLabel(km.mode, km.rule?.winRule)} 최종 우승`}
          </p>
          {coop ? (
            // 벽킬내기 — 이긴 팀이 없다. 모두 합친 점수로 성공/실패만 말한다
            <h1
              className="mt-3.5 text-[84px] font-black leading-none"
              style={{ color: coop.outcome === "FAIL" ? "#FF6B6B" : undefined }}
            >
              {coop.outcome === "SUCCESS"
                ? "목표 달성 성공"
                : coop.outcome === "FAIL"
                  ? "목표 실패 · 벌칙"
                  : "집계 중"}
            </h1>
          ) : (
            <h1 className="mt-3.5 flex items-center text-[84px] font-black leading-none">
              <i
                className="mr-6 inline-block h-20 w-20 flex-none rounded-md"
                style={{ background: colorFor(colors, winner, 0) }}
              />
              <span className="truncate">{winner.teamName}</span>
            </h1>
          )}
          <p className="mt-5 text-[22px] text-[#D0D0D0]">
            {coop
              ? `모두 합쳐 ${coop.totalPoints}점 / 목표 ${coop.targetPoints ?? "-"}점 · ${coop.totalKills}킬`
              : reached && target !== null
                ? `목표 ${target}점 먼저 달성`
                : "가장 높은 점수로 마감"}
            {` · ${title}`}
          </p>
          <div className="mt-9 flex gap-14">
            {(coop
              ? // 벽킬내기 — 1위 스쿼드가 아니라 모두 합친 숫자
                [
                  ["PTS", coop.totalPoints, true],
                  ["KILLS", coop.totalKills, false],
                  ["DEATHS", coop.totalDeaths, false],
                  ["WWCD", rows.reduce((sum, row) => sum + row.wins, 0), false],
                ]
              : [
                  ["PTS", winner.totalPoints, true],
                  ["KILLS", winner.totalKills, false],
                  ...(showDeathsOf(km)
                    ? [["DEATHS", winner.totalDeaths, false]]
                    : []),
                  ["WWCD", winner.wins, false],
                ]
            ).map(([label, value, accent]) => (
              <div key={label as string}>
                <small className="block text-[17px] font-bold text-[#9A9A9A]">
                  {label}
                </small>
                <b
                  className="text-[64px] font-black leading-tight"
                  style={{ color: accent ? YELLOW : undefined }}
                >
                  {value as number}
                </b>
              </div>
            ))}
          </div>
          <ul className="mt-auto grid gap-2.5">
            <li
              className="grid px-6 text-[15px] font-bold text-[#9A9A9A]"
              style={{ gridTemplateColumns: "1fr 120px 120px 120px 110px" }}
            >
              <span>{coop ? "TOP PLAYERS" : "PLAYER"}</span>
              <span className="text-right">K</span>
              <span className="text-right">D</span>
              <span className="text-right">A</span>
              <span className="text-right">PTS</span>
            </li>
            {shownMembers.map((member) => (
              <li
                key={member.key}
                className="grid items-center rounded-md bg-black/35 px-6 py-[18px] text-xl"
                style={{
                  gridTemplateColumns: "1fr 120px 120px 120px 110px",
                  outline:
                    member.key === mvpKey ? `2px solid ${YELLOW}` : undefined,
                }}
              >
                <span className="flex min-w-0 items-center">
                  <b className="truncate text-[26px] font-black">
                    {member.name}
                  </b>
                  {member.pubgName && member.pubgName !== member.name && (
                    <small className="ml-2.5 truncate text-[15px] text-[#9A9A9A]">
                      {member.pubgName}
                    </small>
                  )}
                  {member.key === mvpKey && (
                    <span
                      className="ml-2.5 flex-none rounded-sm px-2 text-[13px] font-black text-[#0B0B0B]"
                      style={{ background: YELLOW }}
                    >
                      MVP
                    </span>
                  )}
                </span>
                <span className="text-right font-extrabold">
                  {member.player?.kills ?? 0}
                </span>
                <span
                  className="text-right font-extrabold"
                  style={{ color: RED }}
                >
                  {member.player?.deaths ?? 0}
                </span>
                <span className="text-right font-extrabold">
                  {member.player?.assists ?? 0}
                </span>
                <span
                  className="text-right font-extrabold"
                  style={{
                    color: (member.player?.points ?? 0) < 0 ? RED : YELLOW,
                  }}
                >
                  {signed(member.player?.points ?? 0)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-col gap-4">
          {/* 2위 아래로 4팀까지 — 나머지는 한 줄로 */}
          {sideRows.map((row, index) => (
            <div
              key={row.teamId ?? row.teamName}
              className={`grid items-center gap-x-3.5 rounded-md bg-[#121212] px-7 ${
                coop
                  ? "grid-cols-[1fr_auto] py-6"
                  : "grid-cols-[50px_1fr_auto] py-8"
              }`}
              style={{
                boxShadow:
                  row.teamId && row.teamId === km.viewerTeamId
                    ? "inset 0 0 0 2px rgba(255,255,255,0.5)"
                    : undefined,
              }}
            >
              {/* 벽킬내기는 순위 숫자를 적지 않는다 */}
              {!coop && (
                <span className="row-span-2 text-4xl font-black text-[#777]">
                  {index + 2}
                </span>
              )}
              <span className="flex min-w-0 items-center text-[28px] font-black">
                <i
                  className="mr-3 inline-block h-8 w-8 flex-none rounded"
                  style={{
                    background: colorFor(colors, row, coop ? index : index + 1),
                  }}
                />
                <span className="truncate">{row.teamName}</span>
              </span>
              <span
                className="row-span-2 text-right text-5xl font-black"
                style={{ color: row.totalPoints < 0 ? RED : undefined }}
              >
                {row.totalPoints}
              </span>
              <span className="text-base text-[#B4B4B4]">
                {row.totalKills}K
                {showDeathsOf(km) ? ` ${row.totalDeaths}D` : ""} · WWCD{" "}
                {row.wins}
              </span>
            </div>
          ))}
          {rows.length > 5 && (
            <p className="px-2 text-lg text-[#9A9A9A]">
              외 {rows.length - 5}팀 —{" "}
              {rows
                .slice(5, 8)
                .map((row, i) =>
                  coop
                    ? `${row.teamName} ${row.totalPoints}`
                    : `${i + 6}위 ${row.teamName} ${row.totalPoints}`,
                )
                .join(" · ")}
              {rows.length > 8 ? " …" : ""}
            </p>
          )}
          <div className="mt-auto grid grid-cols-3 gap-2.5 rounded-md border border-[#222] bg-[#121212] px-7 py-6">
            <div>
              <small className="block text-[15px] font-bold text-[#9A9A9A]">
                MATCHES
              </small>
              <b className="text-[34px] font-black">{scrim.rounds.length}</b>
            </div>
            <div>
              <small className="block text-[15px] font-bold text-[#9A9A9A]">
                TOTAL KILLS
              </small>
              <b className="text-[34px] font-black">{totalKills}</b>
            </div>
            <div>
              <small className="block text-[15px] font-bold text-[#9A9A9A]">
                진행
              </small>
              <b className="text-[34px] font-black">
                {minutes !== null ? `${minutes}분` : "–"}
              </b>
            </div>
          </div>
        </div>
      </div>
    </Stage>
  );
}

/* ───────────────────────── 대기실 ───────────────────────── */

/** 팀 평균 편성 점수 — 점수 있는 사람만 */
function avgScore(members: PubgLobbyPlayer[]) {
  const values = members
    .map((m) => m.nexusScore)
    .filter((v): v is number => typeof v === "number");
  if (values.length === 0) return null;
  return Math.round(values.reduce((a, b) => a + b, 0) / values.length);
}

/**
 * 대기실 화면이 지금 어느 단계인지 — 팀 구성 방식마다 머리글·배지·보여줄 것이 다르다.
 *  - 자유 구성(대기)    : 「자유 팀 구성」, 빈 자리까지 보이는 팀 칸
 *  - 자동 배정 검토     : 「자동 배정 · 검토 중」, 다시 돌림 횟수, 팀 평균 점수와 등급
 *  - 팀이 정해진 뒤     : 「팀 확정」, 등급
 */
function lobbyPhaseOf(roomStatus: string | undefined, km: KillMatchSnapshot) {
  // 시간제 킬내기 — 스크림은 만들었고 팀장들이 준비를 누르는 중
  if (km.scrim?.status === "PENDING") {
    const ready = km.scrim.ready;
    return {
      label: "시작 준비",
      badge: ready
        ? `팀장 준비 ${ready.readyCount}/${ready.requiredCount}`
        : "시작 준비",
      showScore: false,
      showGrade: false,
    };
  }
  const formed =
    roomStatus === "DRAFT_COMPLETED" ||
    roomStatus === "ROLE_SELECTION" ||
    roomStatus === "IN_PROGRESS" ||
    roomStatus === "COMPLETED";
  if (km.teamMode === "AUTO_BALANCE" && roomStatus === "DRAFT_COMPLETED") {
    const rerolls = km.autoBalanceRerollCount ?? 0;
    return {
      label: "자동 배정 · 검토 중",
      badge: rerolls > 0 ? `다시 돌림 ${rerolls}회` : "검토 중",
      showScore: true,
      showGrade: true,
    };
  }
  if (km.teamMode === "AUTO_BALANCE" && roomStatus === "DRAFT") {
    return {
      label: "자동 배정 중",
      badge: "팀 나누는 중",
      showScore: false,
      showGrade: false,
    };
  }
  if (formed) {
    return { label: "팀 확정", badge: null, showScore: false, showGrade: true };
  }
  if (km.teamMode === "MANUAL_TEAM") {
    return {
      label: "자유 팀 구성",
      badge: null,
      showScore: false,
      showGrade: false,
    };
  }
  return { label: "대기실", badge: null, showScore: false, showGrade: false };
}

/** 방 상태를 사람이 읽는 말로 — 하단 상태 칸 */
function lobbyStatusOf(roomStatus: string | undefined, km: KillMatchSnapshot) {
  if (km.scrim?.status === "COMPLETED" || roomStatus === "COMPLETED") {
    return "경기 종료";
  }
  if (km.scrim?.status === "IN_PROGRESS" || roomStatus === "IN_PROGRESS") {
    return "경기 중";
  }
  if (roomStatus === "DRAFT_COMPLETED" || roomStatus === "ROLE_SELECTION") {
    return "곧 시작";
  }
  if (roomStatus && roomStatus !== "WAITING") return "팀 편성 중";
  return "모이는 중";
}

/**
 * 배그 방 대기실 — 시작 전 화면.
 *
 * 팀이 정해졌으면 스쿼드 카드(팀마다 4명), 아직이면 참가자 칸을 깐다.
 * 팀 수·인원에 따라 칸 수를 바꿔 한 화면에 다 들어가게 한다(최대 16팀·64명).
 * 롤 시절 대기실의 티어·LP 는 배그와 상관없어 뺐다 — 대신 배그 닉네임을 보여준다.
 */
export function PubgLobbyScene({
  km,
  teams,
  title,
  roomStatus,
  maxParticipants,
}: {
  km: KillMatchSnapshot;
  teams: SnapshotTeam[];
  title: string;
  roomStatus?: string;
  maxParticipants?: number | null;
}) {
  const colors = useTeamColors(teams);
  const players = km.players ?? [];
  const playerById = new Map(players.map((p) => [p.userId, p]));
  const target = targetOf(km);
  const max = maxParticipants ?? players.length;
  const phase = lobbyPhaseOf(roomStatus, km);
  // 준비 표시 — 킬내기 시작 준비 중이면 팀장 준비, 아니면 대기실 준비
  const readyCaptains = km.scrim?.ready
    ? new Set(
        km.scrim.ready.captains.filter((c) => c.ready).map((c) => c.userId),
      )
    : null;
  const readyOf = (member: PubgLobbyPlayer) =>
    readyCaptains ? readyCaptains.has(member.userId) : member.isReady;
  const status = phase.badge ?? lobbyStatusOf(roomStatus, km);
  const fill = max > 0 ? Math.min(100, (players.length / max) * 100) : 0;

  // 팀이 있으면 팀에 든 사람 기준으로 카드를 만든다 (snapshot.teams 와 players.teamId 둘 다 본다)
  const squads = teams
    .map((team) => {
      const ids = new Set<string>([
        ...(team.members ?? []).map((m) => m.userId),
        ...players.filter((p) => p.teamId === team.id).map((p) => p.userId),
      ]);
      const members = [...ids].map(
        (id) =>
          playerById.get(id) ?? {
            userId: id,
            username:
              team.members?.find((m) => m.userId === id)?.username ?? null,
            pubgName: null,
            teamId: team.id,
            isReady: false,
            isCaptain: false,
          },
      );
      return { team, members };
    })
    // 자유 구성은 빈 팀도 자리로 보여준다 — 누가 어디로 들어갈지가 화면의 핵심이다
    .filter(
      (squad) => squad.members.length > 0 || km.teamMode === "MANUAL_TEAM",
    );
  const assigned = new Set(
    squads.flatMap((squad) => squad.members.map((m) => m.userId)),
  );
  const unassigned = players.filter((p) => !assigned.has(p.userId));

  const ruleLine = [
    km.mode === "KILL_MATCH" && target !== null
      ? isCoopOf(km)
        ? `합산 목표 ${target}점`
        : `목표 ${target}점`
      : null,
    km.mode === "KILL_MATCH" && km.rule.durationMinutes
      ? `제한 ${km.rule.durationMinutes}분`
      : null,
    km.mode === "BATTLE_ROYALE" && km.scrim?.totalRounds
      ? `${km.scrim.totalRounds}매치`
      : null,
    km.scrim?.pointRule ? `K +${km.scrim.pointRule.killPoints}` : null,
    deathRuleText(km.scrim?.pointRule),
  ]
    .filter(Boolean)
    .join(" · ");

  // 스쿼드 카드 칸 수 — 4팀까지 4칸, 8팀 4칸 2줄, 12팀 6칸, 그 이상 8칸
  const squadCols =
    squads.length <= 4
      ? 4
      : squads.length <= 8
        ? 4
        : squads.length <= 12
          ? 6
          : 8;
  const compact = squads.length > 8;
  // 참가자 칸 수 — 팀 배정 전
  const playerCols = players.length <= 24 ? 4 : players.length <= 40 ? 5 : 8;

  return (
    <Stage>
      <div className="absolute inset-0 flex flex-col px-20 pb-14 pt-16">
        {/* 머리글 */}
        <div className="flex items-end justify-between gap-10">
          <div className="min-w-0">
            <p className="text-xl font-extrabold" style={{ color: YELLOW }}>
              {pubgModeLabel(km.mode, km.rule?.winRule)} · {phase.label}
            </p>
            <h1 className="mt-1 truncate text-[60px] font-black leading-tight">
              {title}
            </h1>
            {ruleLine && (
              <p className="mt-2 text-xl text-[#B4B4B4]">{ruleLine}</p>
            )}
          </div>
          <div className="w-[400px] flex-none rounded-md bg-[#141414] px-7 py-5">
            <div className="flex items-baseline justify-between">
              <small className="text-base font-bold text-[#9A9A9A]">
                PLAYERS
              </small>
              <span
                className="rounded-sm px-2 text-sm font-black text-[#0B0B0B]"
                style={{ background: YELLOW }}
              >
                {status}
              </span>
            </div>
            <b className="mt-1 block text-[64px] font-black leading-none">
              {players.length}
              <span className="text-[34px] text-[#777]"> / {max}</span>
            </b>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-[#262626]">
              <i
                className="block h-full rounded-full"
                style={{ width: `${fill}%`, background: YELLOW }}
              />
            </div>
          </div>
        </div>

        {/* 명단 */}
        <div className="mt-10 min-h-0 flex-1">
          {squads.length > 0 ? (
            <div
              className="grid gap-4"
              style={{
                gridTemplateColumns: `repeat(${squadCols}, minmax(0, 1fr))`,
              }}
            >
              {squads.map(({ team, members }, index) => {
                const mine = team.id === km.viewerTeamId;
                return (
                  <div
                    key={team.id}
                    className={`rounded-md bg-[#121212] ${compact ? "px-4 py-3" : "px-6 py-5"}`}
                    style={{
                      boxShadow: mine
                        ? "inset 0 0 0 2px rgba(255,255,255,0.6)"
                        : undefined,
                    }}
                  >
                    <div
                      className={`flex items-center font-black ${compact ? "text-lg" : "text-[26px]"}`}
                    >
                      <i
                        className={`mr-3 inline-block flex-none rounded ${compact ? "h-4 w-4" : "h-6 w-6"}`}
                        style={{
                          background:
                            colors.get(team.id) ??
                            SERIES_COLORS[index % SERIES_COLORS.length],
                        }}
                      />
                      <span className="truncate">{team.name}</span>
                      {mine && (
                        <span className="ml-2 flex-none rounded-sm bg-[#EDEDED] px-1.5 text-xs font-black text-[#0B0B0B]">
                          MY
                        </span>
                      )}
                      {/* 자동 배정 검토 — 팀 평균 편성 점수(팀끼리 비슷한지 보라고) */}
                      {phase.showScore && avgScore(members) !== null && (
                        <span className="ml-auto flex-none pl-3 text-right">
                          <b style={{ color: YELLOW }}>{avgScore(members)}</b>
                          <small className="ml-1 text-xs font-bold text-[#9A9A9A]">
                            AVG
                          </small>
                        </span>
                      )}
                    </div>
                    <ul className={compact ? "mt-2" : "mt-4"}>
                      {members.map((member) => (
                        <li
                          key={member.userId}
                          className={`flex items-center justify-between gap-3 border-t border-white/[0.06] first:border-t-0 ${compact ? "py-1 text-[15px]" : "py-2.5 text-xl"}`}
                        >
                          <span className="flex min-w-0 items-baseline gap-2">
                            <b className="truncate font-extrabold">
                              {member.username ?? "참가자"}
                            </b>
                            {member.isCaptain && (
                              <span
                                className="flex-none text-xs font-black"
                                style={{ color: YELLOW }}
                              >
                                C
                              </span>
                            )}
                            {!compact && member.pubgName && (
                              <small className="truncate text-sm text-[#8a8a8a]">
                                {member.pubgName}
                              </small>
                            )}
                          </span>
                          {phase.showGrade ? (
                            <span
                              className={`flex-none font-bold text-[#B4B4B4] ${compact ? "text-xs" : "text-sm"}`}
                            >
                              {member.nexusTier
                                ? pubgTierLabel(member.nexusTier)
                                : "–"}
                            </span>
                          ) : (
                            readyOf(member) && (
                              <span
                                className={`flex-none font-black ${compact ? "text-[11px]" : "text-sm"}`}
                                style={{ color: YELLOW }}
                              >
                                READY
                              </span>
                            )
                          )}
                        </li>
                      ))}
                      {/* 빈 자리 — 4인 스쿼드에서 모자란 만큼 */}
                      {Array.from({
                        length: Math.max(0, SQUAD_SIZE - members.length),
                      }).map((_, slot) => (
                        <li
                          key={`empty-${slot}`}
                          className={`border-t border-white/[0.06] text-[#555] first:border-t-0 ${compact ? "py-1 text-[15px]" : "py-2.5 text-xl"}`}
                        >
                          빈 자리
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          ) : (
            <PlayerTiles players={players} cols={playerCols} />
          )}
          {squads.length > 0 && unassigned.length > 0 && (
            <div className="mt-6">
              <p className="mb-3 text-base font-bold text-[#9A9A9A]">
                팀 미배정 {unassigned.length}명
              </p>
              <PlayerTiles players={unassigned} cols={8} small />
            </div>
          )}
          {players.length === 0 && (
            <p className="mt-10 text-2xl text-[#9A9A9A]">
              참가자를 기다리고 있습니다
            </p>
          )}
        </div>
      </div>
    </Stage>
  );
}

/** 팀 배정 전 참가자 칸 — 번호·이름·배그 닉네임·준비 */
function PlayerTiles({
  players,
  cols,
  small = false,
}: {
  players: PubgLobbyPlayer[];
  cols: number;
  small?: boolean;
}) {
  const dense = small || cols >= 8;
  return (
    <div
      className="grid gap-2.5"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
    >
      {players.map((player, index) => (
        <div
          key={player.userId}
          className={`flex items-center gap-3 rounded-md bg-[#121212] ${dense ? "px-3 py-2" : "px-5 py-3.5"}`}
        >
          <span
            className={`flex-none font-black text-[#666] ${dense ? "text-sm" : "text-lg"}`}
          >
            {String(index + 1).padStart(2, "0")}
          </span>
          <span className="min-w-0 flex-1">
            <b
              className={`block truncate font-extrabold ${dense ? "text-[15px]" : "text-xl"}`}
            >
              {player.username ?? "참가자"}
            </b>
            {!dense && (
              <small className="block truncate text-sm text-[#8a8a8a]">
                {player.pubgName ?? "배그 계정 미연동"}
              </small>
            )}
          </span>
          {player.isReady && (
            <span
              className={`flex-none font-black ${dense ? "text-[11px]" : "text-sm"}`}
              style={{ color: YELLOW }}
            >
              READY
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
