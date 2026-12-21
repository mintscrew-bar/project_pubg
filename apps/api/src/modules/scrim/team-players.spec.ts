import { KILL_MATCH_POINT_RULE } from "@nexus/types";
import { buildTeamPlayers } from "./scrim.service";

/**
 * 팀별 구성원 점수.
 *
 * 팀 합계만 남기던 것을 개인별로도 남긴다. 여러 판의 기록을 사람별로 더하고,
 * 개인 점수는 킬·사망만 센다(순위 점수는 팀 몫).
 */
describe("buildTeamPlayers", () => {
  const row = (
    teamId: string,
    playerId: string,
    kills: number,
    died: boolean,
    damage = 100,
  ) => ({
    teamId,
    userId: playerId === "p1" ? "u1" : null,
    playerId,
    playerName: playerId.toUpperCase(),
    kills,
    assists: 1,
    knocks: 0,
    damage,
    died,
  });

  it("여러 판을 사람별로 더하고 개인 점수 순으로 줄 세운다", () => {
    const teams = buildTeamPlayers(
      [
        row("A", "p1", 3, true, 250.4),
        row("A", "p2", 5, false, 400),
        // 둘째 판
        row("A", "p1", 2, true, 100.2),
        row("A", "p2", 0, true),
        row("B", "p9", 1, false),
      ],
      [{ id: "u1", username: "하루", avatar: null }],
      KILL_MATCH_POINT_RULE,
    );

    const a = teams.find((t) => t.teamId === "A")!;
    // p2: 5킬 1사망 → 5 - 3 = 2 / p1: 5킬 2사망 → 5 - 6 = -1
    expect(a.players.map((p) => [p.playerId, p.points])).toEqual([
      ["p2", 2],
      ["p1", -1],
    ]);
    expect(a.players[1]).toMatchObject({
      rounds: 2,
      kills: 5,
      assists: 2,
      deaths: 2,
      damage: 351,
      username: "하루",
    });
    expect(teams.find((t) => t.teamId === "B")!.players).toHaveLength(1);
  });

  it("팀을 모르는 기록은 버린다", () => {
    expect(
      buildTeamPlayers(
        [{ ...row("A", "p1", 1, false), teamId: null }],
        [],
        KILL_MATCH_POINT_RULE,
      ),
    ).toEqual([]);
  });
});
