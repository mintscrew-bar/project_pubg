import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import {
  StreamerReviewService,
  summarizeReviews,
} from "./streamer-review.service";

const scores = (value: number) => ({
  manner: value,
  shotcall: value,
  carry: value,
  teamwork: value,
  mental: value,
});

describe("summarizeReviews", () => {
  it("평가가 없으면 null", () => {
    expect(summarizeReviews([])).toBeNull();
  });

  it("항목별 평균과 전체 평균을 낸다", () => {
    const summary = summarizeReviews([
      { ...scores(5), carry: 3 },
      { ...scores(4), carry: 4 },
    ]);
    expect(summary).toEqual({
      count: 2,
      average: 4.3, // (4.6 + 4.0) / 2
      items: {
        manner: 4.5,
        shotcall: 4.5,
        carry: 3.5,
        teamwork: 4.5,
        mental: 4.5,
      },
    });
  });
});

describe("StreamerReviewService", () => {
  /** 평가자(u1)와 스트리머(s1)가 같이 한 내전 하나 — 같은 팀 */
  const shared = [
    {
      teamId: "t1",
      scrim: {
        id: "scrim1",
        roomName: "벽킬내기",
        updatedAt: new Date("2026-12-25T00:27:17Z"),
        room: null,
        members: [{ teamId: "t1" }],
      },
    },
  ];
  const build = () => {
    const prisma = {
      scrimMember: { findMany: jest.fn().mockResolvedValue(shared) },
      streamerReview: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(({ data }) => data),
        delete: jest.fn(),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ role: "USER" }) },
    };
    return { prisma, service: new StreamerReviewService(prisma as never) };
  };

  it("같이 한 내전이면 평가를 남긴다 — 방 이름·같은 팀 여부를 함께 적는다", async () => {
    const { prisma, service } = build();
    await service.create("u1", "s1", {
      scrimId: "scrim1",
      scores: scores(4),
      comment: "  콜이 좋았음  ",
    });
    expect(prisma.streamerReview.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        streamerId: "s1",
        authorId: "u1",
        scrimId: "scrim1",
        scrimName: "벽킬내기",
        sameTeam: true,
        manner: 4,
        comment: "콜이 좋았음",
      }),
    });
  });

  it("같이 하지 않은 내전은 평가할 수 없다", async () => {
    const { service } = build();
    await expect(
      service.create("u1", "s1", { scrimId: "other", scores: scores(4) }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("자기 자신은 평가할 수 없다", async () => {
    const { service } = build();
    await expect(
      service.create("s1", "s1", { scrimId: "scrim1", scores: scores(4) }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("점수는 항목마다 1~5 정수여야 한다", async () => {
    const { service } = build();
    for (const bad of [0, 6, 3.5, undefined as unknown as number]) {
      await expect(
        service.create("u1", "s1", {
          scrimId: "scrim1",
          scores: { ...scores(4), carry: bad },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it("같은 내전을 두 번 평가할 수 없다", async () => {
    const { prisma, service } = build();
    prisma.streamerReview.findUnique.mockResolvedValue({ id: "r1" });
    await expect(
      service.create("u1", "s1", { scrimId: "scrim1", scores: scores(4) }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("이미 평가한 내전은 고르는 목록에서 뺀다", async () => {
    const { prisma, service } = build();
    prisma.streamerReview.findMany.mockResolvedValue([
      {
        id: "r1",
        authorId: "u1",
        scrimId: "scrim1",
        scrimName: "벽킬내기",
        playedAt: null,
        sameTeam: true,
        ...scores(5),
        comment: null,
        createdAt: new Date(),
        author: { id: "u1", username: "표제", avatar: null },
      },
    ]);
    const result = await service.list("s1", "u1");
    expect(result.reviewable).toEqual([]);
    expect(result.reviews[0].mine).toBe(true);
    expect(result.summary?.average).toBe(5);
  });

  it("남의 평가는 운영자만 지울 수 있다", async () => {
    const { prisma, service } = build();
    prisma.streamerReview.findUnique.mockResolvedValue({ authorId: "u1" });
    await expect(service.remove("u2", "r1")).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    prisma.user.findUnique.mockResolvedValue({ role: "MODERATOR" });
    await expect(service.remove("u2", "r1")).resolves.toEqual({
      deleted: true,
    });
  });
});
