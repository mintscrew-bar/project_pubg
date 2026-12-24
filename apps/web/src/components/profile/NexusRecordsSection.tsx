"use client";

/**
 * 프로필 롤 내전 기록 부품 — 「내전 기록」 탭의 목록(NexusMatchHistoryList)·「챔피언」 탭(NexusChampionsPanel).
 * 2026-12-10 프로필을 왼쪽 카드 + 탭으로 바꾸며 한 화면 구성(NexusRecordsSection)은 지웠다.
 *
 * 2026-11 개인 프로필과 유저 검색 결과를 한 화면으로 합치면서 옮겨 왔다.
 * - 내전 지표(승률·칭찬·KDA… + 라인별 승률) + 내전 챔피언 — 한 줄, 같은 높이
 * - 넥서스 내전 기록 목록 — 행을 누르면 그 자리에서 상세가 펼쳐진다, 20개씩 더 보기
 */

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Target, Trophy } from "lucide-react";
import { matchApi, statsApi } from "@/lib/api-client";
import { Button, Skeleton } from "@/components/ui";
import {
  ChampionStatsCard,
  type ChampionStat,
} from "@/components/matches/ChampionStatsCard";
import { InternalMatchHistoryRow } from "@/components/matches/internal-match/InternalMatchHistoryRow";
import { UncollectedMatchRow } from "@/components/matches/internal-match/UncollectedMatchRow";
import type {
  NexusMatchHistory,
  NexusMatchHistoryEntry,
} from "@/components/matches/match-utils";

/** 한 번에 보여줄 내전 수. 하나 더 받아 다음 쪽이 있는지 판단한다 */
const PAGE = 20;

/**
 * 넥서스 내전 기록 목록 — 일반 전적과 같은 행(누르면 그 자리에서 상세), 20개씩 더 보기.
 * 프로필 「내전 기록」 탭(2026-12-10)과 예전 한 화면 구성이 같이 쓴다.
 */
export function NexusMatchHistoryList({ userId }: { userId: string }) {
  // 내전 기록 — 21개씩 받아 20개만 보여 주고, 21번째가 있으면 다음 쪽이 있다.
  // Riot 전적이 수집되지 않은 판(결과만 있음)도 받는다 — 위 승패 집계와 판수가 맞게.
  const history = useInfiniteQuery({
    queryKey: ["nexusMatchHistory", userId, "withResults"],
    queryFn: ({ pageParam }): Promise<NexusMatchHistoryEntry[]> =>
      matchApi.getUserMatchHistory(userId, PAGE + 1, pageParam, true),
    initialPageParam: 0,
    getNextPageParam: (last: NexusMatchHistoryEntry[], pages) =>
      last.length > PAGE ? pages.length * PAGE : undefined,
    staleTime: 60 * 1000,
  });
  const matches = (history.data?.pages ?? []).flatMap((p) => p.slice(0, PAGE));

  return (
    <div className="min-w-0 self-start rounded-xl border border-bg-tertiary bg-bg-secondary p-3 sm:p-6">
      <h2 className="mb-4 flex items-center gap-2 text-xl font-bold text-text-primary">
        <Trophy className="h-5 w-5 text-accent-primary" />
        DROP.ing 내전 기록
      </h2>

      {history.isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : matches.length === 0 ? (
        <div className="py-16 text-center">
          <Target className="mx-auto mb-4 h-16 w-16 text-text-tertiary opacity-50" />
          <h3 className="mb-2 text-lg font-semibold text-text-primary">
            내전 기록이 없습니다
          </h3>
          <p className="text-text-secondary">
            내전에 참가하면 여기에 기록이 쌓입니다.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {/* 일반 전적과 같은 행 — 누르면 그 자리에서 내전 상세가 펼쳐진다 */}
          <div className="space-y-1.5">
            {matches.map((match) =>
              match.participant ? (
                <InternalMatchHistoryRow
                  key={match.matchId}
                  match={match as NexusMatchHistory}
                />
              ) : (
                // Riot 전적이 없는 판 — 결과만 있는 줄
                <UncollectedMatchRow key={match.matchId} entry={match} />
              ),
            )}
          </div>
          {history.hasNextPage && (
            <div className="pt-2 text-center">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => history.fetchNextPage()}
                disabled={history.isFetchingNextPage}
              >
                {history.isFetchingNextPage ? "불러오는 중..." : "더 보기"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 내전 챔피언 통계 — 프로필 「챔피언」 탭 */
export function NexusChampionsPanel({ userId }: { userId: string }) {
  const { data: championStats = [] } = useQuery<ChampionStat[]>({
    queryKey: ["championStats", userId],
    queryFn: () => statsApi.getUserChampionStats(userId),
    staleTime: 5 * 60 * 1000,
  });
  return <ChampionStatsCard stats={championStats} />;
}
