"use client";

import { cn } from "@/lib/utils";
import {
  X,
  Menu,
  Home,
  Swords,
  Trophy,
  Users,
  Radio,
  MessageSquare,
  Settings,
  User,
  ExternalLink,
  Shield,
  Moon,
  Sun,
  BookOpen,
  ShoppingBag,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect, useRef } from "react";
import { Logo } from "./Logo";
import { DiscordIcon } from "./icons/DiscordIcon";
import { NEXUS_DISCORD_INVITE_URL } from "@/lib/constants";
import { useAuthStore } from "@/stores/auth-store";
import { usePersistentTheme } from "@/hooks/usePersistentTheme";
import {
  acquireBodyScrollLock,
  releaseBodyScrollLock,
} from "@/lib/body-scroll-lock";
import { GameSwitcher } from "@/components/layout/GameSwitcher";
import {
  DEFAULT_GAME_PREFIX,
  gamePath,
  useNavigationGame,
} from "@/hooks/useCurrentGame";
import { myProfilePath } from "@/lib/profile-routes";
import { scopedSectionPath } from "@/lib/scoped-section-routes";
import { streamingPath } from "@/lib/streaming-path";
import { useIsClient } from "@/hooks/useIsClient";
import { useResetOn } from "@/hooks/useResetOn";
import { BgmControls } from "@/components/bgm/BgmToggle";

interface MobileMenuProps {
  className?: string;
}

