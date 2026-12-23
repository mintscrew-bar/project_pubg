"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ThumbsUp, Timer } from "lucide-react";
import { commendationTagLabel } from "@/lib/commendation";
import { Avatar, Badge } from "@/components/ui";
import { TierBadge } from "./TierBadge";
import { cn, getTierColor } from "@/lib/utils";
import { pubgApi, userApi } from "@/lib/api-client";
import { PUBG_PLATFORM_LABELS, pubgTierLabel } from "@nexus/types";
import { useCurrentGame } from "@/hooks/useCurrentGame";
import {
  ChampionIcon,
  PositionIcon,
  POSITION_LABELS,
} from "@/app/[game]/tournaments/[id]/lobby/_components/icons";
import type { RoleTier } from "@/lib/role-tier";

/** 경매 페이로드로 이미 받은 매물 정보. 프로필 조회 전에도 이것만으로 카드를 그린다. */
export interface AuctionLotPlayer {
  id: string;
  username: string;
  tier: string;
  rank?: string;
  mainRole?: string;
  subRole?: string;
  avatar?: string;
  champions?: string[];
  roleTiers?: RoleTier[];
}

const ROLE_ORDER = ["TOP", "JUNGLE", "MID", "ADC", "SUPPORT"];
const APEX_TIERS = new Set(["MASTER", "GRANDMASTER", "CHALLENGER"]);
/** 라인 한 줄에 보여줄 선호 챔피언 수. 카드 폭(약 420px)에 맞춘 값 */
const CHAMPIONS_PER_ROLE = 5;

/** "DIAMOND" + "II" → "DIAMOND II", 마스터 이상은 LP 로 */
function tierText(
  tier?: string | null,
  rank?: string | null,
  lp?: number | null,
) {
  if (!tier || tier === "UNRANKED") return "언랭";
  if (APEX_TIERS.has(tier)) return lp != null ? `${tier} ${lp}LP` : tier;
  return rank ? `${tier} ${rank}` : tier;
}

/** 지표 한 칸 */
function StatCell({
  label,
  value,
  sub,
  valueClassName,
  large = false,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  valueClassName?: string;
  /** 화면이 충분히 높을 때(1000px 이상) 값을 키운다. 왼쪽 빈 공간을 채우는 용도 */
  large?: boolean;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-md bg-bg-tertiary/60 px-2.5 py-1.5",
        // 820~999px(FHD 포함)는 왼쪽 열에 네 칸씩 두 줄로 들어가 높이가 빠듯하다
        "[@media(min-height:821px)_and_(max-height:999px)]:py-1",
        large && "[@media(min-height:1000px)]:py-2.5",
      )}
    >
      <p className="text-[10px] font-medium text-text-tertiary">{label}</p>
      <p
        className={cn(
          "truncate text-sm font-bold tabular-nums text-text-primary",
          large && "[@media(min-height:1000px)]:text-xl",
          valueClassName,
        )}
      >
        {value}
      </p>
      {sub && (
        <p className="truncate text-[10px] tabular-nums text-text-muted">
          {sub}
        </p>
      )}
    </div>
  );
}

/**
 * 화면 높이 구간에 따라 값을 고른다. `steps` 는 [최소 높이, 값] 을 큰 높이부터.
 * SSR·첫 렌더는 기본값으로 그리고, 마운트 뒤와 창 크기가 바뀔 때 다시 고른다.
 */
