import { DesktopResultService } from "./desktop-result.service";

/** 데스크톱 앱 게임 종료 결과 화면 — 내 가장 최근 판 결과 */
describe("DesktopResultService", () => {
  const NOW = new Date("2026-12-08T12:00:00Z").getTime();
  const provisional = {
    provisional: true,
    winnerSide: "blue",
    mvp: { userId: "u1" },
    blue: { kills: 20 },
    red: { kills: 10 },
  };
  const make = (done: any[], live: any[] = [], riot: any = null) => {
    const prisma = {
      match: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }: any) =>
            Promise.resolve(where.status === "IN_PROGRESS" ? live : done),
          ),
      },
    };
    const broadcast = { riotResult: jest.fn().mockResolvedValue(riot) };
    return {
      prisma,
      broadcast,
      service: new DesktopResultService(prisma as never, broadcast as never),
    };
  };
  const completed = (over: any = {}) => ({
    id: "m1",
    roomName: "치지직 알트탭 시참 게임",
    status: "COMPLETED",
    completedAt: new Date(NOW - 60_000),
    startedAt: new Date(NOW - 30 * 60_000),
    winnerId: "T-A",
    blueSideTeamId: "T-A",
    teamAId: "T-A",
    teamBId: "T-B",
    teamAName: "블루 팀",
    teamBName: "레드 팀",
    dataCollected: false,
    provisionalResult: provisional,
    ...over,
  });

  it("결과가 하나도 없으면 null", async () => {
    const { service } = make([]);
    await expect(service.lastResult("u1", NOW)).resolves.toBeNull();
  });

  it("끝난 지 30분 안의 내 경기만 찾는다", async () => {
    const { prisma, service } = make([]);
    await service.lastResult("u1", NOW);
    const where = JSON.stringify(
      prisma.match.findMany.mock.calls.find(
        (c: any) => c[0].where.status === "COMPLETED",
      )[0].where,
    );
    expect(where).toContain(new Date(NOW - 30 * 60_000).toISOString());
    expect(where).toContain('"roomHostId":"u1"');
  });

  it("임시 결과가 있으면 그것으로 — 승리 진영·팀 이름", async () => {
    const { service } = make([completed()]);
    await expect(service.lastResult("u1", NOW)).resolves.toMatchObject({
      matchId: "m1",
      roomName: "치지직 알트탭 시참 게임",
      winnerSide: "blue",
      blueName: "블루 팀",
      redName: "레드 팀",
      result: { provisional: true, blue: { kills: 20 } },
    });
  });

  it("결과창 원본(raw — 모든 선수 식별값·기록 79개)은 응답에 싣지 않는다", async () => {
    const { service } = make([
      completed({
        provisionalResult: { ...provisional, raw: { gameId: 1, teams: [] } },
      }),
    ]);
    const res: any = await service.lastResult("u1", NOW);
    expect(res.result.provisional).toBe(true);
    expect(res.result.raw).toBeUndefined();
  });

  it("임시 결과가 없고 Riot 기록이 있으면 Riot 요약으로", async () => {
    const { service, broadcast } = make(
      [completed({ provisionalResult: null, dataCollected: true })],
      [],
      { riotMatchId: "KR_1", blue: { kills: 3 }, red: { kills: 5 } },
    );
    const r = await service.lastResult("u1", NOW);
    expect(broadcast.riotResult).toHaveBeenCalledWith("m1", "T-A", "T-B");
    expect(r?.result).toMatchObject({ riotMatchId: "KR_1" });
  });

  it("승패 입력 전(진행 중)이어도 임시 결과가 있으면 보여 준다", async () => {
    const { prisma, service } = make(
      [],
      [completed({ status: "IN_PROGRESS", completedAt: null, winnerId: null })],
    );
    await expect(service.lastResult("u1", NOW)).resolves.toMatchObject({
      matchId: "m1",
      winnerSide: "blue",
    });
    const liveWhere = prisma.match.findMany.mock.calls.find(
      (c: any) => c[0].where.status === "IN_PROGRESS",
    )[0].where;
    expect(liveWhere.provisionalReceivedAt).toEqual({
      gte: new Date(NOW - 30 * 60_000),
    });
  });

  it("진행 중 경기도 결과창이 30분 안에 온 것만", async () => {
    const { prisma, service } = make([]);
    await service.lastResult("u1", NOW);
    const liveWhere = prisma.match.findMany.mock.calls.find(
      (c: any) => c[0].where.status === "IN_PROGRESS",
    )[0].where;
    expect(liveWhere.provisionalReceivedAt).toEqual({
      gte: new Date(NOW - 30 * 60_000),
    });
  });

  it("진행 중 판과 끝난 판 중 더 최근 것을 고른다", async () => {
    const old = completed({
      id: "old-live",
      status: "IN_PROGRESS",
      completedAt: null,
      winnerId: null,
      provisionalReceivedAt: new Date(NOW - 25 * 60_000),
    });
    const fresh = completed({
      id: "fresh-done",
      completedAt: new Date(NOW - 60_000),
    });
    const { service } = make([fresh], [old]);
    await expect(service.lastResult("u1", NOW)).resolves.toMatchObject({
      matchId: "fresh-done",
    });
  });

  it("Riot 기록이 들어온 뒤에는 Riot 요약이 임시 결과보다 우선", async () => {
    const { service, broadcast } = make(
      [completed({ dataCollected: true })],
      [],
      { riotMatchId: "KR_9", blue: { kills: 30 }, red: { kills: 12 } },
    );
    const r = await service.lastResult("u1", NOW);
    expect(broadcast.riotResult).toHaveBeenCalled();
    expect(r?.result).toMatchObject({ riotMatchId: "KR_9" });
  });
});
