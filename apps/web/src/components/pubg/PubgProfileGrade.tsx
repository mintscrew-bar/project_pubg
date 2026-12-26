"use client";

import { useQuery } from "@tanstack/react-query";
import { Gamepad2 } from "lucide-react";
import {
  PUBG_PLATFORM_LABELS,
  type PubgAbility,
  type PubgTierBand,
} from "@nexus/types";
import { pubgApi, type PubgHistoryResponse } from "@/lib/api-client";
import { PubgAbilityHexagon } from "./PubgAbilityHexagon";
import { PubgTierTag } from "./PubgTierTag";

/** 프로필의 배그 전적 — 왼쪽 등급 칸과 오른쪽 전적 목록이 같은 요청 하나를 나눠 쓴다 */
export const pubgHistoryQueryKey = (userId: string) =>
  ["pubg-history", userId] as const;

export function usePubgHistory(userId: string, enabled = true) {
  return useQuery<PubgHistoryResponse>({
    queryKey: pubgHistoryQueryKey(userId),
    enabled,
    queryFn: () => pubgApi.getHistory(userId),
    // 비공개(403)는 다시 불러도 같다
    retry: false,
    staleTime: 60_000,
  });
}

export interface PubgProfileGradeAccount {
  playerName: string;
  lastMatchShard: "STEAM" | "KAKAO" | null;
  nexusTier: string | null;
  nexusBand?: PubgTierBand | null;
  provisional?: boolean;
  /** 운영자(관리자·부운영자)에게만 온다 */
  nexusScore: number | null;
}

const fixed = (value: number | null | undefined, digits: number) =>
  typeof value === "number" ? value.toFixed(digits) : "-";

/**
 * 프로필 왼쪽 카드의 「편성 등급」 칸 — 등급(상·중·하), 대표 계정, 내전 기록 세 칸, 6각형 능력치.
 * 대기실 카드·티어표와 같은 숫자(판·KDA·평딜)를 쓴다. 편성 점수와 능력치 숫자는 운영자에게만 보인다.
 * 전적을 비공개로 둔 사람은 등급만 나온다(기록·능력치는 서버가 주지 않는다).
 */
export function PubgProfileGrade({
  userId,
  account,
}: {
  userId: string;
  /** 대표 계정 */
  account: PubgProfileGradeAccount;
}) {
  const { data: history } = usePubgHistory(userId);
  const stats = history?.stats?.ALL;
  const abilities: PubgAbility[] | null = history?.abilities ?? null;
  const cells = [
    ...(account.nexusScore != null
      ? [{ label: "편성 점수", value: String(account.nexusScore), own: true }]
      : []),
    ...(stats && stats.games > 0
      ? [
          { label: "판", value: String(stats.games), own: false },
          { label: "KDA", value: fixed(stats.kda, 2), own: false },
          { label: "평딜", value: fixed(stats.averageDamage, 0), own: false },
        ]
      : []),
  ];

  return (
    <section className="mt-3 rounded-xl bg-bg-primary/50 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="whitespace-nowrap text-[11px] font-bold text-text-muted">
          편성 등급
        </p>
        <p className="flex min-w-0 items-center gap-1 text-[11px] text-text-tertiary">
          <Gamepad2 className="h-3 w-3 shrink-0" />
          <span className="truncate">{account.playerName}</span>
          {account.lastMatchShard && (
            <span className="whitespace-nowrap">
              · {PUBG_PLATFORM_LABELS[account.lastMatchShard].short}
            </span>
          )}
        </p>
      </div>
      <div className="mt-1.5 flex items-center gap-2">
        <PubgTierTag
          tier={account.nexusTier}
          band={account.nexusBand}
          tone="tint"
          className="px-2.5 py-1 text-xl [&>span]:h-6 [&>span]:w-6 [&>span]:rounded-md [&>span]:text-sm"
        />
        {account.provisional && (
          <span className="whitespace-nowrap text-xs font-bold text-text-tertiary">
            임시
          </span>
        )}
      </div>

      {cells.length > 0 && (
        <div
          className="mt-2.5 grid gap-1.5"
          style={{
            gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))`,
          }}
        >
          {cells.map((cell) => (
            <div
              key={cell.label}
              className="rounded-lg bg-bg-secondary px-1 py-1.5 text-center"
            >
              <p
                className={`text-base font-black tabular-nums leading-tight ${cell.own ? "text-accent-primary" : "text-text-primary"}`}
              >
                {cell.value}
              </p>
              <p className="whitespace-nowrap text-[10px] text-text-tertiary">
                {cell.label}
              </p>
            </div>
          ))}
        </div>
      )}

      {abilities && (
        <div className="mt-3 border-t border-bg-tertiary pt-2">
          <p className="text-[11px] font-bold text-text-muted">능력치</p>
          <PubgAbilityHexagon abilities={abilities} />
        </div>
      )}
    </section>
  );
}
