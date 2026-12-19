"use client";

/**
 * 편성 화면(드래프트·경매)의 실력 배지.
 *
 * 롤 선수는 라이엇 티어 배지를, 배그 선수는 NEXUS 편성 등급을 보여준다.
 * 서버는 배그 선수의 `tier` 를 비워 보낸다(`draft-player.util.ts`) —
 * 롤 배지를 그대로 그리면 배그 방에서 전원 "UNRANKED" 가 뜬다.
 */
import { TierBadge } from "./TierBadge";
import { cn } from "@/lib/utils";

export interface PlayerStrengthLike {
  tier?: string | null;
  nexusTier?: string | null;
}

export function PlayerStrengthBadge({
  player,
  size = "sm",
  className,
  showIcon,
}: {
  player: PlayerStrengthLike;
  size?: "sm" | "md";
  className?: string;
  /** 롤 티어 배지의 아이콘 표시 여부 (TierBadge 로 그대로 넘긴다) */
  showIcon?: boolean;
}) {
  if (player.tier) {
    return (
      <TierBadge
        tier={player.tier}
        size={size}
        className={className}
        {...(showIcon === undefined ? {} : { showIcon })}
      />
    );
  }
  return (
    <span
      className={cn(
        "whitespace-nowrap rounded-chip bg-bg-elevated px-1.5 py-0.5 font-bold text-text-secondary",
        size === "sm" ? "text-[10px]" : "text-xs",
        className,
      )}
    >
      {player.nexusTier ? `${player.nexusTier}티어` : "등급 산정 전"}
    </span>
  );
}
