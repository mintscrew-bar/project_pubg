"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ScrimLeaderboardRow } from "@nexus/types";
import {
  mergeTeamMembers,
  type KillMatchPlayer,
  type KillMatchScrim,
} from "@/app/[game]/tournaments/[id]/scrim/_components/KillMatchBoard";
import { SERIES_COLORS } from "@/app/[game]/tournaments/[id]/scrim/_components/ScrimProgressChart";

/**
 * 배그 킬내기 방송 오버레이.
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

export type KillMatchSnapshot = {
  scrim: (KillMatchScrim & { status: string }) | null;
  rule: {
    winRule: string;
    targetPoints: number | null;
    durationMinutes: number | null;
  };
  viewerTeamId: string | null;
};

type SnapshotTeam = {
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

type KillMatchView = "hud" | "board" | "result";

/** 지금 그릴 장면 — 조작 패널의 장면 선택(controlScene)을 킬내기 장면에 맞춰 읽는다 */
export function killMatchViewOf(
  km: KillMatchSnapshot,
  controlScene: string,
): KillMatchView {
  const status = km.scrim?.status ?? "PENDING";
  // 조작 패널에서 결과·요약을 고르면 결과, 휴식·대진표·대기를 고르면 전체 현황
  if (controlScene === "result" || controlScene === "summary") return "result";
  if (["break", "bracket", "idle", "room"].includes(controlScene)) {
    return "board";
  }
  if (status === "COMPLETED") return "result";
  if (status === "IN_PROGRESS") return "hud";
  return "board";
}

const YELLOW = "#F2A900";
const RED = "#ff5c5c";

const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);