function useViewportHeightStep(
  steps: Array<[number, number]>,
  fallback: number,
): number {
  const pick = React.useCallback(() => {
    if (typeof window === "undefined") return fallback;
    const height = window.innerHeight;
    return steps.find(([min]) => height >= min)?.[1] ?? fallback;
    // steps 는 호출부의 리터럴이라 내용이 바뀌지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fallback]);
  const [value, setValue] = React.useState(fallback);
  React.useEffect(() => {
    const update = () => setValue(pick());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [pick]);
  return value;
}

/**
 * 경매 매물 카드의 상단(선수 정보). 좌우 2단 + 타이머.
 *
 * - 왼쪽: 누구인가 — 아바타·이름·클랜·라이엇 ID·현재/최고 티어·주/부라인·내전 승률·평판
 * - 오른쪽: 어떻게 쓰나 — 라인별 [티어 · 선호 챔피언]
 * - 아래(전체 폭): 내전 평균 KDA·피해량·CS·시야·골드
 *
 * "현재 선두" 블록을 없애고 남은 세로 공간을 쓴다. FHD(배율 100%)에서 매물 영역
 * 전체가 약 950×785px 이고 입찰 패널을 뺀 카드 몫이 약 400px 이다
 * (2026-10-01 운영자와 합의한 구성).
 *
 * 라이엇 ID·최고 티어·전적·평판은 경매 페이로드에 없어 호버 카드와 같은
 * hover-profile 을 조회한다. 쿼리 키를 호버 카드와 맞춰 캐시를 같이 쓴다.
 * 조회 전·실패 시에는 페이로드 값만으로 그리고 빈 칸은 "—" 로 둔다.
 */
export function AuctionLotDetails({
  player,
  timeLeft,
  yuchalCount,
}: {
  player: AuctionLotPlayer;
  timeLeft: number;
  yuchalCount: number;
}) {
  const currentGame = useCurrentGame();
  const isLol = currentGame === "LOL";
  // 카운트다운 막대의 기준 길이. 서버가 전체 제한 시간을 따로 주지 않아, 매물마다
  // 본 가장 큰 남은 시간을 기준으로 삼는다(입찰로 시간이 늘면 그 값으로 다시 잡힌다).
  const [timerSpan, setTimerSpan] = React.useState({ id: player.id, max: 0 });
  if (timerSpan.id !== player.id || timeLeft > timerSpan.max) {
    setTimerSpan({ id: player.id, max: timeLeft });
  }
  const timerRatio =
    timerSpan.max > 0 ? Math.min(1, timeLeft / timerSpan.max) : 0;
  const isUrgent = timeLeft <= 5;
  // 라인 줄이 늘어난 만큼 챔피언 아이콘도 키운다. 줄 높이에 비해 아이콘이 작으면
  // 줄마다 빈 띠가 생긴다(고해상도에서 매물 카드가 비어 보이던 원인).
  const iconSize = useViewportHeightStep(
    [
      // 오른쪽 열 폭(약 390px)에 라벨·티어·아이콘 5개가 들어가는 최대치가 36px 이다.
      [1000, 36],
      [900, 32],
    ],
    28,
  );
  const { data: profile } = useQuery({
    queryKey: ["hoverProfile", player.id, currentGame],
    queryFn: () => userApi.getHoverProfile(player.id, currentGame),
    staleTime: 10 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    enabled: Boolean(player.id),
  });

  // 배그 방: 롤 지표(KDA·CS·시야·골드) 대신 배그 내전 기록을 쓴다.
  // 전적을 비공개로 둔 사람은 403 이 온다 — 그때는 "—" 로 둔다(다시 시도하지 않는다).
  const { data: pubgHistory } = useQuery({
    queryKey: ["pubgHistory", player.id],
    queryFn: () => pubgApi.getHistory(player.id),
    staleTime: 10 * 60 * 1000,
    retry: false,
    enabled: !isLol && Boolean(player.id),
  });
  const pubg = profile?.pubgAccount ?? null;
  const pubgSummary = pubgHistory?.summary ?? null;

  const riot = profile?.riotAccount ?? null;
  const mainRole = riot?.mainRole ?? player.mainRole ?? null;
  const subRole = riot?.subRole ?? player.subRole ?? null;
  const stats = profile?.stats;
  const kda = profile?.kda ?? null;
  const reputation = profile?.reputation;
  const games = stats ? stats.wins + stats.losses : 0;

  // 라인별 [티어 · 선호 챔피언]. 주 → 부 → 나머지 순으로 다섯 라인을 모두 세운다.
  // 비어 있는 라인도 남긴다 — 줄이 빠지면 "그 라인은 안 한다"는 정보가 사라진다
  // (2026-10-01 운영자 요청: 원딜 줄이 안 보였다).
  const roleTiers = riot?.roleTiers ?? player.roleTiers ?? [];
  const prefs = riot?.championPreferences ?? [];
  const roleRows = (() => {
    const ordered = [
      ...(mainRole ? [mainRole] : []),
      ...(subRole && subRole !== mainRole ? [subRole] : []),
      ...ROLE_ORDER.filter((r) => r !== mainRole && r !== subRole),
    ];
    return ordered.map((role) => {
      const roleTier = roleTiers.find((t) => t.role === role) ?? null;
      // 프로필 조회 전에는 페이로드의 주 역할 선호 픽으로 채운다.
      const champions =
        prefs.length > 0
          ? prefs
              .filter((p) => p.role === role)
              .sort((a, b) => a.order - b.order)
              .map((p) => p.championId)
          : role === mainRole
            ? (player.champions ?? [])
            : [];
      return {
        role,
        roleTier,
        // 자동 밸런스가 쓰는 라인별 점수. 캐시가 낡았으면 서버가 null 을 준다.
        balanceScore: riot?.balanceScores?.[role] ?? null,
        champions: champions.slice(0, CHAMPIONS_PER_ROLE),
        kind: role === mainRole ? "main" : role === subRole ? "sub" : "other",
      } as const;
    });
  })();

  const kdaRatio =
    kda && kda.deaths > 0
      ? ((kda.kills + kda.assists) / kda.deaths).toFixed(2)
      : kda
        ? "Perfect"
        : null;

  const winRateCell = (
    <StatCell
      large
      label="내전 승률"
      value={games > 0 ? `${Math.round(stats!.winRate)}%` : "—"}
      sub={games > 0 ? `${stats!.wins}승 ${stats!.losses}패` : "기록 없음"}
      valueClassName={
        games > 0 && stats!.winRate >= 60 ? "text-accent-success" : undefined
      }
    />
  );
  // 평판 = 받은 칭찬 수 + 가장 많이 받은 태그 (별점은 칭찬으로 바뀌었다)
  const commendations = reputation?.commendations;
  const reputationCell = (
    <StatCell
      large
      label="칭찬"
      value={
        commendations && commendations.total > 0 ? (
          <span className="inline-flex items-center gap-1">
            <ThumbsUp className="h-3.5 w-3.5 text-accent-primary" />
            {commendations.total}
          </span>
        ) : (
          "—"
        )
      }
      sub={
        commendations && commendations.total > 0
          ? commendations.topTags[0]
            ? commendationTagLabel(commendations.topTags[0].tag)
            : "받은 칭찬"
          : "아직 없음"
      }
    />
  );

  // 내전 평균 지표 여섯 칸. 보통은 카드 아래 전체 폭 줄에 두지만, 화면이 820px 보다 높으면
  // 에서는 왼쪽 열로 올려 승률·평판과 함께 쌓는다 — 카드가 늘어난 높이를 빈 칸이 아니라
  // 내용으로 채운다(2026-10-06 운영자 제보: 고해상도에서 매물 카드가 비어 보임).
  // 칸 이름에 "평균"을 붙인다 — "피해량 21,450"이 누적처럼 읽혔다(2026-11-02 운영자 요청).
  // 내전 승률·평판은 평균이 아니라 그대로 둔다.
  const metricCells = (
    <>
      <StatCell
        large
        label="평균 KDA"
        value={kdaRatio ?? "—"}
        sub={kda ? `${kda.kills}/${kda.deaths}/${kda.assists}` : undefined}
        valueClassName={
          kda && kda.deaths > 0 && (kda.kills + kda.assists) / kda.deaths >= 3
            ? "text-accent-gold"
            : undefined
        }
      />
      <StatCell
        large
        label="평균 킬관여"
        value={
          kda?.killParticipation != null ? `${kda.killParticipation}%` : "—"
        }
      />
      <StatCell
        large
        label="평균 피해량"
        value={kda?.damage != null ? kda.damage.toLocaleString() : "—"}
      />
      <StatCell large label="평균 CS" value={kda?.cs != null ? kda.cs : "—"} />
      <StatCell
        large
        label="평균 시야"
        value={kda?.vision != null ? kda.vision : "—"}
      />
      <StatCell
        large
        label="평균 골드"
        value={kda?.gold != null ? kda.gold.toLocaleString() : "—"}
      />
    </>
  );
  // ── 배그 방의 칸들 ──
  // 첫 칸은 편성 등급(롤의 내전 승률 자리). 자동 밸런스·경매가 이 값으로 실력을 본다.
  const pubgTierCell = (
    <StatCell
      large
      label="편성 등급"
      value={pubgTierLabel(pubg?.nexusTier)}
      sub={
        pubg?.nexusScore != null
          ? `${pubg.nexusScore}점${
              pubg.nexusTierSource === "SELF"
                ? " · 본인 신고"
                : pubg.nexusTierSource === "ADMIN"
                  ? " · 운영자 확인"
                  : " · 자동 산정"
            }`
          : "점수 없음"
      }
      valueClassName={pubg?.nexusTier ? "text-accent-primary" : undefined}
    />
  );
  const pubgMetricCells = (
    <>
      <StatCell large label="공식 랭크" value={pubg?.pubgTier ?? "—"} />
      <StatCell
        large
        label="플랫폼"
        value={
          pubg?.lastMatchShard
            ? PUBG_PLATFORM_LABELS[pubg.lastMatchShard].short
            : "—"
        }
      />
      <StatCell
        large
        label="배틀로얄 내전"
        value={pubgSummary ? `${pubgSummary.scrimCount}회` : "—"}
      />
      <StatCell
        large
        label="평균 순위"
        value={
          pubgSummary?.averageScrimRank != null
            ? `${pubgSummary.averageScrimRank}위`
            : "—"
        }
      />
      <StatCell
        large
        label="라운드당 팀 킬"
        value={pubgSummary?.averageKillsPerRound ?? "—"}
      />
      <StatCell
        large
        label="킬내기"
        value={
          pubgSummary && pubgSummary.killMatchCount > 0
            ? `${pubgSummary.killMatchWins}승`
            : "—"
        }
        sub={
          pubgSummary && pubgSummary.killMatchCount > 0
            ? `${pubgSummary.killMatchCount}회 참가`
            : undefined
        }
      />
    </>
  );
  // 게임에 따라 고른 칸 — 아래 그리는 곳은 이 둘만 쓴다
  const leadCell = isLol ? winRateCell : pubgTierCell;
  const gameMetricCells = isLol ? metricCells : pubgMetricCells;

  // 벽킬내기는 킬내기 승패 집계에서 빠지므로 참가 횟수에는 따로 더한다
  const pubgPlayed = pubgSummary
    ? pubgSummary.scrimCount +
      pubgSummary.killMatchCount +
      (pubgSummary.coopKillMatchCount ?? 0)
    : 0;
  const recordCaption = !isLol ? (
    <>{pubgPlayed > 0 ? `내전 ${pubgPlayed}회 참가` : "내전 기록 없음"}</>
  ) : (
    <>
      {/*
        판수는 KDA 집계 판수(스탯이 수집된 판)가 아니라 사이트에 저장된
        내전 전체 승패로 보여준다(2026-10-01 운영자 요청).
      */}
      {games > 0
        ? `내전 ${stats!.wins}승 ${stats!.losses}패 · 승률 ${Math.round(stats!.winRate)}%`
        : "내전 기록 없음"}
      {/*
        아래 지표는 스탯이 수집된 판만의 평균이다(토너먼트 코드 없는 판은
        기록이 없다). 전체 판수와 다르면 몇 판 기준인지 밝힌다.
      */}
      {kda && kda.games !== games && (
        <span className="text-text-muted"> · 지표는 {kda.games}판 기준</span>
      )}
    </>
  );

  return (
    // 카드가 세로로 늘어나면 위 행(선수 정보·라인 줄)이 그 높이를 가져가고, 아래 지표 줄은
    // 제 높이를 유지한다. 라인 줄은 flex-1 이라 늘어난 높이를 다섯 줄이 나눠 갖는다.
    <div className="flex flex-1 flex-col">
      {/*
        ── 맨 위: 카운트다운 머리 띠 ──
        예전엔 카드 오른쪽에 76px 열을 혼자 차지했다. 카드 위 줄로 올렸더니 선수 정보와
        붙어 답답해서(2026-11-02 운영자 요청) 배경·구분선이 있는 머리 띠로 떼어 낸다.
        [현재 매물] ━━━ 줄어드는 막대 ━━━ [⏱ 25초] — 멀리서도 남은 시간이 보인다.
      */}
      <div className="flex items-center gap-4 border-b border-bg-tertiary bg-bg-tertiary/25 px-5 py-2.5 [@media(max-height:999px)]:py-2">
        <Badge
          variant="primary"
          className="flex-shrink-0 px-2 py-0.5 text-[11px]"
        >
          현재 매물
        </Badge>
        <div className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-bg-tertiary">
          <div
            className={cn(
              "h-full rounded-full transition-[width] duration-1000 ease-linear",
              isUrgent
                ? "bg-accent-danger"
                : timeLeft <= 10
                  ? "bg-accent-warning"
                  : "bg-accent-primary",
            )}
            style={{ width: `${timerRatio * 100}%` }}
          />
        </div>
        {yuchalCount > 0 && (
          <div className="flex flex-shrink-0 items-center gap-1 text-xs font-medium text-accent-warning">
            <AlertTriangle className="h-3 w-3" />
            유찰 {yuchalCount}회
          </div>
        )}
        <div className="flex flex-shrink-0 items-center gap-1.5">
          <Timer
            className={cn(
              "h-5 w-5",
              isUrgent ? "text-accent-danger" : "text-text-tertiary",
            )}
          />
          <span
            className={cn(
              "min-w-[2ch] text-right text-[32px] font-black leading-none tabular-nums transition-[text-shadow] duration-200",
              isUrgent
                ? "animate-pulse text-accent-danger [text-shadow:0_0_22px_rgba(239,68,68,0.8),0_0_8px_rgba(239,68,68,0.6)]"
                : "text-text-primary",
            )}
          >
            {timeLeft}
          </span>
          <span className="self-end pb-0.5 text-sm font-semibold text-text-tertiary">
            초
          </span>
        </div>
      </div>

      <div className="grid flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] grid-rows-[minmax(0,1fr)_auto] gap-x-5 gap-y-3 px-5 pb-4 pt-3.5 [@media(min-height:821px)]:grid-rows-[minmax(0,1fr)] [@media(min-height:821px)_and_(max-height:999px)]:pb-3 [@media(min-height:821px)_and_(max-height:999px)]:pt-3">
        {/*
        ── 왼쪽: 누구인가 ──
        좌우 두 단은 그리드 행 높이(둘 중 큰 쪽)에 맞춰 늘어난다. 왼쪽은 위아래로
        벌리고(승률·평판이 바닥에 붙음), 오른쪽은 라인 줄이 나눠 채워 두 단의
        윗선·아랫선을 맞춘다(2026-10-01 운영자 요청).
      */}
        <div className="flex min-w-0 flex-col gap-2.5 [@media(min-height:1000px)]:gap-3.5">
          <div className="flex items-center gap-3">
            <Avatar
              src={player.avatar}
              alt={player.username}
              fallback={player.username[0]}
              size="lg"
              className="flex-shrink-0 ring-2 ring-accent-primary/60"
            />
            <div className="min-w-0">
              {/* "현재 매물" 배지는 타이머 줄로 옮겼다 — 이 줄은 클랜이 있을 때만 */}
              {profile?.clan && (
                <div className="mb-0.5 flex items-center gap-1.5">
                  <span
                    className="truncate rounded bg-bg-tertiary px-1.5 py-0.5 text-[10px] font-semibold text-text-secondary"
                    title={`클랜 ${profile.clan.name}`}
                  >
                    {profile.clan.tag ? `[${profile.clan.tag}] ` : ""}
                    {profile.clan.name}
                  </span>
                </div>
              )}
              <h2 className="truncate text-2xl font-bold leading-tight text-text-primary [@media(min-height:900px)]:text-[28px] [@media(min-height:1000px)]:text-[34px]">
                {player.username}
              </h2>
              {/* 배그는 인게임 닉네임으로 서로를 알아본다 */}
              {!isLol && pubg && (
                <p className="truncate text-xs text-text-tertiary">
                  {pubg.playerName}
                  <span className="text-text-muted">
                    {" · "}
                    {pubg.lastMatchShard
                      ? PUBG_PLATFORM_LABELS[pubg.lastMatchShard].long
                      : "플랫폼 미확인"}
                  </span>
                </p>
              )}
              {isLol && riot && (
                <p className="truncate text-xs text-text-tertiary">
                  {riot.gameName}
                  <span className="text-text-muted">#{riot.tagLine}</span>
                </p>
              )}
            </div>
          </div>

          {isLol && (
            <>
              {/* 현재 티어 + 최고 티어 */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <TierBadge
                  tier={riot?.tier ?? player.tier}
                  rank={riot?.rank ?? player.rank}
                  size="sm"
                />
                {riot &&
                  !APEX_TIERS.has(riot.tier) &&
                  riot.tier !== "UNRANKED" && (
                    <span className="text-xs tabular-nums text-text-secondary">
                      {riot.lp}LP
                    </span>
                  )}
                {riot?.peakTier && (
                  <span className="text-xs text-text-tertiary">
                    최고{" "}
                    <span
                      className={cn(
                        "font-semibold",
                        getTierColor(riot.peakTier),
                      )}
                    >
                      {tierText(riot.peakTier, riot.peakRank, riot.peakLp)}
                    </span>
                  </span>
                )}
              </div>

              {/* 주/부라인 */}
              {(mainRole || subRole) && (
                <div className="flex items-center gap-3 text-xs">
                  {mainRole && (
                    <span className="flex items-center gap-1 font-semibold text-text-primary">
                      <span className="text-[10px] font-medium text-text-tertiary">
                        주
                      </span>
                      <PositionIcon position={mainRole} className="!h-4 !w-4" />
                      {POSITION_LABELS[mainRole] ?? mainRole}
                    </span>
                  )}
                  {subRole && subRole !== mainRole && (
                    <span className="flex items-center gap-1 text-text-secondary">
                      <span className="text-[10px] font-medium text-text-tertiary">
                        부
                      </span>
                      <PositionIcon
                        position={subRole}
                        className="!h-4 !w-4"
                        opacity={0.7}
                      />
                      {POSITION_LABELS[subRole] ?? subRole}
                    </span>
                  )}
                </div>
              )}
            </>
          )}

          {/*
          내전 승률 + 평판은 왼쪽 열 바닥에 붙인다. 낮은 화면(820px 이하)에선 아래 지표
          줄로 옮기고, 그보다 높으면(821px 이상) 반대로 아래 지표 여섯 칸을 여기로 올린다.
          기준이 1000px 이면 FHD 브라우저(뷰포트 약 940px)가 아래 줄 배치로 떨어져
          라인 다섯 줄이 눌렸다(2026-11-02 운영자 제보). 카운트다운이 카드 위 줄로
          올라온 뒤로는 820~900px 도 아래 줄 배치로는 입찰 현황 줄이 가려져 821px 까지 내렸다.
        */}
          <div className="mt-auto [@media(max-height:820px)]:hidden">
            <p className="mb-1 hidden text-[10px] font-medium text-text-tertiary [@media(min-height:821px)]:block [@media(min-height:821px)_and_(max-height:999px)]:mb-0.5">
              {recordCaption}
            </p>
            {/*
            821px 이상에서는 여덟 칸(승률·평판·KDA·킬관여·피해량·CS·시야·골드)을 네 칸씩
            두 줄로 놓는다. 두 칸씩이면 네 줄이 되어 카드가 넘치고 입찰 패널이 밀려난다
            (1010px 에서도 118px 넘쳤다).
            auto-rows-fr: 승률·평판만 보조 줄이 있어 줄마다 칸 높이가 달랐다 —
            모든 줄을 가장 높은 줄에 맞춘다(2026-11-02 운영자 제보).
          */}
            <div className="grid auto-rows-fr grid-cols-2 gap-2 [@media(min-height:821px)_and_(max-height:999px)]:gap-1.5 [@media(min-height:821px)]:grid-cols-4">
              {leadCell}
              {reputationCell}
              <div className="hidden [@media(min-height:821px)]:contents">
                {gameMetricCells}
              </div>
            </div>
          </div>
        </div>

        {/* ── 오른쪽: 라인별 티어·선호 챔피언 ── */}
        <div className="flex min-w-0 flex-col">
          {/*
            배그에는 라인이 없어 이 열이 비어 있었다. 경매에서 가장 먼저 보는 값인
            편성 등급을 크게 적고, 그 근거(점수·공식 랭크)를 아래에 둔다.
          */}
          {!isLol && (
            <div className="flex flex-1 flex-col items-center justify-center gap-1 rounded-md bg-bg-tertiary/40 px-3 py-4 text-center">
              <span className="text-[11px] font-medium text-text-tertiary">
                편성 등급
              </span>
              <span
                className={cn(
                  "whitespace-nowrap text-4xl font-black leading-none [@media(min-height:900px)]:text-5xl",
                  pubg?.nexusTier ? "text-accent-primary" : "text-text-muted",
                )}
              >
                {pubgTierLabel(pubg?.nexusTier)}
              </span>
              <span className="mt-1 whitespace-nowrap text-xs text-text-secondary">
                {pubg?.nexusScore != null
                  ? `편성 점수 ${pubg.nexusScore}점`
                  : "아직 점수가 없습니다"}
                {pubg?.pubgTier ? ` · 공식 ${pubg.pubgTier}` : ""}
              </span>
            </div>
          )}
          {isLol && (
            <div className="flex flex-1 flex-col gap-1">
              {roleRows.length === 0 && (
                <p className="py-2 text-xs text-text-muted">
                  라인·선호 픽 정보 없음
                </p>
              )}
              {roleRows.map((row) => (
                <div
                  key={row.role}
                  className={cn(
                    "flex flex-1 items-center gap-2 rounded-md px-2 py-1",
                    row.kind === "main"
                      ? "bg-accent-primary/10"
                      : "bg-bg-tertiary/40",
                    // 화면이 낮으면(배율 125% 등) 주·부 외 라인은 접는다.
                    row.kind === "other" && "[@media(max-height:820px)]:hidden",
                  )}
                >
                  <span className="flex w-[64px] flex-shrink-0 items-center gap-1 text-xs font-semibold text-text-secondary [@media(min-height:821px)]:w-[76px] [@media(min-height:821px)]:text-sm">
                    <PositionIcon
                      position={row.role}
                      className="!h-3.5 !w-3.5"
                      opacity={row.kind === "other" ? 0.6 : 1}
                    />
                    {POSITION_LABELS[row.role] ?? row.role}
                  </span>
                  <span
                    className={cn(
                      "w-[92px] flex-shrink-0 truncate text-[11px] font-bold [@media(min-height:821px)]:text-[13px]",
                      row.roleTier
                        ? getTierColor(row.roleTier.tier)
                        : "text-text-muted",
                    )}
                    title="라인별 티어 (본인 입력)"
                  >
                    {row.roleTier
                      ? tierText(
                          row.roleTier.tier,
                          row.roleTier.rank,
                          row.roleTier.lp,
                        )
                      : "—"}
                  </span>
                  {/*
                  라인별 밸런스 점수 — 로비 참가자 카드와 같은 값(소수 한 자리).
                  매물 카드의 "이 라인에서 얼마나 하나"를 숫자 하나로 보여준다(2026-11-02 운영자 요청).
                */}
                  <span
                    className={cn(
                      "w-[42px] flex-shrink-0 rounded px-1 py-0.5 text-center text-[10px] font-bold tabular-nums [@media(min-height:821px)]:text-[11px]",
                      row.balanceScore == null
                        ? "text-text-muted"
                        : row.kind === "main"
                          ? "bg-accent-primary/15 text-accent-primary"
                          : "bg-bg-secondary text-text-secondary",
                    )}
                    title="라인별 밸런스 점수 (자동 밸런스 기준)"
                  >
                    {row.balanceScore != null
                      ? row.balanceScore.toFixed(1)
                      : "—"}
                  </span>
                  <div className="flex min-w-0 items-center gap-1 overflow-hidden">
                    {row.champions.length > 0 ? (
                      row.champions.map((championId, index) => (
                        // 좁은 화면(FHD 배율 125% 등)에선 앞 3개만 — 반쯤 잘린 아이콘을 안 남긴다.
                        <span
                          key={championId}
                          className={cn(index >= 3 && "max-[1700px]:hidden")}
                        >
                          <ChampionIcon
                            championId={championId}
                            size={iconSize}
                          />
                        </span>
                      ))
                    ) : (
                      <span className="text-[11px] text-text-muted">
                        선호 픽 없음
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/*
        ── 아래: 내전 평균 지표 (좌우 컬럼 전체 폭) ──
        오른쪽 라인 목록 밑에 두면 좌우 높이가 어긋나고 칸이 좁았다.
        카드 전체 폭에 한 줄로 깔아 좌우 두 단을 받친다(2026-10-01 운영자 요청).
      */}
        <div className="col-span-2 [@media(min-height:821px)]:hidden">
          <p className="mb-1 text-[10px] font-medium text-text-tertiary">
            {recordCaption}
          </p>
          <div className="grid grid-cols-6 gap-2 [@media(max-height:820px)]:grid-cols-8">
            {gameMetricCells}
            {/* 낮은 화면에서만: 왼쪽에서 옮겨 온 승률·평판 */}
            <div className="hidden [@media(max-height:820px)]:contents">
              {leadCell}
              {reputationCell}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
