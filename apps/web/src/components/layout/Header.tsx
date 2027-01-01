"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/Logo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { UserMenu } from "@/components/UserMenu";
import { MobileMenu } from "@/components/MobileMenu";
import { DiscordIcon } from "@/components/icons/DiscordIcon";
import { Users } from "lucide-react";
import { useAuthStore } from "@/stores/auth-store";
import { useFriendStore } from "@/stores/friend-store";
import { NEXUS_DISCORD_INVITE_URL } from "@/lib/constants";
import { GameSwitcher } from "@/components/layout/GameSwitcher";
import { BgmToggle } from "@/components/bgm/BgmToggle";
import { DesktopLcuStatus } from "./DesktopLcuStatus";
import { NotificationBell } from "@/components/NotificationBell";
import { MedalChip } from "@/components/cosmetics/MedalChip";
import {
  DEFAULT_GAME_PREFIX,
  gamePath,
  useNavigationGame,
} from "@/hooks/useCurrentGame";
import { scopedSectionPath } from "@/lib/scoped-section-routes";
import { streamingPath } from "@/lib/streaming-path";
import { useIsClient } from "@/hooks/useIsClient";

// 게임별 화면은 `/lol/*` 처럼 현재 게임 프리픽스가 붙는다.
// 옛 경로를 그대로 쓰면 매 클릭마다 리다이렉트를 한 번 더 타고,
// pathname(`/lol/tournaments`)과 href(`/tournaments`)가 달라 활성 표시도 깨진다.
const gameNavItems = [
  { path: "/tournaments", label: "게임" },
  { path: "/matches", label: "게임 전적" },
  { path: "/ranking", label: "랭킹" },
];

