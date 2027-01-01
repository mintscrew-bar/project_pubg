import { COOP_KILL_MATCH_POINT_RULE } from "@nexus/types";
import { KillMatchDraftService } from "./kill-match-draft.service";

/**
 * 같이 적는 수기 판 — 팀원이 각자 자기 줄을 누르고, 누구든 한 번 올린다.
 */
describe("킬내기 같이 적는 수기 판", () => {
  // 벽킬내기 규칙 + 두빈(p2)은 죽으면 −3
  const rule = {
    ...COOP_KILL_MATCH_POINT_RULE,
    placementPoints: [12],
    killPoints: 1,
    deathPoints: -1,
    deathPointsByUser: { p2: -3 },
  };

  function makeRedis() {
    const hashes = new Map<string, Record<string, string>>();
    const locks = new Set<string>();
    return {
      hashes,
      hset: jest.fn(async (key: string, field: string, value: string) => {
        hashes.set(key, { ...(hashes.get(key) ?? {}), [field]: value });
      }),
      hget: jest.fn(
        async (key: string, field: string) => hashes.get(key)?.[field] ?? null,
      ),
      hgetall: jest.fn(async (key: string) => ({ ...(hashes.get(key) ?? {}) })),
      hdel: jest.fn(async (key: string, field: string) => {
        const hash = { ...(hashes.get(key) ?? {}) };
        delete hash[field];
        hashes.set(key, hash);
      }),
      del: jest.fn(async (key: string) => {
        hashes.delete(key);
      }),
      expire: jest.fn(),
      acquireLock: jest.fn(async (key: string) => {
        if (locks.has(key)) return null;
        locks.add(key);
        return "token";
      }),
      releaseLock: jest.fn(async (key: string) => {
        locks.delete(key);
      }),
    };
  }

  function make(status = "IN_PROGRESS") {
    const member = (userId: string, username: string) => ({
      userId,
      user: { username },
    });
    const db: any = {
      room: {
        findUnique: jest.fn().mockResolvedValue({
          id: "room",
          hostId: "host",
          scrim: {
            id: "s",
            status,
            cutoffAt: new Date(Date.now() + 3_600_000),
            pointRule: rule,
          },
          teams: [
            {
              id: "t1",
              name: "1스쿼드",
              members: [member("p1", "하루"), member("p2", "두빈")],
            },
            { id: "t2", name: "2스쿼드", members: [member("p3", "콜라")] },
          ],
        }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ username: "방장" }),
      },
      pubgAccount: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { userId: "p1", playerId: "account.p1", playerName: "Haru" },
          ]),
      },
      scrimRound: {
        aggregate: jest.fn().mockResolvedValue({ _max: { roundNumber: 3 } }),
        create: jest.fn().mockResolvedValue({ roundNumber: 4 }),
        findUnique: jest.fn(),
      },
      scrimTeamResult: { deleteMany: jest.fn(), create: jest.fn() },
      scrimPlayerResult: { deleteMany: jest.fn(), createMany: jest.fn() },
    };
    db.$transaction = (fn: any) => fn(db);
    const redis = makeRedis();
    const service = new KillMatchDraftService(db, redis as any);
    return { db, redis, service };
  }

  it("각자 자기 줄을 누르면 한 판에 모이고, 남의 줄을 지우지 않는다", async () => {
    const { service } = make();
    await service.patch("p1", "room", { playerUserId: "p1", kills: 3 });
    const draft = await service.patch("p2", "room", {
      playerUserId: "p2",
      kills: 5,
      died: true,
    });
    expect(draft.players).toEqual({
      p1: { kills: 3, died: false, by: "하루" },
      p2: { kills: 5, died: true, by: "두빈" },
    });
    expect(draft.updatedBy).toBe("두빈");
  });

  it("킬만 보내면 그 줄의 사망 표시는 그대로 둔다", async () => {
    const { service } = make();
    await service.patch("p1", "room", { playerUserId: "p2", died: true });
    const draft = await service.patch("p1", "room", {
      playerUserId: "p2",
      kills: 2,
    });
    expect(draft.players.p2).toMatchObject({ kills: 2, died: true });
  });

  it("팀원은 남의 팀 판을 못 고치고, 방장은 고칠 수 있다", async () => {
    const { service } = make();
    await expect(
      service.patch("p1", "room", { teamId: "t2", placement: 1 }),
    ).rejects.toThrow("자기 팀");
    const draft = await service.patch("host", "room", {
      teamId: "t2",
      placement: 1,
    });
    expect(draft).toMatchObject({ teamId: "t2", placement: 1 });
    expect(draft.updatedBy).toBe("방장");
  });

  it("그 팀 팀원이 아닌 사람 줄은 받지 않는다", async () => {
    const { service } = make();
    await expect(
      service.patch("p1", "room", { playerUserId: "p3", kills: 9 }),
    ).rejects.toThrow("팀원이 아닙니다");
  });

  it("방에 없는 사람은 볼 수도 고칠 수도 없다", async () => {
    const { service } = make();
    await expect(service.getState("stranger", "room")).rejects.toThrow(
      "팀원만",
    );
  });

  it("팀원은 자기 팀 판만, 방장은 모든 팀 판을 받는다", async () => {
    const { service } = make();
    expect(Object.keys((await service.getState("p1", "room")).drafts)).toEqual([
      "t1",
    ]);
    expect(
      Object.keys((await service.getState("host", "room")).drafts),
    ).toEqual(["t1", "t2"]);
  });

  it("스쿼드에서 같이 뛰는 방장은 자기 팀만 — 관전하는 방장만 모든 팀을 만진다", async () => {
    const { service, db } = make();
    // 같은 방인데 방장이 1스쿼드 팀원(p1)인 경우
    const room = await db.room.findUnique();
    db.room.findUnique.mockResolvedValue({ ...room, hostId: "p1" });
    expect(Object.keys((await service.getState("p1", "room")).drafts)).toEqual([
      "t1",
    ]);
    await expect(
      service.patch("p1", "room", { teamId: "t2", placement: 1 }),
    ).rejects.toThrow("자기 팀");
    // 자기 팀은 그대로 적을 수 있다
    const draft = await service.patch("p1", "room", { placement: 1 });
    expect(draft).toMatchObject({ teamId: "t1", placement: 1 });
  });

  it("치킨을 누르지 않고 올리면 순위 없는 판(0)으로 남고 순위 점수가 없다", async () => {
    const { service, db } = make();
    await service.patch("p1", "room", { playerUserId: "p1", kills: 3 });
    await service.submit("p1", "room");
    expect(
      db.scrimRound.create.mock.calls[0][0].data.results.create[0],
    ).toMatchObject({ placement: 0, kills: 3, deaths: 0, points: 3 });
  });

  it("올리면 사람별 감점까지 넣은 수기 라운드와 팀원별 줄이 생기고 판이 비워진다", async () => {
    const { service, db, redis } = make();
    await service.patch("p1", "room", { placement: 1 });
    await service.patch("p1", "room", { playerUserId: "p1", kills: 3 });
    await service.patch("p2", "room", {
      playerUserId: "p2",
      kills: 5,
      died: true,
    });
    const done = await service.submit("p2", "room");
    const data = db.scrimRound.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ roundNumber: 4, resultSource: "PROVISIONAL" });
    // 치킨 12 + 킬 8 − 두빈 사망 3 = 17
    expect(data.results.create[0]).toMatchObject({
      teamId: "t1",
      placement: 1,
      kills: 8,
      deaths: 1,
      points: 17,
    });
    // 끝난 시각이 없어야 목표 선착 판정에서 빠진다
    expect(data.results.create[0].finishedAt).toBeUndefined();
    expect(data.playerResults.create).toEqual([
      {
        teamId: "t1",
        userId: "p1",
        playerId: "account.p1",
        playerName: "Haru",
        kills: 3,
        died: false,
        // 킬딜내기가 꺼진 방이라 딜은 0
        damage: 0,
      },
      {
        teamId: "t1",
        userId: "p2",
        playerId: "manual:p2",
        playerName: "두빈",
        kills: 5,
        died: true,
        damage: 0,
      },
    ]);
    expect(done).toMatchObject({
      teamId: "t1",
      roundNumber: 4,
      upload: { by: "두빈", edited: false },
    });
    expect(done.draft).toMatchObject({ placement: null, players: {} });
    expect(redis.hashes.has("km:draft:s:t1")).toBe(false);
    const state = await service.getState("p1", "room");
    expect(state.uploads["4"]).toEqual({ by: "두빈", edited: false });
  });

  it("다른 팀원이 올리는 중이면 두 번째 올리기는 막는다", async () => {
    const { service, db, redis } = make();
    await service.patch("p1", "room", { placement: 1 });
    await redis.acquireLock("km:draft:s:t1:lock");
    await expect(service.submit("p1", "room")).rejects.toThrow("방금 올렸");
    expect(db.scrimRound.create).not.toHaveBeenCalled();
  });

  it("올린 판을 다시 열면 올렸던 값이 채워지고, 다시 올리면 그 판을 고쳐 쓴다", async () => {
    const { service, db } = make();
    db.scrimRound.findUnique.mockResolvedValue({
      id: "r4",
      roundNumber: 4,
      resultSource: "PROVISIONAL",
      results: [{ teamId: "t1", placement: 4, kills: 8 }],
      playerResults: [
        { userId: "p1", kills: 3, died: false },
        { userId: "p2", kills: 5, died: true },
      ],
    });
    const draft = await service.startEdit("p1", "room", 4);
    // 치킨이 아니었던 판은 치킨 버튼이 꺼진 채로 열린다
    expect(draft).toMatchObject({ placement: null, editingRound: 4 });
    expect(draft.players.p2).toMatchObject({ kills: 5, died: true });

    await service.patch("p1", "room", { playerUserId: "p2", died: false });
    const done = await service.submit("p1", "room");
    expect(db.scrimRound.create).not.toHaveBeenCalled();
    expect(db.scrimTeamResult.deleteMany).toHaveBeenCalledWith({
      where: { roundId: "r4" },
    });
    // 4위(순위 점수 없음) + 킬 8, 사망 없음
    expect(db.scrimTeamResult.create.mock.calls[0][0].data).toMatchObject({
      roundId: "r4",
      kills: 8,
      deaths: 0,
      points: 8,
    });
    expect(done).toMatchObject({
      roundNumber: 4,
      upload: { by: "하루", edited: true },
    });
  });

  it("고치던 판이 그새 PUBG 기록으로 바뀌었으면 올리지 않고 알린다", async () => {
    const { service, db, redis } = make();
    db.scrimRound.findUnique.mockResolvedValueOnce({
      id: "r4",
      roundNumber: 4,
      resultSource: "PROVISIONAL",
      results: [{ teamId: "t1", placement: 4, kills: 8 }],
      playerResults: [],
    });
    await service.startEdit("p1", "room", 4);
    db.scrimRound.findUnique.mockResolvedValueOnce(null);
    await expect(service.submit("p1", "room")).rejects.toThrow("PUBG 기록");
    expect(db.scrimTeamResult.create).not.toHaveBeenCalled();
    expect(redis.hashes.has("km:draft:s:t1")).toBe(false);
  });

  it("남의 팀이 올린 수기 판은 팀원이 다시 열 수 없다", async () => {
    const { service, db } = make();
    db.scrimRound.findUnique.mockResolvedValue({
      id: "r5",
      roundNumber: 5,
      resultSource: "PROVISIONAL",
      results: [{ teamId: "t2", placement: 2, kills: 1 }],
      playerResults: [],
    });
    await expect(service.startEdit("p1", "room", 5)).rejects.toThrow("자기 팀");
  });

  it("끝난 킬내기에서는 받지 않는다", async () => {
    const { service } = make("COMPLETED");
    await expect(service.patch("p1", "room", { placement: 1 })).rejects.toThrow(
      "진행 중인 킬내기",
    );
  });
});
