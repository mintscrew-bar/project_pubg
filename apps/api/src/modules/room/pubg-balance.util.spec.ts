import { balancePubgTeams, fillMissingPubgScores } from "./pubg-balance.util";

/** 재현 가능한 난수 (mulberry32) */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const scoresOf = (values: number[]) =>
  new Map(values.map((v, i) => [`u${i}`, v]));

describe("배그 자동 밸런스", () => {
  // 16명 4스쿼드 — 점수가 고르지 않은 실제 같은 분포
  const sixteen = scoresOf([
    92, 85, 81, 77, 70, 66, 64, 60, 57, 55, 51, 48, 44, 39, 33, 20,
  ]);

  it("모든 사람을 팀 정원대로 한 번씩 배치한다", () => {
    const result = balancePubgTeams({
      scores: sixteen,
      teamCount: 4,
      teamSize: 4,
      random: seeded(1),
    });
    expect(result.teams.map((t) => t.length)).toEqual([4, 4, 4, 4]);
    expect(new Set(result.teams.flat()).size).toBe(16);
  });

  it("팀 합계 차가 뱀 분배보다 작거나 같다", () => {
    const result = balancePubgTeams({
      scores: sixteen,
      teamCount: 4,
      teamSize: 4,
      random: seeded(2),
    });
    // 뱀 분배(1-2-3-4-4-3-2-1) 합계 차는 이 분포에서 12
    expect(result.spread).toBeLessThanOrEqual(12);
    expect(result.spread).toBeLessThanOrEqual(4);
  });

  it("다시 돌리면 직전과 다른 편성을 고른다", () => {
    const first = balancePubgTeams({
      scores: sixteen,
      teamCount: 4,
      teamSize: 4,
      random: seeded(3),
    });
    const second = balancePubgTeams({
      scores: sixteen,
      teamCount: 4,
      teamSize: 4,
      previous: first.teams,
      random: seeded(3),
    });
    const key = (teams: string[][]) =>
      teams
        .map((t) => [...t].sort().join(","))
        .sort()
        .join("|");
    expect(key(second.teams)).not.toBe(key(first.teams));
  });

  it("고정한 사람은 지정한 팀에 남는다", () => {
    const pins = new Map([
      ["u0", 2],
      ["u1", 2],
      ["u15", 0],
    ]);
    for (let seed = 1; seed <= 5; seed++) {
      const result = balancePubgTeams({
        scores: sixteen,
        teamCount: 4,
        teamSize: 4,
        pins,
        random: seeded(seed),
      });
      expect(result.teams[2]).toEqual(expect.arrayContaining(["u0", "u1"]));
      expect(result.teams[0]).toContain("u15");
    }
  });

  it("팀 안은 점수 높은 순 — 첫 사람이 팀장", () => {
    const result = balancePubgTeams({
      scores: sixteen,
      teamCount: 4,
      teamSize: 4,
      random: seeded(4),
    });
    for (const team of result.teams) {
      const values = team.map((id) => sixteen.get(id)!);
      expect(values).toEqual([...values].sort((a, b) => b - a));
    }
  });

  it("점수 없는 사람은 참가자 평균, 아무도 없으면 50", () => {
    const filled = fillMissingPubgScores([
      { userId: "a", score: 80 },
      { userId: "b", score: 40 },
      { userId: "c", score: null },
    ]);
    expect(filled.get("c")).toBe(60);
    const empty = fillMissingPubgScores([{ userId: "a", score: undefined }]);
    expect(empty.get("a")).toBe(50);
  });
});
