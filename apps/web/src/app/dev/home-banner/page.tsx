"use client";

// 개발용 프리뷰 — 새 홈 배너 캐러셀. 홈에서 놓이는 크기(PC 3분의 2 폭, 폰 3:2)로 본다
// 접속: http://localhost:3010/dev/home-banner?slide=0
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";
import { HomeBannerCarousel } from "@/components/home/HomeBannerCarousel";

function Inner() {
  const slide = Number(useSearchParams().get("slide") ?? 0);
  // 캡처용 — 아래 줄의 N번째 칸을 눌러 그 장으로 간다
  useEffect(() => {
    document
      .querySelectorAll<HTMLButtonElement>("[aria-label*='번째 배너']")
      [slide]?.click();
  }, [slide]);
  return (
    <div className="p-4 md:p-6">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="hidden h-[300px] border border-white/[0.07] bg-bg-secondary p-4 text-sm text-text-tertiary lg:block">
          출석 칸 자리
        </div>
        <HomeBannerCarousel className="h-[380px] sm:h-auto sm:aspect-[3/2] lg:aspect-auto lg:h-full lg:min-h-[300px]" />
      </div>
    </div>
  );
}

export default function HomeBannerPreview() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}
