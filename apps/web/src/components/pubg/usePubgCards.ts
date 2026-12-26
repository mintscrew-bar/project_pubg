"use client";

import { useQuery } from "@tanstack/react-query";
import type { PubgPlayerCard } from "@nexus/types";
import { pubgApi } from "@/lib/api-client";

/**
 * 여러 사람의 배그 등급 카드(상중하·내전 판수·KDA·평딜)를 한 번에 읽는다 — 대기실 카드용.
 * 같은 사람들이면 순서가 바뀌어도 같은 요청으로 본다.
 * 부가 표시라 실패해도 빈 값으로 넘어간다(카드는 줄표로 보인다).
 */
export function usePubgCards(userIds: (string | null | undefined)[]) {
  const ids = [...new Set(userIds.filter((id): id is string => !!id))].sort();
  const { data } = useQuery({
    queryKey: ["pubgCards", ids.join(",")],
    queryFn: () => pubgApi.getCards(ids),
    enabled: ids.length > 0,
    staleTime: 60 * 1000,
    retry: false,
  });
  return new Map<string, PubgPlayerCard>(
    (data ?? []).map((card) => [card.userId, card]),
  );
}
