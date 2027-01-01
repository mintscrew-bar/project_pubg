import { DesktopHomeService } from "./desktop-home.service";

/** 데스크톱 앱 홈 — 내가 지금 참가 중인 방 */
describe("DesktopHomeService", () => {
  const make = (room: any) => {
    const prisma = { room: { findFirst: jest.fn().mockResolvedValue(room) } };
    return { prisma, service: new DesktopHomeService(prisma as never) };
  };

  it("방장이거나 참가자인, 끝나지 않은 가장 최근 방을 찾는다", async () => {
    const { prisma, service } = make(null);
    await service.home("u1");
    const arg = prisma.room.findFirst.mock.calls[0][0];
    expect(arg.where.status).toEqual({ not: "COMPLETED" });
    expect(arg.where.OR).toEqual([
      { hostId: "u1" },
      { participants: { some: { userId: "u1" } } },
    ]);
    expect(arg.orderBy).toEqual({ createdAt: "desc" });
  });

  it("참가 중인 방이 없으면 activeRoom null", async () => {
    const { service } = make(null);
    await expect(service.home("u1")).resolves.toEqual({ activeRoom: null });
  });

  it("방 요약 — 인원·방장 이름·게임", async () => {
    const { service } = make({
      id: "r1",
      name: "치지직 알트탭 시참 게임",
      status: "TEAM_SELECTION",
      gameTitle: "LOL",
      teamMode: "AUCTION",
      maxParticipants: 10,
      streamerMode: true,
      host: { username: "ALT-TAP" },
      _count: { participants: 8 },
    });
    await expect(service.home("u1")).resolves.toEqual({
      activeRoom: {
        id: "r1",
        name: "치지직 알트탭 시참 게임",
        status: "TEAM_SELECTION",
        gameTitle: "LOL",
        teamMode: "AUCTION",
        currentPlayers: 8,
        maxParticipants: 10,
        streamerMode: true,
        hostName: "ALT-TAP",
      },
    });
  });
});
