import {
  calculateDetailedMatchPoints,
  calculateProvisionalPoints,
  damagePointsOf,
  isValidPointRule,
  killMatchPointRule,
  needsDetailedPoints,
} from "@nexus/types";
import { buildTeamPlayers } from "./scrim.service";

/**
 * 킬딜내기 — 2027-01-01 사용자 규칙.
 *
 * 딜 100당 1점. 선수마다·판마다 따로 나누고 나머지는 버린 뒤 더한다.
 * 킬내기·벽킬내기 모두 방에서 켤 수 있고, 끄면 딜은 점수에 안 들어간다.
 */
describe("킬딜내기 점수", () => {
  const on = killMatchPointRule("TARGET_OR_TIME", { damagePoints: true });
  const off = killMatchPointRule("TARGET_OR_TIME", {});

  it("켠 방만 딜 환산 단위가 붙고, 팀원 기록까지 보는 규칙이 된다", () => {
    expect(on.damagePerPoint).toBe(100);
    expect(off.damagePerPoint).toBeUndefined();
    // 사녹 치킨을 같게 맞춰 맵별 치킨표가 없는 방 — 딜 점수만으로도 세부 계산이 된다
    const same = { chickenPoints: 8, sanhokChickenPoints: 8 };
    expect(
      needsDetailedPoints(
        killMatchPointRule("TARGET_OR_TIME", { ...same, damagePoints: true }),
      ),
    ).toBe(true);
    expect(
      needsDetailedPoints(killMatchPointRule("TARGET_OR_TIME", same)),
    ).toBe(false);
    expect(isValidPointRule(on)).toBe(true);
    expect(isValidPointRule({ ...on, damagePerPoint: 0 })).toBe(false);
  });

  it("벽킬내기에서도 켤 수 있다", () => {
    expect(
      killMatchPointRule("COOP", { damagePoints: true }).damagePerPoint,
    ).toBe(100);
  });

  it("100 미만 나머지는 버린다", () => {
    expect(damagePointsOf(312.7, on)).toBe(3);
    expect(damagePointsOf(99.9, on)).toBe(0);
    expect(damagePointsOf(100, on)).toBe(1);
    expect(damagePointsOf(500, off)).toBe(0);
  });

  it("팀 딜 합계가 아니라 선수별로 버린 뒤 더한다", () => {
    const input = {
      placement: 2,
      kills: 4,
      mapName: "Baltic_Main",
      // 합계 600딜이지만 선수별로는 1+1+1+1 = 4점
      players: [150, 150, 150, 150].map((damage) => ({
        died: false,
        survivedSec: 1000,
        damage,
      })),
      everyoneSurvivedSec: [1000, 1000, 1000, 1000],
    };
    // 킬 4 + 딜 4
    expect(calculateDetailedMatchPoints({ ...input, rule: on }).points).toBe(8);
    // 끈 방은 킬만
    expect(calculateDetailedMatchPoints({ ...input, rule: off }).points).toBe(
      4,
    );
  });

  it("사망 감점·치킨과 함께 더한다", () => {
    const result = calculateDetailedMatchPoints({
      placement: 1,
      kills: 3,
      mapName: "Baltic_Main",
      players: [
        { died: true, survivedSec: 10, damage: 420 },
        { died: false, survivedSec: 1500, damage: 80 },
      ],
      everyoneSurvivedSec: Array.from({ length: 100 }, (_, i) => i * 20),
      rule: on,
    });
    // 치킨 8 + 킬 3 + 사망 −3 + 딜 4
    expect(result.points).toBe(12);
  });

  it("개인 점수도 판마다 버린 딜 점수를 쌓는다", () => {
    const row = (damage: number) => ({
      teamId: "A",
      userId: null,
      playerId: "p1",
      playerName: "P1",
      kills: 1,
      assists: 0,
      knocks: 0,
      damage,
      died: false,
    });
    // 두 판 모두 150딜 — 누적 300딜이지만 판마다 1점씩 2점
    const [team] = buildTeamPlayers([row(150), row(150)], [], on);
    expect(team.players[0].points).toBe(2 + 2);
    const [plain] = buildTeamPlayers([row(150), row(150)], [], off);
    expect(plain.players[0].points).toBe(2);
  });

  it("수기로 적은 딜도 같은 식으로 더한다", () => {
    const players = [
      { kills: 2, died: true, damage: 312 },
      { kills: 0, died: false, damage: 99 },
      // 딜을 안 적은 사람은 0점
      { kills: 1, died: false },
    ];
    const total = calculateProvisionalPoints(0, players, on);
    expect(total.damage).toBe(411);
    expect(total.damagePoints).toBe(3);
    // 킬 3 + 사망 −3 + 딜 3
    expect(total.points).toBe(3);
    // 킬딜내기가 꺼진 방은 딜을 적어도 점수가 안 붙는다
    expect(calculateProvisionalPoints(0, players, off).points).toBe(0);
  });
});
