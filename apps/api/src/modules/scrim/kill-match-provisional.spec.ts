import { KILL_MATCH_POINT_RULE } from "@nexus/types";
import { ScrimService } from "./scrim.service";

/**
 * 킬내기 수기 결과 — 판이 끝나자마자 팀원·방장이 적는 순위·킬·사망.
 * PUBG 기록이 10~15분 늦게 들어오는 동안 점수가 멈춰 있지 않게 한다.
 */
describe("킬내기 수기 결과", () => {
  const cutoffAt = new Date(Date.now() + 60 * 60_000);
  function makeDb(overrides: { status?: string; cutoffAt?: Date | null } = {}) {
    const db: any = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          id: "room",
          hostId: "host",
          scrim: {
            id: "s",
            status: overrides.status ?? "IN_PROGRESS",
            cutoffAt:
              overrides.cutoffAt === undefined ? cutoffAt : overrides.cutoffAt,
            pointRule: KILL_MATCH_POINT_RULE,
          },
          teams: [
            { id: "t1", name: "A팀", members: [{ userId: "p1" }] },
            { id: "t2", name: "B팀", members: [{ userId: "p2" }] },
          ],
        }),
      },
      scrimRound: {
        aggregate: jest.fn().mockResolvedValue({ _max: { roundNumber: 3 } }),
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn(),
        delete: jest.fn(),
      },
    };
    db.$transaction = (fn: any) => fn(db);
    const service = new ScrimService(db);
    // 입력 뒤 화면 갱신용 조회는 여기서 보지 않는다
    jest.spyOn(service, "getScrimByRoom").mockResolvedValue({} as any);
    return { db, service };
  }

  it("팀원이 적으면 내 팀 임시 라운드가 규칙대로 점수와 함께 생긴다", async () => {
    const { db, service } = makeDb();
    await service.addProvisionalResult("p1", "room", {
      placement: 1,
      kills: 5,
      deaths: 1,
    });
    const data = db.scrimRound.create.mock.calls[0][0].data;
    expect(data.roundNumber).toBe(4);
    expect(data.resultSource).toBe("PROVISIONAL");
    const row = data.results.create[0];
    // 치킨 +8, 킬 +1 ×5, 사망 -3 ×1 = 10
    expect(row).toMatchObject({ teamId: "t1", teamName: "A팀", points: 10 });
    // 끝난 시각이 없어야 목표 선착·동점 판정에서 빠진다
    expect(row.finishedAt).toBeUndefined();
  });

  it("같은 팀이 방금 같은 순위로 올린 판이 있으면 또 받지 않는다", async () => {
    const { db, service } = makeDb();
    db.scrimRound.findFirst.mockResolvedValueOnce({ id: "r-prev" });
    await expect(
      service.addProvisionalResult("p1", "room", {
        placement: 3,
        kills: 2,
        deaths: 1,
      }),
    ).rejects.toThrow("이미 올라온 판");
    expect(db.scrimRound.create).not.toHaveBeenCalled();
    const where = db.scrimRound.findFirst.mock.calls[0][0].where;
    expect(where.results.some).toEqual({ teamId: "t1", placement: 3 });
    expect(where.resultSource).toBe("PROVISIONAL");
  });

  it("팀원은 다른 팀 결과를 적을 수 없다", async () => {
    const { db, service } = makeDb();
    await expect(
      service.addProvisionalResult("p1", "room", {
        teamId: "t2",
        placement: 3,
        kills: 1,
        deaths: 0,
      }),
    ).rejects.toThrow("자기 팀 결과만");
    expect(db.scrimRound.create).not.toHaveBeenCalled();
  });

  it("방장은 어느 팀이든 대신 적을 수 있다", async () => {
    const { db, service } = makeDb();
    await service.addProvisionalResult("host", "room", {
      teamId: "t2",
      placement: 3,
      kills: 1,
      deaths: 0,
    });
    expect(
      db.scrimRound.create.mock.calls[0][0].data.results.create[0].teamId,
    ).toBe("t2");
  });

  it("시작 전이거나 시간제가 아닌 방에서는 받지 않는다", async () => {
    const pending = makeDb({ status: "PENDING" });
    await expect(
      pending.service.addProvisionalResult("p1", "room", {
        placement: 1,
        kills: 0,
        deaths: 0,
      }),
    ).rejects.toThrow("진행 중인 킬내기");
    const untimed = makeDb({ cutoffAt: null });
    await expect(
      untimed.service.addProvisionalResult("p1", "room", {
        placement: 1,
        kills: 0,
        deaths: 0,
      }),
    ).rejects.toThrow("진행 중인 킬내기");
  });

  it("수기 결과만 지울 수 있고, 자기 팀 것만 지운다", async () => {
    const { db, service } = makeDb();
    db.scrimRound.findUnique.mockResolvedValueOnce({
      id: "r-auto",
      resultSource: "AUTO",
      results: [{ teamId: "t1" }],
    });
    await expect(
      service.removeProvisionalResult("p1", "room", 2),
    ).rejects.toThrow("지울 수기 결과가 없습니다");

    db.scrimRound.findUnique.mockResolvedValueOnce({
      id: "r-prov",
      resultSource: "PROVISIONAL",
      results: [{ teamId: "t2" }],
    });
    await expect(
      service.removeProvisionalResult("p1", "room", 4),
    ).rejects.toThrow("자기 팀 결과만");

    db.scrimRound.findUnique.mockResolvedValueOnce({
      id: "r-prov",
      resultSource: "PROVISIONAL",
      results: [{ teamId: "t1" }],
    });
    await service.removeProvisionalResult("p1", "room", 4);
    expect(db.scrimRound.delete).toHaveBeenCalledWith({
      where: { id: "r-prov" },
    });
  });
});
