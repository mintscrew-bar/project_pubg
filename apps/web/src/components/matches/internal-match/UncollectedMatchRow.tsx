"use client";

import { Swords } from "lucide-react";
import {
  calculateTimeAgo,
  type NexusMatchHistoryEntry,
} from "@/components/matches/match-utils";
import { POSITION_KO } from "./InternalMatchHistoryRow";

/**
 * Riot 전적이 수집되지 않은 내전 한 줄 — 결과만 있는 판.
 *
 * 수동 사설방(토너먼트 코드 없음)·수집 실패 판은 승패는 기록됐지만 챔피언·KDA 가 없다.
 * 예전에는 목록에서 아예 빠져 "3전 2승 1패"인데 "내전 기록이 없습니다"가 떴다.
 * 일반 줄(InternalMatchHistoryRow)과 같은 칸 모양으로, 챔피언 자리에 아이콘을 두고
 * 승패·라인·팀·상대·시점만 보여 준다. 펼칠 상세가 없어 누를 수 없다.
 */
export function UncollectedMatchRow({
  entry,
}: {
  entry: NexusMatchHistoryEntry;
}) {
  const { match, team, result, assignedRole } = entry;
  const timeAgo = match.completedAt
    ? calculateTimeAgo(new Date(match.completedAt).getTime())
    : "";
  // 상대 팀 — 내 팀이 아닌 쪽
  const opponent =
    team && match.teamA?.id === team.id
      ? match.teamB
      : team && match.teamB?.id === team.id
        ? match.teamA
        : null;

  const tone =
    result === "WIN"
      ? "bg-accent-success/[0.08]"
      : result === "LOSS"
        ? "bg-accent-danger/[0.08]"
        : "bg-bg-tertiary/30";

  return (
    // 일반 줄과 같은 둥근 칸 — 승패 색을 옅게 깐 바탕으로 구분(왼쪽 막대 없음)
    <div className={`rounded-xl px-3 py-2.5 sm:px-4 sm:py-3 ${tone}`}>
      <div className="flex items-center gap-2 sm:gap-3">
        <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-bg-tertiary sm:h-12 sm:w-12 sm:rounded-xl">
          <Swords className="h-4 w-4 text-text-tertiary sm:h-5 sm:w-5" />
        </div>
        <div className="min-w-0 flex-1">
          {/* 1줄 — 승패 · 내전 · 라인 · 언제 */}
          <div className="flex items-center gap-1.5 whitespace-nowrap text-[10px] text-text-tertiary sm:text-xs">
            <span
              className={`text-xs font-bold sm:text-sm ${
                result === "WIN"
                  ? "text-accent-success"
                  : result === "LOSS"
                    ? "text-accent-danger"
                    : "text-text-secondary"
              }`}
            >
              {result === "WIN"
                ? "승리"
                : result === "LOSS"
                  ? "패배"
                  : "결과 없음"}
            </span>
            <span className="text-text-secondary">게임</span>
            {assignedRole && (
              <span>· {POSITION_KO[assignedRole] ?? assignedRole}</span>
            )}
            {timeAgo && <span className="truncate">· {timeAgo}</span>}
          </div>
          {/* 2줄 — 내 팀 vs 상대 팀 */}
          <div className="mt-1 truncate break-keep text-xs font-semibold text-text-primary sm:text-sm">
            {team?.name ?? "팀 미상"}
            {opponent && (
              <span className="font-normal text-text-tertiary">
                {" "}
                vs {opponent.name}
              </span>
            )}
          </div>
        </div>
        {/* 오른쪽 — 수집 안 됨 안내 */}
        <span className="flex-shrink-0 whitespace-nowrap rounded-md bg-bg-tertiary px-2 py-1 text-[10px] text-text-tertiary sm:text-xs">
          전적 미수집
        </span>
      </div>
    </div>
  );
}
