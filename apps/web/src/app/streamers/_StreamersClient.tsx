"use client";

import Link from "next/link";
import { useState } from "react";
import { useFillHeight } from "@/hooks/useFillHeight";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { ArrowRight, Radio, Sparkles } from "lucide-react";
import { streamerApi } from "@/lib/api-client";
import { LoadingSpinner } from "@/components/ui";
import {
  formatLastLive,
  LiveStreamerCard,
  StreamerSideRow,
} from "@/components/domain/StreamerCard";
import type { StreamerListItem } from "@/lib/api-client";
import { useAuthStore } from "@/stores/auth-store";
import { useToast } from "@/components/ui/Toast";
import { useRouter } from "next/navigation";
import { StreamersTour } from "@/components/onboarding/PrimaryPageTours";
import { useNavigationGame } from "@/hooks/useCurrentGame";
import { GameSectionTabs } from "@/components/GameSectionTabs";
import { streamingPath } from "@/lib/streaming-path";
import { AdSlotCard } from "@/components/ads/AdSlot";

/**
 * 스트리머 목록 — 방송 화면(/streaming)의 「스트리머」 탭.
 * 예전 /streamers 는 이 탭으로 보낸다. 맨 위에 파트너 모집 칸(예전 사이트 위쪽 띠를 옮김).
 */
