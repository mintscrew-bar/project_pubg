import {
  detachScrimFromRoom,
  resultTeamId,
  syncScrimSnapshot,
} from "./scrim-snapshot.util";

/**
 * 방이 지워져도 배그 전적이 남는지 본다.
 *
 * 2026-12-25 실제 테스트에서 끝난 방이 지워지며 전적이 통째로 사라졌다. 방과 스크림이
 * CASCADE 로 묶여 있었기 때문이다. 이제 확정한 스크림은 방에서 떼어 남긴다.
 */
describe("스크림 스냅샷", () => {
  const room = (members: string[][]) => ({
    id: "room-1",
    name: "벽킬내기",
    isPrivate: false,
    maxParticipants: 8,
    pubgPlatform: "STEAM",
    pubgGameMode: "KILL_MATCH",
    killMatchWinRule: "COOP",
    host: { id: "host", username: "방장" },
    teams: members.map((ids, index) => ({
      id: `team-${index + 1}`,
      name: `Team ${index + 1}`,
      captainId: ids[0] ?? "none",
      members: ids.map((userId) => ({ userId })),
    })),
  });

  const makeTx = (scrim: unknown, snapshotRoom: unknown = null) => {
    const tx: any = {
      scrim: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.roomId ? scrim : { id: "scrim-1", room: snapshotRoom },
        ),
        update: jest.fn(),
        delete: jest.fn(),
      },
      scrimMember: { deleteMany: jest.fn(), createMany: jest.fn() },
      $executeRaw: jest.fn(),
    };
    return tx;
  };

  it("확정한 스크림은 방 정보·명단을 적고 방에서 뗀다", async () => {
    const tx = makeTx(
      { id: "scrim-1", status: "COMPLETED" },
      room([["u1", "u2"], ["u3"]]),
    );

    await expect(detachScrimFromRoom(tx, "room-1")).resolves.toBe("scrim-1");

    expect(tx.scrim.update).toHaveBeenCalledWith({
      where: { id: "scrim-1" },
      data: expect.objectContaining({
        roomIdSnapshot: "room-1",
        roomName: "벽킬내기",
        roomHostId: "host",
        roomHostName: "방장",
        pubgGameMode: "KILL_MATCH",
        killMatchWinRule: "COOP",
      }),
    });
    expect(tx.scrimMember.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          teamId: "team-1",
          userId: "u1",
          isCaptain: true,
        }),
        expect.objectContaining({
          teamId: "team-1",
          userId: "u2",
          isCaptain: false,
        }),
        expect.objectContaining({
          teamId: "team-2",
          userId: "u3",
          isCaptain: true,
        }),
      ],
      skipDuplicates: true,
    });
    // 팀이 지워지기 전에 팀 ID 를 옮겨 적는다
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.scrim.update).toHaveBeenLastCalledWith({
      where: { id: "scrim-1" },
      data: { roomId: null },
    });
    expect(tx.scrim.delete).not.toHaveBeenCalled();
  });

  it("확정하지 않은 스크림은 전적으로 남기지 않고 지운다", async () => {
    const tx = makeTx({ id: "scrim-1", status: "IN_PROGRESS" });

    await expect(detachScrimFromRoom(tx, "room-1")).resolves.toBeNull();

    expect(tx.scrim.delete).toHaveBeenCalledWith({ where: { id: "scrim-1" } });
    expect(tx.scrim.update).not.toHaveBeenCalled();
  });

  it("스크림이 없는 방은 건드리지 않는다", async () => {
    const tx = makeTx(null);
    await expect(detachScrimFromRoom(tx, "room-1")).resolves.toBeNull();
    expect(tx.scrim.delete).not.toHaveBeenCalled();
    expect(tx.scrim.update).not.toHaveBeenCalled();
  });

  it("팀원이 모두 빠진 뒤에는 명단을 빈 것으로 덮어쓰지 않는다", async () => {
    const tx = makeTx(null, room([[], []]));
    await syncScrimSnapshot(tx, "scrim-1");
    expect(tx.scrimMember.deleteMany).not.toHaveBeenCalled();
    expect(tx.scrimMember.createMany).not.toHaveBeenCalled();
  });

  it("팀이 지워진 결과는 옮겨 적은 팀 ID 로 읽는다", () => {
    expect(resultTeamId({ teamId: "t1", teamIdSnapshot: null })).toBe("t1");
    expect(resultTeamId({ teamId: null, teamIdSnapshot: "t1" })).toBe("t1");
    expect(resultTeamId({ teamId: null, teamIdSnapshot: null })).toBeNull();
  });
});
