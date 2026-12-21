import { StreamerPlatform } from "@nexus/database";
import { StreamerService } from "./streamer.service";

describe("StreamerService", () => {
  describe("listStreamers", () => {
    it("groups simulcast channels by user and selects the busiest live channel", async () => {
      const prisma = {
        streamerProfile: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "chzzk-profile",
              userId: "user-1",
              platform: StreamerPlatform.CHZZK,
              channelId: "chzzk-id",
              channelUrl: "https://chzzk.example/user-1",
              channelName: "CHZZK channel",
              channelImageUrl: null,
              followerCount: 10,
              verifiedAt: new Date(),
              lastLiveAt: new Date("2026-08-15T00:00:00Z"),
              createdAt: new Date("2026-08-01T00:00:00Z"),
              user: { id: "user-1", username: "streamer", avatar: null },
            },
            {
              id: "soop-profile",
              userId: "user-1",
              platform: StreamerPlatform.SOOP,
              channelId: "soop-id",
              channelUrl: "https://soop.example/user-1",
              channelName: "SOOP channel",
              channelImageUrl: null,
              followerCount: 20,
              verifiedAt: new Date(),
              lastLiveAt: new Date("2026-08-16T00:00:00Z"),
              createdAt: new Date("2026-08-02T00:00:00Z"),
              user: { id: "user-1", username: "streamer", avatar: null },
            },
          ]),
        },
        room: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const service = new StreamerService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
      jest.spyOn(service, "getLiveStates").mockResolvedValue(
        new Map([
          [
            `${StreamerPlatform.CHZZK}:chzzk-id`,
            {
              isLive: true,
              viewerCount: 30,
              checkedAt: "2026-08-16T00:00:00Z",
            },
          ],
          [
            `${StreamerPlatform.SOOP}:soop-id`,
            {
              isLive: true,
              viewerCount: 80,
              checkedAt: "2026-08-16T00:00:00Z",
            },
          ],
        ]),
      );

      const result = await service.listStreamers();

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        userId: "user-1",
        platform: StreamerPlatform.SOOP,
        channelName: "SOOP channel",
        live: { isLive: true, viewerCount: 80 },
      });
      expect(result[0].channels).toHaveLength(2);
      expect(result[0].channels.map((channel) => channel.platform)).toEqual([
        StreamerPlatform.SOOP,
        StreamerPlatform.CHZZK,
      ]);
    });
  });

  describe("setVerified (관리자 인증)", () => {
    function setup(
      overrides: { others?: { id: string; verifiedAt: Date | null }[] } = {},
    ) {
      const profile = {
        id: "p1",
        platform: StreamerPlatform.SOOP,
        channelUrl: "https://www.sooplive.com/station/haru",
        channelId: null,
        channelName: "등록 이름",
      };
      const prisma: any = {
        streamerProfile: {
          findUnique: jest.fn().mockResolvedValue(profile),
          findMany: jest.fn().mockResolvedValue(overrides.others ?? []),
          update: jest.fn().mockImplementation((args) => args),
          updateMany: jest.fn(),
        },
      };
      prisma.$transaction = (fn: any) => fn(prisma);
      const provider = {
        parseChannelId: jest.fn().mockReturnValue("haru"),
        fetchIdentity: jest.fn().mockResolvedValue({
          channelName: "하루 방송국",
          channelImageUrl: "https://img/x.png",
          followerCount: 42,
        }),
      };
      const service = new StreamerService(
        prisma as never,
        {} as never,
        { get: () => provider } as never,
        {} as never,
        {} as never,
      );
      return { prisma, service };
    }

    it("인증을 켜면 채널 주소에서 채널 id 를 채워 라이브 확인 대상이 된다", async () => {
      const { prisma, service } = setup();
      await service.setVerified("p1", true);
      const data = prisma.streamerProfile.update.mock.calls[0][0].data;
      expect(data.channelId).toBe("haru");
      expect(data.verifiedAt).toBeInstanceOf(Date);
      expect(data.channelName).toBe("하루 방송국");
      expect(data.followerCount).toBe(42);
    });

    it("다른 계정이 이미 인증한 채널이면 막는다", async () => {
      const { prisma, service } = setup({
        others: [{ id: "p2", verifiedAt: new Date() }],
      });
      await expect(service.setVerified("p1", true)).rejects.toThrow(
        "이미 다른 계정이 인증한 채널",
      );
      expect(prisma.streamerProfile.update).not.toHaveBeenCalled();
    });

    it("인증 안 된 다른 계정이 쥐고 있던 채널 id 는 풀어 준다", async () => {
      const { prisma, service } = setup({
        others: [{ id: "p2", verifiedAt: null }],
      });
      await service.setVerified("p1", true);
      expect(prisma.streamerProfile.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { in: ["p2"] } } }),
      );
    });
  });
});
