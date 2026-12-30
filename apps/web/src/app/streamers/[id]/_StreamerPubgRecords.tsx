"use client";

import { useQuery } from "@tanstack/react-query";
import { pubgApi } from "@/lib/api-client";
import { PubgMatchHistory } from "@/components/pubg/PubgMatchHistory";
import { Skeleton } from "@/components/ui/Skeleton";

/**
 * 스트리머 페이지 「내전 기록」 탭의 배그판 — 프로필과 같은 전적 목록을 그대로 쓴다.
 * 예전 탭은 롤 경기(승·패·챔피언) 구조라 배그 사이트에서는 늘 비어 있었다.
 */
export function StreamerPubgRecords({ userId }: { userId: string }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["pubgHistory", userId],
    queryFn: () => pubgApi.getHistory(userId),
    staleTime: 60_000,
    retry: false,
  });

  if (isLoading) {
    return (
      <div className="p-4 sm:p-6">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  // 전적을 비공개로 둔 사람은 서버가 막는다
  if (isError || !data) {
    return (
      <div className="px-4 py-12 text-center text-sm text-text-tertiary sm:px-6">
        내전 전적을 볼 수 없어요.
      </div>
    );
  }
  return (
    <div className="p-4 sm:p-6">
      <PubgMatchHistory history={data} embedded />
    </div>
  );
}
