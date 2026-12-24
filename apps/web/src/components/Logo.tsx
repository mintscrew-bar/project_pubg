import Image from "next/image";
import { cn } from "@/lib/utils";

// DROP.ing 로고 — 직접 그린 도트 글자(빨강 → 주황 그라디언트). SQUADUP 그림에서 바꿨다(2026-12-24).
// 글자 자체가 로고라 아이콘 + 글자 조합을 쓰지 않는다. 좁은 자리에는 「D」 아이콘만.

interface LogoProps {
  className?: string;
  size?: "sm" | "md" | "lg" | "xl";
  variant?: "default" | "icon-only" | "text-only";
  /** 예전 「SQUADUP」 글자용 — 지금은 글자가 그림이라 쓰지 않는다(부르는 쪽 호환용) */
  textClassName?: string;
}

// 글자 로고 원본 비율(497 × 109.2)
const WORD = { width: 497, height: 109 };

// 실제 표시 크기는 Tailwind 클래스로 — 폰에서 한 단계 작게
const wordClassMap = {
  sm: "h-5 md:h-6",
  md: "h-6 md:h-8",
  lg: "h-8 md:h-11",
  xl: "h-10 md:h-14",
};
const iconClassMap = {
  sm: "h-7 w-7 md:h-8 md:w-8",
  md: "h-7 w-7 md:h-10 md:w-10",
  lg: "h-12 w-12 md:h-16 md:w-16",
  xl: "h-16 w-16 md:h-24 md:w-24",
};

export function Logo({
  className,
  size = "md",
  variant = "default",
}: LogoProps) {
  if (variant === "icon-only") {
    return (
      <div className={cn("relative", className)}>
        <Image
          src="/images/droping-icon.svg"
          alt="DROP.ing 로고"
          width={100}
          height={100}
          className={cn("object-contain", iconClassMap[size])}
          priority
          unoptimized
        />
      </div>
    );
  }

  // 글자 로고 — 도트가 뭉개지지 않게 픽셀 그대로 키운다
  return (
    <div className={cn("flex items-center", className)}>
      <Image
        src="/images/droping.svg"
        alt="DROP.ing"
        width={WORD.width}
        height={WORD.height}
        className={cn("w-auto object-contain", wordClassMap[size])}
        style={{ imageRendering: "pixelated" }}
        priority
        unoptimized
      />
    </div>
  );
}
