"use client";

import Link from "next/link";
import { Crosshair, Skull, Trophy } from "lucide-react";
import { PUBG_PLATFORM_LABELS, getPubgGameMode } from "@nexus/types";
import type { PubgHistoryResponse } from "@/lib/api-client";
import { Badge, Card, CardContent, EmptyState } from "@/components/ui";
import { roomPath } from "@/lib/room-links";
import { PubgSeasonStatsCard } from "./PubgSeasonStats";

function formatDate(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

/**
 * 배그 전적.
 *
 * 배틀로얄과 킬내기가 같은 스크림 모델을 쓴다 — 둘 다 라운드를 반복하며
 * 포인트를 누적한다. 갈리는 건 팀 수(킬내기는 2팀)와 점수 규칙뿐이라
 * 카드 모양도 하나로 둔다.
 *
 * 벽킬내기(협동 킬내기)만 읽는 법이 다르다 — 팀끼리 겨루지 않으므로 순위·승패 대신
 * 모든 스쿼드 합산 점수와 목표 달성 여부(성공/실패)를 보여준다.
 */
export function PubgMatchHistory({
  history,
}: {
  history: PubgHistoryResponse;
}) {
  const { items, summary } = history;
  // 벽킬내기 집계는 선택 필드다 — 옛 응답에는 없다
  const coopCount = summary.coopKillMatchCount ?? 0;

  if (items.length === 0) {
    return (
      <div className="space-y-4">
        {/* 내전 기록이 없어도 공식 경기 지표는 보여준다 */}
        <PubgSeasonStatsCard season={history.season} />
        <EmptyState
          icon={Trophy}
          title="배그 내전 기록이 없습니다"
          description="배틀로얄 스크림이나 킬내기에 참가하면 여기에 기록이 쌓입니다."
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 공식 경기 지표(평균 딜량·KDA·생존 시간). 아래 내전 성적과는 다른 표본이다 */}
      <PubgSeasonStatsCard season={history.season} />
      <h3 className="pt-1 text-sm font-bold text-text-primary">내전 성적</h3>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryTile
          label="배틀로얄"
          value={`${summary.scrimCount}회`}
          hint={
            coopCount > 0
              ? `킬내기 ${summary.killMatchCount}회 · 벽킬내기 ${coopCount}회`
              : `킬내기 ${summary.killMatchCount}회`
          }
        />
        <SummaryTile
          label="평균 순위"
          // 판수가 적으면 평균이 크게 흔들린다. 판수를 같이 보여준다.
          value={
            summary.averageScrimRank === null
              ? "–"
              : `${summary.averageScrimRank}위`
          }
          hint={`배틀로얄 ${summary.scrimCount}회 기준`}
        />
        <SummaryTile
          label="라운드당 팀 킬"
          value={
            summary.averageKillsPerRound === null
              ? "–"
              : `${summary.averageKillsPerRound}`
          }
          hint="두 모드 합산"
        />
        <SummaryTile
          label="킬내기 승"
          value={`${summary.killMatchWins}승`}
          // 벽킬내기는 겨루기가 아니라 승수에 넣지 않고 성공 횟수로 따로 적는다
          hint={
            coopCount > 0
              ? `${summary.killMatchCount}전 · 벽킬내기 ${summary.coopKillMatchSuccesses ?? 0}성공 ${summary.coopKillMatchFails ?? 0}실패`
              : `${summary.killMatchCount}전`
          }
        />
      </div>

      <div className="space-y-2">
        {items.map((item) => {
          const isKillMatch = item.mode === "KILL_MATCH";
          // 벽킬내기 — 모두 한편이라 순위가 없다. 합산 점수와 성공/실패로 읽는다.
          const isCoop = isKillMatch && item.killMatchWinRule === "COOP";
          const coopTotal = item.coopTotalPoints ?? item.totalPoints;
          return (
            <Card key={`${item.scrimId}-${item.teamName}`}>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {/* 방이 지워진 전적은 이어 줄 방 화면이 없어 이름만 보여준다 */}
                    {item.roomId ? (
                      <Link
                        href={roomPath(
                          { id: item.roomId, gameTitle: "PUBG" },
                          "/scrim",
                        )}
                        className="truncate font-semibold text-text-primary hover:underline"
                      >
                        {item.roomName}
                      </Link>
                    ) : (
                      <span className="truncate font-semibold text-text-primary">
                        {item.roomName}
                      </span>
                    )}
                    <Badge variant="secondary">
                      {isCoop ? "벽킬내기" : getPubgGameMode(item.mode).label}
                    </Badge>
                    {item.pubgPlatform && (
                      <Badge variant="secondary">
                        {PUBG_PLATFORM_LABELS[item.pubgPlatform].short}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-text-tertiary">
                    {item.teamName} · {item.rounds}라운드 ·{" "}
                    {formatDate(item.completedAt)}
                  </p>
                </div>
                <div className="flex items-center gap-4 text-sm">
                  <span className="text-text-secondary">
                    <Crosshair className="mr-1 inline h-3.5 w-3.5" />
                    {item.totalKills}
                  </span>
                  {/* 사망은 킬내기에서만 점수에 들어간다. 배틀로얄에서는 숨긴다. */}
                  {isKillMatch && (
                    <span className="text-text-tertiary">
                      <Skull className="mr-1 inline h-3.5 w-3.5" />
                      {item.totalDeaths}
                    </span>
                  )}
                  <span className="whitespace-nowrap font-black text-text-primary">
                    {isCoop
                      ? // 내 스쿼드 점수가 아니라 전원 합산이 승부를 가른다
                        item.coopTargetPoints
                        ? `합계 ${coopTotal} / ${item.coopTargetPoints}점`
                        : `합계 ${coopTotal}점`
                      : `${item.totalPoints}점`}
                  </span>
                  <Badge
                    className="whitespace-nowrap"
                    // 성공은 승, 실패·진행 중은 패와 같은 색 토큰을 쓴다
                    variant={
                      (
                        isCoop
                          ? item.coopOutcome === "SUCCESS"
                          : item.finalRank === 1
                      )
                        ? "primary"
                        : "secondary"
                    }
                  >
                    {isCoop
                      ? item.coopOutcome === "SUCCESS"
                        ? "성공"
                        : item.coopOutcome === "FAIL"
                          ? "실패"
                          : "진행 중"
                      : item.finalRank === null
                        ? "기록 없음"
                        : isKillMatch
                          ? // 두 팀뿐이라 순위보다 승패로 읽는 게 자연스럽다.
                            item.finalRank === 1
                            ? "승"
                            : "패"
                          : `${item.finalRank}/${item.totalTeams}위`}
                  </Badge>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function SummaryTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="rounded-xl border border-bg-tertiary bg-bg-secondary/50 p-3">
      <p className="text-xs text-text-tertiary">{label}</p>
      <p className="mt-1 text-xl font-black text-text-primary">{value}</p>
      <p className="mt-0.5 text-[11px] text-text-tertiary">{hint}</p>
    </div>
  );
}
