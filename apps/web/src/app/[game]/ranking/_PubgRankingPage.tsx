"use client";

import { userProfilePath } from "@/lib/profile-routes";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Crown,
  Search,
  Trophy,
  X,
} from "lucide-react";
import { useDebounce } from "@/hooks/useDebounce";
import { useGamePrefix } from "@/hooks/useCurrentGame";
import { rankingApi, type PubgRankingMode } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/** 랭킹 탭. 킬내기가 이 사이트의 주력이라 먼저 둔다. */
const MODE_TABS: { mode: PubgRankingMode; label: string }[] = [
  { mode: "KILL_MATCH", label: "킬내기" },
  { mode: "BATTLE_ROYALE", label: "배틀로얄" },
];
import { Button, EmptyState, Skeleton } from "@/components/ui";

/**
 * 배그 랭킹.
 *
 * 롤 랭킹 화면을 그대로 쓸 수 없다. 배그에는 승패가 없어 승률 칸이 비고,
 * 라이엇 계정·티어 아이콘도 없다. 대신 이 게임에서 의미 있는 값
 * (누적 포인트, 평균 순위, 킬)을 보여준다.
 *
 * 줄 세우는 기준은 누적 포인트다 — 많이 참가해 많이 쌓은 사람이 위로 오는
 * 편이 내전 랭킹의 취지에 맞다. 평균만 보면 한 판 잘한 사람이 top 에 박힌다.
 *
 * 킬내기와 배틀로얄은 점수표가 달라 탭으로 나눈다. 킬내기는 2~4팀이라
 * 평균 순위 대신 승률·K/D 를, 배틀로얄은 평균 순위를 보여준다.
 */
