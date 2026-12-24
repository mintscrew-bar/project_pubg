"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { getChampionKoreanName } from "@nexus/types";
import {
  getChampionIcon,
  getTierImage,
} from "@/components/matches/match-utils";
import type { SummonerData } from "@/components/matches/match-utils";
import type { RoleRecord } from "@/components/domain/RoleRecordList";
import { Stat, TIER_KO } from "@/components/desktop-shell/records/parts";
import { CHAMPION_ID_TO_KEY } from "@/lib/ddragon-champion-ids";
import { getRoleLabel } from "@/lib/role-icon";
import { cn } from "@/lib/utils";
import {
  RECENT_TAB_LABEL,
  type RecentTab,
  type SummaryStats,
} from "./recent-stats";

interface NexusRanking {
  globalRank?: number | null;
  totalGames: number;
  wins: number;
  losses: number;
  byRole?: RoleRecord[];
}

interface Mastery {
  championId: number;
  championLevel: number;
  championPoints: number;
}

interface SummonerHeaderProps {
  /** 데스크톱 앱 — 「← 전적」·검색창을 첫 줄에 넣고 칸 여섯을 한 줄 고정 높이로 */
  app: boolean;
  summoner: SummonerData;
  /** 솔로 랭크 승률(%) — 페이지가 계산한 값 */
  winRate: number;
  profileIconUrl: string;
  backHref: string;
  nexusProfileHref?: string | null;
  nexusRanking?: NexusRanking | null;
  /** 넥서스 회원인지 — 「기록 부족」/「넥서스 미가입」 구분 */
  isNexusUser: boolean;
  masteryList?: Mastery[] | null;
  /** 게임 중이면 알약에 붙일 글자(「솔로 랭크 · 12분」). null 이면 게임 중 아님 */
  liveText?: string | null;
  /** 「최근 전적 요약」에서 고른 큐의 최근 20판 — 플레이 지표 칸 두 개가 이걸 따른다 */
  recent: { tab: RecentTab; stats: SummaryStats | null; isLoading: boolean };
  /** 앱에서만 — 페이지의 검색창(최근 검색 펼침 포함) */
  searchBox?: ReactNode;
  refreshButton: ReactNode;
}

const tierText = (tier?: string, rank?: string) => {
  if (!tier || tier === "UNRANKED") return "언랭";
  // 마스터 이상은 단계가 없다
  const high = ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(tier);
  return `${TIER_KO[tier] ?? tier}${high ? "" : ` ${rank ?? ""}`}`;
};

const formatPoints = (p: number) =>
  p >= 1_000_000
    ? `${(p / 1_000_000).toFixed(1)}M`
    : p >= 1000
      ? `${Math.round(p / 1000)}K`
      : String(p);

/** 티어 그림 + 한글 티어 + (있으면) 승률 */
function TierValue({
  tier,
  rank,
  rate,
  app,
}: {
  tier?: string;
  rank?: string;
  rate?: number | null;
  /** 앱(본문 1208px, 칸 하나 ~186px) — 승률은 아래 줄로, 그림은 작게 */
  app: boolean;
}) {
  const img = tier && tier !== "UNRANKED" ? getTierImage(tier) : null;
  return (
    <span className="flex min-w-0 items-center gap-2">
      {img && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={img}
          alt=""
          className={
            app ? "h-6 w-6 shrink-0" : "hidden h-7 w-7 shrink-0 sm:block"
          }
        />
      )}
      <span className="truncate">{tierText(tier, rank)}</span>
      {rate != null && !app && (
        <span className="hidden shrink-0 text-[15px] text-accent-primary sm:inline">
          {rate}%
        </span>
      )}
    </span>
  );
}

/**
 * 보조 줄 앞에 붙는 승률 — 폰(640px 미만)과 앱에서. 큰 줄에 두면 티어 이름이
 * 「에메...」로 잘린다(앱 1280×720 에서 칸 하나 ~186px).
 */
function SubRate({ rate, app }: { rate: number; app: boolean }) {
  return (
    <span className={cn("font-bold text-accent-primary", !app && "sm:hidden")}>
      {rate}% ·{" "}
    </span>
  );
}

