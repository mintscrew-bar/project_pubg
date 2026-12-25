import { sortScrimLeaderboard, type ScrimLeaderboardRow } from "@nexus/types";
import {
  COLLECT_GRACE_AFTER_CUTOFF_MS,
  FINISH_CONFIRM_LAG_MS,
  killMatchFinalizeAt,
} from "./kill-match-collector.service";
import { ScrimService } from "./scrim.service";

/**
 * 킬내기 종료 뒤 — 마지막 판까지 받아 우승자를 정하는 흐름 (사용자 결정 2026-12-21).
 * PUBG 는 지금 게임 중인지 알려주지 않아서, 팀장 확인과 시간으로 확정 시각을 잡는다.
 */
const cutoffAt = new Date("2026-12-21T12:00:00Z");
const at = (minutes: number) => new Date(cutoffAt.getTime() + minutes * 60_000);

describe("자동 확정 시각", () => {
  it("아무도 안 누르면 종료 60분 뒤", () => {
    expect(killMatchFinalizeAt(cutoffAt, ["a", "b"], {})).toEqual(
      new Date(cutoffAt.getTime() + COLLECT_GRACE_AFTER_CUTOFF_MS),
    );
  });

  it("한 팀이라도 안 눌렀으면 당기지 않는다", () => {
    expect(
      killMatchFinalizeAt(cutoffAt, ["a", "b"], { a: at(5).toISOString() }),
    ).toEqual(at(60));
  });

  it("모두 누르면 마지막으로 누른 시각 + 20분", () => {
    expect(
      killMatchFinalizeAt(cutoffAt, ["a", "b"], {
        a: at(5).toISOString(),
        b: at(12).toISOString(),
      }),
    ).toEqual(new Date(at(12).getTime() + FINISH_CONFIRM_LAG_MS));
  });

  it("늦게 눌러도 60분을 넘기지 않는다", () => {
    expect(
      killMatchFinalizeAt(cutoffAt, ["a"], { a: at(55).toISOString() }),
    ).toEqual(at(60));
  });
});

describe("팀장 「마지막 판 끝남」", () => {
  function makeDb(now: Date) {
    jest.useFakeTimers().setSystemTime(now);
    const db: any = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          scrim: { id: "s", status: "IN_PROGRESS", cutoffAt },
          teams: [
            { id: "t1", captainId: "cap1" },
            { id: "t2", captainId: "cap2" },
          ],
        }),
      },
      scrim: {
        findUnique: jest.fn().mockResolvedValue({
          collectorState: { roster: [], pending: [], seen: [], cursor: 0 },
          updatedAt: new Date("2026-12-21T12:01:00Z"),
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = new ScrimService(db);
    jest.spyOn(service, "getScrimByRoom").mockResolvedValue({} as any);
    return { db, service };
  }
  afterEach(() => jest.useRealTimers());

  it("제한시간 전에는 누를 수 없다", async () => {
    const { service } = makeDb(at(-5));
    await expect(service.markTeamFinished("cap1", "room")).rejects.toThrow(
      "제한시간이 끝난 뒤",
    );
  });

  it("팀장만 누를 수 있다", async () => {
    const { service } = makeDb(at(3));
    await expect(service.markTeamFinished("member", "room")).rejects.toThrow(
      "팀장만",
    );
  });

  it("누른 시각을 수집 상태에 남긴다 — 갱신 시각이 그대로일 때만", async () => {
    const { db, service } = makeDb(at(3));
    await service.markTeamFinished("cap2", "room");
    const call = db.scrim.updateMany.mock.calls[0][0];
    expect(call.where.updatedAt).toEqual(new Date("2026-12-21T12:01:00Z"));
    expect(call.data.collectorState.finished).toEqual({
      t2: at(3).toISOString(),
    });
  });
});