export function Header() {
  const pathname = usePathname();
  const currentGame = useNavigationGame();
  const navItems = [
    ...gameNavItems.map((item) => ({
      href: gamePath(currentGame, item.path),
      // 배그는 랭킹 대신 티어표만 있다
      label:
        item.path === "/ranking" && currentGame === "PUBG"
          ? "티어표"
          : item.label,
    })),
    /*
     * 클랜은 게임별로 갈린다(롤 클랜 ≠ 배그 클랜). 경로에 프리픽스는 없지만
     * 쿼리로 게임을 실어 보낸다 — 전에는 `/clans` 만 보내 놓고 화면이 그걸
     * 롤로 해석해서, 배그를 보던 사람이 눌러도 롤 클랜이 떴다.
     */
    { href: scopedSectionPath("clans", currentGame), label: "클랜" },
    // 스트리머 목록 + 방송 도구를 합친 「방송」(2026-12-10). 스트리머 개인 페이지에서도 켜진다
    {
      href: streamingPath(undefined, currentGame),
      label: "방송",
      alsoActive: ["/streamers"],
    },
    {
      href: scopedSectionPath("community", currentGame),
      label: "커뮤니티",
    },
    // 가이드는 프로필 드롭다운으로 옮겼다(2026-12-10) — 로그아웃 상태는 사이트 맨 아래 「가이드 · 자료」
    // 메달 상점 — 게임과 무관한 화면이라 프리픽스 없이
    { href: "/shop", label: "상점" },
  ];
  const { isAuthenticated, user } = useAuthStore();
  const {
    togglePanel,
    isOpen,
    pendingRequests,
    clanInvites,
    clanJoinRequests,
    roomInvites,
    fetchFriends,
  } = useFriendStore();
  // 친구 버튼 배지 — 내가 처리할 것만 센다: 받은 친구 요청 + 받은 클랜 초대 +
  // 내가 관리하는 클랜의 가입 요청 + 받은 내전 초대. (예전에는 PENDING 전체를
  // 세서 내가 보낸 요청까지 배지에 올라갔다.)
  const incomingCount =
    pendingRequests.filter(
      (r: any) => r.status === "PENDING" && r.friendId === user?.id,
    ).length +
    clanInvites.length +
    clanJoinRequests.length +
    roomInvites.length;

  // 친구·클랜 요청은 알림(종)이 아니라 친구창에서 처리한다. 창을 열기 전에도
  // 배지가 보여야 하므로 로그인되면 한 번 불러온다.
  useEffect(() => {
    if (isAuthenticated && user?.id) void fetchFriends();
  }, [isAuthenticated, user?.id, fetchFriends]);

  // ---------------------------------------------------------------
  // Hydration 불일치 방지:
  // Zustand persist(localStorage)와 auth 상태는 클라이언트에서만 확정된다.
  // 서버 렌더링 시점에는 isAuthenticated=false, isOpen=false로 고정된 빈 상태를
  // 렌더링해야 서버 HTML과 클라이언트 첫 렌더가 일치한다.
  // mounted=true가 되면 실제 클라이언트 상태로 전환하여 UI를 업데이트한다.
  // ---------------------------------------------------------------
  // 브라우저에서 그리는 중인가 — 효과로 세우지 않고 useIsClient(useSyncExternalStore)로 안다
  const mounted = useIsClient();

  // 마운트 전(SSR/hydration 단계): 클라이언트 전용 상태를 참조하지 않도록
  // isAuthenticated/isOpen/incomingCount를 모두 기본값으로 처리
  const clientIsAuthenticated = mounted && isAuthenticated;
  const clientIsOpen = mounted && isOpen;
  const clientIncomingCount = mounted ? incomingCount : 0;
  const clientUser = mounted ? user : null;

  const isActive = (href: string, alsoActive?: string[]) => {
    return [href.split("?")[0], ...(alsoActive ?? [])].some(
      (path) => pathname === path || pathname.startsWith(`${path}/`),
    );
  };

  return (
    // 좁은 폰(640px 미만)에서는 로고 글자를 숨기고 여백·버튼을 한 단계 줄인다.
    // 로그인하면 오른쪽에 배경음·메달·친구·알림·프로필이 붙어 360px 폭에서 약 100px 넘쳤고,
    // 넘친 만큼 화면 전체가 옆으로 밀려 프로필 사진이 헤더 밖 빈 줄에 떠 보였다.
    <header
      data-site-chrome
      className="bg-bg-secondary border-b border-bg-tertiary px-2 py-2 sm:px-3 md:px-4 md:py-3 flex justify-between items-center gap-2 sm:gap-3 z-50 sticky top-0"
    >
      {/* Left: Logo + Mobile Menu */}
      <div className="flex shrink-0 items-center gap-1 sm:gap-2">
        <MobileMenu />
        {/* 로그인한 사람은 랜딩 대신 게임 홈으로 */}
        <Link
          href={clientIsAuthenticated ? DEFAULT_GAME_PREFIX : "/"}
          className="flex items-center"
          aria-label="DROP.ing 홈"
        >
          <Logo className="h-8 w-auto" textClassName="hidden sm:inline" />
        </Link>
        <GameSwitcher className="hidden sm:flex" />
      </div>

      {/* Center: Navigation (kept compact until wide desktop to avoid crowding) */}
      <nav className="hidden min-w-0 flex-1 justify-center nav:flex">
        <ul className="flex space-x-1">
          {navItems.map((item) => (
            <li key={item.href}>
              <Link
                href={item.href}
                className={cn(
                  "whitespace-nowrap px-3 py-2 rounded-lg font-medium transition-colors duration-150",
                  isActive(
                    item.href,
                    "alsoActive" in item ? item.alsoActive : undefined,
                  )
                    ? "bg-accent-primary/10 text-accent-primary"
                    : "text-text-secondary hover:text-text-primary hover:bg-bg-tertiary",
                )}
              >
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {/* 오른쪽: 배경음악 · 메달(출석) · 친구 · 알림 · 프로필 */}
      {/* 버튼은 모두 같은 크기·같은 모양(바탕 없는 아이콘, 누르거나 올리면 옅은 바탕)이고 간격도 하나로 맞춘다 */}
      <div className="flex shrink-0 items-center gap-0.5 sm:gap-1 md:gap-1.5">
        {/*
          Discord 는 로그인 전에만 헤더에 둔다. 로그인하면 프로필 메뉴 안으로 들어간다
          (헤더 정리 — 바깥엔 배경음악·메달·친구·알림·프로필만).
        */}
        {!clientIsAuthenticated && (
          <a
            href={NEXUS_DISCORD_INVITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hidden min-h-11 min-w-11 items-center justify-center rounded-lg text-[#5865F2] transition-colors duration-150 hover:bg-[#5865F2]/10 dark:text-[#8EA1FF] nav:inline-flex"
            title="Discord 커뮤니티"
            aria-label="Discord 커뮤니티"
          >
            <DiscordIcon className="h-5 w-5" />
          </a>
        )}
        {/*
          배경음악 토글: 경매·드래프트 중에도 바로 끌 수 있게 헤더에 둔다.
          폰(640px 미만)에서는 헤더 자리를 아끼려고 햄버거 메뉴 안으로 옮긴다.
        */}
        <BgmToggle className="hidden sm:block" />
        {/* 데스크톱 앱 안에서만 — 롤 클라이언트 연결 상태 */}
        <DesktopLcuStatus />
        {/* 가진 메달 — 늘 보이게. 새로 받으면 「+N」이 떠오르고, 오늘 출석 전이면 점이 뜬다 */}
        {clientIsAuthenticated && <MedalChip />}
        {/* 친구 목록 버튼: 마운트 후에만 표시하여 뱃지 카운트 hydration 불일치 방지 */}
        {clientIsAuthenticated && (
          <button
            onClick={togglePanel}
            className={cn(
              "relative inline-flex min-h-10 min-w-10 sm:min-h-11 sm:min-w-11 items-center justify-center rounded-lg transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
              clientIsOpen
                ? "bg-accent-primary/10 text-accent-primary"
                : "text-text-secondary hover:text-text-primary hover:bg-bg-tertiary",
            )}
            title="친구 목록"
            aria-label={`친구 목록${clientIncomingCount > 0 ? `, 새 요청 ${clientIncomingCount}건` : ""}`}
          >
            <Users className="h-5 w-5" />
            {clientIncomingCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 w-4 h-4 flex items-center justify-center bg-accent-danger text-white text-[9px] font-bold rounded-full">
                {clientIncomingCount}
              </span>
            )}
          </button>
        )}
        {/*
          알림(종) — 커뮤니티 댓글·방송 시작·경기 결과·관리자 메시지.
          친구·클랜 관련은 친구창이 맡는다(운영자 결정, 2026-09-22).
          마운트 후에만 그려 배지 hydration 불일치를 막는다.
        */}
        {clientIsAuthenticated && <NotificationBell />}
        {/* 테마 토글은 로그인 전에만 — 로그인하면 프로필 메뉴 안에 있다 */}
        {!clientIsAuthenticated && (
          <div className="hidden nav:block">
            <ThemeToggle />
          </div>
        )}
        <UserMenu />
      </div>
    </header>
  );
}
