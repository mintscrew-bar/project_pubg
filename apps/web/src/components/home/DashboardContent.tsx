"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { medalApi, shopApi } from "@/lib/api-client";
import {
  ATTENDANCE_QUERY_KEY,
  AttendanceCard,
} from "@/components/cosmetics/AttendanceCard";
import { MEDAL_QUERY_KEY } from "@/components/cosmetics/MedalChip";
import {
  MEDAL_LABEL,
  SLOT_LABEL,
  findCosmetic,
  useCosmeticCatalog,
} from "@/components/cosmetics/catalog";
import { CosmeticPreview } from "@/components/cosmetics/CosmeticPreview";
import { usePathname, useRouter } from "next/navigation";
import Image from "next/image";
import { useAuthStore } from "@/stores/auth-store";
import { useRiotStore, type RiotAccount } from "@/stores/riot-store";
import { HomeBannerCarousel } from "@/components/home/HomeBannerCarousel";
import { LiveStreamersSection } from "@/components/home/LiveStreamersSection";
import {
  userApi,
  roomApi,
  communityApi,
  statsApi,
  clanApi,
} from "@/lib/api-client";
import { Skeleton, ErrorBoundary } from "@/components/ui";
import { TierBadge } from "@/components/domain/TierBadge";
import {
  Trophy,
  Users,
  MessageSquare,
  Swords,
  ChevronRight,
  Eye,
  Heart,
  Plus,
  Shield,
  Lock,
  ChevronLeft,
  Flame,
  Megaphone,
  ArrowRight,
  Activity,
  Crosshair,
  UserRound,
  PenLine,
  ShoppingBag,
  BookOpen,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useGamePrefix, useLastGamePrefix } from "@/hooks/useCurrentGame";
import { gameFromSlug } from "@nexus/types";
import { roomPath } from "@/lib/room-links";
import { pubgApi, type PubgHistoryResponse } from "@/lib/api-client";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface UserStats {
  gamesPlayed: number;
  wins: number;
  losses: number;
  winRate: number;
  participations: number;
}

interface Room {
  id: string;
  name: string;
  status: string;
  maxParticipants: number;
  teamMode: string;
  isPrivate: boolean;
  participants: { id: string }[];
  /** 대시보드에는 롤·배그 방이 섞여 나오므로 링크는 방의 게임을 따라간다 */
  gameTitle?: "LOL" | "PUBG";
}

interface Post {
  id: string;
  title: string;
  category: "NOTICE" | "FREE" | "TIP" | "QNA" | null;
  board?: { name: string; color: string | null } | null;
  views: number;
  createdAt: string;
  author: { username: string };
  _count?: { likes: number; comments: number };
}

interface ChampionStat {
  championId: string;
  championName: string;
  games: number;
  wins: number;
}

interface PositionStat {
  position: string;
  games: number;
  wins: number;
}

function useDashboardGamePrefix() {
  const pathname = usePathname();
  const currentGamePrefix = useGamePrefix();
  const lastGamePrefix = useLastGamePrefix();
  return gameFromSlug(pathname.split("/")[1])
    ? currentGamePrefix
    : lastGamePrefix;
}

interface ClanSummary {
  id: string;
  name: string;
  tag: string;
  accentColor?: string | null;
  members?: Array<{ id: string }>;
  _count?: { members: number };
}

const POSITION_LABEL: Record<string, string> = {
  TOP: "탑",
  JUNGLE: "정글",
  MIDDLE: "미드",
  MID: "미드",
  BOTTOM: "원딜",
  ADC: "원딜",
  UTILITY: "서포터",
  SUPPORT: "서포터",
};

const TEAM_MODE_LABEL: Record<string, string> = {
  AUCTION: "경매",
  SNAKE_DRAFT: "스네이크",
  AUTO_BALANCE: "자동 밸런스",
  MANUAL_TEAM: "자유 팀 선택",
};

const CATEGORY_CONFIG = {
  NOTICE: { label: "공지", color: "text-red-400" },
  FREE: { label: "자유", color: "text-text-secondary" },
  TIP: { label: "팁", color: "text-amber-400" },
  QNA: { label: "Q&A", color: "text-violet-400" },
};

// ─────────────────────────────────────────────────────────────────────────────
// 공통 카드 헤더
// ─────────────────────────────────────────────────────────────────────────────