/** 남은 시간 mm:ss (1시간 넘으면 h:mm:ss) */
function clock(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 1초마다 지금 시각 — 남은 시간 표시용 */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** 팀 색은 방의 팀 순서로 — 사이트 킬내기 화면과 같은 색 */
function useTeamColors(teams: SnapshotTeam[]) {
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

/** 목표 점수 — 시간제(TIME)는 없다 */
function targetOf(km: KillMatchSnapshot) {
  if (km.rule.winRule === "TIME") return null;
  return km.scrim?.targetPoints ?? km.rule.targetPoints ?? null;
}

/** 남은 시간(ms). 시작 전이면 진행시간 전체, 끝났으면 null */
function remainingOf(km: KillMatchSnapshot, now: number) {
  const scrim = km.scrim;
  if (scrim?.status === "COMPLETED") return null;
  if (scrim?.cutoffAt && scrim.status === "IN_PROGRESS") {
    return Date.parse(scrim.cutoffAt) - now;
  }
  if (km.rule.winRule === "TARGET") return null;
  return (km.rule.durationMinutes ?? 60) * 60_000;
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
  const flash = useMatchFlash(rows, km.scrim?.rounds.length ?? 0);
  const members = myMembers(km, teams);
  const myIndex = rows.findIndex((row) => row.teamId === km.viewerTeamId);
  const myRow = myIndex >= 0 ? rows[myIndex] : null;
  const leader = rows[0];

  // 내 팀 칸 아래 한 줄 — 목표까지·1위와 차
  const gapLine = myRow
    ? [
        target !== null
          ? myRow.totalPoints >= target
            ? "목표 달성"
            : `목표까지 ${target - myRow.totalPoints}`
          : null,
        myIndex === 0
          ? rows[1]
            ? `2위와 ${myRow.totalPoints - rows[1].totalPoints}점 차`
            : null
          : `1위 ${leader.teamName}과 ${leader.totalPoints - myRow.totalPoints}점 차`,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  const grid = "22px minmax(0,1fr) 24px 30px 26px 40px 40px";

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
          {target !== null ? `목표 ${target}` : "킬내기"}
        </div>
        {remaining !== null ? (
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
          SQUADUP
        </div>
      </div>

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
          <span className="text-right">D</span>
          <span />
          <span className="text-right">PTS</span>
        </div>
        {rows.length === 0 && (
          <p className="px-3 py-3 text-sm text-[#B4B4B4]">
            첫 매치가 끝나면 순위가 나옵니다
          </p>
        )}
        {rows.map((row, index) => {
          const mine = !!row.teamId && row.teamId === km.viewerTeamId;
          const delta = flash?.deltas.get(row.teamId ?? row.teamName);
          return (
            <div
              key={row.teamId ?? row.teamName}
              className="grid min-h-[38px] items-center gap-[5px] border-t border-white/[0.06] px-3 py-2 text-base first-of-type:border-t-0"
              style={{
                gridTemplateColumns: grid,
                background: index === 0 ? "rgba(242,169,0,0.16)" : undefined,
                boxShadow: mine
                  ? "inset 0 0 0 2px rgba(255,255,255,0.7)"
                  : undefined,
              }}
            >
              <span
                className="text-center font-black"
                style={{ color: index === 0 ? YELLOW : "#8a8a8a" }}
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
              <span className="text-right text-[#E0E0E0]">
                {row.totalDeaths}
              </span>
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
                        : { background: "rgba(242,169,0,0.2)", color: YELLOW }
                    }
                  >
                    {signed(delta)}
                  </span>
                )}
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
              <small className="mr-1.5 text-xs font-extrabold text-[#B4B4B4]">
                {myIndex + 1}위
              </small>
              <b
                className="text-[22px]"
                style={{ color: myRow.totalPoints < 0 ? RED : undefined }}
              >
                {myRow.totalPoints}
              </b>
              <small className="ml-1 text-xs font-extrabold text-[#B4B4B4]">
                PTS
              </small>
            </span>
          </div>
          <div
            className="grid gap-1.5 px-3 py-1.5 text-xs font-extrabold tracking-wide text-[#A8A8A8]"
            style={{ gridTemplateColumns: "1fr 30px 30px 30px 40px" }}
          >
            <span>PLAYER</span>
            <span className="text-right">K</span>
            <span className="text-right">D</span>
            <span className="text-right">A</span>
            <span className="text-right">PTS</span>
          </div>
          {members.map((member) => (
            <div
              key={member.key}
              className="grid gap-1.5 border-t border-white/[0.05] px-3 py-1.5 text-[15px]"
              style={{ gridTemplateColumns: "1fr 30px 30px 30px 40px" }}
            >
              <b className="truncate font-extrabold">{member.name}</b>
              <span className="text-right">{member.player?.kills ?? 0}</span>
              <span className="text-right" style={{ color: "#ff7a7a" }}>
                {member.player?.deaths ?? 0}
              </span>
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

function Stage({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="absolute inset-0 overflow-hidden text-[#EDEDED]"
      style={{
        background:
          "radial-gradient(1400px 800px at 80% -10%, rgba(242,169,0,0.13), transparent 60%), radial-gradient(1000px 700px at -10% 110%, rgba(242,169,0,0.06), transparent 60%), #0B0B0B",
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
  const target = targetOf(km);
  const remaining = remainingOf(km, now);
  const rule = scrim?.pointRule;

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

  const ruleLine = [
    target !== null ? `목표 ${target}점 선착` : null,
    km.rule.winRule !== "TARGET" && km.rule.durationMinutes
      ? `제한 ${km.rule.durationMinutes}분`
      : null,
    rule ? `K +${rule.killPoints}` : null,
    rule?.deathPoints ? `D ${rule.deathPoints}` : null,
    rule?.placementPoints?.[0] ? `WWCD +${rule.placementPoints[0]}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Stage>
      <div className="absolute inset-0 px-20 py-16">
        <div className="flex items-end justify-between">
          <div>
            <p className="text-xl font-extrabold" style={{ color: YELLOW }}>
              킬내기 ·{" "}
              {scrim?.status === "IN_PROGRESS"
                ? "현황"
                : scrim?.status === "COMPLETED"
                  ? "결과"
                  : "시작 전"}
            </p>
            <h1 className="mt-1 text-[52px] font-black">{title}</h1>
            <p className="mt-2 text-xl text-[#B4B4B4]">{ruleLine}</p>
          </div>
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
                첫 매치가 끝나면 순위가 나옵니다
              </p>
            )}
            {rows.map((row, index) => {
              const color = colorFor(colors, row, index);
              const zero = pct(0);
              const at = pct(row.totalPoints);
              const mine = !!row.teamId && row.teamId === km.viewerTeamId;
              return (
                <div
                  key={row.teamId ?? row.teamName}
                  className="mt-2 grid h-[150px] grid-cols-[44px_250px_1fr_150px] items-center rounded pr-3"
                  style={{
                    background:
                      index === 0
                        ? "linear-gradient(90deg, rgba(242,169,0,0.16), rgba(242,169,0,0.03))"
                        : undefined,
                    boxShadow: mine
                      ? "inset 0 0 0 2px rgba(255,255,255,0.5)"
                      : undefined,
                  }}
                >
                  <span
                    className="text-center text-[34px] font-black"
                    style={{ color: index === 0 ? YELLOW : "#777" }}
                  >
                    {index + 1}
                  </span>
                  <span className="flex min-w-0 items-center text-[26px] font-black">
                    <i
                      className="mr-3 inline-block h-8 w-8 flex-none rounded"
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
                    <div className="relative mx-[22px] ml-1.5 h-[34px] rounded bg-[#1b1b1b]">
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
                    <div className="ml-2 mt-2 flex gap-6 text-base text-[#B4B4B4]">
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
                      <span>
                        <b className="text-lg text-[#EDEDED]">
                          {row.totalDeaths}
                        </b>{" "}
                        D
                      </span>
                      <span style={{ color: YELLOW }}>
                        <b className="text-lg">{row.wins}</b> WWCD
                      </span>
                    </div>
                  </div>
                  <div className="text-right">
                    <b
                      className="block text-[52px] font-black leading-none"
                      style={{ color: row.totalPoints < 0 ? RED : undefined }}
                    >
                      {row.totalPoints}
                    </b>
                    {target !== null && (
                      <small className="text-[15px] text-[#9A9A9A]">
                        {row.totalPoints >= target
                          ? "목표 달성"
                          : `목표까지 ${target - row.totalPoints}`}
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
  // MVP — 우승팀에서 개인 점수, 같으면 킬이 가장 높은 사람
  const mvpKey = members.find((m) => m.player)?.key ?? null;
  const reached = scrim.targetWinner?.teamId === winner.teamId;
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
              "linear-gradient(160deg, rgba(242,169,0,0.18), rgba(242,169,0,0.03) 60%), #121212",
          }}
        >
          <p
            className="text-[22px] font-black tracking-wide"
            style={{ color: YELLOW }}
          >
            킬내기 최종 우승
          </p>
          <h1 className="mt-3.5 flex items-center text-[84px] font-black leading-none">
            <i
              className="mr-6 inline-block h-20 w-20 flex-none rounded-md"
              style={{ background: colorFor(colors, winner, 0) }}
            />
            <span className="truncate">{winner.teamName}</span>
          </h1>
          <p className="mt-5 text-[22px] text-[#D0D0D0]">
            {reached && target !== null
              ? `목표 ${target}점 먼저 달성`
              : "가장 높은 점수로 마감"}
            {` · ${title}`}
          </p>
          <div className="mt-9 flex gap-14">
            {[
              ["PTS", winner.totalPoints, true],
              ["KILLS", winner.totalKills, false],
              ["DEATHS", winner.totalDeaths, false],
              ["WWCD", winner.wins, false],
            ].map(([label, value, accent]) => (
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
              <span>PLAYER</span>
              <span className="text-right">K</span>
              <span className="text-right">D</span>
              <span className="text-right">A</span>
              <span className="text-right">PTS</span>
            </li>
            {members.map((member) => (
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
          {rows.slice(1).map((row, index) => (
            <div
              key={row.teamId ?? row.teamName}
              className="grid grid-cols-[50px_1fr_auto] items-center gap-x-3.5 rounded-md bg-[#121212] px-7 py-8"
              style={{
                boxShadow:
                  row.teamId && row.teamId === km.viewerTeamId
                    ? "inset 0 0 0 2px rgba(255,255,255,0.5)"
                    : undefined,
              }}
            >
              <span className="row-span-2 text-4xl font-black text-[#777]">
                {index + 2}
              </span>
              <span className="flex min-w-0 items-center text-[28px] font-black">
                <i
                  className="mr-3 inline-block h-8 w-8 flex-none rounded"
                  style={{ background: colorFor(colors, row, index + 1) }}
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
                {row.totalKills}K {row.totalDeaths}D · WWCD {row.wins}
              </span>
            </div>
          ))}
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
