"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { GAMES } from "@nexus/types";
import { streamerApi, type StreamerListItem } from "@/lib/api-client";
import { getDesktopBridge } from "@/lib/desktop";
import { CarouselFrame, useCarousel } from "./carousel";

const PLATFORM: Record<string, { label: string; className: string }> = {
  CHZZK: { label: "치지직", className: "bg-[#00ffa3] text-black" },
  SOOP: { label: "숲", className: "bg-[#5b8cff] text-white" },
};

/** 캐러셀에 넣을 방송 수(시청자 많은 순) */
const MAX_LIVES = 6;

/**
 * 지금 방송 중인 스트리머(시청자 많은 순) — 홈이 「방송 중」 블록을 띄울지도 이걸로 정한다.
 * 같은 쿼리 키라 블록과 홈이 함께 불러도 요청은 한 번이다.
 */
export function useLiveStreamers() {
  const { data, isSuccess } = useQuery({
    queryKey: ["desktop", "live-streamers"],
    queryFn: () => streamerApi.list("LOL"),
    refetchInterval: 60_000,
  });
  const lives = (data ?? [])
    .filter((s) => s.live?.isLive)
    .sort((a, b) => (b.live?.viewerCount ?? 0) - (a.live?.viewerCount ?? 0))
    .slice(0, MAX_LIVES);
  return { lives, loaded: isSuccess };
}

/**
 * 앱 홈 「방송 중」 캐러셀(시안 C1, 2026-12-10) — 한 명씩 큰 썸네일로 넘어간다.
 * 시참 내전 방이 있으면 누르면 그 방으로, 없으면 방송 보기(기본 브라우저).
 * 방송하는 사람이 없으면 홈이 이 블록을 숨기고 상점을 키운다.
 */
export function LiveStreamers() {
  const router = useRouter();
  const { lives } = useLiveStreamers();
  const { index, setIndex, step, hoverProps } = useCarousel(lives.length);
  const s = lives[index];

  const open = (st: StreamerListItem) => {
    if (st.activeRoom) {
      router.push(
        `/${GAMES[st.activeRoom.gameTitle ?? "LOL"].slug}/tournaments/${st.activeRoom.id}/lobby`,
      );
      return;
    }
    const bridge = getDesktopBridge();
    if (bridge) void bridge.openExternal(st.channelUrl);
    else window.open(st.channelUrl, "_blank", "noopener,noreferrer");
  };

  if (!s) return null;
  const platform = PLATFORM[s.platform] ?? {
    label: s.platform,
    className: "bg-bg-elevated",
  };
  const thumb = s.live?.thumbnailUrl ?? s.channelImageUrl;

  return (
    <section
      data-home-live
      {...hoverProps}
      className="flex h-[238px] shrink-0 flex-col rounded-lg bg-bg-tertiary px-4 py-3.5"
    >
      <div className="mb-3 flex items-center gap-1.5">
        <h2 className="text-[13px] font-extrabold text-text-secondary">
          방송 중
        </h2>
        <span className="text-xs font-bold tabular-nums text-text-muted">
          {lives.length}명
        </span>
        <Link
          href="/streaming?tab=streamers"
          className="ml-auto text-xs font-bold text-accent-primary"
        >
          전체 →
        </Link>
      </div>
      <CarouselFrame
        count={lives.length}
        index={index}
        onStep={step}
        onDot={setIndex}
        label="방송"
      >
        <button
          key={s.userId}
          type="button"
          onClick={() => open(s)}
          className="absolute inset-0 bg-bg-secondary bg-cover bg-center text-left"
          style={thumb ? { backgroundImage: `url(${thumb})` } : undefined}
        >
          <span className="absolute left-2.5 top-2.5 flex items-center gap-1">
            <span className="rounded-sm bg-accent-danger px-1.5 text-[10px] font-black text-white">
              LIVE
            </span>
            <span
              className={`rounded-sm px-1.5 text-[10px] font-black ${platform.className}`}
            >
              {platform.label}
            </span>
          </span>
          <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-3.5 pb-3 pt-8 pr-20">
            <b className="block truncate text-base font-extrabold text-white">
              {s.username}
            </b>
            <span className="block truncate text-xs text-white/75">
              {s.activeRoom ? (
                <span className="font-bold text-[#a5b4fc]">시참 게임 참가</span>
              ) : (
                (s.live?.title ?? s.channelName)
              )}
              {s.live?.viewerCount != null &&
                ` · 시청 ${s.live.viewerCount.toLocaleString()}`}
            </span>
          </span>
        </button>
      </CarouselFrame>
    </section>
  );
}