function CardHeader({
  icon: Icon,
  title,
  actionLabel,
  onAction,
}: {
  icon: React.ElementType;
  /** 예전 색 아이콘 칸 색 — 장식을 줄이며 쓰지 않는다(부르는 곳 호환용) */
  iconColor?: string;
  title: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  // 제목은 평범하게 — 색 칸 안의 흰 아이콘·대문자 자간은 "만든 티" 가 나서 뺐다(2026-11-19)
  return (
    <div className="flex items-center justify-between px-5 py-4">
      <h2 className="flex items-center gap-2 text-sm font-bold text-text-primary">
        <Icon className="h-4 w-4 text-text-tertiary" />
        {title}
      </h2>
      {actionLabel && onAction && (
        <button
          onClick={onAction}
          className="text-xs text-text-tertiary hover:text-text-primary transition-colors flex items-center gap-1 group"
        >
          {actionLabel}
          <ChevronRight className="h-3 w-3 group-hover:translate-x-0.5 transition-transform" />
        </button>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 공통 글래스 카드
// ─────────────────────────────────────────────────────────────────────────────

function GlassCard({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        // 반투명·흐림·호버 광 없이 단색 판 — 장식을 줄였다(2026-11-19)
        "rounded-panel border border-bg-tertiary bg-bg-secondary overflow-hidden",
        className,
      )}
    >
      {children}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 로그인 홈 히어로 — 랜딩의 시각 언어를 작업 중심 대시보드로 변환
// ─────────────────────────────────────────────────────────────────────────────

function getTimeGreeting() {
  const hour = new Date().getHours();
  if (hour < 6) return "늦은 시간에도 반가워요";
  if (hour < 12) return "좋은 아침이에요";
  if (hour < 18) return "오늘도 반가워요";
  return "좋은 저녁이에요";
}

export function DashboardHero({
  gameTitle,
  username,
  rooms,
  stats,
  primaryAccount,
  clan,
}: {
  gameTitle?: "LOL" | "PUBG";
  username: string;
  rooms: Room[];
  stats: UserStats | null;
  primaryAccount: RiotAccount | null;
  clan: ClanSummary | null;
}) {
  const router = useRouter();
  // 홈은 경로로 게임을 알 수 없다. 마지막으로 본 게임을 따라간다 —
  // 기본 게임으로 두면 배그만 하는 사람의 링크가 전부 롤로 간다.
  const gamePrefix = useDashboardGamePrefix();
  const isPubg = gameTitle === "PUBG";
  const clanHref = `/clans?game=${isPubg ? "pubg" : "lol"}`;
  const clanMemberCount = clan?._count?.members ?? clan?.members?.length ?? 0;
  /* 배그는 "내전"이 아니라 "스크림"이다. 전에는 라벨이 한글로 박혀 있어서
     배그 홈에서도 "참가 가능한 내전 / 내전 기록"이라고 나왔다. */
  const matchWord = isPubg ? "스크림" : "게임";
  const metrics = [
    {
      label: `참가 가능한 ${matchWord}`,
      value: `${rooms.length}개`,
      detail:
        rooms.length > 0
          ? "지금 참가자를 기다리는 중"
          : `새 ${matchWord}을 열어보세요`,
      icon: Swords,
      href: `${gamePrefix}/tournaments`,
    },
    {
      label: `${matchWord} 기록`,
      value: stats ? `${stats.gamesPlayed}전` : "기록 전",
      detail:
        stats && stats.gamesPlayed > 0
          ? `승률 ${stats.winRate.toFixed(0)}%`
          : "첫 경기를 시작해보세요",
      icon: Trophy,
      href: `/me?game=${gamePrefix.slice(1)}`,
    },
    {
      label: isPubg ? "내 배그 클랜" : "내 롤 클랜",
      value: clan ? `[${clan.tag}]` : "미가입",
      detail: clan
        ? `${clan.name} · ${clanMemberCount}명`
        : "함께할 클랜을 찾아보세요",
      icon: Shield,
      href: clanHref,
    },
  ];

  return (
    <section
      className={cn(
        "relative overflow-hidden rounded-panel px-5 py-6 sm:px-7 sm:py-7",
        // 격자·광원·큰 그림자는 걷었다 — 단색 판 위에 할 일만(2026-11-19)
        isPubg
          ? "border border-white/[0.14] bg-[#0e0e0e]"
          : "border border-white/[0.09] bg-[#0b0c11]",
      )}
    >
      <div className="grid gap-8 lg:grid-cols-[1.05fr_0.95fr] lg:items-end lg:gap-12">
        <div>
          <h1 className="text-2xl font-black text-white sm:text-3xl">
            {getTimeGreeting()},{" "}
            <span className="text-accent-primary">{username}님</span>
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-white/55">
            {rooms.length > 0
              ? `${rooms.length}개의 ${matchWord}이 참가자를 기다리고 있습니다. 로비에 합류하거나 직접 새로 시작해보세요.`
              : isPubg
                ? "현재 모집 중인 스크림이 없습니다. 새 로비를 열고 오늘의 라운드를 시작해보세요."
                : "현재 모집 중인 게임이 없습니다. 새 로비를 열고 오늘의 경기를 시작해보세요."}
          </p>

          <div className="mt-5 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => router.push(`${gamePrefix}/tournaments`)}
              className={cn(
                "group inline-flex items-center justify-center gap-2 rounded-control px-5 py-3 text-sm font-bold transition-all",
                isPubg
                  ? "bg-accent-primary text-accent-on hover:bg-accent-hover"
                  : "bg-white text-[#111218] hover:bg-violet-100",
              )}
            >
              {`참가할 ${matchWord} 찾기`}
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                router.push(`${gamePrefix}/tournaments?create=true`)
              }
              className={cn(
                "inline-flex items-center justify-center gap-2 rounded-control border px-5 py-3 text-sm font-bold text-white/75 transition-colors hover:text-white",
                isPubg
                  ? "border-white/20 bg-transparent hover:border-accent-primary/60 hover:bg-accent-primary/[0.08]"
                  : "border-white/10 bg-white/[0.04] hover:border-violet-300/25 hover:bg-violet-300/[0.08]",
              )}
            >
              <Plus className="h-4 w-4" />
              {`새 ${matchWord} 만들기`}
            </button>
          </div>

          {/* 클랜은 오른쪽 「내 현황」에 있어 칩을 뺐다. Riot 계정은 안 했을 때만 권한다 */}
          {!isPubg && !primaryAccount && (
            <button
              type="button"
              onClick={() =>
                router.push(`/settings/game-accounts${gamePrefix}`)
              }
              className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-white/50 underline-offset-4 transition-colors hover:text-white/80 hover:underline"
            >
              Riot 계정을 연결하면 전적이 쌓여요
              <ChevronRight className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="w-full overflow-hidden rounded-panel border border-white/[0.08] bg-black/20 lg:max-w-[560px] lg:justify-self-end">
          <p className="border-b border-white/[0.07] px-4 py-2.5 text-xs font-bold text-white/60">
            내 현황
          </p>
          <div className="divide-y divide-white/[0.06]">
            {metrics.map((metric) => (
              <button
                key={metric.label}
                type="button"
                onClick={() => router.push(metric.href)}
                className="group grid w-full grid-cols-[1fr_auto] items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.035]"
              >
                <span className="min-w-0">
                  <span className="flex items-center gap-2 text-xs font-semibold text-white/65">
                    <metric.icon className="h-3.5 w-3.5 text-accent-primary" />
                    {metric.label}
                  </span>
                  <span className="mt-1 block truncate text-[11px] text-white/30">
                    {metric.detail}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="font-figure text-sm font-black tabular-nums text-white/85">
                    {metric.value}
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 text-white/20 transition-transform group-hover:translate-x-0.5 group-hover:text-white/50" />
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function QuickActions({ gameTitle }: { gameTitle?: "LOL" | "PUBG" }) {
  const router = useRouter();
  // 홈은 경로로 게임을 알 수 없다. 마지막으로 본 게임을 따라간다 —
  // 기본 게임으로 두면 배그만 하는 사람의 링크가 전부 롤로 간다.
  const gamePrefix = useDashboardGamePrefix();
  // 위 히어로에 이미 있는 것(방 만들기·내 클랜·내 전적)은 빼고, 거기 없는 곳으로만 보낸다.
  // 아이콘마다 다른 색 칸을 두던 것도 걷었다 — 같은 무게의 바로가기 넷이다(2026-11-19).
  const actions = [
    {
      label: "상점",
      description: "메달로 장식을 사고 장착해요",
      icon: ShoppingBag,
      href: "/shop",
    },
    {
      label: gameTitle === "PUBG" ? "티어표" : "랭킹",
      description:
        gameTitle === "PUBG"
          ? "편성 등급별로 모아 봐요"
          : "게임 순위를 확인해요",
      icon: Trophy,
      href: `${gamePrefix}/ranking`,
    },
    {
      label: "글쓰기",
      description: "커뮤니티에 이야기를 남겨요",
      icon: PenLine,
      href: `/community/write?game=${gamePrefix.slice(1)}`,
    },
    {
      label: "가이드",
      description: "처음이라면 진행 방법부터",
      icon: BookOpen,
      href: `${gamePrefix}/guide`,
    },
  ];

  return (
    <div className="grid gap-3 grid-cols-2 xl:grid-cols-4">
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          onClick={() => router.push(action.href)}
          className="group flex items-center gap-3 rounded-panel border border-bg-tertiary bg-bg-secondary px-4 py-3 text-left transition-colors hover:bg-bg-tertiary/60"
        >
          <action.icon className="h-5 w-5 flex-shrink-0 text-text-secondary" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-text-primary">
              {action.label}
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-text-tertiary">
              {action.description}
            </span>
          </span>
          <ChevronRight className="h-4 w-4 flex-shrink-0 text-text-tertiary transition-transform group-hover:translate-x-0.5" />
        </button>
      ))}
    </div>
  );
}

/**
 * 출석 + 배너 — 히어로 바로 아래 두 번째 줄.
 *
 * 배너(그림)는 예전엔 맨 아래에서 폭 전체를 써 화면 높이를 거의 다 차지했다. 여기서는 출석 카드
 * 높이에 맞춰 옆에 붙인다(그림은 틀을 채우도록 잘라 보인다). 2026-11-19.
 */
function AttendanceBannerRow() {
  const queryClient = useQueryClient();
  const attendance = useQuery({
    queryKey: ATTENDANCE_QUERY_KEY,
    queryFn: medalApi.getAttendance,
    staleTime: 60 * 1000,
  });

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <GlassCard className="p-4">
        {attendance.data ? (
          <AttendanceCard
            status={attendance.data}
            onGranted={() =>
              void queryClient.invalidateQueries({ queryKey: MEDAL_QUERY_KEY })
            }
          />
        ) : (
          <Skeleton className="h-56 w-full rounded-lg" />
        )}
      </GlassCard>
      <ErrorBoundary>
        <HomeBannerCarousel className="h-[380px] sm:h-auto sm:aspect-[3/2] lg:aspect-auto lg:h-full lg:min-h-[300px]" />
      </ErrorBoundary>
    </div>
  );
}

/** 상점 줄에서 한 번에 넘기는 간격(ms) */
const SHOP_ROTATE_MS = 4000;

/**
 * 메달 상점 줄 — 한 줄을 통째로 쓰고 상품이 돌아가며 나온다.
 *
 * 넓은 화면은 3개, 중간은 2개, 좁으면 1개가 보이고 4초마다 한 칸씩 옆으로 민다.
 * 마우스를 올리면 멈춘다. 각 칸은 상품을 실제로 입힌 모습(로비 카드·아바타·닉네임·배경).
 * 한 칸 폭은 CSS 변수(--tile)로 화면 폭마다 정하고, 밀어낼 거리는 그 칸 수만큼이다.
 */
function ShopCarousel() {
  // 코드 상품 + 관리자가 추가한 상품
  const allCosmetics = useCosmeticCatalog();
  const user = useAuthStore((s) => s.user);
  const router = useRouter();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  // 상점 화면과 같은 서버 상품표 — 관리자가 바꾼 이름·가격·순서·숨김·할인을 따른다.
  // 받기 전에는 코드 기본값으로 그린다(가진 것만 보이는 숨긴 상품은 진열에서 뺀다)
  const { data: shop } = useQuery({
    queryKey: ["shop"],
    queryFn: shopApi.getShop,
    staleTime: 60 * 1000,
  });
  const items = shop
    ? shop.items
        .filter((st) => st.onSale)
        .map((st) => {
          const item = findCosmetic(st.code);
          return item
            ? {
                ...item,
                name: st.name ?? item.name,
                price: st.price,
                basePrice: st.basePrice ?? st.price,
                discountPercent: st.discountPercent ?? 0,
              }
            : null;
        })
        .filter((v): v is NonNullable<typeof v> => v !== null)
    : allCosmetics.map((item) => ({
        ...item,
        basePrice: item.price,
        discountPercent: 0,
      }));
  // 넓은 화면(3칸) 기준으로 마지막 칸이 끝에 닿으면 처음으로
  const last = Math.max(0, items.length - 3);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(
      () => setIndex((i) => (i >= last ? 0 : i + 1)),
      SHOP_ROTATE_MS,
    );
    return () => clearInterval(timer);
  }, [paused, last]);

  const step = (d: number) =>
    setIndex((i) => (i + d < 0 ? last : i + d > last ? 0 : i + d));

  return (
    <GlassCard>
      <CardHeader
        icon={ShoppingBag}
        title={`${MEDAL_LABEL} 상점`}
        actionLabel="전체"
        onAction={() => router.push("/shop")}
      />
      <div
        className="relative px-5 pb-5"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        <div className="overflow-hidden [--tile:100%] sm:[--tile:50%] lg:[--tile:33.3333%]">
          <div
            className="flex transition-transform duration-500 ease-out"
            style={{ transform: `translateX(calc(${-index} * var(--tile)))` }}
          >
            {items.map((item) => (
              <Link
                key={item.code}
                href="/shop"
                className="group flex-none basis-[var(--tile)] px-1.5"
              >
                <div className="overflow-hidden rounded-panel border border-bg-tertiary bg-bg-tertiary/30 transition-colors group-hover:border-text-tertiary/40">
                  <CosmeticPreview
                    item={item}
                    username={user?.username ?? "플레이어"}
                    avatar={user?.avatar}
                  />
                  <div className="flex items-center justify-between gap-2 border-t border-bg-tertiary px-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-bold text-text-primary">
                        {item.name}
                      </span>
                      <span className="text-[11px] text-text-tertiary">
                        {SLOT_LABEL[item.slot]}
                      </span>
                    </span>
                    <span className="flex-shrink-0 text-sm font-black tabular-nums text-amber-300">
                      {item.discountPercent > 0 && (
                        <span className="mr-1 text-[11px] font-bold text-text-tertiary line-through">
                          {item.basePrice.toLocaleString()}
                        </span>
                      )}
                      {item.price.toLocaleString()}
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={() => step(-1)}
          aria-label="이전 상품"
          className="absolute left-1 top-[108px] z-10 rounded-control bg-bg-primary/80 p-1.5 text-text-secondary hover:text-text-primary"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => step(1)}
          aria-label="다음 상품"
          className="absolute right-1 top-[108px] z-10 rounded-control bg-bg-primary/80 p-1.5 text-text-secondary hover:text-text-primary"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </GlassCard>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// My Stats Card
// ─────────────────────────────────────────────────────────────────────────────

function MyStatsCard({
  stats,
  primaryAccount,
  championStats,
  positionStats,
}: {
  stats: UserStats | null;
  primaryAccount: RiotAccount | null;
  championStats: ChampionStat[];
  positionStats: PositionStat[];
}) {
  const router = useRouter();
  // 홈은 경로로 게임을 알 수 없다. 마지막으로 본 게임을 따라간다 —
  // 기본 게임으로 두면 배그만 하는 사람의 링크가 전부 롤로 간다.
  const gamePrefix = useDashboardGamePrefix();
  const winRate = stats?.winRate ?? 0;
  const topPositions = positionStats.slice(0, 3);
  const topChampions = championStats.slice(0, 3);

  return (
    <GlassCard className="relative">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-violet-500/[0.08] blur-[90px]"
      />
      <CardHeader
        icon={Shield}
        iconColor="bg-violet-500/80"
        title="내 전적"
        actionLabel="프로필"
        onAction={() => router.push(`/me?game=${gamePrefix.slice(1)}`)}
      />

      <div className="relative px-5 pb-5">
        {!primaryAccount ? (
          <div className="flex flex-col items-center justify-center py-8 text-center gap-4">
            <div className="w-14 h-14 rounded-panel bg-violet-500/10 flex items-center justify-center">
              <Shield className="h-7 w-7 text-violet-400" />
            </div>
            <div>
              <p className="text-text-secondary text-sm mb-1">
                라이엇 계정을 연동하면
              </p>
              <p className="text-text-secondary text-sm">
                소환사 통계를 볼 수 있어요
              </p>
            </div>
            <button
              onClick={() =>
                router.push(`/settings/game-accounts${gamePrefix}`)
              }
              className="px-5 py-2 rounded-control text-sm font-medium text-violet-400 border border-violet-500/30 hover:bg-violet-500/10 transition-colors"
            >
              계정 연동하기
            </button>
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(250px,0.8fr)_minmax(300px,1.1fr)_auto]">
            {/* 왼쪽: 계정 정보 */}
            <div className="flex items-center gap-4 rounded-panel border border-violet-400/10 bg-gradient-to-br from-violet-500/[0.09] to-transparent p-4">
              <TierBadge tier={primaryAccount.tier} size="lg" />
              <div className="min-w-0">
                <p className="truncate text-base font-bold text-text-primary">
                  {primaryAccount.gameName}
                  <span className="ml-0.5 text-sm font-normal text-text-tertiary">
                    #{primaryAccount.tagLine}
                  </span>
                </p>
                <p className="mt-1 text-xs text-text-secondary">
                  {primaryAccount.tier} {primaryAccount.rank} ·{" "}
                  {primaryAccount.lp} LP
                </p>
                <button
                  onClick={() =>
                    router.push(
                      `/matches/summoner/${encodeURIComponent(primaryAccount.gameName)}/${encodeURIComponent(primaryAccount.tagLine)}`,
                    )
                  }
                  className="mt-3 flex items-center gap-1 text-[11px] font-semibold text-violet-400/80 transition-colors hover:text-violet-300"
                >
                  소환사 전적 보기 <ChevronRight className="h-3 w-3" />
                </button>
              </div>
            </div>

            {/* 가운데: 내전 통계 */}
            <div className="rounded-panel border border-white/[0.05] bg-white/[0.02] p-4">
              <div className="grid grid-cols-3 gap-2">
                <div className="text-center">
                  <p className="text-[10px] uppercase tracking-wider text-text-tertiary">
                    게임
                  </p>
                  <p className="mt-1 text-2xl font-black tabular-nums text-text-primary">
                    {stats?.gamesPlayed ?? 0}
                  </p>
                </div>
                <div className="border-x border-white/[0.06] text-center">
                  <p className="text-[10px] uppercase tracking-wider text-text-tertiary">
                    승률
                  </p>
                  <p
                    className={cn(
                      "mt-1 text-2xl font-black tabular-nums",
                      winRate >= 50 ? "text-emerald-400" : "text-red-400",
                    )}
                  >
                    {winRate.toFixed(0)}%
                  </p>
                </div>
                <div className="text-center">
                  <p className="text-[10px] uppercase tracking-wider text-text-tertiary">
                    승 / 패
                  </p>
                  <p className="mt-2 text-base font-black tabular-nums">
                    <span className="text-emerald-400">{stats?.wins ?? 0}</span>
                    <span className="mx-1 text-text-tertiary">/</span>
                    <span className="text-red-400">{stats?.losses ?? 0}</span>
                  </p>
                </div>
              </div>
              <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/[0.04]">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-violet-500 to-cyan-400 transition-all duration-500"
                  style={{ width: `${stats?.gamesPlayed ? winRate : 0}%` }}
                />
              </div>
              <p className="mt-2 text-[10px] text-text-tertiary">
                {stats?.gamesPlayed
                  ? `${stats.participations}회 참가 · 총 ${stats.gamesPlayed}경기 기록`
                  : "게임에 참가하면 승률과 경기 기록이 여기에 쌓입니다."}
              </p>
            </div>

            {/* 오른쪽: 포지션 + 챔피언 */}
            <div className="flex min-w-[220px] gap-6 rounded-panel border border-white/[0.05] bg-white/[0.02] p-4">
              {topPositions.length > 0 && (
                <div>
                  <p className="mb-2 text-[10px] uppercase tracking-wider text-text-tertiary">
                    포지션
                  </p>
                  <div className="flex flex-col gap-1.5">
                    {topPositions.map((pos, i) => (
                      <span
                        key={pos.position}
                        className={cn(
                          "rounded-control px-3 py-1 text-xs font-medium",
                          i === 0
                            ? "bg-violet-500/15 text-violet-400"
                            : "bg-white/[0.04] text-text-secondary",
                        )}
                      >
                        {POSITION_LABEL[pos.position] ?? pos.position}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {topChampions.length > 0 && (
                <div>
                  <p className="mb-2 text-[10px] uppercase tracking-wider text-text-tertiary">
                    챔피언
                  </p>
                  <div className="flex gap-3">
                    {topChampions.map((champ) => {
                      const wr =
                        champ.games > 0
                          ? Math.round((champ.wins / champ.games) * 100)
                          : 0;
                      return (
                        <div
                          key={champ.championId}
                          className="flex flex-col items-center gap-1.5"
                        >
                          <Image
                            src={`/icons/champions/${champ.championName}.png`}
                            alt={champ.championName}
                            width={40}
                            height={40}
                            className="rounded-control border-2 border-white/[0.08]"
                            onError={(e) => {
                              e.currentTarget.style.display = "none";
                            }}
                          />
                          <span className="text-[10px] font-semibold text-text-tertiary">
                            {wr}%
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {topPositions.length === 0 && topChampions.length === 0 && (
                <div className="flex flex-1 items-center justify-center text-center text-xs leading-5 text-text-tertiary">
                  경기를 기록하면 선호 포지션과 챔피언이 표시됩니다.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </GlassCard>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Active Rooms Card
// ─────────────────────────────────────────────────────────────────────────────

function ActiveRoomsCard({ rooms }: { rooms: Room[] }) {
  const router = useRouter();
  // 홈은 경로로 게임을 알 수 없다. 마지막으로 본 게임을 따라간다 —
  // 기본 게임으로 두면 배그만 하는 사람의 링크가 전부 롤로 간다.
  const gamePrefix = useDashboardGamePrefix();

  return (
    <div data-tour="home-active-rooms">
      <GlassCard>
        <CardHeader
          icon={Swords}
          iconColor="bg-amber-500/80"
          title="모집중인 게임"
          actionLabel="전체"
          onAction={() => router.push(`${gamePrefix}/tournaments`)}
        />

        <div className="px-5 pb-5">
          {rooms.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 gap-4 text-center">
              <div className="w-14 h-14 rounded-panel bg-amber-500/10 flex items-center justify-center">
                <Swords className="h-7 w-7 text-amber-400" />
              </div>
              <p className="text-sm text-text-secondary">
                모집 중인 게임이 없습니다
              </p>
              <button
                onClick={() => router.push(`${gamePrefix}/tournaments`)}
                data-tour="home-create-room"
                className="px-5 py-2 rounded-control text-sm font-medium text-amber-400 border border-amber-500/30 hover:bg-amber-500/10 transition-colors flex items-center gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" />방 만들기
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
              {rooms.map((room) => {
                // 정원은 선수만 센다. 관전자·운영자 방장을 넣으면 21/20 처럼
                // 정원을 넘겨 보이거나 자리가 남았는데 만석(빨강)으로 보인다.
                const filled = (room.participants ?? []).filter(
                  (participant: any) => participant.role !== "SPECTATOR",
                ).length;
                const fillRatio =
                  room.maxParticipants > 0 ? filled / room.maxParticipants : 0;
                const isFull = filled >= room.maxParticipants;
                return (
                  <div
                    key={room.id}
                    onClick={() => router.push(roomPath(room))}
                    className="flex flex-col gap-3 p-4 rounded-control bg-white/[0.02] border border-white/[0.05] hover:border-violet-500/20 hover:bg-white/[0.04] cursor-pointer transition-all duration-200 group"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {room.isPrivate && (
                          <Lock className="h-3 w-3 text-text-tertiary flex-shrink-0" />
                        )}
                        <p className="text-sm font-medium text-text-primary truncate group-hover:text-violet-300 transition-colors">
                          {room.name}
                        </p>
                      </div>
                      <span className="flex-shrink-0 px-2 py-0.5 rounded-md text-[10px] font-bold bg-violet-500/10 text-violet-400">
                        {TEAM_MODE_LABEL[room.teamMode] ?? room.teamMode}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="flex-grow h-1.5 bg-white/[0.04] rounded-full overflow-hidden">
                        <div
                          className={cn(
                            "h-full rounded-full transition-all",
                            isFull
                              ? "bg-red-400"
                              : fillRatio > 0.7
                                ? "bg-amber-400"
                                : "bg-emerald-400",
                          )}
                          style={{ width: `${fillRatio * 100}%` }}
                        />
                      </div>
                      <span
                        className={cn(
                          "text-xs font-medium flex-shrink-0 tabular-nums",
                          isFull ? "text-red-400" : "text-text-secondary",
                        )}
                      >
                        {filled}/{room.maxParticipants}
                      </span>
                    </div>
                  </div>
                );
              })}
              <button
                onClick={() => router.push(`${gamePrefix}/tournaments`)}
                data-tour="home-create-room"
                className="flex flex-col items-center justify-center gap-2 p-4 rounded-control border border-dashed border-white/[0.08] text-text-tertiary hover:text-violet-400 hover:border-violet-500/30 transition-all duration-200 min-h-[80px]"
              >
                <Plus className="h-5 w-5" />
                <span className="text-xs">새 게임 만들기</span>
              </button>
            </div>
          )}
        </div>
      </GlassCard>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Popular Posts Card
// ─────────────────────────────────────────────────────────────────────────────

function formatRelativeDate(dateString: string) {
  const date = new Date(dateString);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const hours = Math.floor(diff / (1000 * 60 * 60));
  if (hours < 1) return "방금 전";
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

function PopularPostsCard({ posts }: { posts: Post[] }) {
  const router = useRouter();
  const gamePrefix = useDashboardGamePrefix();

  return (
    <GlassCard className="h-full">
      <CardHeader
        icon={Flame}
        iconColor="bg-emerald-500/80"
        title="인기글"
        actionLabel="커뮤니티"
        onAction={() => router.push(`/community?game=${gamePrefix.slice(1)}`)}
      />

      <div>
        {posts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 gap-3 text-center">
            <MessageSquare className="h-8 w-8 text-text-tertiary" />
            <p className="text-sm text-text-secondary">게시글이 없습니다</p>
          </div>
        ) : (
          <div>
            {posts.map((post, i) => {
              const cfg = post.category
                ? CATEGORY_CONFIG[post.category]
                : {
                    label: post.board?.name ?? "게시글",
                    color: post.board?.color ?? "text-text-secondary",
                  };
              return (
                <div
                  key={post.id}
                  onClick={() =>
                    router.push(
                      `/community/${post.id}?game=${gamePrefix.slice(1)}`,
                    )
                  }
                  className="flex items-center gap-3 px-5 py-3.5 hover:bg-white/[0.02] cursor-pointer transition-colors border-t border-white/[0.04] first:border-t-0"
                >
                  {/* 순위 뱃지 */}
                  <span
                    className={cn(
                      "flex-shrink-0 w-6 h-6 rounded-control flex items-center justify-center text-[11px] font-bold",
                      i === 0
                        ? "bg-amber-500/15 text-amber-400"
                        : i === 1
                          ? "bg-slate-400/15 text-slate-400"
                          : i === 2
                            ? "bg-orange-700/15 text-orange-500"
                            : "bg-white/[0.03] text-text-tertiary",
                    )}
                  >
                    {i + 1}
                  </span>

                  <div className="flex-grow min-w-0">
                    <div className="flex items-center gap-1.5 mb-1">
                      <span
                        className={cn(
                          "text-[10px] font-semibold flex-shrink-0",
                          cfg.color,
                        )}
                      >
                        {cfg.label}
                      </span>
                      <p className="text-sm text-text-primary truncate">
                        {post.title}
                      </p>
                      {(post._count?.comments || 0) > 0 && (
                        <span className="text-violet-400 text-[11px] flex-shrink-0">
                          {post._count?.comments}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-[10px] text-text-tertiary">
                      <span>{post.author.username}</span>
                      <span className="opacity-40">·</span>
                      <span className="flex items-center gap-0.5">
                        <Heart className="h-2.5 w-2.5" />
                        {post._count?.likes || 0}
                      </span>
                      <span className="opacity-40">·</span>
                      <span className="flex items-center gap-0.5">
                        <Eye className="h-2.5 w-2.5" />
                        {post.views}
                      </span>
                      <span className="ml-auto">
                        {formatRelativeDate(post.createdAt)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="px-5 py-3.5 border-t border-white/[0.04]">
          <button
            onClick={() => router.push("/community/write")}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-control border border-dashed border-white/[0.08] text-text-tertiary hover:text-violet-400 hover:border-violet-500/30 text-sm transition-all duration-200"
          >
            <Plus className="h-4 w-4" />
            글쓰기
          </button>
        </div>
      </div>
    </GlassCard>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Notice Posts Card
// ─────────────────────────────────────────────────────────────────────────────

function NoticePostsCard({ posts }: { posts: Post[] }) {
  const router = useRouter();

  return (
    <GlassCard className="h-full">
      <CardHeader
        icon={Megaphone}
        iconColor="bg-red-500/80"
        title="공지사항"
        actionLabel="전체"
        onAction={() => router.push("/community?category=NOTICE")}
      />

      <div>
        {posts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 gap-3 text-center">
            <Megaphone className="h-8 w-8 text-text-tertiary" />
            <p className="text-sm text-text-secondary">공지사항이 없습니다</p>
          </div>
        ) : (
          <div>
            {posts.map((post) => (
              <div
                key={post.id}
                onClick={() => router.push(`/community/${post.id}`)}
                className="flex items-center gap-3 px-5 py-3.5 hover:bg-white/[0.02] cursor-pointer transition-colors border-t border-white/[0.04] first:border-t-0 group"
              >
                <div className="flex-grow min-w-0">
                  <p className="text-sm font-medium text-text-primary truncate group-hover:text-violet-300 transition-colors">
                    {post.title}
                  </p>
                  <div className="flex items-center gap-2 text-[10px] text-text-tertiary mt-1">
                    <span>{post.author.username}</span>
                    <span className="opacity-40">·</span>
                    <span>{formatRelativeDate(post.createdAt)}</span>
                  </div>
                </div>
                <ChevronRight className="h-3.5 w-3.5 text-text-tertiary flex-shrink-0 group-hover:text-violet-400 transition-colors" />
              </div>
            ))}
          </div>
        )}
      </div>
    </GlassCard>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 대시보드 스켈레톤
// ─────────────────────────────────────────────────────────────────────────────

function DashboardSkeleton() {
  return (
    <div className="space-y-6">
      {/* 작업 중심 히어로 */}
      <div className="relative min-h-[360px] overflow-hidden rounded-panel border border-white/[0.06] bg-white/[0.03] p-7 md:p-10">
        <div className="max-w-xl space-y-4">
          <Skeleton className="h-6 w-16 rounded-full" />
          <Skeleton className="h-10 w-72" />
          <Skeleton className="h-10 w-56" />
          <Skeleton className="h-4 w-full max-w-md" />
          <div className="flex gap-3 pt-2">
            <Skeleton className="h-11 w-36 rounded-control" />
            <Skeleton className="h-11 w-36 rounded-control" />
          </div>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-[78px] rounded-panel" />
        ))}
      </div>

      {/* 내 전적 */}
      <div className="rounded-panel bg-white/[0.03] border border-white/[0.06] p-5">
        <div className="flex items-center gap-3 mb-5">
          <Skeleton className="h-8 w-8 rounded-control" />
          <Skeleton className="h-4 w-16" />
        </div>
        <div className="flex flex-col md:flex-row gap-5">
          <div className="flex items-center gap-4 md:w-60">
            <Skeleton className="w-12 h-12 rounded-control" />
            <div className="space-y-2">
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
          <div className="flex-grow">
            <div className="grid grid-cols-3 gap-3">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-20 rounded-control" />
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* 모집중인 내전 */}
      <div className="rounded-panel bg-white/[0.03] border border-white/[0.06] p-5">
        <div className="flex items-center gap-3 mb-5">
          <Skeleton className="h-8 w-8 rounded-control" />
          <Skeleton className="h-4 w-24" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-20 rounded-control" />
          ))}
        </div>
      </div>

      {/* 인기글 + 공지사항 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {[1, 2].map((section) => (
          <div
            key={section}
            className="rounded-panel bg-white/[0.03] border border-white/[0.06]"
          >
            <div className="flex items-center gap-3 p-5">
              <Skeleton className="h-8 w-8 rounded-control" />
              <Skeleton className="h-4 w-16" />
            </div>
            {[1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                className="flex items-center gap-3 px-5 py-3.5 border-t border-white/[0.04]"
              >
                {section === 1 && (
                  <Skeleton className="h-6 w-6 rounded-control flex-shrink-0" />
                )}
                <div className="flex-grow space-y-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function PubgStatsCard({ history }: { history: PubgHistoryResponse | null }) {
  const summary = history?.summary;
  const stats = [
    ["스크림", summary?.scrimCount ?? 0],
    [
      "평균 순위",
      summary?.averageScrimRank
        ? `${summary.averageScrimRank.toFixed(1)}위`
        : "-",
    ],
    [
      "평균 킬",
      summary?.averageKillsPerRound
        ? summary.averageKillsPerRound.toFixed(1)
        : "-",
    ],
    ["킬내기 승", summary?.killMatchWins ?? 0],
  ];
  return (
    <div className="rounded-panel border border-white/[0.06] bg-white/[0.03] p-5">
      <div className="mb-5 flex items-center gap-3">
        <div className="flex h-8 w-8 items-center justify-center rounded-control bg-amber-300/10 text-amber-200">
          <Crosshair className="h-4 w-4" />
        </div>
        <h2 className="font-bold text-white">내 PUBG 전적</h2>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map(([label, value]) => (
          <div key={label} className="rounded-control bg-black/20 p-4">
            <p className="text-xs text-white/45">{label}</p>
            <p className="mt-2 text-2xl font-black text-white">{value}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// DashboardContent
// ─────────────────────────────────────────────────────────────────────────────

export function DashboardContent({
  gameTitle,
}: { gameTitle?: "LOL" | "PUBG" } = {}) {
  const { user, isAuthenticated } = useAuthStore();
  const { primaryAccount, fetchAccounts } = useRiotStore();

  // 로그인 직후 riot 계정 목록 1회 동기화
  useEffect(() => {
    if (isAuthenticated && gameTitle !== "PUBG") fetchAccounts();
  }, [isAuthenticated, fetchAccounts, gameTitle]);

  const enabled = isAuthenticated && !!user?.id;

  const { data: userStats = null, isLoading: isStatsLoading } =
    useQuery<UserStats | null>({
      queryKey: ["dashboard", "userStats", user?.id],
      queryFn: () => userApi.getStats(),
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
      enabled,
    });

  const { data: rooms = [], isLoading: isRoomsLoading } = useQuery<Room[]>({
    queryKey: ["dashboard", "rooms"],
    queryFn: async () => {
      const data = await roomApi.getRooms({
        status: "WAITING",
        // 비공개 방도 보여주고 카드에 자물쇠를 표시한다. 입장 시 로비에서 비밀번호를 받는다.
        includePrivate: true,
      });
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      return list.slice(0, 6);
    },
    staleTime: 2 * 60 * 1000,
    refetchOnWindowFocus: false,
    enabled,
  });

  const { data: popularPosts = [], isLoading: isPopularPostsLoading } =
    useQuery<Post[]>({
      queryKey: ["dashboard", "popularPosts", gameTitle],
      queryFn: async () => {
        const data = await communityApi.getPosts({ limit: 20, gameTitle });
        const arr = Array.isArray(data) ? data : (data?.posts ?? []);
        return [...arr]
          .sort(
            (a: Post, b: Post) =>
              (b._count?.likes || 0) - (a._count?.likes || 0),
          )
          .slice(0, 5);
      },
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
      enabled,
    });

  const { data: noticePosts = [], isLoading: isNoticePostsLoading } = useQuery<
    Post[]
  >({
    queryKey: ["dashboard", "noticePosts"],
    queryFn: async () => {
      const data = await communityApi.getPosts({
        category: "NOTICE",
        limit: 5,
      });
      const arr = Array.isArray(data) ? data : (data?.posts ?? []);
      return arr.slice(0, 5);
    },
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    enabled,
  });

  const { data: championStats = [] } = useQuery<ChampionStat[]>({
    queryKey: ["dashboard", "championStats", user?.id],
    queryFn: async () => {
      const data = await statsApi.getUserChampionStats(user!.id);
      const list = Array.isArray(data)
        ? data
        : (data?.stats ?? data?.data ?? []);
      return list.slice(0, 3);
    },
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    enabled,
  });

  const { data: positionStats = [] } = useQuery<PositionStat[]>({
    queryKey: ["dashboard", "positionStats", user?.id],
    queryFn: async () => {
      const data = await statsApi.getUserPositionStats(user!.id);
      const list = Array.isArray(data)
        ? data
        : (data?.stats ?? data?.data ?? []);
      return list.slice(0, 3);
    },
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    enabled,
  });

  const { data: myClan = null, isLoading: isClanLoading } =
    useQuery<ClanSummary | null>({
      queryKey: ["clans", "my", gameTitle, user?.id],
      queryFn: () => clanApi.getMyClan(gameTitle).catch(() => null),
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
      enabled,
    });

  const { data: pubgHistory = null } = useQuery<PubgHistoryResponse | null>({
    queryKey: ["dashboard", "pubgHistory", user?.id],
    queryFn: () => pubgApi.getHistory(user!.id).catch(() => null),
    staleTime: 5 * 60 * 1000,
    enabled: enabled && gameTitle === "PUBG",
  });

  const isDataLoading =
    enabled &&
    (isStatsLoading ||
      isRoomsLoading ||
      isPopularPostsLoading ||
      isNoticePostsLoading ||
      isClanLoading);

  if (isDataLoading) {
    return <DashboardSkeleton />;
  }

  return (
    <div className="space-y-6">
      <DashboardHero
        gameTitle={gameTitle}
        username={user?.username || "플레이어"}
        rooms={rooms}
        stats={userStats}
        primaryAccount={primaryAccount}
        clan={myClan}
      />

      {/* 두 번째 줄 — 출석 · 배너 */}
      <AttendanceBannerRow />

      <QuickActions gameTitle={gameTitle} />

      {/* 방송 중인 스트리머가 있을 때만 나타나는 섹션 */}
      <ErrorBoundary>
        <LiveStreamersSection />
      </ErrorBoundary>

      {/* 모집중인 내전 */}
      <ActiveRoomsCard rooms={rooms} />

      {/* 메달 상점 — 상품이 돌아가며 3개씩 */}
      <ShopCarousel />

      {/* 내 전적 */}
      <div data-tour="home-my-stats">
        {gameTitle === "PUBG" ? (
          <PubgStatsCard history={pubgHistory} />
        ) : (
          <MyStatsCard
            stats={userStats}
            primaryAccount={primaryAccount}
            championStats={championStats}
            positionStats={positionStats}
          />
        )}
      </div>

      {/* 인기글 + 공지사항 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <PopularPostsCard posts={popularPosts} />
        <NoticePostsCard posts={noticePosts} />
      </div>
    </div>
  );
}
