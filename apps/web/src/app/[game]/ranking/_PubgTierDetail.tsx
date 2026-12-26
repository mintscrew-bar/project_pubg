"use client";

import Image from "next/image";
import Link from "next/link";
import { Radio, X } from "lucide-react";
import type { PubgPlayerCard } from "@nexus/types";
import type { PubgPlayerStats } from "@/lib/api-client";
import { userProfilePath } from "@/lib/profile-routes";
import { useAuthStore } from "@/stores/auth-store";
import { Skeleton } from "@/components/ui";
import { PubgAbilityHexagon } from "@/components/pubg/PubgAbilityHexagon";
import { usePubgHistory } from "@/components/pubg/PubgProfileGrade";
import { PubgTierTag } from "@/components/pubg/PubgTierTag";

const AVATAR_PLACEHOLDER = "/images/placeholders/non-avatar-256.png";

const dash = (value: number | null | undefined, unit = "") =>
  value === null || value === undefined ? "–" : `${value}${unit}`;

const minSec = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined
    ? "–"
    : `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

/** 세부 스탯 12칸 — 전적 화면의 「전적 요약」과 같은 항목 */
function tilesOf(stats: PubgPlayerStats): [string, string][] {
  const { games, wins, top10 } = stats;
  const percent = (count: number) =>
    games > 0 ? `${Math.round((count / games) * 1000) / 10}%` : "–";
  return [
    ["승률", percent(wins)],
    ["Top 10", percent(top10)],
    ["평균 순위", dash(stats.averageRank, "위")],
    ["평균 킬", dash(stats.averageKills)],
    ["평균 어시", dash(stats.averageAssists)],
    ["평균 기절", dash(stats.averageKnocks)],
    ["헤드샷", dash(stats.headshotRate, "%")],
    ["최다 킬", games > 0 ? String(stats.mostKills) : "–"],
    ["저격", dash(stats.longestKill, "m")],
    ["평균 생존", minSec(stats.averageSurvivedSec)],
    ["부활", dash(stats.averageRevives)],
    [
      "이동",
      stats.averageMoveDistance === null
        ? "–"
        : `${Math.round(stats.averageMoveDistance / 100) / 10}km`,
    ],
  ];
}

/**
 * 티어표에서 카드를 눌렀을 때의 세부 스탯.
 * PC 는 표 오른쪽 옆 칸, 폰은 아래에서 올라오는 창이 이 내용을 그대로 쓴다.
 *
 * 등급과 판·KDA·평딜은 티어표가 이미 준 값이라 누구에게나 보인다. 6각형 능력치와
 * 세부 스탯은 전적 주소에서 오므로 로그인해야 하고, 전적을 비공개로 둔 사람은 나오지 않는다.
 */
export function PubgTierDetail({
  person,
  staff,
  onClose,
}: {
  person: PubgPlayerCard;
  staff: boolean;
  onClose: () => void;
}) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const { data, isLoading, error } = usePubgHistory(
    person.userId,
    isAuthenticated,
  );
  const hidden =
    (error as { response?: { status?: number } } | null)?.response?.status ===
    403;
  const stats = data?.stats?.ALL;
  const cells = [
    ...(staff && person.score != null
      ? [{ label: "편성 점수", value: String(person.score), own: true }]
      : []),
    {
      label: "판",
      value: person.games > 0 ? String(person.games) : "–",
      own: false,
    },
    { label: "KDA", value: person.kda?.toFixed(2) ?? "–", own: false },
    {
      label: "평딜",
      value: person.averageDamage?.toFixed(0) ?? "–",
      own: false,
    },
  ];

  return (
    <div className="flex flex-col">
      {/* 머리 — 사진 · 이름 · 등급 */}
      <div className="flex items-center gap-3 p-3">
        <span className="relative block h-12 w-12 flex-none overflow-hidden rounded-full bg-bg-elevated ring-1 ring-white/15">
          <Image
            src={person.avatar || AVATAR_PLACEHOLDER}
            alt=""
            fill
            unoptimized
            sizes="96px"
            className="object-cover"
          />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5">
            <span className="truncate text-base font-black text-text-primary">
              {person.playerName ?? person.username}
            </span>
            {person.streamer && (
              <span
                className="flex h-5 w-5 flex-none items-center justify-center rounded-md bg-accent-primary/20 text-accent-primary"
                title="스트리머"
                aria-label="스트리머"
              >
                <Radio className="h-3 w-3" />
              </span>
            )}
          </p>
          <p className="mt-1 flex items-center gap-2">
            <PubgTierTag tier={person.tier} band={person.band} tone="tint" />
            {person.provisional && (
              <span className="whitespace-nowrap text-[11px] font-bold text-text-tertiary">
                임시
              </span>
            )}
            <span className="truncate text-[11px] text-text-tertiary">
              {person.username}
            </span>
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="닫기"
          className="flex h-8 w-8 flex-none items-center justify-center rounded-lg bg-bg-tertiary text-text-secondary hover:text-text-primary"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-1.5 px-3 pb-3">
        <div
          className="grid gap-1.5"
          style={{
            gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))`,
          }}
        >
          {cells.map((cell) => (
            <div
              key={cell.label}
              className="rounded-lg bg-bg-primary/50 px-1 py-2 text-center"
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

        {!isAuthenticated ? (
          <p className="break-keep rounded-lg bg-bg-primary/50 px-3 py-6 text-center text-xs text-text-tertiary">
            로그인하면 능력치와 세부 스탯이 보여요.
          </p>
        ) : isLoading ? (
          <Skeleton className="h-64 w-full rounded-lg" />
        ) : hidden ? (
          <p className="break-keep rounded-lg bg-bg-primary/50 px-3 py-6 text-center text-xs text-text-tertiary">
            이 유저는 내전 전적을 공개하지 않습니다.
          </p>
        ) : (
          <>
            {data?.abilities && (
              <div className="rounded-lg bg-bg-primary/50 px-2 pt-2">
                <p className="px-1 text-[11px] font-bold text-text-muted">
                  능력치
                </p>
                <div className="mx-auto max-w-[220px]">
                  <PubgAbilityHexagon abilities={data.abilities} />
                </div>
              </div>
            )}
            {stats && stats.games > 0 && (
              <div className="grid grid-cols-3 gap-1.5">
                {tilesOf(stats).map(([label, value]) => (
                  <div
                    key={label}
                    className="rounded-lg bg-bg-primary/50 px-1 py-1.5 text-center"
                  >
                    <p className="whitespace-nowrap text-[10px] text-text-tertiary">
                      {label}
                    </p>
                    <p className="whitespace-nowrap text-sm font-black tabular-nums text-text-primary">
                      {value}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        <Link
          href={userProfilePath(person.userId, "PUBG")}
          className="block rounded-lg bg-accent-primary py-2 text-center text-sm font-bold text-accent-on hover:opacity-90"
        >
          프로필 보기
        </Link>
      </div>
    </div>
  );
}
