import { activeRoomIdForUser } from "./broadcast-resolve.util";

/**
 * 오버레이가 따라갈 방 고르기.
 * 방장 활성 방 → (참가자이거나 방장인) 최근 방, 끝난 방은 15분 안만.
 */
describe("activeRoomIdForUser", () => {
  const makePrisma = (results: ({ id: string } | null)[]) => {
    const findFirst = jest.fn();
    results.forEach((r) => findFirst.mockResolvedValueOnce(r));
    return { prisma: { room: { findFirst } } as any, findFirst };
  };

  it("방장이 진행 중인 방이 있으면 그 방", async () => {
    const { prisma, findFirst } = makePrisma([{ id: "hosted" }]);
    await expect(activeRoomIdForUser(prisma, "u1", null)).resolves.toBe(
      "hosted",
    );
    expect(findFirst).toHaveBeenCalledTimes(1);
  });

  it("방장 활성 방이 없으면 참가했거나 방장인 최근 방 — 끝난 방은 15분 안만", async () => {
    const { prisma, findFirst } = makePrisma([null, { id: "recent" }]);
    const before = Date.now();
    await expect(activeRoomIdForUser(prisma, "u1", null)).resolves.toBe(
      "recent",
    );
    const where = findFirst.mock.calls[1][0].where;
    // 참가하지 않고 진행만 한 방장도 끝난 직후 결과를 띄운다
    expect(where.AND[0].OR).toEqual([
      { participants: { some: { userId: "u1" } } },
      { hostId: "u1" },
    ]);
    const completed = where.AND[1].OR[1];
    expect(completed.status).toBe("COMPLETED");
    const cutoff = completed.updatedAt.gte.getTime();
    expect(before - cutoff).toBeGreaterThanOrEqual(15 * 60 * 1000 - 50);
    expect(before - cutoff).toBeLessThanOrEqual(15 * 60 * 1000 + 1000);
  });

  it("아무 방도 없으면 null (방송 대기 화면)", async () => {
    const { prisma } = makePrisma([null, null]);
    await expect(activeRoomIdForUser(prisma, "u1", null)).resolves.toBeNull();
  });
});
