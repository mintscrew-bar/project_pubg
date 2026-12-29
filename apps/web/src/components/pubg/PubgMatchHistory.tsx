"use client";

import { PubgBandChip } from "./PubgTierTag";
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Trophy } from "lucide-react";
import {
  PUBG_PLATFORM_LABELS,
  getPubgGameMode,
  pubgMapLabel,
  pubgTierLabel,
} from "@nexus/types";
import {
  pubgApi,
  type PubgHistoryItem,
  type PubgHistoryResponse,
  type PubgPlayerStats,
  type PubgScrimMatch,
  type PubgScrimMatchPlayer,
  type PubgStatsMode,
} from "@/lib/api-client";
import { Avatar, EmptyState, LoadingSpinner } from "@/components/ui";
import { roomPath } from "@/lib/room-links";
import { PubgSeasonStatsCard } from "./PubgSeasonStats";

/**
 * 배그 전적.
 *
 * 전적 검색 사이트처럼 왼쪽에 사람 요약(편성 등급·KDA·자주 보는 지표), 오른쪽에 내전
 * 목록을 둔다. 판은 내전(방) 단위로 묶는다 — 킬내기·벽킬내기는 여러 판의 합으로 승부가
 * 나기 때문이다. 내전을 펼치면 판 목록이, 판을 펼치면 팀원 기록표가 나온다.
 *
 * 결과 구분은 왼쪽 색 막대가 아니라 줄 전체의 옅은 바탕색으로 한다.
 * 방이 지워진 내전도 스크림 ID 로 판 목록을 읽어 그대로 열린다.
 */
const CARD = "bg-bg-secondary/60 sm:rounded-xl sm:border sm:border-bg-tertiary";

const MODE_TABS: { key: PubgStatsMode; label: string }[] = [
  { key: "ALL", label: "전체" },
  { key: "BATTLE_ROYALE", label: "배틀로얄" },
  { key: "KILL_MATCH", label: "킬내기" },
  { key: "COOP", label: "벽킬내기" },
];

/** 내전 한 건이 어느 탭에 드는지 */
function modeOf(item: PubgHistoryItem): Exclude<PubgStatsMode, "ALL"> {
  if (item.mode === "KILL_MATCH")
    return item.killMatchWinRule === "COOP" ? "COOP" : "KILL_MATCH";
  return "BATTLE_ROYALE";
}

