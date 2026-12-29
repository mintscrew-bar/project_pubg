"use client";

import Image from "next/image";
import { createPortal } from "react-dom";
import {
  Activity,
  ArrowRight,
  ThumbsUp,
  TrendingUp,
  Users,
} from "lucide-react";
import {
  commendationTagLabel,
  type CommendationSummary,
} from "@/lib/commendation";
import { useQuery } from "@tanstack/react-query";
import { pubgApi, userApi } from "@/lib/api-client";
import { PubgAbilityHexagon } from "@/components/pubg/PubgAbilityHexagon";
import { pubgStatTiles } from "@/components/pubg/pubgStatTiles";
import { PubgTierTag } from "@/components/pubg/PubgTierTag";
import {
  ChampionIcon,
  PositionIcon,
  POSITION_LABELS,
} from "@/app/[game]/tournaments/[id]/lobby/_components/icons";
import { RoleTierBadges } from "@/components/domain/RoleTierBadges";
import { RoleBalanceScores } from "@/components/domain/RoleBalanceScores";
import { useCurrentGame } from "@/hooks/useCurrentGame";
import { PUBG_PLATFORM_LABELS } from "@nexus/types";
import {
  findCosmetic,
  useCosmeticCatalog,
} from "@/components/cosmetics/catalog";
import { CosmeticEffect } from "@/components/cosmetics/effects";
import { LiveBanner } from "@/components/cosmetics/live-banner";
import { AvatarDecoration } from "@/components/cosmetics/avatar-effects";
import { useCosmeticLoadouts } from "@/components/cosmetics/useCosmeticLoadouts";
import { UserName } from "@/components/cosmetics/UserName";

interface PlayerHoverCardProps {
  userId: string;
  anchorRect: DOMRect;
  onOpenProfile: (userId: string) => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}

/** 호버 창에는 세부 스탯 12칸 중 여섯 칸만 — 나머지는 프로필에서 */
const HOVER_TILES = [
  "승률",
  "Top 10",
  "평균 순위",
  "평균 킬",
  "헤드샷",
  "평균 생존",
];

const ACCENT = "#667EEA"; // 사이트 메인 accent (로고 인디고)

const TIER_COLOR: Record<string, string> = {
  CHALLENGER: "#F59E0B",
  GRANDMASTER: "#F43F5E",
  MASTER: "#A855F7",
  DIAMOND: "#22D3EE",
  PLATINUM: "#2DD4BF",
  EMERALD: "#10B981",
  GOLD: "#EAB308",
  SILVER: "#94A3B8",
  BRONZE: "#F97316",
  IRON: "#78716C",
};

const TIER_KO: Record<string, string> = {
  CHALLENGER: "챌린저",
  GRANDMASTER: "그랜드마스터",
  MASTER: "마스터",
  DIAMOND: "다이아몬드",
  PLATINUM: "플래티넘",
  EMERALD: "에메랄드",
  GOLD: "골드",
  SILVER: "실버",
  BRONZE: "브론즈",
  IRON: "아이언",
};

function formatOne(value: number) {
  return value.toFixed(1).replace(/\.0$/, "");
}

function WinRateStatCard({ wins, losses }: { wins: number; losses: number }) {
  const total = wins + losses;
  const rate = total > 0 ? Math.round((wins / total) * 100) : 0;
  const tone =
    total === 0
      ? { text: "text-text-muted" }
      : rate >= 60
        ? { text: "text-accent-success" }
        : rate >= 50
          ? { text: "text-accent-info" }
          : { text: "text-accent-danger" };

  return (
    <section className="flex min-h-[96px] flex-col rounded-xl border border-bg-tertiary bg-bg-secondary p-3">
      <div className="flex h-4 items-center justify-between">
        <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-text-tertiary">
          <TrendingUp className="h-3.5 w-3.5" />
          승률
        </div>
        <span className="text-[10px] text-text-muted">
          {total > 0 ? `${total}게임` : "전적 없음"}
        </span>
      </div>

      <p
        className={`mt-3 text-center text-[30px] font-black leading-none tracking-[-0.01em] ${tone.text}`}
      >
        {total > 0 ? `${rate}%` : "-"}
      </p>
      <p className="mt-2 text-center text-[11px] font-bold leading-none text-text-secondary">
        {total > 0 ? (
          <>
            {wins}승 <span className="text-text-muted">{losses}패</span>
          </>
        ) : (
          "전적 없음"
        )}
      </p>
    </section>
  );
}

