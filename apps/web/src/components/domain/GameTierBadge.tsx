import type { ComponentProps } from "react";
import { pubgTierLabel } from "@nexus/types";
import { cn } from "@/lib/utils";
import { TierBadge } from "./TierBadge";

/**
 * 게임에 맞는 등급 배지.
 *
 * 롤 방은 라이엇 티어 배지를, 배그 방은 편성 등급(1~9티어·배린이)을 그린다.
 * 롤 배지에 배그 선수를 그대로 넘기면 티어가 비어 「언랭」으로 떴다 —
 * 경매·드래프트의 팀 칸이 전부 언랭으로 보이던 원인이다.
 *
 * 배그 방인지는 선수 값으로 가린다: 서버가 배그 방에서만 `nexusTier` 칸을 싣는다
 * (등급이 없어도 칸은 null 로 온다).
 */
export function GameTierBadge({
  player,
  ...tierBadgeProps
}: {
  player: { nexusTier?: string | null } | null | undefined;
} & ComponentProps<typeof TierBadge>) {
  if (player && player.nexusTier !== undefined) {
    return (
      <span
        className={cn(
          "flex-shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-bold",
          player.nexusTier
            ? "bg-accent-primary/15 text-accent-primary"
            : "bg-bg-tertiary text-text-muted",
        )}
        title="편성 등급"
      >
        {pubgTierLabel(player.nexusTier)}
      </span>
    );
  }
  return <TierBadge {...tierBadgeProps} />;
}
