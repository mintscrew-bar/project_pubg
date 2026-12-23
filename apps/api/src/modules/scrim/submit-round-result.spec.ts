import {
  COOP_KILL_MATCH_POINT_RULE,
  DEFAULT_PUBG_POINT_RULE,
  needsDetailedPoints,
} from "@nexus/types";
import { ScrimService } from "./scrim.service";

/**
 * 방장의 라운드 결과 수정(submitRoundResult)이 PUBG 수집 판을 망가뜨리지 않는지.
 *
 * 방장 입력은 팀 합계(순위·킬·사망 수)만 받는다. 그래서
 *  - 상세 점수표(맵별 치킨·사람별 감점·탑텐 면제)의 수집 판을 이걸로 덮으면 점수가 틀려지고,
 *  - 끝난 시각(finishedAt)을 버리면 목표 도달 판정에서 그 판이 빠진다.
 */
describe("방장 결과 수정과 PUBG 수집 판", () => {
  const teams = [
    { id: "t1", name: "1팀" },
    { id: "t2", name: "2팀" },
  ];
  const finishedAt = new Date("2026-12-22T12:30:00Z");

  /** 방장 입력 — 두 팀 모두, 순위 겹침 없음 */
  const dto = {
    results: [
      { teamId: "t1", placement: 1, kills: 7, deaths: 1 },
      { teamId: "t2", placement: 2, kills: 3, deaths: 4 },
    ],
  };

  const setup = (pointRule: unknown, round: Record<string, unknown>) => {
    // 트랜잭션 안에서 쓰는 클라이언트 — 기존 결과에는 PUBG 가 준 끝난 시각이 있다
    const tx = {
      scrimTeamResult: {
        findMany: jest.fn().mockResolvedValue([
          { teamId: "t1", finishedAt },
          { teamId: "t2", finishedAt: null },
        ]),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      },
      scrimPlayerResult: { deleteMany: jest.fn() },
      scrimRound: { update: jest.fn() },
    };
    const prisma: any = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          hostId: "host",
          teams,
          scrim: { id: "s", status: "IN_PROGRESS", totalRounds: 3, pointRule },
        }),
      },
      scrimRound: {
        findUnique: jest.fn().mockResolvedValue({ id: "round", ...round }),
      },
      $transaction: jest.fn(async (run: (client: typeof tx) => unknown) =>
        run(tx),
      ),
    };
    const service = new ScrimService(prisma);
    // 저장 뒤의 조회는 이 테스트의 관심사가 아니다
    jest.spyOn(service, "getScrimByRoom").mockResolvedValue(null);
    return { service, prisma, tx };
  };

  /** 벽킬내기 점수표 — 사람별 감점이 있어 팀 합계만으로는 다시 계산할 수 없다 */
  const detailedRule = {
    ...COOP_KILL_MATCH_POINT_RULE,
    deathPointsByUser: { porin: -3 },
  };

  it("상세 점수표의 PUBG 수집 판은 손으로 고칠 수 없다", async () => {
    expect(needsDetailedPoints(detailedRule)).toBe(true);
    const { service, prisma } = setup(detailedRule, {
      pubgMatchId: "match-1",
      resultSource: "AUTO",
    });

    await expect(
      service.submitRoundResult("host", "room", 1, dto),
    ).rejects.toThrow("PUBG 기록으로 집계한 판은");
    // 거절했으면 기존 결과·개인 기록을 하나도 건드리지 않는다
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("상세 점수표라도 매치가 없는 수기 판은 고칠 수 있다", async () => {
    const { service, tx } = setup(detailedRule, {
      pubgMatchId: null,
      resultSource: "MANUAL",
    });

    await service.submitRoundResult("host", "room", 1, dto);

    expect(tx.scrimTeamResult.createMany).toHaveBeenCalled();
    // 매치가 없으면 옮길 끝난 시각도 없다 — 조회하지 않고 비워 둔다
    expect(tx.scrimTeamResult.findMany).not.toHaveBeenCalled();
    const rows = tx.scrimTeamResult.createMany.mock.calls[0][0].data;
    expect(rows.every((row: any) => row.finishedAt === null)).toBe(true);
  });

  it("일반 점수표의 수집 판을 고치면 팀별 끝난 시각을 그대로 옮긴다", async () => {
    const { service, tx } = setup(DEFAULT_PUBG_POINT_RULE, {
      pubgMatchId: "match-1",
      resultSource: "AUTO",
    });

    await service.submitRoundResult("host", "room", 1, dto);

    const rows = tx.scrimTeamResult.createMany.mock.calls[0][0].data;
    // finishedAt 이 사라지면 목표 도달 판정(findTargetReach)이 이 판을 건너뛴다
    expect(rows.find((row: any) => row.teamId === "t1").finishedAt).toEqual(
      finishedAt,
    );
    // 원래 시각이 없던 팀은 없는 그대로
    expect(rows.find((row: any) => row.teamId === "t2").finishedAt).toBeNull();
    // 매치 연결은 유지하고, 방장이 고쳤다는 표시만 남긴다
    expect(tx.scrimRound.update.mock.calls[0][0].data).toMatchObject({
      pubgMatchId: "match-1",
      resultSource: "MANUAL",
    });
  });
});