function KdaStatCard({
  kda,
}: {
  kda: {
    kills: number;
    deaths: number;
    assists: number;
    games?: number;
  } | null;
}) {
  const ratio = kda
    ? (kda.kills + kda.assists) / Math.max(kda.deaths, 1)
    : null;

  return (
    <section className="flex min-h-[96px] flex-col rounded-xl border border-bg-tertiary bg-bg-secondary p-3">
      <div className="flex h-4 items-center justify-between">
        <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-text-tertiary">
          <Activity className="h-3.5 w-3.5" />
          KDA
        </div>
        <span className="text-[10px] font-bold leading-none text-accent-success">
          평균
        </span>
      </div>

      <p className="mt-3 text-center text-[30px] font-black leading-none tracking-[-0.01em] text-text-primary">
        {ratio ? ratio.toFixed(2) : "-"}
      </p>
      <p className="mt-2 text-center text-[11px] font-bold leading-none text-text-secondary">
        {kda ? (
          <>
            {formatOne(kda.kills)} /{" "}
            <span className="text-accent-danger">{formatOne(kda.deaths)}</span>{" "}
            / {formatOne(kda.assists)}
          </>
        ) : (
          "기록 없음"
        )}
      </p>
      {kda?.games ? (
        <p className="mt-1 text-[10px] text-text-muted">{kda.games}게임 기준</p>
      ) : null}
    </section>
  );
}

/**
 * 평판 — 경기 뒤 함께 뛴 사람들에게 받은 칭찬 수와 많이 받은 태그(최대 3개).
 * 예전 별점(신뢰도)은 아무도 남기지 않아(2026-11 실측 0건) 칭찬으로 바꿨다.
 */
function ReputationStatCard({
  commendations,
}: {
  commendations?: CommendationSummary | null;
}) {
  const total = commendations?.total ?? 0;
  const topTags = (commendations?.topTags ?? []).slice(0, 3);
  return (
    <section className="rounded-xl border border-bg-tertiary bg-bg-secondary p-3">
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-text-tertiary">
          <ThumbsUp className="h-3.5 w-3.5" />
          받은 칭찬
        </div>
        <span className="text-base font-black text-text-primary">
          {total > 0 ? `${total}회` : "—"}
        </span>
      </div>

      {topTags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {topTags.map(({ tag, count }) => (
            <span
              key={tag}
              className="rounded-full bg-accent-primary/15 px-2 py-0.5 text-[11px] font-semibold text-accent-primary"
            >
              {commendationTagLabel(tag)} {count}
            </span>
          ))}
        </div>
      ) : (
        <p className="text-sm font-semibold text-text-tertiary">
          {total > 0
            ? "태그 없이 받은 칭찬만 있습니다"
            : "아직 받은 칭찬이 없습니다"}
        </p>
      )}
    </section>
  );
}

function CardSkeleton() {
  return (
    <div className="animate-pulse space-y-3 p-4">
      <div className="flex gap-3">
        <div className="h-16 w-16 rounded-full bg-bg-tertiary" />
        <div className="flex-1 space-y-2 pt-1">
          <div className="h-3 w-28 rounded-full bg-bg-tertiary" />
          <div className="h-2.5 w-20 rounded-full bg-bg-tertiary" />
          <div className="h-2.5 w-24 rounded-full bg-bg-tertiary" />
        </div>
      </div>
      <div className="h-24 rounded-xl bg-bg-tertiary" />
      <div className="h-20 rounded-xl bg-bg-tertiary" />
    </div>
  );
}

