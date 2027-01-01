import { BadRequestException } from "@nestjs/common";
import { MedalReason } from "@nexus/database";
import { MedalService } from "./medal.service";
import { StreamerViewerRewardService } from "./streamer-viewer-reward.service";
import { createFakePrisma } from "./medal.fake-prisma";

describe("StreamerViewerRewardService (스트리머 시청자 지급)", () => {
  let db: ReturnType<typeof createFakePrisma>;
  let rewards: StreamerViewerRewardService;
  let events: { emit: jest.Mock };
  const notifications: any[] = [];
  let banned: Set<string>;

  // KST 06시가 방송 하루의 시작 — 12-05 05:59 KST 는 12-04 방송, 06:00 은 12-05 방송
  const kst = (s: string) => new Date(`${s}+09:00`);
  const roster = (...ids: string[]) =>
    ids.map((id) => ({ userId: id, username: `닉-${id}` }));
  const matches = [
    // 12-04 방송 — v1·v2·스트리머
    {
      roomHostId: "st",
      completedAt: kst("2026-12-04T21:00:00"),
      rosterSnapshots: roster("st", "v1", "v2"),
    },
    // 12-05 새벽 5시 59분 → 아직 12-04 방송
    {
      roomHostId: "st",
      completedAt: kst("2026-12-05T05:59:00"),
      rosterSnapshots: [
        ...roster("v1", "v3"),
        { userId: null, username: "대타" },
      ],
    },
    // 12-05 방송 — v1 이 두 줄(재참가)이어도 한 판
    {
      roomHostId: "st",
      completedAt: kst("2026-12-05T20:00:00"),
      rosterSnapshots: roster("v1", "v1", "v4"),
    },
    // 다른 스트리머 방 — 세지 않는다
    {
      roomHostId: "other",
      completedAt: kst("2026-12-04T22:00:00"),
      rosterSnapshots: roster("v5"),
    },
    // 기간 밖(12-06 방송) — 세지 않는다
    {
      roomHostId: "st",
      completedAt: kst("2026-12-06T06:00:00"),
      rosterSnapshots: roster("v6"),
    },
  ];

  const input = {
    streamerId: "st",
    from: "2026-12-04",
    to: "2026-12-05",
    key: "viewer-2026-12-04",
    title: "12월 첫 주 시참 보상",
    base: 100,
    perMatch: 50,
    matchCap: 2,
    notify: true,
  };

  beforeEach(() => {
    db = createFakePrisma();
    notifications.length = 0;
    banned = new Set();
    db.api.user.findUnique = jest.fn(async ({ where }: any) =>
      where.id === "st" ? { id: "st", username: "스트리머" } : null,
    );
    db.api.user.findMany = jest.fn(async ({ where }: any) =>
      where.id.in
        .filter((id: string) => !banned.has(id))
        .map((id: string) => ({ id, username: `닉-${id}` })),
    );
    // 서비스가 넘긴 방장·기간 조건을 그대로 적용한다(조건이 틀리면 테스트가 잡는다)
    db.api.match = {
      findMany: jest.fn(async ({ where }: any) =>
        matches.filter(
          (m) =>
            m.roomHostId === where.roomHostId &&
            m.completedAt >= where.completedAt.gte &&
            m.completedAt < where.completedAt.lt,
        ),
      ),
    };
    db.api.medalLedger.findMany = jest.fn(async ({ where }: any) =>
      db
        .ledger()
        .filter((l: any) =>
          l.idempotencyKey.startsWith(where.idempotencyKey.startsWith),
        ),
    );
    db.api.notification = {
      createMany: jest.fn(async ({ data }: any) => {
        notifications.push(...data);
        return { count: data.length };
      }),
    };
    events = { emit: jest.fn() };
    rewards = new StreamerViewerRewardService(
      db.api,
      new MedalService(db.api, events as any),
    );
  });

  it("기간 안 그 스트리머 방송 게임에 뛴 시청자만, 판 수대로 몫을 계산한다", async () => {
    const p = await rewards.preview(input);
    // v1 3판(상한 2) → 100+50×2=200, v2·v3·v4 1판 → 150
    expect(p).toMatchObject({
      streamer: { id: "st", username: "스트리머" },
      matches: 3,
      users: 4,
      payableUsers: 4,
      total: 650,
      alreadyGranted: 0,
    });
    expect(
      p.recipients.map((r) => [r.userId, r.matches, r.sessions, r.amount]),
    ).toEqual([
      ["v1", 3, 2, 200],
      ["v2", 1, 1, 150],
      ["v3", 1, 1, 150],
      ["v4", 1, 1, 150],
    ]);
    // 스트리머 본인·계정 없는 대타·다른 방·기간 밖은 없다
    expect(p.recipients.map((r) => r.userId)).not.toEqual(
      expect.arrayContaining(["st", "v5", "v6"]),
    );
    expect(db.ledger()).toHaveLength(0);
  });

  it("하루만 고르면 KST 06시 기준 그 방송만 센다", async () => {
    const p = await rewards.preview({
      ...input,
      from: "2026-12-05",
      to: "2026-12-05",
    });
    expect(p.recipients.map((r) => r.userId)).toEqual(["v1", "v4"]);
  });

  it("지급하면 원장·알림·감사 로그를 남기고, 체크를 푼 사람은 뺀다", async () => {
    const res = await rewards.run("admin", {
      ...input,
      excludeUserIds: ["v3"],
    });
    expect(res).toEqual({ granted: 3, skipped: 0, failed: 0, total: 500 });
    expect(db.balance("v1")).toBe(200);
    expect(db.balance("v3")).toBe(0);
    expect(db.ledger()[0]).toMatchObject({
      reason: MedalReason.ADMIN_ADJUST,
      idempotencyKey: "streamer:st:viewer-2026-12-04:v1",
      sourceId: "streamer-reward:st:viewer-2026-12-04",
    });
    expect(notifications).toHaveLength(3);
    expect(notifications[0].message).toContain("12월 첫 주 시참 보상");
    expect(db.audit()).toEqual([
      expect.objectContaining({
        action: "MEDAL_ADJUST",
        targetType: "STREAMER_VIEWER_REWARD",
        targetId: "st:viewer-2026-12-04",
      }),
    ]);
  });

  it("같은 이름표로 다시 보내도 두 번 주지 않고, 미리보기에 받은 사람을 표시한다", async () => {
    await rewards.run("admin", { ...input, excludeUserIds: ["v3"] });
    const again = await rewards.run("admin", input);
    // v3 만 새로 받는다
    expect(again).toMatchObject({ granted: 1, skipped: 3, total: 150 });
    expect(db.balance("v1")).toBe(200);
    const p = await rewards.preview(input);
    expect(p.alreadyGranted).toBe(4);
    expect(p.payableUsers).toBe(0);
    expect(p.total).toBe(0);
  });

  it("정지된 시청자는 뺀다", async () => {
    banned.add("v2");
    const p = await rewards.preview(input);
    expect(p.recipients.map((r) => r.userId)).toEqual(["v1", "v3", "v4"]);
  });

  it("잘못된 설정은 거절한다", async () => {
    const bad = (patch: object) =>
      expect(rewards.preview({ ...input, ...patch })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    await bad({ key: "Bad Key!" });
    await bad({ base: 0, perMatch: 0 });
    await bad({ from: "2026-12-06", to: "2026-12-05" });
    await bad({ from: "2026-01-01", to: "2026-12-05" });
    await bad({ streamerId: "nobody" });
  });
});