describe("자동 확정", () => {
  function makeDb(scrim: Record<string, unknown>, teams: unknown[] = []) {
    const tx: any = {
      scrim: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        // 확정 때 스냅샷을 맞추려고 읽는다 — 여기서는 방이 없는 것으로 둔다
        findUnique: jest.fn().mockResolvedValue(null),
      },
      room: { update: jest.fn() },
      scrimRound: { deleteMany: jest.fn() },
    };
    const db: any = {
      scrim: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: "s", roomId: "room", cutoffAt, ...scrim }]),
      },
      team: { findMany: jest.fn().mockResolvedValue(teams) },
      $transaction: (fn: any) => fn(tx),
    };
    return { db, tx, service: new ScrimService(db) };
  }

  it("확정 시각 전이면 그대로 둔다", async () => {
    const { tx, service } = makeDb({ collectorState: { pending: [] } }, [
      { id: "t1", captain: { username: "사람" } },
    ]);
    await service.autoFinalizeKillMatches(at(30));
    expect(tx.scrim.updateMany).not.toHaveBeenCalled();
  });

  it("종료 60분이 지나면 스크림과 방을 끝낸다", async () => {
    const { tx, service } = makeDb({ collectorState: { pending: [] } }, [
      { id: "t1", captain: { username: "사람" } },
    ]);
    await service.autoFinalizeKillMatches(at(60));
    expect(tx.scrim.updateMany).toHaveBeenCalledWith({
      where: { id: "s", status: "IN_PROGRESS" },
      data: { status: "COMPLETED" },
    });
    expect(tx.room.update).toHaveBeenCalledWith({
      where: { id: "room" },
      data: { status: "COMPLETED" },
    });
    // PUBG 로 확인되지 않은 수기 결과는 확정 때 빠진다
    expect(tx.scrimRound.deleteMany).toHaveBeenCalledWith({
      where: { scrimId: "s", resultSource: "PROVISIONAL" },
    });
  });

  it("모두 끝남을 눌렀어도 읽다 만 판이 있으면 기다린다", async () => {
    const { tx, service } = makeDb(
      {
        collectorState: {
          pending: [{ id: "m", platform: "STEAM" }],
          finished: { t1: at(1).toISOString() },
        },
      },
      [{ id: "t1", captain: { username: "사람" } }],
    );
    await service.autoFinalizeKillMatches(at(25));
    expect(tx.scrim.updateMany).not.toHaveBeenCalled();
  });

  it("봇 팀장 팀은 종료 시각에 누른 것으로 쳐 20분 뒤 확정된다", async () => {
    const { tx, service } = makeDb(
      {
        collectorState: { pending: [], finished: { t1: at(0).toISOString() } },
      },
      [
        { id: "t1", captain: { username: "관리자" } },
        { id: "t2", captain: { username: "testbot_01" } },
      ],
    );
    await service.autoFinalizeKillMatches(at(20));
    expect(tx.scrim.updateMany).toHaveBeenCalled();
  });
});

describe("킬내기 동점 — 플레이 시간으로 가른다", () => {
  const row = (
    teamName: string,
    totalPoints: number,
    scoreReachedAt: string | null,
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
    scoreReachedAt,
  });

  it("총점이 같으면 그 점수에 먼저 닿은 팀이 위 (팀 이름순이 아니다)", () => {
    const sorted = sortScrimLeaderboard([
      row("가팀", 10, "2026-12-21T12:30:00Z"),
      row("하팀", 10, "2026-12-21T12:10:00Z"),
    ]);
    expect(sorted.map((r) => r.teamName)).toEqual(["하팀", "가팀"]);
  });

  it("기록이 없는 팀은 같은 점수여도 아래", () => {
    const sorted = sortScrimLeaderboard([
      row("가팀", 0, null),
      row("하팀", 0, "2026-12-21T12:10:00Z"),
    ]);
    expect(sorted.map((r) => r.teamName)).toEqual(["하팀", "가팀"]);
  });

  it("총점이 다르면 점수가 먼저다", () => {
    const sorted = sortScrimLeaderboard([
      row("가팀", 8, "2026-12-21T12:01:00Z"),
      row("하팀", 10, "2026-12-21T12:50:00Z"),
    ]);
    expect(sorted[0].teamName).toBe("하팀");
  });
});
