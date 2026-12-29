"use client";

import { useEffect, useRef, useState } from "react";

/** 수동 편성 대기실의 기준 크기(px) — 4팀 16칸과 아래 대기석·관전 띠가 스크롤 없이 들어가는 자리 */
const LOBBY_FRAME_BASE = { width: 1600, height: 716 };

/**
 * 대기실 틀 — 안쪽을 통째로 키우거나 줄여서 어떤 화면에서도 같은 비율로 딱 맞춘다.
 *
 * 수동 편성은 팀 4개 × 카드 2줄이라 1440×900 에서는 둘째 줄이 잘려 안쪽 스크롤이 생기고,
 * 큰 모니터에서는 칸만 넓어져 화면마다 모양이 달랐다(2026-12-29 사용자 요청).
 * 폭·높이 중 더 빠듯한 쪽에 맞춘 배율을 쓰므로 기준 크기만큼은 항상 화면 안에 들어온다.
 * 경매 화면 틀(AuctionScaleFrame)과 같은 방식이지만, 여기는 작은 화면에서 줄이기도 한다.
 * 폰·태블릿(1024px 미만)은 이 틀을 쓰지 않고 탭 배치를 그대로 쓴다.
 */
export function LobbyFitFrame({
  enabled,
  children,
}: {
  /** 끄면 아무것도 감싸지 않고 그대로 그린다 (수동 편성이 아닌 방) */
  enabled: boolean;
  children: React.ReactNode;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{
    scale: number;
    width: number;
    height: number;
  } | null>(null);
  useEffect(() => {
    const frame = frameRef.current;
    if (!enabled || !frame) return;
    const observer = new ResizeObserver(() => {
      const width = frame.clientWidth;
      const height = frame.clientHeight;
      // 폰 배치에서는 이 틀이 숨겨져 크기가 0 이다
      if (!width || !height) return;
      const scale = Math.min(
        width / LOBBY_FRAME_BASE.width,
        height / LOBBY_FRAME_BASE.height,
      );
      setFit({ scale, width: width / scale, height: height / scale });
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [enabled]);

  if (!enabled) return <>{children}</>;
  return (
    <div
      ref={frameRef}
      className="hidden min-h-0 min-w-0 flex-1 overflow-hidden lg:block"
    >
      <div
        className="flex h-full w-full"
        style={
          fit
            ? { zoom: fit.scale, width: fit.width, height: fit.height }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  );
}
