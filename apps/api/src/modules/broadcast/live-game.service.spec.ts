import { LiveGameService } from "./live-game.service";

const player = (gameName: string, over = {}) => ({
  gameName,
  tagLine: "KR1",
  champion: "Ahri",
  position: null,
  level: 10,
  kills: 1,
  deaths: 0,
  assists: 2,
  cs: 100,
  items: [0, 0, 0, 0, 0, 0, 3340],
  spells: ["SummonerFlash", "SummonerDot"],
  isDead: false,
  respawnTimer: 0,
  ...over,
});
const game = (over: Record<string, unknown> = {}) =>
  ({
    gameTime: 600,
    spectating: true,
    sentAt: 0,
    blue: {
      kills: 1,
      towers: 0,
      dragons: [],
      barons: 0,
      heralds: 0,
      players: [player("하루")],
    },
    red: {
      kills: 0,
      towers: 0,
      dragons: [],
      barons: 0,
      heralds: 0,
      players: [player("레오")],
    },
    buffs: [],
    ...over,
  }) as any;

function setup(hostedRoom: string | null) {
  const store = new Map<string, { value: string; ttl?: number }>();
  const redis = {
    set: jest.fn(async (k: string, value: string, ttl?: number) => {
      store.set(k, { value, ttl });
    }),
    get: jest.fn(async (k: string) => store.get(k)?.value ?? null),
  };
  const prisma = {
    user: {
      findUnique: jest.fn(async () => ({ broadcastLiveRoomId: null })),
    },
    room: {
      findFirst: jest.fn(async () => (hostedRoom ? { id: hostedRoom } : null)),
    },
    riotAccount: {
      // 저장된 이름은 대소문자가 다를 수 있다
      findMany: jest.fn(async () => [
        {
          gameName: "하루",
          tagLine: "kr1",
          userId: "u0",
          user: { username: "하루마룬" },
        },
      ]),
    },
    team: {
      findMany: jest.fn(async () => [
        { name: "하루팀", members: [{ userId: "u0" }] },
      ]),
    },
  };
  const gateway = { emitBroadcastLive: jest.fn() };
  const service = new LiveGameService(
    prisma as any,
    redis as any,
    gateway as any,
  );
  return { service, store, prisma, gateway };
}

describe("LiveGameService", () => {
  it("관전 중이 아니면(방송인이 직접 플레이) 보내지 않는다", async () => {
    const { service, gateway, prisma } = setup("room1");
    await expect(
      service.publish("u0", game({ spectating: false }), 1000),
    ).resolves.toEqual({ delivered: false });
    expect(gateway.emitBroadcastLive).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("송출 중인 방이 없으면 보내지 않는다", async () => {
    const { service, gateway } = setup(null);
    await expect(service.publish("u0", game(), 1000)).resolves.toEqual({
      delivered: false,
    });
    expect(gateway.emitBroadcastLive).not.toHaveBeenCalled();
  });

  it("롤 아이디로 스쿼드업 유저·팀 이름을 붙여 보내고 6초 동안 둔다", async () => {
    const { service, gateway, store } = setup("room1");
    await expect(service.publish("u0", game(), 1000)).resolves.toEqual({
      delivered: true,
    });
    const [roomId, view] = gateway.emitBroadcastLive.mock.calls[0];
    expect(roomId).toBe("room1");
    expect(view.blue.players[0]).toMatchObject({
      userId: "u0",
      username: "하루마룬",
    });
    expect(view.red.players[0].userId).toBeNull();
    expect(view.blue.teamName).toBe("하루팀");
    expect(store.get("broadcast:live:room1")?.ttl).toBe(6);
  });

  it("스냅샷은 받은 뒤 지난 시간만큼 게임 시각을 흘려 준다", async () => {
    const { service } = setup("room1");
    await service.publish("u0", game(), 1000);
    expect((await service.snapshotFor("room1", 3500))?.gameTime).toBe(602.5);
    await expect(service.snapshotFor("other")).resolves.toBeNull();
  });

  it("같은 선수 묶음이면 1분 동안 DB 를 다시 읽지 않는다", async () => {
    const { service, prisma } = setup("room1");
    await service.publish("u0", game(), 1000);
    await service.publish("u0", game(), 2000);
    await service.publish("u0", game(), 62_000);
    expect(prisma.riotAccount.findMany).toHaveBeenCalledTimes(2);
  });
});
