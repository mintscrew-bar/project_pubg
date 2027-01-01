"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Home,
  LineChart,
  MonitorPlay,
  Settings,
  Shield,
  ShoppingBag,
  Users,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useGamePrefix } from "@/hooks/useCurrentGame";
import { useAuthStore } from "@/stores/auth-store";
import { Avatar } from "@/components/ui";
import { UserAvatarDecoration } from "@/components/cosmetics/UserAvatarDecoration";

interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** 지금 화면이 이 메뉴인지 */
  active: (pathname: string, tab: string | null) => boolean;
}

/**
 * 앱 틀 왼쪽 메뉴 — 홈·내전·전적·클랜·상점·방송·설정, 맨 아래 내 사진(아바타 테두리 꾸미기).
 * 홈 말고는 지금 사이트 화면을 그대로 연다.
 */
export function DesktopNav() {
  const pathname = usePathname();
  const tab = useSearchParams().get("tab");
  const prefix = useGamePrefix();
  const user = useAuthStore((s) => s.user);

  const items: NavItem[] = [
    {
      label: "홈",
      href: "/desktop",
      icon: Home,
      active: (p) => p.startsWith("/desktop"),
    },
    {
      label: "게임",
      href: `${prefix}/tournaments`,
      icon: Users,
      active: (p) =>
        /^\/[^/]+\/(tournaments|auction|draft|role-selection)/.test(p),
    },
    {
      label: "전적",
      href: `${prefix}/matches`,
      icon: LineChart,
      active: (p) => /^\/[^/]+\/matches/.test(p),
    },
    {
      // 내 클랜이 있으면 클랜 홈, 없으면 둘러보기(/clans 가 알아서 고른다)
      label: "클랜",
      href: "/clans",
      icon: Shield,
      active: (p) => p.startsWith("/clans"),
    },
    {
      label: "상점",
      href: "/shop",
      icon: ShoppingBag,
      active: (p) => p.startsWith("/shop"),
    },
    {
      label: "방송",
      href: "/streaming",
      icon: MonitorPlay,
      active: (p, t) =>
        p === "/streaming" ||
        p.startsWith("/streamers") ||
        p.startsWith("/settings/broadcast") ||
        (p === "/settings" && t === "broadcast") ||
        p.startsWith("/broadcast-control"),
    },
    {
      label: "설정",
      href: "/settings",
      icon: Settings,
      active: (p, t) => p === "/settings" && t !== "broadcast",
    },
  ];

  return (
    <nav
      data-desktop-nav
      className="fixed bottom-0 left-0 top-10 z-[55] flex w-[72px] flex-col items-center gap-1.5 bg-bg-primary pt-2.5"
    >
      {items.map(({ label, href, icon: Icon, active }) => {
        const on = active(pathname, tab);
        return (
          <Link
            key={label}
            href={href}
            data-nav-item
            aria-current={on ? "page" : undefined}
            className={cn(
              "flex h-14 w-14 flex-col items-center justify-center gap-1 rounded-2xl text-[11px] font-bold transition-colors",
              on
                ? "bg-accent-primary/15 text-text-primary"
                : "text-text-muted hover:bg-bg-tertiary hover:text-text-secondary",
            )}
          >
            <Icon
              className={cn("h-[22px] w-[22px]", on && "text-accent-primary")}
              strokeWidth={1.8}
            />
            {label}
          </Link>
        );
      })}
      <div className="flex-1" />
      {user && (
        <Link
          href={`/users/${user.id}`}
          className="mb-3.5"
          aria-label="내 프로필"
        >
          <UserAvatarDecoration userId={user.id} size={38}>
            <Avatar src={user.avatar} fallback={user.username?.[0]} size="sm" />
          </UserAvatarDecoration>
        </Link>
      )}
    </nav>
  );
}