export function PubgRankingPage() {
  const router = useRouter();
  const gamePrefix = useGamePrefix();
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<PubgRankingMode>("KILL_MATCH");
  const isKillMatch = mode === "KILL_MATCH";
  const limit = 50;
  // 닉네임·PUBG 닉네임 검색. 롤 랭킹과 같게 ?q= 로도 들어올 수 있다.
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounce(search.trim(), 300);
  useEffect(() => {
    // 서버 렌더와 어긋나지 않게 마운트 뒤에 주소의 검색어를 읽는다
    const q = new URLSearchParams(window.location.search).get("q");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (q) setSearch(q);
  }, []);

  const { data, isLoading } = useQuery({
    queryKey: ["pubgRanking", mode, page, debouncedSearch],
    queryFn: () =>
      rankingApi.getPubgRanking(
        page,
        limit,
        debouncedSearch || undefined,
        mode,
      ),
    staleTime: 2 * 60 * 1000,
    // 검색어를 칠 때마다 목록이 스켈레톤으로 깜빡이지 않게 이전 결과를 잠시 보여준다
    placeholderData: (previous) => previous,
  });

  const rankBadge = (rank: number) => {
    if (rank === 1)
      return (
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-gold/20">
          <Crown className="h-5 w-5 text-accent-gold" />
        </div>
      );
    return (
      <div className="flex h-8 w-8 items-center justify-center">
        <span className="text-sm font-medium text-text-secondary">{rank}</span>
      </div>
    );
  };

  return (
    <div className="min-h-screen">
      <div className="border-b border-bg-tertiary bg-bg-secondary">
        <div className="container mx-auto px-4 py-6">
          <div className="mb-4 flex items-center gap-3">
            <Trophy className="h-8 w-8 text-accent-gold" />
            <h1 className="text-2xl font-bold text-text-primary md:text-3xl">
              랭킹
            </h1>
          </div>
          <p className="text-text-secondary">
            배그 내전 기록 기반 랭킹 — 누적 포인트 순
          </p>
          <p className="mt-1 text-xs text-text-tertiary">
            {isKillMatch
              ? "팀 성적이 팀원 전원에게 같이 쌓입니다. 같은 점수면 이긴 횟수 → 킬 순입니다."
              : "팀 성적이 팀원 전원에게 같이 쌓입니다. 같은 점수면 평균 순위 → 킬 순입니다."}
          </p>
          <div
            role="tablist"
            aria-label="랭킹 모드"
            className="mt-4 inline-flex rounded-lg bg-bg-tertiary p-1"
          >
            {MODE_TABS.map((tab) => (
              <button
                key={tab.mode}
                type="button"
                role="tab"
                aria-selected={mode === tab.mode}
                onClick={() => {
                  setMode(tab.mode);
                  setPage(1);
                }}
                className={cn(
                  "whitespace-nowrap rounded-md px-4 py-1.5 text-sm font-semibold transition-colors",
                  mode === tab.mode
                    ? "bg-bg-secondary text-text-primary"
                    : "text-text-tertiary hover:text-text-secondary",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="container mx-auto max-w-4xl px-4 py-8">
        {/* 검색 — 순위 번호는 검색해도 전체 랭킹 기준 그대로 */}
        <div className="relative mb-4">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            maxLength={30}
            placeholder="닉네임 또는 배그 닉네임으로 찾기"
            aria-label="랭킹 검색"
            className="w-full rounded-lg border border-bg-tertiary bg-bg-secondary py-2.5 pl-9 pr-9 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent-primary focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setPage(1);
              }}
              aria-label="검색어 지우기"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-text-tertiary hover:text-text-primary"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        {isLoading ? (
          <div className="space-y-3">
            {[...Array(10)].map((_, index) => (
              <div
                key={index}
                className="flex items-center gap-4 rounded-xl border border-bg-tertiary bg-bg-secondary p-4"
              >
                <Skeleton className="h-8 w-8 rounded-full" />
                <Skeleton className="h-10 w-10 rounded-lg" />
                <div className="flex-grow space-y-2">
                  <Skeleton className="h-5 w-32" />
                  <Skeleton className="h-3 w-48" />
                </div>
                <Skeleton className="h-6 w-16" />
              </div>
            ))}
          </div>
        ) : debouncedSearch && (!data || data.rankings.length === 0) ? (
          <EmptyState
            icon={Search}
            title={`"${debouncedSearch}" 검색 결과가 없습니다`}
            description="내전에 한 번 이상 참가한 사람만 랭킹에 있습니다. 닉네임이나 배그 닉네임을 다시 확인해 주세요."
          />
        ) : !data || data.rankings.length === 0 ? (
          <EmptyState
            icon={Trophy}
            title="아직 랭킹에 오른 사람이 없습니다"
            description={
              isKillMatch
                ? "킬내기를 확정하면 참가자 전원이 여기에 오릅니다. 첫 킬내기를 열어보세요."
                : "배틀로얄 스크림을 확정하면 참가자 전원이 여기에 오릅니다."
            }
            action={{
              label: "내전 방 둘러보기",
              onClick: () => router.push(`${gamePrefix}/tournaments`),
            }}
          />
        ) : (
          <>
            <div className="space-y-2">
              {data.rankings.map((entry) => {
                const account = entry.user?.pubgAccounts?.[0];
                return (
                  <Link
                    key={entry.userId}
                    href={userProfilePath(entry.userId, "PUBG")}
                    className="flex items-center gap-4 rounded-xl border border-bg-tertiary bg-bg-secondary p-4 transition-colors hover:bg-bg-tertiary/50"
                  >
                    {rankBadge(entry.rank)}

                    <div className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-lg bg-bg-tertiary">
                      {entry.user?.avatar ? (
                        <Image
                          src={entry.user.avatar}
                          alt={entry.user.username}
                          width={40}
                          height={40}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="text-sm font-bold text-text-tertiary">
                          {entry.user?.username.charAt(0) ?? "?"}
                        </span>
                      )}
                    </div>

                    <div className="min-w-0 flex-grow">
                      <p className="truncate font-semibold text-text-primary">
                        {entry.user?.username ?? "탈퇴한 사용자"}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-text-tertiary">
                        {account && <span>{account.playerName}</span>}
                        <span>{entry.scrims}회 참가</span>
                        <span className="flex items-center gap-1">
                          <Crosshair className="h-3 w-3" />
                          {entry.totalKills}킬
                        </span>
                        {isKillMatch ? (
                          <span>
                            {entry.wins}승 · K/D{" "}
                            {(
                              entry.totalKills / Math.max(1, entry.totalDeaths)
                            ).toFixed(2)}
                          </span>
                        ) : (
                          entry.wins > 0 && <span>{entry.wins}회 우승</span>
                        )}
                      </div>
                    </div>

                    <div className="flex-shrink-0 text-right">
                      <p className="text-sm font-bold text-accent-primary">
                        {entry.totalPoints}점
                      </p>
                      <p className="whitespace-nowrap text-xs text-text-tertiary">
                        {isKillMatch
                          ? `승률 ${Math.round((entry.wins / Math.max(1, entry.scrims)) * 100)}%`
                          : `평균 ${entry.averagePlacement.toFixed(1)}위`}
                      </p>
                    </div>
                  </Link>
                );
              })}
            </div>

            {data.totalPages > 1 && (
              <div className="mt-6 flex items-center justify-center gap-4">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-sm text-text-secondary">
                  {page} / {data.totalPages}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page >= data.totalPages}
                  onClick={() => setPage((current) => current + 1)}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