export function StreamersClient() {
  const game = useNavigationGame();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { isAuthenticated, user } = useAuthStore();
  const { addToast } = useToast();
  // 방송 격자 정렬·거르기, 왼쪽 목록 거르기
  const [sort, setSort] = useState<"viewers" | "recent">("viewers");
  const [recruitOnly, setRecruitOnly] = useState(false);
  const [sideFilter, setSideFilter] = useState<"all" | "following">("all");

  const { data, isLoading, isError } = useQuery({
    queryKey: ["streamers", game, user?.id ?? null],
    queryFn: () => streamerApi.list(game),
    // 라이브 상태는 서버가 1분마다 갱신하므로 화면도 비슷한 주기로 따라간다.
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  // 왼쪽 목록은 화면 아래까지 — 내용만큼만 늘면 어중간한 데서 끝났다(2026-12-10). 파트너 칸은 맨 아래
  // 목록을 불러온 뒤에야 칸이 생긴다 — 칸이 붙는 순간 잰다
  const [asideRef, asideHeight] = useFillHeight<HTMLElement>({ min: 360 });

  const followMutation = useMutation({
    mutationFn: async (streamer: StreamerListItem) => {
      if (streamer.isFollowing) {
        await streamerApi.unfollow(streamer.userId);
      } else {
        await streamerApi.follow(streamer.userId);
      }
      return streamer;
    },
    onSuccess: (streamer) => {
      // 두 게임 모두에 등록된 스트리머의 팔로우 상태가 다른 탭에도 반영되어야 한다.
      void queryClient.invalidateQueries({ queryKey: ["streamers"] });
      addToast(
        streamer.isFollowing
          ? "방송 시작 알림을 해제했습니다."
          : "방송을 시작하면 알림으로 알려드릴게요.",
        "success",
      );
    },
    onError: () => addToast("알림 설정을 변경하지 못했습니다.", "error"),
  });

  const toggleFollow = (streamer: StreamerListItem) => {
    if (!isAuthenticated) {
      router.push(
        `/auth/login?redirect=${encodeURIComponent(streamingPath("streamers", game))}`,
      );
      return;
    }
    followMutation.mutate(streamer);
  };

  const streamers = data ?? [];
  const isLive = (s: StreamerListItem) =>
    (s.channels?.length ? s.channels : [s]).some((c) => c.live?.isLive);
  // 방송 중 채널의 시청자 수·시작 시각(여러 채널이면 시청자 많은 쪽)
  const liveInfo = (s: StreamerListItem) => {
    const lives = (s.channels?.length ? s.channels : [s])
      .map((c) => c.live)
      .filter((l) => l?.isLive);
    return {
      viewers: Math.max(0, ...lives.map((l) => l?.viewerCount ?? 0)),
      startedAt: Math.max(
        0,
        ...lives.map((l) => (l?.startedAt ? Date.parse(l.startedAt) : 0)),
      ),
    };
  };

  // 오른쪽 방송 격자 — 정렬·「시참 모집 중만」
  const liveStreamers = streamers
    .filter(isLive)
    .filter((s) => !recruitOnly || !!s.activeRoom)
    .sort((a, b) =>
      sort === "viewers"
        ? liveInfo(b).viewers - liveInfo(a).viewers
        : liveInfo(b).startedAt - liveInfo(a).startedAt,
    );
  // 왼쪽 목록 — 방송 중(시청자 많은 순) → 최근 방송 순. 「알림 켠」이면 팔로우한 사람만
  const sideStreamers = streamers
    .filter((s) => sideFilter === "all" || s.isFollowing)
    .sort((a, b) => {
      const la = isLive(a),
        lb = isLive(b);
      if (la !== lb) return la ? -1 : 1;
      if (la) return liveInfo(b).viewers - liveInfo(a).viewers;
      return (
        (b.lastLiveAt ? Date.parse(b.lastLiveAt) : 0) -
        (a.lastLiveAt ? Date.parse(a.lastLiveAt) : 0)
      );
    });
  const recentOff = streamers
    .filter((s) => !isLive(s) && s.lastLiveAt)
    .sort((a, b) => Date.parse(b.lastLiveAt!) - Date.parse(a.lastLiveAt!))[0];
  const pendingFor = (s: StreamerListItem) =>
    followMutation.isPending && followMutation.variables?.userId === s.userId;

  const chip = (on: boolean) =>
    cn(
      "inline-flex h-8 items-center whitespace-nowrap rounded-lg px-3 text-xs font-bold transition-colors",
      on
        ? "bg-accent-primary/15 text-accent-primary"
        : "bg-bg-tertiary text-text-secondary hover:text-text-primary",
    );

  const partner = (
    <Link
      data-tour="streamers-intro"
      href="/partners"
      className="group block rounded-lg bg-gradient-to-r from-accent-primary/15 to-accent-primary/5 px-3 py-2.5 transition-colors hover:from-accent-primary/20"
    >
      <p className="flex items-center gap-1.5 text-xs font-bold text-text-primary">
        <Sparkles className="h-3.5 w-3.5 text-accent-primary" />
        스트리머·클랜 파트너 모집
      </p>
      <p className="mt-0.5 flex items-center gap-1 text-[11px] text-text-secondary">
        시참 내전을 열 스트리머와 클랜을 찾아요
        <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
      </p>
    </Link>
  );

  return (
    // 시안 D2(2026-12-10): 왼쪽 스트리머 목록(방송 중 위로) | 오른쪽 방송 썸네일 격자.
    // 치지직·SOOP 생방송 목록의 정보 배치만 빌렸다. 좁은 화면은 왼쪽 목록이 위 가로 줄(얼굴)로.
    <div>
      <StreamersTour />
      {isLoading && (
        <div className="flex justify-center py-20">
          <LoadingSpinner />
        </div>
      )}
      {isError && (
        <p className="rounded-xl border border-bg-tertiary bg-bg-secondary p-6 text-center text-sm text-text-secondary">
          스트리머 목록을 불러오지 못했습니다. 잠시 후 다시 시도해주세요.
        </p>
      )}

      {!isLoading && !isError && (
        <div className="grid gap-5 lg:grid-cols-[250px_minmax(0,1fr)] lg:items-start">
          {/* ── 왼쪽: 스트리머 목록 ── */}
          <aside
            ref={asideRef}
            style={asideHeight ? { height: asideHeight } : undefined}
            className="hidden flex-col rounded-xl border border-bg-tertiary bg-bg-secondary p-2.5 lg:sticky lg:top-4 lg:flex"
          >
            {/* 제목 줄 — 「스트리머 N」 + 작은 글자 토글(전체 · 알림 켠). 큰 탭 버튼은 오른쪽 정렬 칩과
                겹쳐 보여 줄였다(시안 C, 2026-12-10). 방송 중인 사람은 늘 맨 위에 모인다 */}
            <div className="mb-1 flex items-center px-1.5 pb-1 pt-0.5">
              <h2 className="text-[13px] font-bold text-text-primary">
                스트리머
                <span className="ml-1 font-medium text-text-muted">
                  {sideStreamers.length}
                </span>
              </h2>
              <div className="ml-auto flex items-center text-[11.5px] font-bold">
                {(
                  [
                    ["all", "전체"],
                    ["following", "알림 켠"],
                  ] as const
                ).map(([k, label], i) => (
                  <span key={k} className="flex items-center">
                    {i > 0 && <span className="mx-1 text-text-muted">·</span>}
                    <button
                      type="button"
                      onClick={() => setSideFilter(k)}
                      aria-pressed={sideFilter === k}
                      className={
                        sideFilter === k
                          ? "text-accent-primary"
                          : "text-text-muted hover:text-text-secondary"
                      }
                    >
                      {label}
                    </button>
                  </span>
                ))}
              </div>
            </div>
            <div
              data-tour="streamers-list"
              className="-mx-0.5 min-h-0 flex-1 overflow-y-auto px-0.5"
            >
              {sideStreamers.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-text-muted">
                  {sideFilter === "following"
                    ? "알림을 켠 스트리머가 없어요"
                    : "아직 등록된 스트리머가 없어요"}
                </p>
              ) : (
                sideStreamers.map((s) => (
                  <StreamerSideRow
                    key={s.userId}
                    streamer={s}
                    onToggleFollow={toggleFollow}
                    followPending={pendingFor(s)}
                  />
                ))
              )}
            </div>
            <div className="mt-auto pt-2">{partner}</div>
          </aside>

          {/* ── 오른쪽: 게임·정렬 + 방송 격자 ── */}
          <div className="min-w-0">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <GameSectionTabs
                section="streamers"
                game={game}
                hrefFor={(g) => streamingPath("streamers", g)}
                className="mb-0"
              />
              <span className="mx-1 hidden h-4 w-px bg-bg-elevated sm:block" />
              <button
                type="button"
                className={chip(sort === "viewers")}
                onClick={() => setSort("viewers")}
              >
                시청자 많은 순
              </button>
              <button
                type="button"
                className={chip(sort === "recent")}
                onClick={() => setSort("recent")}
              >
                최근 시작
              </button>
              <button
                type="button"
                className={chip(recruitOnly)}
                onClick={() => setRecruitOnly(!recruitOnly)}
              >
                시참 모집 중만
              </button>
              <span className="ml-auto text-xs text-text-muted">
                방송 중 {streamers.filter(isLive).length} · 전체{" "}
                {streamers.length}
              </span>
            </div>

            {/* 좁은 화면 — 왼쪽 목록 대신 얼굴 가로 줄 */}
            {streamers.length > 0 && (
              <div className="-mx-1 mb-4 flex gap-3 overflow-x-auto px-1 pb-1 lg:hidden">
                {sideStreamers.map((s) => (
                  <Link
                    key={s.userId}
                    href={`/streamers/${s.userId}`}
                    className="flex w-14 shrink-0 flex-col items-center gap-1"
                  >
                    <span
                      className={cn(
                        "h-12 w-12 overflow-hidden rounded-full bg-bg-tertiary bg-cover bg-center",
                        isLive(s)
                          ? "ring-2 ring-red-500 ring-offset-2 ring-offset-bg-primary"
                          : "opacity-60 grayscale-[60%]",
                      )}
                      style={{
                        backgroundImage: `url(${s.channelImageUrl ?? s.avatar ?? ""})`,
                      }}
                    />
                    <span className="w-full truncate text-center text-[11px] text-text-secondary">
                      {s.username}
                    </span>
                  </Link>
                ))}
              </div>
            )}

            {streamers.length === 0 ? (
              <EmptyState />
            ) : liveStreamers.length === 0 ? (
              <div className="flex min-h-[220px] flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-bg-elevated px-6 py-10 text-center">
                <Radio className="h-7 w-7 text-text-muted" />
                <p className="mt-1 font-bold text-text-primary">
                  {recruitOnly
                    ? "지금 시참을 모집하는 방송이 없어요"
                    : "지금 방송 중인 스트리머가 없어요"}
                </p>
                <p className="text-xs text-text-secondary">
                  알림을 켜 두면 방송을 시작할 때 알려 드려요
                  {recentOff
                    ? ` · 가장 최근: ${recentOff.username} ${formatLastLive(recentOff.lastLiveAt)}`
                    : ""}
                </p>
              </div>
            ) : (
              <div className="grid gap-x-4 gap-y-6 sm:grid-cols-2 xl:grid-cols-3">
                {liveStreamers.map((s) => (
                  <LiveStreamerCard
                    key={s.userId}
                    streamer={s}
                    onToggleFollow={toggleFollow}
                    followPending={pendingFor(s)}
                  />
                ))}
              </div>
            )}

            {/* 좁은 화면 — 파트너 모집은 격자 아래 */}
            <div className="mt-6 lg:hidden">{partner}</div>

            {/* 광고 — 스트리머 목록을 다 본 뒤 */}
            <AdSlotCard slotKey="feed" minHeight={90} className="mt-10" />
          </div>
        </div>
      )}
    </div>
  );
}

/** 등록된 스트리머가 아예 없을 때만 보이는 화면 */
function EmptyState() {
  return (
    <div className="rounded-2xl border border-dashed border-bg-tertiary bg-bg-secondary/60 px-6 py-16 text-center">
      <Radio className="mx-auto h-10 w-10 text-text-muted" />
      <p className="mt-4 font-semibold text-text-primary">
        아직 등록된 스트리머가 없어요
      </p>
      <p className="mx-auto mt-2 max-w-md text-sm text-text-secondary">
        방송하면서 내전을 진행하신다면 DROP.ing과 함께해요. 방송 중일 때 이
        페이지와 내전 방 목록에 노출됩니다.
      </p>
      <Link
        href="/partners"
        className="mt-6 inline-flex items-center gap-2 rounded-xl bg-accent-primary px-5 py-2.5 text-sm font-semibold text-accent-on transition-opacity hover:opacity-90"
      >
        <Sparkles className="h-4 w-4" />
        스트리머로 함께하기
      </Link>
    </div>
  );
}
