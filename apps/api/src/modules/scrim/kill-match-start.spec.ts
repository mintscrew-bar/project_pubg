import { ScrimService } from "./scrim.service";

/**
 * 킬내기 시작 검사 — 대표 배그 계정과 플랫폼.
 *
 * 등록할 때 최근 경기가 없던 계정은 플랫폼이 비어 있다. 2026-12-24 벽킬내기
 * 방에서 그런 계정 셋 때문에 시작이 막혔다. 모르는 플랫폼은 방 플랫폼으로 본다.
 */
describe("킬내기 시작 — 참가자 계정 검사", () => {
  // 한 스쿼드(벽킬내기) 방. 계정 목록만 바꿔 가며 시작을 눌러 본다.
  function setup(
    accounts: Array<{ playerId: string; lastMatchShard: string | null } | null>,
  ) {
    const members = accounts.map((account, i) => ({
      userId: `u${i}`,
      user: {
        id: `u${i}`,
        username: `사람${i}`,
        pubgAccounts: account ? [account] : [],
      },
    }));
    const created: any[] = [];
    const tx = {
      room: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      scrim: {
        create: jest.fn(async ({ data }: any) => {
          created.push(data);
          return { id: "s1", ...data, rounds: [] };
        }),
        // 시작할 때 스냅샷을 적으려고 읽는다 — 여기서는 방이 없는 것으로 둔다
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };
    const db: any = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          id: "r1",
          hostId: "host",
          gameTitle: "PUBG",
          pubgGameMode: "KILL_MATCH",
          pubgPlatform: "STEAM",
          killMatchWinRule: "COOP",
          killMatchKillPoints: 1,
          killMatchChickenPoints: 12,
          killMatchSanhokChickenPoints: 10,
          maxParticipants: 4,
          battleRoyaleRounds: 0,
          updatedAt: new Date(),
          teams: [{ id: "t1" }],
          scrim: null,
        }),
      },
      team: {
        findMany: jest.fn(async (args: any) =>
          args.include?._count
            ? [{ id: "t1", _count: { members: 4 } }]
            : [{ id: "t1", name: "1팀", members }],
        ),
      },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    const pubgApi: any = {
      isEnabled: true,
      getPlayersMatchIds: jest.fn().mockResolvedValue(new Map()),
    };
    const service = new ScrimService(db, undefined, pubgApi, {
      get: () => undefined,
    } as any);
    return { service, created, pubgApi };
  }

  const steam = (n: number) => ({ playerId: `p${n}`, lastMatchShard: "STEAM" });

  it("플랫폼을 모르는 계정은 방 플랫폼으로 보고 시작한다", async () => {
    const { service, created, pubgApi } = setup([
      steam(0),
      steam(1),
      { playerId: "p2", lastMatchShard: null },
      { playerId: "p3", lastMatchShard: null },
    ]);

    await service.createScrim("host", "r1", {} as any);

    const roster = created[0].collectorState.roster;
    expect(roster).toHaveLength(4);
    expect(roster.every((p: any) => p.platform === "STEAM")).toBe(true);
    expect(pubgApi.getPlayersMatchIds).toHaveBeenCalledWith(
      "STEAM",
      expect.any(Array),
      false,
    );
  });

  it("다른 플랫폼으로 확인된 계정은 누구인지 짚어 막는다", async () => {
    const { service } = setup([
      steam(0),
      steam(1),
      steam(2),
      { playerId: "p3", lastMatchShard: "KAKAO" },
    ]);

    await expect(service.createScrim("host", "r1", {} as any)).rejects.toThrow(
      "사람3 님의 대표 배그 계정 플랫폼이 방 플랫폼과 다릅니다.",
    );
  });

  it("대표 배그 계정이 없으면 누구인지 짚어 막는다", async () => {
    const { service } = setup([steam(0), steam(1), steam(2), null]);

    await expect(service.createScrim("host", "r1", {} as any)).rejects.toThrow(
      "사람3 님의 대표 배그 계정이 없습니다.",
    );
  });
});