function formatDate(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

function formatClock(value: string | null) {
  if (!value) return "";
  return new Date(value).toLocaleTimeString("ko-KR", {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** 초 → "27:29" */
function formatMinSec(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined) return "–";
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** 모르는 값은 0이 아니라 줄표로 적는다 */
const dash = (value: number | null | undefined, unit = "") =>
  value === null || value === undefined ? "–" : `${value}${unit}`;

const signed = (value: number) =>
  value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : "0";

export function PubgMatchHistory({
  history,
  embedded = false,
}: {
  history: PubgHistoryResponse;
  /**
   * 프로필처럼 이미 옆 칸이 있는 화면 안에 넣을 때. 이름·등급 카드를 빼고(프로필에 이미
   * 있다) 요약을 목록 위에 한 줄로 쌓는다 — 옆 칸을 또 두면 목록이 너무 좁아진다.
   */
  embedded?: boolean;
}) {
  const { items, summary, profile, stats } = history;
  const [mode, setMode] = useState<PubgStatsMode>("ALL");
  // 맨 위 내전은 처음부터 펼쳐 둔다
  const [openScrim, setOpenScrim] = useState<string | null>(
    items[0]?.scrimId ?? null,
  );

  if (items.length === 0) {
    return (
      <div className="space-y-4">
        {/* 내전 기록이 없어도 공식 경기 지표는 보여준다 */}
        <PubgSeasonStatsCard season={history.season} />
        <EmptyState
          icon={Trophy}
          title="배그 내전 기록이 없습니다"
          description="배틀로얄 스크림이나 킬내기에 참가하면 여기에 기록이 쌓입니다."
        />
      </div>
    );
  }

  const visible = items.filter(
    (item) => mode === "ALL" || modeOf(item) === mode,
  );
  const countOf = (key: PubgStatsMode) =>
    key === "ALL"
      ? items.length
      : items.filter((item) => modeOf(item) === key).length;

  return (
    <div
      className={`grid gap-2 sm:gap-4 ${embedded ? "" : "lg:grid-cols-[300px_1fr]"}`}
    >
      <aside
        className={
          embedded
            ? "grid gap-2 sm:gap-3 md:grid-cols-2 md:items-start"
            : "space-y-2 sm:space-y-3"
        }
      >
        {profile && !embedded && <ProfileCard profile={profile} />}
        {stats && <StatsCard stats={stats[mode]} />}
        <ModeSummaryCard summary={summary} mode={mode} onPick={setMode} />
      </aside>

      <div className="min-w-0 space-y-2 sm:space-y-3">
        <div className="flex gap-1.5 overflow-x-auto px-4 lg:px-0">
          {MODE_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setMode(tab.key)}
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-bold transition-colors ${
                mode === tab.key
                  ? "bg-accent-primary text-accent-on"
                  : "bg-bg-secondary text-text-secondary hover:text-text-primary"
              }`}
            >
              {tab.label}
              <span
                className={
                  mode === tab.key ? "text-accent-on/70" : "text-text-tertiary"
                }
              >
                {countOf(tab.key)}
              </span>
            </button>
          ))}
        </div>

        {visible.length === 0 ? (
          <div
            className={`${CARD} px-4 py-10 text-center text-sm text-text-tertiary`}
          >
            이 모드로 치른 내전이 없습니다.
          </div>
        ) : (
          visible.map((item) => (
            <SessionGroup
              key={`${item.scrimId}-${item.teamName}`}
              item={item}
              userId={profile?.id ?? null}
              open={openScrim === item.scrimId}
              onToggle={() =>
                setOpenScrim((current) =>
                  current === item.scrimId ? null : item.scrimId,
                )
              }
            />
          ))
        )}

        {/* 공식 경기 지표(평균 딜량·KDA·생존 시간). 위 내전 성적과는 다른 표본이다 */}
        <PubgSeasonStatsCard season={history.season} />
      </div>
    </div>
  );
}

/** 이름·배그 닉네임과 편성 등급(지금 있는 1~9티어) */
function ProfileCard({
  profile,
}: {
  profile: NonNullable<PubgHistoryResponse["profile"]>;
}) {
  return (
    <div className={`${CARD} p-4`}>
      <div className="flex items-center gap-3">
        <Avatar src={profile.avatar} alt={profile.username} size="lg" />
        <div className="min-w-0">
          <p className="truncate text-lg font-black text-text-primary">
            {profile.username}
          </p>
          <p className="truncate text-xs text-text-tertiary">
            {profile.playerName ?? "배그 계정 없음"}
            {profile.platform &&
              ` · ${PUBG_PLATFORM_LABELS[profile.platform].short}`}
          </p>
        </div>
      </div>
      <div className="mt-4 flex items-end justify-between gap-2 rounded-lg bg-bg-primary/50 px-3 py-2.5">
        <div>
          <p className="text-xs text-text-tertiary">편성 등급</p>
          <p
            className={`flex items-center gap-2 whitespace-nowrap text-2xl font-black ${
              profile.nexusTier ? "text-accent-primary" : "text-text-secondary"
            }`}
          >
            {pubgTierLabel(profile.nexusTier)}
            {profile.nexusBand && (
              <PubgBandChip
                band={profile.nexusBand}
                className="h-7 w-7 rounded-lg text-base"
              />
            )}
            {profile.provisional && (
              <span className="text-xs font-bold text-text-tertiary">임시</span>
            )}
          </p>
        </div>
        {/* 편성 점수는 운영자(관리자·부운영자)에게만 실려 온다 */}
        {(profile.nexusScore !== null || !!profile.tierSampleSize) && (
          <div className="text-right text-xs text-text-tertiary">
            {profile.nexusScore !== null && (
              <p>
                편성 점수{" "}
                <span className="font-bold text-text-primary">
                  {profile.nexusScore}
                </span>
              </p>
            )}
            {!!profile.tierSampleSize && (
              <p className="mt-0.5 whitespace-nowrap">
                내전 {profile.tierSampleSize}판 반영
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** 전적 요약 — KDA 를 맨 위에 크게 두고(카드·티어표와 같은 지표), K/D 는 아래 작은 글씨로. 자주 보는 지표를 같은 크기 칸으로 묶는다 */
function StatsCard({ stats }: { stats: PubgPlayerStats }) {
  const { games, wins, top10 } = stats;
  const percent = (count: number) =>
    games > 0 ? `${Math.round((count / games) * 1000) / 10}%` : "–";
  const tiles: [string, string][] = [
    ["승률", percent(wins)],
    ["Top 10", percent(top10)],
    ["평균 순위", dash(stats.averageRank, "위")],
    ["평균 킬", dash(stats.averageKills)],
    ["평균 어시", dash(stats.averageAssists)],
    ["평균 기절", dash(stats.averageKnocks)],
    ["헤드샷", dash(stats.headshotRate, "%")],
    ["최다 킬", games > 0 ? String(stats.mostKills) : "–"],
    ["저격", dash(stats.longestKill, "m")],
    ["평균 생존", formatMinSec(stats.averageSurvivedSec)],
    ["부활", dash(stats.averageRevives)],
    [
      "이동",
      stats.averageMoveDistance === null
        ? "–"
        : `${Math.round(stats.averageMoveDistance / 100) / 10}km`,
    ],
  ];

  return (
    <div className={`${CARD} p-4`}>
      <div className="flex items-baseline justify-between">
        <p className="text-xs font-bold text-text-secondary">전적 요약</p>
        <p className="text-[11px] text-text-tertiary">내전 {games}판</p>
      </div>

      {games === 0 ? (
        <p className="mt-3 break-keep text-xs text-text-tertiary">
          PUBG 에서 자동으로 받아온 판이 아직 없습니다.
        </p>
      ) : (
        <>
          {/* 치킨 · Top 10 · 그 밖 — 판수 비율 막대 */}
          <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-bg-tertiary">
            <div
              className="bg-accent-primary"
              style={{ width: `${(wins / games) * 100}%` }}
            />
            <div
              className="bg-accent-info/70"
              style={{ width: `${((top10 - wins) / games) * 100}%` }}
            />
          </div>
          <div className="mt-1.5 flex justify-between text-[11px]">
            <span className="whitespace-nowrap text-accent-primary">
              치킨 {wins}
            </span>
            <span className="whitespace-nowrap text-accent-info">
              Top 10 {top10 - wins}
            </span>
            <span className="whitespace-nowrap text-text-tertiary">
              그 밖 {games - top10}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2">
            <BigTile
              label="KDA"
              value={dash(stats.kda)}
              sub={`K/D ${dash(stats.kd)}`}
            />
            <BigTile
              label="평균 딜량"
              value={dash(stats.averageDamage)}
              sub="판당"
            />
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {tiles.map(([label, value]) => (
              <div
                key={label}
                className="rounded-lg bg-bg-primary/50 px-2 py-2 text-center"
              >
                <p className="whitespace-nowrap text-[11px] text-text-tertiary">
                  {label}
                </p>
                <p className="mt-0.5 whitespace-nowrap text-sm font-black tabular-nums text-text-primary">
                  {value}
                </p>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function BigTile({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-lg bg-bg-primary/50 p-3">
      <p className="whitespace-nowrap text-xs text-text-tertiary">{label}</p>
      <p className="mt-0.5 whitespace-nowrap text-2xl font-black tabular-nums text-text-primary">
        {value}
      </p>
      <p className="whitespace-nowrap text-[11px] text-text-tertiary">{sub}</p>
    </div>
  );
}

/** 모드별 성적 — 누르면 그 모드만 걸러 본다 */
function ModeSummaryCard({
  summary,
  mode,
  onPick,
}: {
  summary: PubgHistoryResponse["summary"];
  mode: PubgStatsMode;
  onPick: (mode: PubgStatsMode) => void;
}) {
  const coopCount = summary.coopKillMatchCount ?? 0;
  const rows: {
    key: Exclude<PubgStatsMode, "ALL">;
    label: string;
    main: string;
    sub: string;
  }[] = [
    {
      key: "BATTLE_ROYALE",
      label: "배틀로얄",
      main:
        summary.averageScrimRank === null
          ? "–"
          : `평균 ${summary.averageScrimRank}위`,
      sub: `${summary.scrimCount}회`,
    },
    {
      key: "KILL_MATCH",
      label: "킬내기",
      main: `${summary.killMatchWins}승 ${summary.killMatchCount - summary.killMatchWins}패`,
      sub: `${summary.killMatchCount}전`,
    },
    {
      key: "COOP",
      label: "벽킬내기",
      main: `${summary.coopKillMatchSuccesses ?? 0}성공 ${summary.coopKillMatchFails ?? 0}실패`,
      sub: `${coopCount}회`,
    },
  ];
  return (
    <div className={`${CARD} p-4`}>
      <p className="text-xs font-bold text-text-secondary">모드별 성적</p>
      <div className="mt-2 space-y-1.5">
        {rows.map((row) => (
          <button
            key={row.key}
            type="button"
            onClick={() => onPick(mode === row.key ? "ALL" : row.key)}
            className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
              mode === row.key
                ? "bg-accent-primary/15"
                : "bg-bg-primary/50 hover:bg-bg-tertiary/60"
            }`}
          >
            <span className="whitespace-nowrap text-sm font-bold text-text-primary">
              {row.label}
            </span>
            <span className="text-right">
              <span className="block whitespace-nowrap text-sm font-black text-text-primary">
                {row.main}
              </span>
              <span className="block whitespace-nowrap text-[11px] text-text-tertiary">
                {row.sub}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** 내전의 최종 결과 — 벽킬내기는 성공/실패, 킬내기는 승/패, 배틀로얄은 순위 */
function sessionResult(item: PubgHistoryItem): { text: string; win: boolean } {
  const isKillMatch = item.mode === "KILL_MATCH";
  if (isKillMatch && item.killMatchWinRule === "COOP") {
    const total = item.coopTotalPoints ?? item.totalPoints;
    const score = item.coopTargetPoints
      ? `합계 ${total} / ${item.coopTargetPoints}점`
      : `합계 ${total}점`;
    const outcome =
      item.coopOutcome === "SUCCESS"
        ? "성공"
        : item.coopOutcome === "FAIL"
          ? "실패"
          : "진행 중";
    return {
      text: `${score} · ${outcome}`,
      win: item.coopOutcome === "SUCCESS",
    };
  }
  if (item.finalRank === null) return { text: "기록 없음", win: false };
  if (isKillMatch)
    return {
      text: `${item.finalRank === 1 ? "승" : "패"} · ${item.totalPoints}점`,
      win: item.finalRank === 1,
    };
  return {
    text: `${item.finalRank}/${item.totalTeams}위 · ${item.totalPoints}점`,
    win: item.finalRank === 1,
  };
}

/** 내전 하나 — 머리에 최종 결과, 펼치면 그 내전의 판들 */
function SessionGroup({
  item,
  userId,
  open,
  onToggle,
}: {
  item: PubgHistoryItem;
  userId: string | null;
  open: boolean;
  onToggle: () => void;
}) {
  const result = sessionResult(item);
  const isCoop = modeOf(item) === "COOP";
  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {/* 방이 지워진 내전은 이어 줄 방 화면이 없어 이름만 보여준다 */}
            {item.roomId ? (
              <Link
                href={roomPath(
                  { id: item.roomId, gameTitle: "PUBG" },
                  "/scrim",
                )}
                className="truncate font-bold text-text-primary hover:underline"
              >
                {item.roomName}
              </Link>
            ) : (
              <span className="truncate font-bold text-text-primary">
                {item.roomName}
              </span>
            )}
            <span className="whitespace-nowrap rounded-full bg-bg-elevated px-2 py-0.5 text-xs text-text-secondary">
              {isCoop ? "벽킬내기" : getPubgGameMode(item.mode).label}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-text-tertiary">
            {item.teamName} · {item.rounds}판 · {formatDate(item.completedAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`whitespace-nowrap rounded-full px-3 py-1 text-sm font-black ${
              result.win
                ? "bg-accent-primary/20 text-accent-primary"
                : "bg-bg-elevated text-text-secondary"
            }`}
          >
            {result.text}
          </span>
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={open ? "판 목록 접기" : "판 목록 펼치기"}
            className="rounded-lg p-1.5 text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        </div>
      </div>
      {open && userId && (
        <SessionMatches userId={userId} scrimId={item.scrimId} />
      )}
    </section>
  );
}

/** 처음에는 최근 판 몇 개만 보여준다 — 30판짜리 내전도 한 화면에 들어오게 */
const FIRST_MATCHES = 5;

function SessionMatches({
  userId,
  scrimId,
}: {
  userId: string;
  scrimId: string;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["pubg", "scrim-matches", userId, scrimId],
    queryFn: () => pubgApi.getScrimMatches(userId, scrimId),
    staleTime: 60_000,
  });
  const [showAll, setShowAll] = useState(false);
  const [openMatch, setOpenMatch] = useState<string | null>(null);

  if (isLoading)
    return (
      <div className="flex justify-center py-6">
        <LoadingSpinner />
      </div>
    );
  if (isError || !data)
    return (
      <p className="px-4 pb-4 text-sm text-accent-danger">
        판 기록을 불러오지 못했습니다.
      </p>
    );
  if (data.matches.length === 0)
    return (
      <p className="break-keep px-4 pb-4 text-sm text-text-tertiary">
        PUBG 에서 자동으로 받아온 판이 없어 판별 기록이 없습니다.
      </p>
    );

  const shown = showAll ? data.matches : data.matches.slice(0, FIRST_MATCHES);
  const rest = data.matches.length - shown.length;
  return (
    <div className="space-y-1.5 px-2 pb-3 sm:px-3">
      <div className={`${COLS} pb-1 text-[11px] text-text-tertiary`}>
        <span>순위</span>
        <span>판</span>
        <span className="text-right">킬/어시</span>
        <span className="hidden text-right md:block">기절</span>
        <span className="hidden text-right md:block">딜량</span>
        <span className="hidden text-right md:block">생존</span>
        <span className="text-right">점수</span>
        <span />
      </div>
      {shown.map((match) => (
        <MatchRow
          key={match.id}
          match={match}
          teamName={data.teamName}
          open={openMatch === match.id}
          onToggle={() =>
            setOpenMatch((current) => (current === match.id ? null : match.id))
          }
        />
      ))}
      {rest > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="w-full rounded-lg py-2 text-center text-xs text-text-tertiary hover:bg-bg-tertiary/60 hover:text-text-primary"
        >
          이전 {rest}판 더 보기
        </button>
      )}
    </div>
  );
}

/**
 * 판 목록의 칸 너비 — 머리줄과 판 줄이 같은 칸을 써야 숫자가 세로로 맞는다.
 * 폰에서는 순위·판·킬/어시·점수만 남긴다.
 */
const COLS =
  "grid items-center gap-x-3 px-3 sm:px-4 grid-cols-[3.25rem_1fr_3rem_2.5rem_1rem] md:grid-cols-[4rem_1.6fr_4.5rem_3.5rem_4rem_4rem_3.5rem_1rem]";

/** 결과에 따른 줄 바탕색 — 치킨, 상위권, 그 밖 */
function rowTone(placement: number) {
  if (placement === 1) return "bg-accent-primary/15";
  if (placement >= 2 && placement <= 3) return "bg-accent-info/10";
  return "bg-bg-primary/40";
}

function MatchRow({
  match,
  teamName,
  open,
  onToggle,
}: {
  match: PubgScrimMatch;
  teamName: string;
  open: boolean;
  onToggle: () => void;
}) {
  const me = match.me;
  const map = pubgMapLabel(match.mapName);
  return (
    <div className={`overflow-hidden rounded-lg ${rowTone(match.placement)}`}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={`${COLS} w-full py-2.5 text-left tabular-nums`}
      >
        <span
          className={`whitespace-nowrap text-lg font-black ${
            match.placement === 1 ? "text-accent-primary" : "text-text-primary"
          }`}
        >
          {match.placement === 1
            ? "치킨"
            : match.placement >= 1
              ? `#${match.placement}`
              : "–"}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-bold text-text-primary">
            {match.no}판{map && ` · ${map}`}
          </span>
          <span className="block truncate text-[11px] text-text-tertiary">
            {formatClock(match.startedAt)}
            {match.teamCount ? ` · ${match.teamCount}팀` : ""}
            {me && !me.died ? " · 생존" : ""}
          </span>
        </span>
        <span className="whitespace-nowrap text-right text-sm font-bold text-text-primary">
          {me ? me.kills : match.teamKills}
          <span className="mx-0.5 font-normal text-text-tertiary">/</span>
          {me ? me.assists : "–"}
        </span>
        <span className="hidden text-right text-sm text-text-secondary md:block">
          {dash(me?.knocks)}
        </span>
        <span className="hidden text-right text-sm text-text-secondary md:block">
          {dash(me?.damage)}
        </span>
        <span className="hidden text-right text-sm text-text-secondary md:block">
          {formatMinSec(me?.survivedSec)}
        </span>
        <span className="whitespace-nowrap text-right text-base font-black text-text-primary">
          {signed(match.points)}
        </span>
        <ChevronDown
          className={`h-4 w-4 text-text-tertiary transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && <MatchDetail match={match} teamName={teamName} />}
    </div>
  );
}

type DetailKey =
  | "kills"
  | "assists"
  | "knocks"
  | "headshotKills"
  | "damage"
  | "longestKill"
  | "revives"
  | "heals"
  | "boosts"
  | "moveDistance";

const DETAIL_COLS: { key: DetailKey; label: string; unit?: string }[] = [
  { key: "kills", label: "킬" },
  { key: "assists", label: "어시" },
  { key: "knocks", label: "기절" },
  { key: "headshotKills", label: "헤드샷" },
  { key: "damage", label: "딜량" },
  { key: "longestKill", label: "최장 킬", unit: "m" },
  { key: "revives", label: "부활" },
  { key: "heals", label: "회복" },
  { key: "boosts", label: "부스트" },
  { key: "moveDistance", label: "이동", unit: "km" },
];

/** 표에 적을 값 — 이동 거리는 m 로 저장돼 있어 km 로 바꾼다 */
function detailValue(player: PubgScrimMatchPlayer, key: DetailKey) {
  const value = player[key];
  if (value === null || value === undefined) return null;
  return key === "moveDistance" ? Math.round(value / 100) / 10 : value;
}

/**
 * 펼친 판 — 팀원 기록표. 칸 이름은 머리줄에 한 번만 두고 숫자는 오른쪽으로 맞춘다.
 * 칸마다 팀에서 가장 높은 값만 굵게 해서 누가 무엇을 잘했는지 한눈에 읽힌다.
 */
function MatchDetail({
  match,
  teamName,
}: {
  match: PubgScrimMatch;
  teamName: string;
}) {
  const best = (key: DetailKey) =>
    Math.max(
      0,
      ...match.players.map((player) => detailValue(player, key) ?? 0),
    );
  const { breakdown } = match;
  const parts = [
    `킬 ${signed(breakdown.kill)}`,
    breakdown.placement !== 0 &&
      `${match.placement === 1 ? "치킨" : "순위"} ${signed(breakdown.placement)}`,
    breakdown.death !== 0 && `사망 감점 ${signed(breakdown.death)}`,
  ].filter(Boolean);

  return (
    <div className="border-t border-bg-tertiary/70 bg-bg-primary/50 py-3">
      <p className="px-3 pb-2 text-xs text-text-tertiary sm:px-4">
        {teamName} · {parts.join(" · ")} →{" "}
        <span className="font-bold text-text-primary">
          {signed(match.points)}점
        </span>
      </p>
      {match.players.length === 0 ? (
        <p className="px-3 text-xs text-text-tertiary sm:px-4">
          이 판은 팀원별 기록이 없습니다.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm tabular-nums">
            <thead className="text-[11px] text-text-tertiary">
              <tr>
                <th className="sticky left-0 bg-bg-primary py-1.5 pl-3 text-left font-medium sm:pl-4">
                  팀원
                </th>
                {DETAIL_COLS.map((col) => (
                  <th
                    key={col.key}
                    className="px-2 py-1.5 text-right font-medium"
                  >
                    {col.label}
                  </th>
                ))}
                <th className="py-1.5 pl-2 pr-3 text-right font-medium sm:pr-4">
                  생존
                </th>
              </tr>
            </thead>
            <tbody>
              {match.players.map((player) => (
                <tr
                  key={player.playerName}
                  className="border-t border-bg-tertiary/50"
                >
                  <td className="sticky left-0 bg-bg-primary py-2 pl-3 sm:pl-4">
                    <span
                      className={`block whitespace-nowrap ${
                        player.isMe
                          ? "font-bold text-accent-primary"
                          : "text-text-primary"
                      }`}
                    >
                      {player.name}
                    </span>
                    {player.name !== player.playerName && (
                      <span className="hidden whitespace-nowrap text-[11px] text-text-tertiary sm:block">
                        {player.playerName}
                      </span>
                    )}
                  </td>
                  {DETAIL_COLS.map((col) => {
                    const value = detailValue(player, col.key);
                    const top =
                      value !== null && value > 0 && value === best(col.key);
                    return (
                      <td
                        key={col.key}
                        className={`whitespace-nowrap px-2 py-2 text-right ${
                          top
                            ? "font-black text-text-primary"
                            : "text-text-secondary"
                        }`}
                      >
                        {value === null ? "–" : value}
                        {value !== null && col.unit && (
                          <span className="ml-0.5 text-[11px] font-normal text-text-tertiary">
                            {col.unit}
                          </span>
                        )}
                      </td>
                    );
                  })}
                  <td className="whitespace-nowrap py-2 pl-2 pr-3 text-right text-text-secondary sm:pr-4">
                    {player.died ? formatMinSec(player.survivedSec) : "생존"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
