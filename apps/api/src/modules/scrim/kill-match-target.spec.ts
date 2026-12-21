import { findTargetReach, sortScrimLeaderboard } from "@nexus/types";
import type { ScrimLeaderboardRow } from "@nexus/types";

/**
 * 킬내기 목표 선착 (2026-12-21 사용자 결정).
 *
 * 팀마다 판을 끝낸 시각 순으로 점수를 쌓아, 목표 이상이 된 판의 끝난 시각이
 * 도달 시각이다. 가장 먼저 닿은 팀이 점수와 상관없이 1위다.
 */
describe("킬내기 목표 선착", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 21, 10, minute));

  it("판이 끝난 시각 순으로 점수를 쌓아 처음 목표를 넘긴 판의 끝을 도달 시각으로 본다", () => {
    const reach = findTargetReach(
      [
        // A팀: 순서가 섞여 들어와도 끝난 시각 순으로 센다 — 8, 8, 6 → 셋째 판에서 20
        { teamId: "A", points: 6, finishedAt: at(50) },
        { teamId: "A", points: 8, finishedAt: at(10) },
        { teamId: "A", points: 8, finishedAt: at(30) },
        // B팀: 둘째 판에서 사망 감점으로 내려갔다가 셋째 판에서 넘긴다
        { teamId: "B", points: 15, finishedAt: at(12) },
        { teamId: "B", points: -4, finishedAt: at(28) },
        { teamId: "B", points: 9, finishedAt: at(45) },
        // C팀은 못 닿는다
        { teamId: "C", points: 19, finishedAt: at(20) },
      ],
      20,
    );
    expect(reach.get("A")).toBe(at(50).getTime());
    expect(reach.get("B")).toBe(at(45).getTime());
    expect(reach.has("C")).toBe(false);
  });

  it("끝난 시각이 없는 결과(직접 입력)는 판정에 넣지 않는다", () => {
    const reach = findTargetReach(
      [
        { teamId: "A", points: 30, finishedAt: null },
        { teamId: null, points: 30, finishedAt: at(5) },
      ],
      20,
    );
    expect(reach.size).toBe(0);
  });

  it("먼저 닿은 팀이 점수가 낮아도 1위, 못 닿은 팀은 그 아래에서 점수 순", () => {
    const row = (
      teamName: string,
      totalPoints: number,
      targetReachedAt?: Date,
    ): ScrimLeaderboardRow => ({
      teamId: teamName,
      teamName,
      roundPoints: [],
      totalPoints,
      totalKills: 0,
      totalDeaths: 0,
      placementSum: 0,
      bestPlacement: null,
      wins: 0,
      targetReachedAt: targetReachedAt?.toISOString() ?? null,
    });
    const sorted = sortScrimLeaderboard([
      row("늦게 닿음", 30, at(40)),
      row("못 닿음 높음", 19),
      row("먼저 닿음", 21, at(35)),
      row("못 닿음 낮음", 3),
    ]);
    expect(sorted.map((r) => r.teamName)).toEqual([
      "먼저 닿음",
      "늦게 닿음",
      "못 닿음 높음",
      "못 닿음 낮음",
    ]);
  });
});