/**
 * 소환사 전적의 머리 — 앱·웹 공통(시안 B, 2026-12-10).
 * 첫 줄: (앱: ← 전적) · 프로필 아이콘·레벨 · 이름#태그 · 게임 중 · Nexus 프로필 | (앱: 검색) · 새로고침
 * 둘째 줄: 같은 크기 칸 여섯 —
 *   솔로 랭크(티어·승률·LP) · 자유 랭크 · Nexus 내전(랭킹·전적·주 라인) · 최고 숙련도 ·
 *   킬 관여(딜량·딜 비중) · 분당 골드·시야(솔로킬)
 * 랭크와 승률, 내전 랭킹과 주 라인처럼 따로 있던 칸을 합치고, 빈 자리에 최근 20판 플레이 지표를 넣었다.
 * 웹은 폰 2칸 → 640px 3칸 → 1400px 6칸(1280px 6칸에선 「에메랄...」로 잘렸다).
 */
export function SummonerHeader({
  app,
  summoner,
  winRate,
  profileIconUrl,
  backHref,
  nexusProfileHref,
  nexusRanking,
  isNexusUser,
  masteryList,
  liveText,
  recent,
  searchBox,
  refreshButton,
}: SummonerHeaderProps) {
  const ranked = !!summoner.tier && summoner.tier !== "UNRANKED";
  const flex = summoner.flex;
  const flexGames = flex ? flex.wins + flex.losses : 0;
  const flexRanked = !!flex && flex.tier !== "UNRANKED" && flexGames > 0;
  // 숙련도 목록은 점수 순으로 오지만 한 번 더 정렬해 맨 위만 쓴다
  const top = [...(masteryList ?? [])].sort(
    (a, b) => b.championPoints - a.championPoints,
  )[0];
  const topKey = top ? CHAMPION_ID_TO_KEY[top.championId] : undefined;
  // 내전 주 라인 — 가장 많이 선 라인
  const mainRole = [...(nexusRanking?.byRole ?? [])]
    .filter((r) => r.totalGames > 0)
    .sort((a, b) => b.totalGames - a.totalGames)[0];
  const mainRoleLabel = mainRole
    ? (getRoleLabel(mainRole.role) ?? mainRole.role)
    : null;

  // 플레이 지표 — 요약 칸에서 고른 큐 기준. 칸 라벨 옆에 기준을 적는다
  const rs = recent.stats;
  const basis = rs?.games.length
    ? `${RECENT_TAB_LABEL[recent.tab]} ${rs.games.length}판`
    : RECENT_TAB_LABEL[recent.tab];
  const metric = (v: number | undefined, fmt: (n: number) => string) =>
    recent.isLoading ? "…" : v != null ? fmt(v) : "—";
  const noGames = !recent.isLoading && !rs?.games.length;
  const killSub = noGames
    ? "최근 전적 없음"
    : [
        rs?.damagePerMin != null && `분당 딜량 ${Math.round(rs.damagePerMin)}`,
        rs?.teamDamageShare != null &&
          `팀 딜 ${Math.round(rs.teamDamageShare)}%`,
      ]
        .filter(Boolean)
        .join(" · ") ||
      (recent.tab === "nexus" && !recent.isLoading ? "내전 기록엔 없음" : "");
  const goldSub = noGames
    ? "최근 전적 없음"
    : rs?.soloKillsPerGame != null
      ? `솔로킬 판당 ${rs.soloKillsPerGame.toFixed(1)}`
      : recent.tab === "nexus" && !recent.isLoading
        ? "내전 기록엔 없음"
        : "";
  const basisLabel = (name: string) => (
    <>
      {name}
      <span className="ml-1.5 font-medium text-text-muted/70">{basis}</span>
    </>
  );
  // 큰 숫자 — 폰 2칸·앱(칸 ~186px)에선 한 단계 줄인다
  const valueSize = app ? "text-lg" : "text-lg sm:text-[22px]";

  return (
    <div data-summoner-header className="flex flex-col gap-3">
      <div className={cn("flex items-center gap-3 sm:gap-4", app && "h-14")}>
        {app && (
          <Link
            href={backHref}
            className="inline-flex shrink-0 items-center gap-1 text-sm text-text-secondary transition-colors hover:text-text-primary"
          >
            <ArrowLeft className="h-4 w-4" />
            전적
          </Link>
        )}
        <div className="relative shrink-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={profileIconUrl}
            alt=""
            className={cn(
              "rounded-lg border-2 border-accent-primary object-cover",
              app ? "h-12 w-12" : "h-12 w-12 sm:h-16 sm:w-16",
            )}
          />
          <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 rounded-full bg-bg-elevated px-1.5 text-[10px] font-bold tabular-nums text-text-primary">
            {summoner.summonerLevel}
          </span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          <h1 className="min-w-0 truncate text-xl font-extrabold text-text-primary sm:text-2xl">
            {summoner.gameName}
            <span className="text-text-muted">#{summoner.tagLine}</span>
          </h1>
          {liveText != null && (
            <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-accent-danger/15 px-2.5 py-1 text-xs font-bold text-accent-danger">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-danger" />
              게임 중{liveText ? ` · ${liveText}` : ""}
            </span>
          )}
          {nexusProfileHref && (
            <Link
              href={nexusProfileHref}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-sm text-accent-primary hover:text-accent-hover"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              DROP.ing 프로필
            </Link>
          )}
        </div>
        <div
          className={cn(
            "ml-auto flex shrink-0 items-center gap-2",
            app && "w-[480px]",
          )}
        >
          {app && searchBox}
          {refreshButton}
        </div>
      </div>

      <div
        className={cn(
          "grid",
          app
            ? "h-[96px] grid-cols-6 gap-3"
            : "grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 min-[1400px]:grid-cols-6 [&>*]:min-h-[88px]",
        )}
      >
        <Stat
          label="솔로 랭크"
          value={
            <TierValue
              app={app}
              tier={summoner.tier}
              rank={summoner.rank}
              rate={ranked ? winRate : null}
            />
          }
          valueClassName={valueSize}
          sub={
            ranked ? (
              <>
                <SubRate rate={winRate} app={app} />
                {summoner.leaguePoints ?? 0} LP · {summoner.wins ?? 0}승{" "}
                {summoner.losses ?? 0}패
              </>
            ) : (
              "배치 전"
            )
          }
        />
        <Stat
          label="자유 랭크"
          value={
            <TierValue
              app={app}
              tier={flex?.tier}
              rank={flex?.rank}
              rate={
                flexRanked ? Math.round((flex!.wins / flexGames) * 100) : null
              }
            />
          }
          valueClassName={valueSize}
          sub={
            flexRanked ? (
              <>
                <SubRate
                  rate={Math.round((flex!.wins / flexGames) * 100)}
                  app={app}
                />
                {flex!.wins}승 {flex!.losses}패
              </>
            ) : (
              "배치 전"
            )
          }
        />
        <Stat
          label="DROP.ing 내전"
          value={nexusRanking?.globalRank ? `#${nexusRanking.globalRank}` : "—"}
          valueClassName={cn(
            valueSize,
            nexusRanking?.globalRank && "text-accent-primary",
          )}
          sub={
            nexusRanking
              ? `${nexusRanking.totalGames}전 ${nexusRanking.wins}승 ${nexusRanking.losses}패${
                  mainRoleLabel ? ` · 주 라인 ${mainRoleLabel}` : ""
                }`
              : isNexusUser
                ? "기록 부족"
                : "DROP.ing 미가입"
          }
        />
        <Stat
          label="최고 숙련도"
          value={
            topKey ? (
              <span className="flex min-w-0 items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={getChampionIcon(topKey)}
                  alt=""
                  className="h-6 w-6 shrink-0 rounded-full sm:h-7 sm:w-7"
                />
                <span className="truncate">
                  {getChampionKoreanName(topKey)}
                </span>
              </span>
            ) : (
              "—"
            )
          }
          valueClassName={valueSize}
          sub={
            top
              ? `${top.championLevel}레벨 · ${formatPoints(top.championPoints)}점`
              : ""
          }
        />
        <Stat
          label={basisLabel("킬 관여")}
          value={metric(rs?.killParticipation, (v) => `${Math.round(v)}%`)}
          valueClassName={valueSize}
          sub={killSub}
        />
        <Stat
          label="분당 골드 · 시야"
          value={
            recent.isLoading || rs?.goldPerMin == null ? (
              metric(rs?.goldPerMin, String)
            ) : (
              <>
                {Math.round(rs.goldPerMin)}
                {rs.visionPerMin != null && (
                  <span className="text-[15px] text-text-secondary">
                    {" "}
                    · {rs.visionPerMin.toFixed(2)}
                  </span>
                )}
              </>
            )
          }
          valueClassName={valueSize}
          sub={goldSub}
        />
      </div>
    </div>
  );
}
