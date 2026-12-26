import {
  pubgTierLabel,
  type PubgTierBand as PubgTierBandValue,
} from "@nexus/types";
import { cn } from "@/lib/utils";

/** 구간 칩 색 — 상일수록 진하게 */
const BAND_CHIP: Record<PubgTierBandValue, string> = {
  상: "bg-accent-primary text-accent-on",
  중: "bg-accent-primary/45 text-white",
  하: "bg-white/15 text-white/80",
};

/** 상·중·하 칩 하나 */
export function PubgBandChip({
  band,
  className,
}: {
  band: PubgTierBandValue;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex h-4 w-4 flex-none items-center justify-center rounded text-[10px] font-black leading-none",
        BAND_CHIP[band],
        className,
      )}
    >
      {band}
    </span>
  );
}

/**
 * 편성 등급 태그 — 「7티어 [상]」.
 * 티어표·대기실 카드·호버 프로필·프로필이 같은 모양을 쓴다.
 * - dark: 카드 그림 위에 얹는 어두운 바탕(대기실·티어표 카드의 왼쪽 위)
 * - tint: 옅은 강조색 바탕(프로필·호버 프로필의 글줄 안)
 */
export function PubgTierTag({
  tier,
  band,
  tone = "dark",
  className,
}: {
  tier: string | null | undefined;
  band: PubgTierBandValue | null | undefined;
  tone?: "dark" | "tint";
  className?: string;
}) {
  return (
    <span
      title="편성 등급"
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-black",
        tone === "dark"
          ? tier
            ? "bg-black/45 text-accent-primary"
            : "bg-black/35 text-white/50"
          : tier
            ? "bg-accent-primary/15 text-accent-primary"
            : "bg-bg-tertiary text-text-tertiary",
        className,
      )}
    >
      {pubgTierLabel(tier)}
      {band && <PubgBandChip band={band} />}
    </span>
  );
}
