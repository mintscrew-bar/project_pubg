"use client";

import Link from "next/link";
import { useAuthStore } from "@/stores/auth-store";
import { InternalMatchHistoryRow } from "@/components/matches/internal-match/InternalMatchHistoryRow";
import { UncollectedMatchRow } from "@/components/matches/internal-match/UncollectedMatchRow";
import { useMyRecentMatches } from "./home-data";

/** 앱 홈 최근 내전(시안 M2 왼쪽 아래) — 남은 높이를 다 쓰고 블록 안에서만 스크롤 */
export function RecentMatchesBlock() {
  const userId = useAuthStore((s) => s.user?.id);
  const history = useMyRecentMatches();
  const entries = history.data ?? [];

  return (
    <section
      data-home-recent
      className="flex min-h-0 flex-1 flex-col rounded-lg bg-bg-tertiary px-4 py-3.5"
    >
      <div className="mb-2 flex shrink-0 items-center justify-between">
        <h2 className="text-[13px] font-extrabold text-text-secondary">
          최근 게임
        </h2>
        <Link
          href="/me?game=lol#nexus-records"
          className="text-xs font-bold text-accent-primary"
        >
          전체 전적 →
        </Link>
      </div>
      <div className="-mr-2 min-h-0 flex-1 overflow-y-auto pr-2">
        {entries.length ? (
          <ul className="space-y-1.5">
            {entries.map((entry) => (
              <li key={entry.matchId}>
                {entry.participant ? (
                  <InternalMatchHistoryRow
                    match={{ ...entry, participant: entry.participant }}
                  />
                ) : (
                  <UncollectedMatchRow entry={entry} />
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-2 text-[13px] text-text-muted">
            {userId && history.isPending
              ? "게임 기록 불러오는 중…"
              : history.isError
                ? "게임 기록을 불러오지 못했어요"
                : "아직 게임 기록이 없어요 — 첫 게임을 열어 보세요"}
          </p>
        )}
      </div>
    </section>
  );
}