export function PlayerHoverCard({
  userId,
  anchorRect,
  onOpenProfile,
  onMouseEnter,
  onMouseLeave,
}: PlayerHoverCardProps) {
  // 보고 있는 화면의 게임 데이터만 받는다. 배그 로비에서 솔랭 티어가 뜨면 안 된다.
  const currentGame = useCurrentGame();
  const { data, isLoading } = useQuery({
    queryKey: ["hoverProfile", userId, currentGame],
    queryFn: () => userApi.getHoverProfile(userId, currentGame),
    staleTime: 10 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    enabled: Boolean(userId),
  });
  // 배그 공식 시즌 지표(평균 딜량·KDA·생존 시간). 전적 응답에 함께 실려 오고,
  // 프로필·전적 화면과 같은 키를 써서 한 번 받은 값은 다시 받지 않는다.
  // 전적을 비공개로 둔 사람은 403 이라 다시 시도하지 않는다.
  const { data: pubgHistory } = useQuery({
    queryKey: ["pubgHistory", userId],
    queryFn: () => pubgApi.getHistory(userId),
    staleTime: 5 * 60 * 1000,
    retry: false,
    enabled: Boolean(userId) && currentGame === "PUBG",
  });
  // 장착한 꾸미기 — 카드 장식은 헤더 뒤 무대로, 아바타 장식은 사진 둘레에 (Task 22)
  // 관리자가 추가한 상품의 그림 정의가 들어오면 다시 그린다
  useCosmeticCatalog();
  const loadouts = useCosmeticLoadouts([userId]);
  const cardItem = findCosmetic(loadouts[userId]?.CARD_FRAME);
  const cardFx = cardItem?.effect;
  const cardVideo = cardItem?.cardVideo;
  const avatarFx = findCosmetic(loadouts[userId]?.AVATAR_FRAME)?.avatarEffect;

  const TOOLTIP_OFFSET = 8;
  const isMobileScreen = window.innerWidth < 640;
  const TOOLTIP_W = isMobileScreen
    ? Math.min(300, window.innerWidth - 16)
    : 300;
  // 배그 창은 능력치 6각형이 들어가 더 길다
  const TOOLTIP_H = currentGame === "PUBG" ? 580 : 468;
  const spaceOnRight = window.innerWidth - anchorRect.right;
  const rawLeft =
    spaceOnRight >= TOOLTIP_W + TOOLTIP_OFFSET
      ? anchorRect.right + TOOLTIP_OFFSET
      : anchorRect.left - TOOLTIP_W - TOOLTIP_OFFSET;
  const left = Math.max(
    8,
    Math.min(rawLeft, window.innerWidth - TOOLTIP_W - 8),
  );
  const top = Math.max(
    8,
    Math.min(anchorRect.top, window.innerHeight - TOOLTIP_H - 8),
  );

  const isActualBot = data ? /^testbot_\d+$/.test(data.username) : false;
  const riot = data?.riotAccount ?? null;
  const pubg = data?.pubgAccount ?? null;
  // 내전 기록 요약(모든 모드 합) — 전적 응답에 실려 온다. 비공개면 없다
  const scrimStats = pubgHistory?.stats?.ALL ?? null;

  const champions = [...(riot?.championPreferences ?? [])].sort(
    (a, b) => a.order - b.order,
  );
  const mainRole = riot?.mainRole ?? null;
  const subRole = riot?.subRole ?? null;

  const champsByRole: Record<string, string[]> = {};
  for (const cp of champions) {
    if (!champsByRole[cp.role]) champsByRole[cp.role] = [];
    champsByRole[cp.role].push(cp.championId);
  }

  // 주/부 우선, 나머지는 뒤에
  const rolesToShow: string[] = [];
  if (mainRole) rolesToShow.push(mainRole);
  if (subRole && subRole !== mainRole) rolesToShow.push(subRole);
  for (const role of Object.keys(champsByRole)) {
    if (!rolesToShow.includes(role)) rolesToShow.push(role);
  }

  const isPubg = currentGame === "PUBG";
  // 배그 세 칸 — 편성 점수는 운영자(관리자·부운영자)에게만 실려 와서 그때만 앞에 붙는다
  const pubgCells = [
    ...(pubg?.nexusScore != null
      ? [{ label: "편성 점수", value: String(pubg.nexusScore), own: true }]
      : []),
    {
      label: "판",
      value: scrimStats?.games ? String(scrimStats.games) : "–",
      own: false,
    },
    {
      label: "KDA",
      value: scrimStats?.kda != null ? scrimStats.kda.toFixed(2) : "–",
      own: false,
    },
    {
      label: "평딜",
      value:
        scrimStats?.averageDamage != null
          ? String(scrimStats.averageDamage)
          : "–",
      own: false,
    },
  ];

  const hasChampions = champions.length > 0;
  const isApexTier =
    riot?.tier && ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(riot.tier);
  const hasTier = riot?.tier && riot.tier !== "UNRANKED";

  return createPortal(
    <div
      className="fixed z-[9999] max-h-[calc(100vh-16px)] overflow-y-auto rounded-none border border-accent-primary/40 bg-bg-primary text-text-primary shadow-[0_32px_70px_rgba(0,0,0,0.30)] animate-fade-in dark:shadow-[0_32px_70px_rgba(0,0,0,0.82)]"
      style={{
        left,
        top,
        width: TOOLTIP_W,
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {isLoading ? (
        <CardSkeleton />
      ) : data ? (
        <>
          {/* ── 헤더: 아바타 + 이름 + 티어 ── */}
          {/* 아바타 장식(왕관·고양이 귀 등)은 사진 위로 솟아서, 장착했으면 위 여백을 더 둔다 */}
          <div
            className={`relative overflow-hidden px-4 pb-3 ${avatarFx ? "pt-7" : "pt-4"}`}
          >
            {/* 카드 장식 — 헤더 뒤에 깔고, 글자가 묻히지 않게 글자 쪽은 바탕색으로 눌러 둔다 */}
            {(cardFx || cardVideo) && (
              <>
                {cardVideo && <LiveBanner code={cardVideo} />}
                {cardFx && <CosmeticEffect code={cardFx} px={2.5} />}
                {/* 아바타 자리(왼쪽 30%)는 그대로 보이고, 이름이 시작되는 곳부터는 거의 가린다 */}
                <div
                  className="cfx-deco pointer-events-none absolute inset-0"
                  style={{
                    background:
                      "linear-gradient(90deg, rgb(var(--color-bg-primary) / 0.05) 0%, rgb(var(--color-bg-primary) / 0.15) 22%, rgb(var(--color-bg-primary) / 0.82) 36%, rgb(var(--color-bg-primary) / 0.9) 100%)",
                  }}
                />
              </>
            )}
            <div className="relative z-10 flex items-start gap-3">
              {/* 아바타 — 원형 + 티어 링, 장착한 아바타 장식을 둘레에 */}
              <AvatarDecoration code={avatarFx} size={64}>
                <div
                  className="relative h-16 w-16 flex-shrink-0 overflow-hidden rounded-full bg-bg-tertiary"
                  style={{
                    border: `2px solid ${hasTier ? ACCENT + "88" : "rgb(var(--color-bg-elevated))"}`,
                  }}
                >
                  {data.avatar ? (
                    <Image
                      src={data.avatar}
                      alt={data.username}
                      fill
                      className="object-cover"
                      unoptimized
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-bg-tertiary">
                      <Users className="h-8 w-8 text-text-tertiary" />
                    </div>
                  )}
                </div>
              </AvatarDecoration>

              {/* 이름 + 클랜 + 티어 */}
              <div className="min-w-0 flex-1 pt-0.5">
                {/* 디스코드 닉네임 (메인) + 클랜 태그 */}
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-sm font-black leading-tight text-text-primary">
                    <UserName
                      styleCode={loadouts[userId]?.NAME_STYLE ?? null}
                      tint={loadouts[userId]?.nameTint}
                    >
                      {data.username}
                    </UserName>
                  </p>
                  {(data.streamerProfiles ?? []).length > 0 && (
                    <span className="shrink-0 rounded-md bg-yellow-400/15 px-1.5 py-0.5 text-[10px] font-black leading-none text-yellow-700 dark:text-yellow-300">
                      streamer
                    </span>
                  )}
                  {data.clan?.tag && (
                    <span className="shrink-0 bg-accent-primary/15 px-1.5 py-0.5 text-[10px] font-black leading-none text-accent-primary">
                      {data.clan.tag}
                    </span>
                  )}
                </div>

                {/* 롤 닉네임 (서브) */}
                {riot && (
                  <p className="mt-0.5 text-[11px] text-text-tertiary">
                    {riot.gameName}
                    <span className="text-text-muted"> #{riot.tagLine}</span>
                  </p>
                )}

                {/* 배그 닉네임 + 편성 등급. 롤 데이터는 서버에서 이미 비워져 온다. */}
                {pubg && (
                  <>
                    <p className="mt-0.5 text-[11px] text-text-tertiary">
                      {pubg.playerName}
                      {pubg.lastMatchShard && (
                        <span className="text-text-muted">
                          {" "}
                          · {PUBG_PLATFORM_LABELS[pubg.lastMatchShard].short}
                        </span>
                      )}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {/* 공식 랭크와 NEXUS 편성 등급은 다른 값이라 라벨을 갈라 적는다. */}
                      {pubg.pubgTier && (
                        <span className="text-[11px] font-semibold text-text-secondary">
                          공식 {pubg.pubgTier}
                        </span>
                      )}
                      <PubgTierTag
                        tier={pubg.nexusTier}
                        band={pubg.nexusBand}
                        tone="tint"
                        className="text-xs"
                      />
                      {pubg.provisional && (
                        <span className="text-[10px] font-bold text-text-muted">
                          임시
                        </span>
                      )}
                    </div>
                  </>
                )}

                {/* 현재 티어 */}
                {hasTier && (
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <span
                      className="text-sm font-black"
                      style={{ color: TIER_COLOR[riot!.tier] ?? ACCENT }}
                    >
                      {TIER_KO[riot!.tier] ?? riot!.tier}
                      {!isApexTier && riot?.rank ? ` ${riot.rank}` : ""}
                    </span>
                    {riot?.lp != null && (
                      <span className="text-xs font-bold text-text-secondary">
                        {riot.lp} LP
                      </span>
                    )}
                  </div>
                )}
                {/* 최고 티어 */}
                {riot?.peakTier && riot.peakTier !== "UNRANKED" && (
                  <div className="mt-0.5 flex items-center gap-1">
                    <span className="text-[10px] text-text-muted">최고</span>
                    <span className="text-[11px] font-semibold text-text-secondary">
                      {TIER_KO[riot.peakTier] ?? riot.peakTier}
                      {riot.peakRank &&
                      !["MASTER", "GRANDMASTER", "CHALLENGER"].includes(
                        riot.peakTier,
                      )
                        ? ` ${riot.peakRank}`
                        : ""}
                      {riot.peakLp != null &&
                      ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(
                        riot.peakTier,
                      )
                        ? ` ${riot.peakLp}LP`
                        : ""}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-2.5 px-4 pb-4">
            {/* ── 배그: 내전 기록 세 칸 · 능력치 · 세부 스탯 — 티어표 세부 칸과 같은 구성 ── */}
            {isPubg && (
              <>
                <div
                  className="grid gap-1.5"
                  style={{
                    gridTemplateColumns: `repeat(${pubgCells.length}, minmax(0, 1fr))`,
                  }}
                >
                  {pubgCells.map((cell) => (
                    <div
                      key={cell.label}
                      className="bg-bg-secondary px-1 py-2 text-center"
                    >
                      <p
                        className={`text-base font-black tabular-nums leading-tight ${
                          cell.own ? "text-accent-primary" : "text-text-primary"
                        }`}
                      >
                        {cell.value}
                      </p>
                      <p className="whitespace-nowrap text-[10px] text-text-tertiary">
                        {cell.label}
                      </p>
                    </div>
                  ))}
                </div>
                {!pubg ? (
                  <p className="break-keep bg-bg-secondary px-3 py-4 text-center text-xs text-text-tertiary">
                    배그 계정을 아직 연결하지 않았어요.
                  </p>
                ) : (
                  <>
                    {pubgHistory?.abilities && (
                      <div className="bg-bg-secondary px-2 pt-2">
                        <p className="px-1 text-[11px] font-bold text-text-muted">
                          능력치
                        </p>
                        {/* 도형 둘레의 빈 여백만큼 위아래를 당긴다 */}
                        <div className="mx-auto -mb-1 -mt-6 max-w-[200px]">
                          <PubgAbilityHexagon
                            abilities={pubgHistory.abilities}
                          />
                        </div>
                      </div>
                    )}
                    {scrimStats && scrimStats.games > 0 && (
                      <div className="grid grid-cols-3 gap-1.5">
                        {pubgStatTiles(scrimStats)
                          .filter(([label]) => HOVER_TILES.includes(label))
                          .map(([label, value]) => (
                            <div
                              key={label}
                              className="bg-bg-secondary px-1 py-1.5 text-center"
                            >
                              <p className="whitespace-nowrap text-[10px] text-text-tertiary">
                                {label}
                              </p>
                              <p className="whitespace-nowrap text-sm font-black tabular-nums text-text-primary">
                                {value}
                              </p>
                            </div>
                          ))}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
            {/* ── 아래는 롤 방에서만 — 라인·티어·승률·선호 챔피언 ── */}
            {!isPubg && (
              <>
                {/* ── 선호 라인 ── */}
                {(mainRole || subRole) && (
                  <div className="flex items-center gap-2">
                    {mainRole && (
                      <div className="flex items-center gap-1.5 rounded-lg border border-bg-tertiary bg-bg-secondary px-2.5 py-1.5">
                        <PositionIcon
                          position={mainRole}
                          className="!h-4 !w-4 !invert-0 dark:!invert"
                        />
                        <span className="text-xs font-bold text-text-primary">
                          {POSITION_LABELS[mainRole] || mainRole}
                        </span>
                        <span className="rounded bg-bg-tertiary px-1 text-[9px] font-black text-text-muted">
                          주
                        </span>
                      </div>
                    )}
                    {subRole && (
                      <div className="flex items-center gap-1.5 rounded-lg border border-bg-tertiary bg-bg-secondary px-2.5 py-1.5">
                        <PositionIcon
                          position={subRole}
                          className="!h-4 !w-4 !invert-0 dark:!invert"
                          opacity={0.6}
                        />
                        <span className="text-xs font-semibold text-text-secondary">
                          {POSITION_LABELS[subRole] || subRole}
                        </span>
                        <span className="rounded bg-bg-tertiary px-1 text-[9px] font-black text-text-muted">
                          부
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <RoleTierBadges roleTiers={riot?.roleTiers} compact />
                <RoleBalanceScores scores={riot?.balanceScores} compact />

                {/* ── 승률 / KDA ── */}
                {!isActualBot && (
                  <div className="grid grid-cols-2 gap-2">
                    <WinRateStatCard
                      wins={data.stats.wins}
                      losses={data.stats.losses}
                    />
                    <KdaStatCard kda={data.kda} />
                  </div>
                )}

                {/* ── 선호 챔피언 ── */}
                {hasChampions && (
                  <div className="rounded-xl border border-bg-tertiary bg-bg-secondary px-3 py-3">
                    <p className="mb-2 text-[10px] font-medium text-text-muted">
                      선호 챔피언
                    </p>
                    <div className="space-y-2">
                      {rolesToShow.map((role) => {
                        const champs = champsByRole[role] ?? [];
                        if (!champs.length) return null;
                        const label =
                          role === mainRole
                            ? "주"
                            : role === subRole
                              ? "부"
                              : null;
                        return (
                          <div key={role} className="flex items-center gap-2">
                            <div className="flex w-12 shrink-0 items-center gap-1">
                              <PositionIcon
                                position={role}
                                className="!h-3.5 !w-3.5 !invert-0 opacity-70 dark:!invert"
                              />
                              {label && (
                                <span className="text-[9px] font-black text-text-tertiary">
                                  {label}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1">
                              {champs.slice(0, 5).map((id, i) => (
                                <ChampionIcon
                                  key={i}
                                  championId={id}
                                  size={25}
                                />
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* ── 평판(받은 칭찬) ── */}
            {!isActualBot && (
              <ReputationStatCard
                commendations={data.reputation.commendations}
              />
            )}

            {/* ── 프로필 보기 버튼 ── */}
            {!isActualBot && (
              <button
                type="button"
                onClick={() => onOpenProfile(userId)}
                className="group flex w-full items-center justify-center gap-1.5 bg-accent-primary py-2.5 text-xs font-black text-accent-on transition-all hover:brightness-110"
              >
                프로필 보기
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </button>
            )}
          </div>
        </>
      ) : null}
    </div>,
    document.body,
  );
}