export function MobileMenu({ className }: MobileMenuProps) {
  const pathname = usePathname();
  // 다른 페이지로 가면 닫힌다(효과 없이 — useResetOn)
  const [isOpen, setIsOpen] = useResetOn(false, pathname);
  const currentGame = useNavigationGame();
  const { user, isAuthenticated } = useAuthStore();
  const { resolvedTheme, toggleTheme } = usePersistentTheme();
  // 브라우저에서 그리는 중인가 — 효과로 세우지 않고 useIsClient(useSyncExternalStore)로 안다
  const mounted = useIsClient();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const scrollLockOwnerRef = useRef(Symbol("mobile-menu"));
  const wasOpenRef = useRef(false);

  // 관리자/모더레이터 여부 (마운트 후에만 확정 → hydration 불일치 방지)
  const isStaff =
    mounted && (user?.role === "ADMIN" || user?.role === "MODERATOR");

  // Lock body scroll when menu is open
  useEffect(() => {
    const scrollLockOwner = scrollLockOwnerRef.current;
    if (isOpen) {
      wasOpenRef.current = true;
      acquireBodyScrollLock(scrollLockOwner);
      drawerRef.current
        ?.querySelector<HTMLElement>("[data-mobile-menu-close]")
        ?.focus();
    } else {
      releaseBodyScrollLock(scrollLockOwner);
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        menuButtonRef.current?.focus();
      }
    }
    return () => {
      releaseBodyScrollLock(scrollLockOwner);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setIsOpen(false);
        menuButtonRef.current?.focus();
        return;
      }
      if (event.key !== "Tab") return;

      const focusable = Array.from(
        drawerRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, setIsOpen]);

  // 게임별 화면은 현재 게임 프리픽스가 붙는다(`/lol/tournaments`).
  // 옛 경로를 쓰면 리다이렉트를 한 번 더 타고 활성 표시도 어긋난다.
  const navItems = [
    // 로그인한 사람은 랜딩 대신 게임 홈으로
    {
      href: isAuthenticated ? DEFAULT_GAME_PREFIX : "/",
      label: "홈",
      icon: Home,
    },
    {
      href: gamePath(currentGame, "/tournaments"),
      label: "게임",
      icon: Swords,
    },
    {
      href: gamePath(currentGame, "/matches"),
      label: "게임 전적",
      icon: Trophy,
    },
    // 클랜은 게임별로 갈린다. 경로에 프리픽스는 없지만 쿼리로 게임을 넘긴다.
    {
      href: scopedSectionPath("clans", currentGame),
      label: "클랜",
      icon: Users,
    },
    // 스트리머 목록 + 방송 도구 = 「방송」(2026-12-10)
    {
      href: streamingPath(undefined, currentGame),
      label: "방송",
      icon: Radio,
    },
    {
      href: scopedSectionPath("community", currentGame),
      label: "커뮤니티",
      icon: MessageSquare,
    },
    { href: gamePath(currentGame, "/guide"), label: "가이드", icon: BookOpen },
    // 메달 상점 — 게임과 무관한 화면이라 프리픽스 없이
    { href: "/shop", label: "상점", icon: ShoppingBag },
  ];

  const sidebarItems = [
    {
      href: myProfilePath(currentGame),
      label: "내 프로필",
      icon: User,
    },
    {
      href: gamePath(currentGame, "/ranking"),
      // 배그는 랭킹 대신 티어표만 있다
      label: currentGame === "PUBG" ? "티어표" : "랭킹",
      icon: Trophy,
    },
    { href: "/settings", label: "설정", icon: Settings },
  ];

  const isActive = (href: string) => {
    const path = href.split("?")[0];
    // 방송은 스트리머 개인 페이지(/streamers/…)에서도 켠다
    if (path === "/streaming" && pathname.startsWith("/streamers")) return true;
    // 「홈」이 게임 홈(/pubg)을 가리킬 때는 딱 그 주소에서만 켠다 — 안 그러면
    // /pubg/… 아래 모든 화면에서 홈이 켜진다
    if (path === DEFAULT_GAME_PREFIX) return pathname === path;
    return (
      pathname === path || (path !== "/" && pathname.startsWith(`${path}/`))
    );
  };

  return (
    <div className={cn("nav:hidden", className)}>
      {/* Menu Button */}
      <button
        ref={menuButtonRef}
        onClick={() => setIsOpen(true)}
        // 좁은 폰에서는 40px — 헤더 버튼 일곱 개가 360px 안에 들어가게(넘치면 화면 전체가 옆으로 밀린다)
        className="inline-flex min-h-10 min-w-10 sm:min-h-11 sm:min-w-11 items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        aria-label="메뉴 열기"
        aria-expanded={isOpen}
      >
        <Menu className="h-6 w-6" />
      </button>

      {/* Overlay */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 animate-fade-in"
          onClick={() => setIsOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Drawer */}
      <div
        ref={drawerRef}
        className={cn(
          "fixed top-0 left-0 bottom-0 w-72 bg-bg-secondary border-r border-bg-tertiary z-50 flex flex-col transform transition-transform duration-300 ease-out",
          isOpen ? "translate-x-0" : "-translate-x-full",
        )}
        aria-hidden={!isOpen}
        role="dialog"
        aria-modal={isOpen ? true : undefined}
        aria-label="사이트 메뉴"
        inert={!isOpen}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-bg-tertiary flex-shrink-0">
          <GameSwitcher className="mr-auto" />
          <Link
            href="/?home=overview"
            className="flex items-center gap-2"
            onClick={() => setIsOpen(false)}
          >
            <Logo size="sm" variant="icon-only" />
            <span className="text-xl font-bold text-text-primary">
              DROP.ing
            </span>
          </Link>
          <button
            data-mobile-menu-close
            onClick={() => setIsOpen(false)}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
            aria-label="메뉴 닫기"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Navigation — 내용이 화면보다 길 때 스크롤 */}
        <nav className="flex-1 overflow-y-auto p-4 space-y-6">
          <div>
            <h3 className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-2 px-3">
              메뉴
            </h3>
            <ul className="space-y-1">
              {navItems.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={() => setIsOpen(false)}
                    className={cn(
                      "flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors",
                      isActive(item.href)
                        ? "bg-accent-primary/10 text-accent-primary"
                        : "text-text-secondary hover:text-text-primary hover:bg-bg-tertiary",
                    )}
                  >
                    <item.icon className="h-5 w-5" />
                    <span className="font-medium">{item.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {mounted && isAuthenticated ? (
            <div>
              <h3 className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-2 px-3">
                내 계정
              </h3>
              <ul className="space-y-1">
                {sidebarItems.map((item) => (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={() => setIsOpen(false)}
                      className={cn(
                        "flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors",
                        isActive(item.href)
                          ? "bg-accent-primary/10 text-accent-primary"
                          : "text-text-secondary hover:text-text-primary hover:bg-bg-tertiary",
                      )}
                    >
                      <item.icon className="h-5 w-5" />
                      <span className="font-medium">{item.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : mounted ? (
            <div>
              <h3 className="mb-2 px-3 text-xs font-semibold uppercase tracking-wider text-text-tertiary">
                내 계정
              </h3>
              <Link
                href="/auth/login"
                onClick={() => setIsOpen(false)}
                className="flex min-h-11 items-center gap-3 rounded-lg bg-accent-primary px-3 py-2.5 font-semibold text-accent-on transition-colors hover:bg-accent-hover"
              >
                <User className="h-5 w-5" />
                Discord로 로그인
              </Link>
            </div>
          ) : null}

          {/*
            배경음악 — 폰(640px 미만)에서는 헤더의 배경음 버튼을 빼고 여기서 다룬다.
            그보다 넓으면 헤더 버튼이 있으니 메뉴에는 두지 않는다.
          */}
          {mounted && (
            <div className="sm:hidden">
              <h3 className="mb-2 px-3 text-xs font-semibold uppercase tracking-wider text-text-tertiary">
                배경음악
              </h3>
              <div className="rounded-xl bg-bg-tertiary/40 p-3 [&>*:first-child]:mt-0">
                <BgmControls />
              </div>
            </div>
          )}

          <div>
            <h3 className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-2 px-3">
              환경설정
            </h3>
            <ul className="space-y-1">
              {/* 테마 토글 — 헤더에서 모바일 한정으로 이곳으로 이동 */}
              {mounted && (
                <li>
                  <button
                    onClick={toggleTheme}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-tertiary transition-colors"
                  >
                    <span className="flex items-center gap-3">
                      {resolvedTheme === "dark" ? (
                        <Sun className="h-5 w-5" />
                      ) : (
                        <Moon className="h-5 w-5" />
                      )}
                      <span className="font-medium">
                        {resolvedTheme === "dark" ? "라이트 모드" : "다크 모드"}
                      </span>
                    </span>
                  </button>
                </li>
              )}
              {/* 관리자 패널 — 관리자/모더레이터만 노출 (헤더에서 이동) */}
              {isStaff && (
                <li>
                  <Link
                    href="/admin"
                    onClick={() => setIsOpen(false)}
                    className={cn(
                      "flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors",
                      isActive("/admin")
                        ? "bg-accent-primary/10 text-accent-primary"
                        : "text-text-secondary hover:text-text-primary hover:bg-bg-tertiary",
                    )}
                  >
                    <Shield className="h-5 w-5" />
                    <span className="font-medium">관리자 패널</span>
                  </Link>
                </li>
              )}
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-2 px-3">
              커뮤니티
            </h3>
            <a
              href={NEXUS_DISCORD_INVITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between rounded-lg border border-[#5865F2]/30 bg-[#5865F2]/10 px-3 py-3 font-medium text-[#5865F2] transition-colors hover:bg-[#5865F2]/20 dark:border-[#5865F2]/20 dark:text-[#C7D2FE]"
            >
              <span className="flex items-center gap-3">
                <DiscordIcon className="h-5 w-5" />
                <span className="font-medium">Discord 참가</span>
              </span>
              <ExternalLink className="h-4 w-4" />
            </a>
          </div>
        </nav>
      </div>
    </div>
  );
}
