import { Test, TestingModule } from "@nestjs/testing";
import {
  ServiceUnavailableException,
  BadRequestException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { RoomService } from "./room.service";
import { PrismaService } from "../prisma/prisma.service";
import { ShutdownService } from "../common/shutdown.service";
import { Role, RoomStatus, TeamMode } from "@nexus/database";
import { StreamerService } from "../streamer/streamer.service";
import { BalanceScoreService } from "../common/balance-score.service";
import { StatsService } from "../stats/stats.service";
import { RedisService } from "../redis/redis.service";
import { NotificationService } from "../notification/notification.service";

describe("RoomService", () => {
  let service: RoomService;
  let prisma: any;
  let shutdownService: any;
  let balanceScores: any;
  let redis: any;
  let notificationService: any;

  // 새 방은 배그로만 열 수 있다(롤은 꺼져 있다). 킬내기 16명 경매 방을 기준으로 삼는다.
  const baseDto = {
    name: "테스트 방",
    gameTitle: "PUBG" as const,
    pubgPlatform: "STEAM" as const,
    pubgGameMode: "KILL_MATCH" as const,
    maxParticipants: 16,
    teamMode: TeamMode.AUCTION,
  };

  beforeEach(async () => {
    redis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };
    balanceScores = {
      readCached: jest.fn().mockReturnValue(null),
      refreshAccount: jest.fn().mockResolvedValue(null),
      refreshUser: jest.fn().mockResolvedValue(undefined),
    };
    prisma = {
      user: { findUnique: jest.fn() },
      authProvider: { findFirst: jest.fn() },
      riotAccount: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      pubgAccount: { findFirst: jest.fn() },
      discordGuildLink: { findFirst: jest.fn().mockResolvedValue(null) },
      streamerProfile: { findFirst: jest.fn().mockResolvedValue(null) },
      room: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      match: {
        findMany: jest.fn(),
        update: jest.fn(),
        deleteMany: jest.fn(),
      },
      matchSeries: { deleteMany: jest.fn() },
      matchRosterSnapshot: { createMany: jest.fn() },
      matchParticipant: {
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      matchTeamStats: {
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      matchVote: { deleteMany: jest.fn() },
      userRating: { deleteMany: jest.fn() },
      userReport: { updateMany: jest.fn() },
      roomParticipant: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      snakeDraftPick: { deleteMany: jest.fn() },
      auctionBid: { deleteMany: jest.fn() },
      team: {
        create: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      // 배그 스크림 — 기본은 없음(롤 방)
      scrim: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
      },
      teamMember: { createMany: jest.fn(), deleteMany: jest.fn() },
      roomDiscordChannel: { deleteMany: jest.fn() },
      chatMessage: { updateMany: jest.fn() },
      $transaction: jest.fn(async (callback: (tx: any) => unknown) =>
        callback(prisma),
      ),
    };

    shutdownService = {
      isShuttingDown: jest.fn().mockReturnValue(false),
    };
    notificationService = { create: jest.fn().mockResolvedValue({}) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RoomService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: ShutdownService, useValue: shutdownService },
        {
          provide: StreamerService,
          useValue: { getHostLiveMap: jest.fn().mockResolvedValue(new Map()) },
        },
        {
          // 밸런스 점수는 캐시에서 읽는다. 방 조회 테스트에서는 점수가 없어도
          // 되므로 기본값은 null 이고, 자동 밸런스 테스트에서만 값을 준다.
          provide: BalanceScoreService,
          useValue: balanceScores,
        },
        {
          provide: StatsService,
          useValue: { enqueueChampionScanForPuuids: jest.fn() },
        },
        { provide: RedisService, useValue: redis },
        { provide: NotificationService, useValue: notificationService },
      ],
    }).compile();

    service = module.get<RoomService>(RoomService);
  });

  describe("getOtherWaitingRoomIdsForUser", () => {
    it("현재 방을 제외한 기존 대기방 참가 기록을 반환한다", async () => {
      prisma.roomParticipant.findMany.mockResolvedValue([
        { roomId: "old-room-1" },
        { roomId: "old-room-2" },
      ]);

      await expect(
        service.getOtherWaitingRoomIdsForUser("user-1", "target-room"),
      ).resolves.toEqual(["old-room-1", "old-room-2"]);

      expect(prisma.roomParticipant.findMany).toHaveBeenCalledWith({
        where: {
          userId: "user-1",
          roomId: { not: "target-room" },
          room: { status: RoomStatus.WAITING },
        },
        select: { roomId: true },
      });
    });
  });

  describe("joinRoom — 기존 참가방 전환", () => {
    const targetRoom = {
      id: "target-room",
      name: "새 방",
      status: RoomStatus.WAITING,
      isPrivate: false,
      password: null,
      allowSpectators: true,
      maxParticipants: 10,
      participants: [],
    };

    beforeEach(() => {
      prisma.room.findUnique.mockResolvedValue(targetRoom);
      prisma.authProvider.findFirst.mockResolvedValue({ id: "discord" });
      prisma.riotAccount.findFirst.mockResolvedValue({ id: "riot" });
      prisma.roomParticipant.create.mockResolvedValue({
        id: "new-participant",
      });
    });

    it("진행 중인 다른 내전이 있으면 새 방 참가를 막는다", async () => {
      prisma.roomParticipant.findMany.mockResolvedValue([
        {
          roomId: "active-room",
          room: {
            id: "active-room",
            name: "진행방",
            status: RoomStatus.IN_PROGRESS,
            participants: [],
          },
        },
      ]);

      await expect(
        service.joinRoom("user-1", { roomId: "target-room" }),
      ).rejects.toThrow("ACTIVE_ROOM_EXISTS::active-room");
      expect(prisma.roomParticipant.create).not.toHaveBeenCalled();
    });

    it("새 참가 생성과 기존 대기방 퇴장을 같은 트랜잭션에서 처리한다", async () => {
      prisma.roomParticipant.findMany.mockResolvedValue([
        {
          roomId: "old-room",
          room: {
            id: "old-room",
            name: "기존 방",
            hostId: "user-1",
            status: RoomStatus.WAITING,
            participants: [
              { userId: "user-1", user: { username: "나" } },
              { userId: "user-2", user: { username: "다음 방장" } },
            ],
          },
        },
      ]);
      jest.spyOn(service, "getRoomById").mockResolvedValue(targetRoom as any);

      const result = await service.joinRoom("user-1", {
        roomId: "target-room",
      });

      expect(prisma.roomParticipant.create).toHaveBeenCalledWith({
        data: {
          roomId: "target-room",
          userId: "user-1",
          role: "PLAYER",
        },
      });
      expect(prisma.roomParticipant.deleteMany).toHaveBeenCalledWith({
        where: { roomId: "old-room", userId: "user-1" },
      });
      expect(prisma.room.update).toHaveBeenCalledWith({
        where: { id: "old-room" },
        data: { hostId: "user-2" },
      });
      expect(result.switchedFromRoomIds).toEqual(["old-room"]);
    });

    it("방장 퇴장 해산 방이면 방장을 넘기지 않고 기존 방을 지운다", async () => {
      prisma.roomParticipant.findMany.mockResolvedValue([
        {
          roomId: "old-room",
          room: {
            id: "old-room",
            name: "기존 방",
            hostId: "user-1",
            status: RoomStatus.WAITING,
            closeOnHostLeave: true,
            participants: [
              { userId: "user-1", user: { username: "나" } },
              { userId: "user-2", user: { username: "남은 사람" } },
            ],
          },
        },
      ]);
      jest.spyOn(service, "getRoomById").mockResolvedValue(targetRoom as any);
      const deleteRoomData = jest
        .spyOn(service, "deleteRoomData")
        .mockResolvedValue(undefined as any);

      await service.joinRoom("user-1", { roomId: "target-room" });

      expect(prisma.room.update).not.toHaveBeenCalled();
      expect(deleteRoomData).toHaveBeenCalledWith("old-room");
      expect(notificationService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user-2",
          data: { kind: "ROOM_DISBANDED", roomId: "old-room" },
        }),
      );
    });

    it("관전 허용 방이 만석이면 게임 계정 없이 관전자로 자동 입장한다", async () => {
      const fullRoom = {
        ...targetRoom,
        participants: Array.from({ length: 10 }, (_, index) => ({
          id: `participant-${index}`,
          userId: `player-${index}`,
          role: "PLAYER",
        })),
      };
      prisma.room.findUnique.mockResolvedValue(fullRoom);
      prisma.roomParticipant.findMany.mockResolvedValue([]);
      jest.spyOn(service, "getRoomById").mockResolvedValue(fullRoom as any);

      await service.joinRoom("viewer-1", { roomId: "target-room" });

      expect(prisma.roomParticipant.create).toHaveBeenCalledWith({
        data: {
          roomId: "target-room",
          userId: "viewer-1",
          role: "SPECTATOR",
        },
      });
      expect(prisma.riotAccount.findFirst).not.toHaveBeenCalled();
      expect(prisma.pubgAccount.findFirst).not.toHaveBeenCalled();
    });

    it("관전 비허용 방이 만석이면 입장을 거절한다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...targetRoom,
        allowSpectators: false,
        participants: Array.from({ length: 10 }, (_, index) => ({
          id: `participant-${index}`,
          userId: `player-${index}`,
          role: "PLAYER",
        })),
      });

      await expect(
        service.joinRoom("viewer-1", { roomId: "target-room" }),
      ).rejects.toThrow("참가 인원이 가득 찼습니다.");
      expect(prisma.roomParticipant.create).not.toHaveBeenCalled();
    });
  });

  describe("leaveRoom — 방장 퇴장 시 해산", () => {
    const makeRoom = (overrides: Record<string, unknown> = {}) => ({
      id: "room-1",
      hostId: "host",
      status: RoomStatus.WAITING,
      closeOnHostLeave: true,
      participants: [
        { id: "p-host", userId: "host", user: { username: "방장" } },
        { id: "p-2", userId: "user-2", user: { username: "참가자" } },
      ],
      ...overrides,
    });
    let deleteRoomData: jest.SpyInstance;

    beforeEach(() => {
      prisma.roomParticipant.delete = jest.fn().mockResolvedValue({});
      deleteRoomData = jest
        .spyOn(service, "deleteRoomData")
        .mockResolvedValue(undefined as any);
      // 디스코드 공지 갱신은 이 테스트의 관심사가 아니다.
      jest
        .spyOn(service as any, "refreshDiscordRoomNotification")
        .mockImplementation(() => undefined);
    });

    it("옵션이 켜진 대기실에서 방장이 나가면 방을 해산한다", async () => {
      prisma.room.findUnique.mockResolvedValue(makeRoom());

      const result: any = await service.leaveRoom("host", "room-1");

      expect(result).toMatchObject({ roomDeleted: true, disbanded: true });
      expect(deleteRoomData).toHaveBeenCalledWith("room-1");
      expect(prisma.room.update).not.toHaveBeenCalled();
    });

    it("해산하면 방장·봇을 뺀 남은 참가자에게만 알림을 남긴다", async () => {
      const room = makeRoom();
      room.participants.push({
        id: "p-bot",
        userId: "bot",
        user: { username: "testbot_1" },
      });
      prisma.room.findUnique.mockResolvedValue(room);

      await service.leaveRoom("host", "room-1");

      expect(notificationService.create).toHaveBeenCalledTimes(1);
      expect(notificationService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user-2",
          type: "SYSTEM",
          link: "/lol/tournaments",
          data: { kind: "ROOM_DISBANDED", roomId: "room-1" },
        }),
      );
    });

    it("옵션이 꺼져 있으면 알림을 남기지 않는다", async () => {
      prisma.room.findUnique.mockResolvedValue(
        makeRoom({ closeOnHostLeave: false }),
      );

      await service.leaveRoom("host", "room-1");

      expect(notificationService.create).not.toHaveBeenCalled();
    });

    it("옵션이 꺼져 있으면 다음 참가자에게 방장을 넘긴다", async () => {
      prisma.room.findUnique.mockResolvedValue(
        makeRoom({ closeOnHostLeave: false }),
      );

      const result: any = await service.leaveRoom("host", "room-1");

      expect(result.newHostId).toBe("user-2");
      expect(deleteRoomData).not.toHaveBeenCalled();
    });

    it("방장이 아닌 참가자가 나가면 해산하지 않는다", async () => {
      prisma.room.findUnique.mockResolvedValue(makeRoom());

      const result: any = await service.leaveRoom("user-2", "room-1");

      expect(result.disbanded).toBeUndefined();
      expect(deleteRoomData).not.toHaveBeenCalled();
    });

    it("경기가 시작된 뒤에는 옵션이 켜져 있어도 방장을 넘긴다", async () => {
      prisma.room.findUnique.mockResolvedValue(
        makeRoom({ status: RoomStatus.IN_PROGRESS }),
      );

      const result: any = await service.leaveRoom("host", "room-1");

      expect(result).toMatchObject({ preserved: true, newHostId: "user-2" });
      expect(deleteRoomData).not.toHaveBeenCalled();
    });
  });

  describe("toggleSpectator — 운영자 방장", () => {
    it("관전 비허용 방에서도 방장은 운영자로 전환할 수 있다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: "room-1",
        hostId: "host-1",
        gameTitle: "LOL",
        status: RoomStatus.WAITING,
        allowSpectators: false,
        maxParticipants: 10,
        participants: [
          { id: "host-participant", userId: "host-1", role: "PLAYER" },
        ],
      });
      prisma.roomParticipant.update.mockResolvedValue({});
      jest
        .spyOn(service, "getRoomById")
        .mockResolvedValue({ id: "room-1" } as any);

      await expect(
        service.toggleSpectator("host-1", "room-1"),
      ).resolves.toMatchObject({ newRole: "SPECTATOR" });

      expect(prisma.roomParticipant.update).toHaveBeenCalledWith({
        where: { id: "host-participant" },
        data: {
          role: "SPECTATOR",
          isReady: false,
          teamId: null,
          isCaptain: false,
        },
      });
    });

    it("게임 계정이 없는 관전자는 선수로 전환할 수 없다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: "room-1",
        hostId: "host-1",
        gameTitle: "LOL",
        status: RoomStatus.WAITING,
        allowSpectators: true,
        maxParticipants: 10,
        participants: [
          { id: "viewer-participant", userId: "viewer-1", role: "SPECTATOR" },
        ],
      });
      prisma.riotAccount.findFirst.mockResolvedValue(null);

      await expect(
        service.toggleSpectator("viewer-1", "room-1"),
      ).rejects.toThrow("RIOT_NOT_LINKED");
      expect(prisma.roomParticipant.update).not.toHaveBeenCalled();
    });
  });

  describe("deleteRoomData — 완료 기록 보존", () => {
    it("완료 매치는 스냅샷을 남기고 방/팀 FK만 분리한다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: "room-1",
        name: "여름 내전",
        teamMode: TeamMode.MANUAL_TEAM,
        host: { id: "host-1", username: "방장" },
      });
      prisma.match.findMany.mockResolvedValue([
        {
          id: "match-completed",
          status: "COMPLETED",
          roomName: null,
          teamAId: "team-a",
          teamAIdSnapshot: null,
          teamBId: "team-b",
          teamBIdSnapshot: null,
          winnerId: "team-a",
          winnerIdSnapshot: null,
          _count: { rosterSnapshots: 0 },
        },
      ]);
      prisma.team.findMany.mockResolvedValue([
        {
          id: "team-a",
          name: "A팀",
          members: [
            {
              userId: "user-a",
              user: {
                username: "선수A",
                riotAccounts: [{ puuid: "puuid-a" }],
              },
            },
          ],
        },
        {
          id: "team-b",
          name: "B팀",
          members: [
            {
              userId: "user-b",
              user: {
                username: "선수B",
                riotAccounts: [{ puuid: "puuid-b" }],
              },
            },
          ],
        },
      ]);

      await service.deleteRoomData("room-1");

      expect(prisma.match.update).toHaveBeenCalledWith({
        where: { id: "match-completed" },
        data: expect.objectContaining({
          isInternal: true,
          roomIdSnapshot: "room-1",
          roomName: "여름 내전",
          teamAIdSnapshot: "team-a",
          teamBIdSnapshot: "team-b",
          winnerIdSnapshot: "team-a",
          roomId: null,
          teamAId: null,
          teamBId: null,
          winnerId: null,
        }),
      });
      expect(prisma.matchRosterSnapshot.createMany).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({
            matchId: "match-completed",
            userId: "user-a",
            teamIdSnapshot: "team-a",
          }),
          expect.objectContaining({
            matchId: "match-completed",
            userId: "user-b",
            teamIdSnapshot: "team-b",
          }),
        ]),
      });
      expect(prisma.match.deleteMany).not.toHaveBeenCalled();
      expect(prisma.room.delete).toHaveBeenCalledWith({
        where: { id: "room-1" },
      });
    });
  });

  describe("returnToLobby — 완료 기록 보존", () => {
    it("완료 매치를 분리하고 미완료 대진만 삭제한다", async () => {
      prisma.room.findUnique
        .mockResolvedValueOnce({
          id: "room-1",
          name: "재사용 방",
          status: RoomStatus.COMPLETED,
          teamMode: TeamMode.AUCTION,
          hostId: "host-1",
          maxParticipants: 10,
          participants: [{ userId: "user-a" }],
          teams: [
            { captain: { authProviders: [] } },
            { captain: { authProviders: [] } },
          ],
        })
        .mockResolvedValueOnce({
          id: "room-1",
          name: "재사용 방",
          teamMode: TeamMode.AUCTION,
          host: { id: "host-1", username: "방장" },
        })
        // getRoomById 는 게임을 먼저 확인한다(배그 방이면 롤 계정을 읽지 않는다).
        .mockResolvedValueOnce({ gameTitle: "LOL" })
        .mockResolvedValueOnce({
          id: "room-1",
          hostId: "host-1",
          participants: [],
          teams: [],
        });
      prisma.match.findMany.mockResolvedValue([
        {
          id: "match-completed",
          roomName: null,
          teamAId: "team-a",
          teamAIdSnapshot: null,
          teamBId: "team-b",
          teamBIdSnapshot: null,
          winnerId: "team-a",
          winnerIdSnapshot: null,
          _count: { rosterSnapshots: 0 },
        },
      ]);
      prisma.team.findMany.mockResolvedValue([
        {
          id: "team-a",
          name: "A팀",
          members: [
            {
              userId: "user-a",
              user: { username: "선수A", riotAccounts: [{ puuid: "pa" }] },
            },
          ],
        },
        {
          id: "team-b",
          name: "B팀",
          members: [
            {
              userId: "user-b",
              user: { username: "선수B", riotAccounts: [{ puuid: "pb" }] },
            },
          ],
        },
      ]);

      await service.returnToLobby("user-a", "room-1");

      expect(prisma.match.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "match-completed" },
          data: expect.objectContaining({
            roomId: null,
            teamAId: null,
            teamBId: null,
            winnerId: null,
            winnerIdSnapshot: "team-a",
          }),
        }),
      );
      expect(prisma.match.deleteMany).toHaveBeenCalledWith({
        where: {
          roomId: "room-1",
          status: { not: "COMPLETED" },
        },
      });
      expect(prisma.matchSeries.deleteMany).toHaveBeenCalledWith({
        where: { roomId: "room-1" },
      });
    });
  });

  describe("archiveCompletedScrimForReuse — 확정한 배그 스크림 옮기기", () => {
    it("확정한 스크림과 팀을 「지난 판 방」으로 옮겨 원래 방을 비운다", async () => {
      prisma.scrim.findUnique.mockResolvedValueOnce({
        id: "scrim-1",
        status: "COMPLETED",
      });
      prisma.room.findUnique.mockResolvedValueOnce({
        id: "room-1",
        gameTitle: "PUBG",
        pubgPlatform: "STEAM",
        pubgGameMode: "KILL_MATCH",
        name: "킬내기 방",
        hostId: "host-1",
        maxParticipants: 16,
        isPrivate: false,
        teamMode: TeamMode.AUTO_BALANCE,
        allowSpectators: true,
        killMatchDurationMinutes: 60,
        killMatchWinRule: "TARGET_OR_TIME",
        killMatchTargetPoints: 20,
        startedAt: new Date("2026-12-21T10:00:00Z"),
        completedAt: null,
      });
      prisma.room.create.mockResolvedValueOnce({ id: "archive-1" });

      const archived = await (service as any).archiveCompletedScrimForReuse(
        prisma,
        "room-1",
      );

      expect(archived).toBe("archive-1");
      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: RoomStatus.COMPLETED,
            gameTitle: "PUBG",
            pubgGameMode: "KILL_MATCH",
            hostId: "host-1",
            name: "킬내기 방",
          }),
        }),
      );
      // 팀(팀원 포함)과 스크림이 같이 옮겨져야 전적·랭킹이 그대로 읽힌다
      expect(prisma.team.updateMany).toHaveBeenCalledWith({
        where: { roomId: "room-1" },
        data: { roomId: "archive-1" },
      });
      expect(prisma.scrim.update).toHaveBeenCalledWith({
        where: { id: "scrim-1" },
        data: { roomId: "archive-1" },
      });
    });

    it("확정 전 스크림이나 스크림이 없으면 건드리지 않는다", async () => {
      prisma.scrim.findUnique.mockResolvedValueOnce({
        id: "scrim-1",
        status: "IN_PROGRESS",
      });
      await expect(
        (service as any).archiveCompletedScrimForReuse(prisma, "room-1"),
      ).resolves.toBeNull();
      await expect(
        (service as any).archiveCompletedScrimForReuse(prisma, "room-1"),
      ).resolves.toBeNull();
      expect(prisma.room.create).not.toHaveBeenCalled();
      expect(prisma.scrim.update).not.toHaveBeenCalled();
    });
  });

  // ============================================================
  // createRoom — Graceful Shutdown 가드
  // ============================================================
  describe("createRoom — shutdown 가드", () => {
    it("서버 종료 중이면 ServiceUnavailableException을 던진다", async () => {
      shutdownService.isShuttingDown.mockReturnValue(true);

      await expect(service.createRoom("host-1", baseDto)).rejects.toThrow(
        ServiceUnavailableException,
      );

      // 종료 중에는 DB 조회 없이 즉시 차단해야 한다
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it("서버 정상 상태이면 shutdown 가드를 통과하여 이후 로직을 진행한다", async () => {
      shutdownService.isShuttingDown.mockReturnValue(false);
      // ADMIN 유저 → Discord/Riot 연동 면제
      prisma.user.findUnique.mockResolvedValue({ role: "ADMIN" });
      prisma.room.create.mockResolvedValue({ id: "room-1", name: "테스트 방" });

      // ServiceUnavailableException이 발생하지 않아야 함
      await expect(
        service.createRoom("host-admin", baseDto),
      ).resolves.toBeDefined();
    });
  });

  // ============================================================
  // createRoom — 계정 연동 검증
  // ============================================================
  describe("createRoom — 계정 연동 검증", () => {
    beforeEach(() => {
      shutdownService.isShuttingDown.mockReturnValue(false);
    });

    it("Discord 미연동 일반 유저는 BadRequestException을 던진다", async () => {
      prisma.user.findUnique.mockResolvedValue({ role: "USER" });
      prisma.authProvider.findFirst.mockResolvedValue(null); // Discord 미연동

      await expect(service.createRoom("host-1", baseDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it("Riot 미연동 일반 유저는 BadRequestException을 던진다", async () => {
      prisma.user.findUnique.mockResolvedValue({ role: "USER" });
      prisma.authProvider.findFirst.mockResolvedValue({
        id: "discord-provider",
      }); // Discord 연동
      prisma.riotAccount.findFirst.mockResolvedValue(null); // Riot 미연동

      await expect(service.createRoom("host-1", baseDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it("운영자 방장은 게임 계정 없이 관전자 역할로 방을 생성한다", async () => {
      prisma.user.findUnique.mockResolvedValue({ role: "USER" });
      prisma.authProvider.findFirst.mockResolvedValue({
        id: "discord-provider",
      });
      prisma.room.create.mockResolvedValue({ id: "room-1", name: "운영 방" });

      await expect(
        service.createRoom("host-1", {
          ...baseDto,
          hostAsSpectator: true,
        }),
      ).resolves.toBeDefined();

      expect(prisma.riotAccount.findFirst).not.toHaveBeenCalled();
      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            participants: {
              create: {
                userId: "host-1",
                role: "SPECTATOR",
                isReady: false,
              },
            },
          }),
        }),
      );
    });

    it("ADMIN은 Discord/Riot 연동 없이도 방을 생성할 수 있다", async () => {
      prisma.user.findUnique.mockResolvedValue({ role: "ADMIN" });
      prisma.room.create.mockResolvedValue({ id: "room-1", name: "테스트 방" });

      await expect(
        service.createRoom("host-admin", baseDto),
      ).resolves.toBeDefined();

      // ADMIN은 authProvider, riotAccount 조회 없이 바로 방 생성
      expect(prisma.authProvider.findFirst).not.toHaveBeenCalled();
      expect(prisma.riotAccount.findFirst).not.toHaveBeenCalled();
      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            discordGuildId: null,
          }),
        }),
      );
    });

    it("인증된 스트리머가 아니면 스트리머 모드 방을 만들 수 없다", async () => {
      prisma.user.findUnique.mockResolvedValue({ role: "ADMIN" });
      prisma.streamerProfile.findFirst.mockResolvedValue(null);

      await expect(
        service.createRoom("host-admin", { ...baseDto, streamerMode: true }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.room.create).not.toHaveBeenCalled();
    });

    it("인증된 스트리머는 스트리머 모드 방을 만든다", async () => {
      prisma.user.findUnique.mockResolvedValue({ role: "ADMIN" });
      prisma.streamerProfile.findFirst.mockResolvedValue({ id: "sp-1" });
      prisma.room.create.mockResolvedValue({ id: "room-1", name: "방송 방" });

      await expect(
        service.createRoom("host-admin", { ...baseDto, streamerMode: true }),
      ).resolves.toBeDefined();

      // 인증 여부는 활성·인증 완료 채널로만 본다
      expect(prisma.streamerProfile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: "host-admin",
            isActive: true,
            verifiedAt: { not: null },
          },
        }),
      );
      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ streamerMode: true }),
        }),
      );
    });

    it("스트리머 모드를 켜지 않으면 채널 인증을 보지 않는다", async () => {
      prisma.user.findUnique.mockResolvedValue({ role: "ADMIN" });
      prisma.room.create.mockResolvedValue({ id: "room-1", name: "테스트 방" });

      await service.createRoom("host-admin", baseDto);

      expect(prisma.streamerProfile.findFirst).not.toHaveBeenCalled();
      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ streamerMode: false }),
        }),
      );
    });

    it("유효하지 않은 maxParticipants이면 BadRequestException을 던진다", async () => {
      prisma.user.findUnique.mockResolvedValue({ role: "ADMIN" });

      await expect(
        service.createRoom("host-admin", { ...baseDto, maxParticipants: 7 }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("createRoom — 벽킬내기 4명 방", () => {
    beforeEach(() => {
      shutdownService.isShuttingDown.mockReturnValue(false);
      // 관리자는 계정 연동 검사를 건너뛴다 — 정원·팀 편성 검증만 보려는 것
      prisma.user.findUnique.mockResolvedValue({ role: "ADMIN" });
    });

    const coopDto = {
      ...baseDto,
      killMatchWinRule: "COOP" as const,
      maxParticipants: 4,
    };

    it.each([TeamMode.AUCTION, TeamMode.SNAKE_DRAFT])(
      "4명 방은 %s 로 만들 수 없다",
      async (teamMode) => {
        // 팀이 하나뿐이라 팀장끼리 뽑는 방식이 성립하지 않는다.
        await expect(
          service.createRoom("host-admin", { ...coopDto, teamMode }),
        ).rejects.toThrow("4명 방은 자동 밸런스나 자유 팀 구성만");
        expect(prisma.room.create).not.toHaveBeenCalled();
      },
    );

    it("정원 안내는 벽킬내기의 실제 허용 목록을 보여준다", async () => {
      await expect(
        service.createRoom("host-admin", { ...coopDto, maxParticipants: 6 }),
      ).rejects.toThrow("4, 8, 12, 16명 중에서");
    });
  });

  describe("createRoom — Discord 서버 선택", () => {
    beforeEach(() => {
      shutdownService.isShuttingDown.mockReturnValue(false);
      prisma.user.findUnique.mockResolvedValue({ role: "ADMIN" });
    });

    it("선택한 길드가 본인 ACTIVE 링크이면 해당 guildId로 방을 생성한다", async () => {
      prisma.discordGuildLink.findFirst.mockResolvedValue({
        guildId: "guild-active",
      });
      prisma.room.create.mockResolvedValue({ id: "room-1", name: "테스트 방" });

      await expect(
        service.createRoom("host-admin", {
          ...baseDto,
          discordGuildId: "guild-active",
        }),
      ).resolves.toBeDefined();

      expect(prisma.discordGuildLink.findFirst).toHaveBeenCalledWith({
        where: {
          ownerId: "host-admin",
          guildId: "guild-active",
          status: "ACTIVE",
        },
        select: { guildId: true },
      });
      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            discordGuildId: "guild-active",
          }),
        }),
      );
    });

    it("선택한 길드가 본인 ACTIVE 링크가 아니면 방 생성을 거절한다", async () => {
      prisma.discordGuildLink.findFirst.mockResolvedValue(null);

      await expect(
        service.createRoom("host-admin", {
          ...baseDto,
          discordGuildId: "guild-not-owned",
        }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.room.create).not.toHaveBeenCalled();
    });
  });

  describe("자유 팀 선택", () => {
    it("대기석에 있는 플레이어는 준비할 수 없다", async () => {
      prisma.roomParticipant.findFirst.mockResolvedValue({
        id: "participant-1",
        role: "PLAYER",
        teamId: null,
        isReady: false,
        room: {
          teamMode: TeamMode.MANUAL_TEAM,
          status: RoomStatus.WAITING,
        },
      });

      await expect(service.toggleReady("user-1", "room-1")).rejects.toThrow(
        "팀을 선택한 뒤 준비해주세요.",
      );

      expect(prisma.roomParticipant.update).not.toHaveBeenCalled();
    });

    it("플레이어가 팀을 선택하면 준비 상태를 해제하고 팀을 갱신한다", async () => {
      prisma.room.findUnique
        .mockResolvedValueOnce({
          id: "room-1",
          teamMode: TeamMode.MANUAL_TEAM,
          status: RoomStatus.WAITING,
          teams: [{ id: "team-1" }],
        })
        // getRoomById 는 게임을 먼저 확인한다(배그 방이면 롤 계정을 읽지 않는다).
        .mockResolvedValueOnce({ gameTitle: "LOL" })
        .mockResolvedValueOnce({
          id: "room-1",
          hostId: "host-1",
          participants: [],
          teams: [],
        });
      prisma.roomParticipant.findFirst.mockResolvedValue({
        id: "participant-1",
        role: "PLAYER",
        teamId: null,
      });
      prisma.roomParticipant.count.mockResolvedValue(2);

      await service.selectManualTeam("user-1", "room-1", "team-1");

      expect(prisma.roomParticipant.update).toHaveBeenCalledWith({
        where: { id: "participant-1" },
        data: { teamId: "team-1", isCaptain: false, isReady: false },
      });
    });

    it("각 팀이 채워지면 팀 멤버를 확정하고 역할 선택 직전 상태로 전환한다", async () => {
      const participants = Array.from({ length: 10 }, (_, index) => ({
        id: `participant-${index}`,
        userId: `user-${index}`,
        teamId: index < 5 ? "team-1" : "team-2",
      }));
      prisma.room.findUnique
        .mockResolvedValueOnce({
          id: "room-1",
          hostId: "user-0",
          // 5인 2팀은 롤 방 기준이다 — 게임이 비면 기본 게임(배그) 4인으로 센다
          gameTitle: "LOL",
          maxParticipants: 10,
          status: RoomStatus.WAITING,
          teamMode: TeamMode.MANUAL_TEAM,
          participants,
          teams: [{ id: "team-1" }, { id: "team-2" }],
        })
        // getRoomById 는 게임을 먼저 확인한다(배그 방이면 롤 계정을 읽지 않는다).
        .mockResolvedValueOnce({ gameTitle: "LOL" })
        .mockResolvedValueOnce({
          id: "room-1",
          hostId: "user-0",
          participants: [],
          teams: [],
        });

      await service.finalizeManualTeams("user-0", "room-1");

      expect(prisma.teamMember.createMany).toHaveBeenCalledTimes(2);
      expect(prisma.room.update).toHaveBeenCalledWith({
        where: { id: "room-1" },
        data: { status: RoomStatus.DRAFT_COMPLETED },
      });
      expect(prisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({ isolationLevel: "Serializable" }),
      );
    });

    // 팀 정원이 5로 박혀 있어 배그 방은 어떻게 채워도 시작이 안 됐다.
    // 배그 슬롯은 4인인데 5명을 요구하니 조건이 성립할 수 없었다.
    it("배그 방은 팀마다 4명이면 확정된다", async () => {
      const participants = Array.from({ length: 16 }, (_, index) => ({
        id: `participant-${index}`,
        userId: `user-${index}`,
        teamId: `team-${Math.floor(index / 4) + 1}`,
      }));
      prisma.room.findUnique
        .mockResolvedValueOnce({
          id: "room-1",
          hostId: "user-0",
          gameTitle: "PUBG",
          pubgGameMode: "KILL_MATCH",
          maxParticipants: 16,
          status: RoomStatus.WAITING,
          teamMode: TeamMode.MANUAL_TEAM,
          participants,
          teams: [
            { id: "team-1" },
            { id: "team-2" },
            { id: "team-3" },
            { id: "team-4" },
          ],
        })
        .mockResolvedValueOnce({ gameTitle: "PUBG" })
        .mockResolvedValueOnce({
          id: "room-1",
          hostId: "user-0",
          participants: [],
          teams: [],
        });

      await service.finalizeManualTeams("user-0", "room-1");

      expect(prisma.teamMember.createMany).toHaveBeenCalledTimes(4);
    });

    it("배그 방에 5명이 든 팀이 있으면 확정되지 않는다", async () => {
      // 롤 정원(5인)으로 채운 배그 방. 4인 스쿼드가 아니라 시작할 수 없다.
      const participants = Array.from({ length: 16 }, (_, index) => ({
        id: `participant-${index}`,
        userId: `user-${index}`,
        teamId: index < 5 ? "team-1" : `team-${Math.floor(index / 4) + 1}`,
      }));
      prisma.room.findUnique.mockResolvedValueOnce({
        id: "room-1",
        hostId: "user-0",
        gameTitle: "PUBG",
        pubgGameMode: "KILL_MATCH",
        maxParticipants: 16,
        status: RoomStatus.WAITING,
        teamMode: TeamMode.MANUAL_TEAM,
        participants,
        teams: [
          { id: "team-1" },
          { id: "team-2" },
          { id: "team-3" },
          { id: "team-4" },
        ],
      });

      await expect(
        service.finalizeManualTeams("user-0", "room-1"),
      ).rejects.toThrow("모든 팀에 플레이어 4명씩 배정한 뒤 시작해주세요.");
    });

    it("배그 팀은 4명이 차면 더 들어갈 수 없다", async () => {
      prisma.room.findUnique.mockResolvedValueOnce({
        id: "room-1",
        gameTitle: "PUBG",
        pubgGameMode: "KILL_MATCH",
        maxParticipants: 16,
        teamMode: TeamMode.MANUAL_TEAM,
        status: RoomStatus.WAITING,
        teams: [{ id: "team-1" }],
      });
      prisma.roomParticipant.findFirst.mockResolvedValue({
        id: "participant-1",
        role: "PLAYER",
        teamId: null,
      });
      // 롤이라면 아직 한 자리 남은 인원이다.
      prisma.roomParticipant.count.mockResolvedValue(4);

      await expect(
        service.selectManualTeam("user-1", "room-1", "team-1"),
      ).rejects.toThrow("선택한 팀은 이미 가득 찼습니다.");

      expect(prisma.roomParticipant.update).not.toHaveBeenCalled();
    });
  });

  describe("편성 확정 뒤 음성 이동", () => {
    it("디스코드 팀 이동을 기다리지 않는다", async () => {
      // 이동을 기다리면 확정 응답이 디스코드가 느린 만큼 늦는다.
      const discordVoice = {
        handleTeamAssignment: jest.fn().mockReturnValue(new Promise(() => {})),
        queueTeamAssignment: jest.fn(),
      };
      (service as any).discordVoiceService = discordVoice;

      await (service as any).moveAssignedTeamsToVoice("room-1");

      expect(discordVoice.queueTeamAssignment).toHaveBeenCalledWith("room-1");
      expect(discordVoice.handleTeamAssignment).not.toHaveBeenCalled();
    });
  });

  describe("자동 밸런스 확정", () => {
    beforeEach(() => {
      jest
        .spyOn(service as any, "moveAssignedTeamsToVoice")
        .mockResolvedValue(undefined);
    });

    it("확정할 때 팀별 음성채널로 인원을 옮긴다", async () => {
      // 확인 단계에서 재편성·교체를 할 수 있어 편성 직후가 아니라 확정 때 옮긴다.
      prisma.room.findUnique.mockResolvedValue({
        hostId: "host-1",
        teamMode: TeamMode.AUTO_BALANCE,
        status: RoomStatus.DRAFT_COMPLETED,
      });
      prisma.room.updateMany = jest.fn().mockResolvedValue({ count: 1 });

      await service.confirmAutoBalancedTeams("host-1", "room-1");

      expect((service as any).moveAssignedTeamsToVoice).toHaveBeenCalledWith(
        "room-1",
      );
    });

    it("재편성과 겹치면 확정을 끊는다", async () => {
      // DRAFT_COMPLETED 조건부 갱신이 0건이면 다른 작업이 상태를 바꾼 것이다.
      // 그대로 진행하면 반쯤 쓰인 팀으로 대진표가 만들어진다.
      prisma.room.findUnique.mockResolvedValue({
        hostId: "host-1",
        teamMode: TeamMode.AUTO_BALANCE,
        status: RoomStatus.DRAFT_COMPLETED,
      });
      prisma.room.updateMany = jest.fn().mockResolvedValue({ count: 0 });

      await expect(
        service.confirmAutoBalancedTeams("host-1", "room-1"),
      ).rejects.toThrow("편성이 변경 중이거나 이미 확정");
      expect((service as any).moveAssignedTeamsToVoice).not.toHaveBeenCalled();
    });

    it("방장이 아니면 확정할 수 없다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        hostId: "host-1",
        teamMode: TeamMode.AUTO_BALANCE,
        status: RoomStatus.DRAFT_COMPLETED,
      });

      prisma.room.updateMany = jest.fn().mockResolvedValue({ count: 1 });

      await expect(
        service.confirmAutoBalancedTeams("other-user", "room-1"),
      ).rejects.toThrow("방장만");
      expect((service as any).moveAssignedTeamsToVoice).not.toHaveBeenCalled();
    });

    it("편성 전에는 확정할 수 없다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        hostId: "host-1",
        teamMode: TeamMode.AUTO_BALANCE,
        status: RoomStatus.WAITING,
      });

      prisma.room.updateMany = jest.fn().mockResolvedValue({ count: 0 });

      await expect(
        service.confirmAutoBalancedTeams("host-1", "room-1"),
      ).rejects.toThrow("편성이 변경 중이거나 이미 확정");
    });

    it("대진 생성 실패 시 오토밸런싱 검토 상태로 복구한다", async () => {
      prisma.room.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const restoredRoom = {
        id: "room-1",
        teamMode: TeamMode.AUTO_BALANCE,
        status: RoomStatus.DRAFT_COMPLETED,
      };
      jest.spyOn(service, "getRoomById").mockResolvedValue(restoredRoom as any);

      await expect(service.restoreAutoBalanceReview("room-1")).resolves.toEqual(
        restoredRoom,
      );
      expect(prisma.room.updateMany).toHaveBeenCalledWith({
        where: {
          id: "room-1",
          teamMode: TeamMode.AUTO_BALANCE,
          status: RoomStatus.ROLE_SELECTION,
        },
        data: { status: RoomStatus.DRAFT_COMPLETED },
      });
    });
  });

  describe("자동 밸런스 되감기", () => {
    const snapshot = {
      teams: [
        {
          captainId: "user-a",
          members: [{ userId: "user-a", assignedRole: "TOP" }],
        },
      ],
    };

    const setup = (history: any[], overrides: Record<string, any> = {}) => {
      prisma.room.findUnique.mockResolvedValue({
        hostId: "host-1",
        teamMode: TeamMode.AUTO_BALANCE,
        status: RoomStatus.DRAFT_COMPLETED,
        ...overrides,
      });
      prisma.match = { count: jest.fn().mockResolvedValue(0) };
      prisma.room.update = jest.fn();
      prisma.team.create = jest.fn().mockResolvedValue({ id: "team-new" });
      prisma.teamMember = { createMany: jest.fn() };
      prisma.roomParticipant.updateMany = jest.fn();
      prisma.roomParticipant.findMany = jest
        .fn()
        .mockResolvedValue([{ userId: "user-a", user: { username: "userA" } }]);
      redis.get.mockResolvedValue(JSON.stringify(history));
      jest.spyOn(service as any, "clearTeamSetup").mockResolvedValue(undefined);
      jest
        .spyOn(service as any, "getRoomById")
        .mockResolvedValue({ id: "room-1" });
    };

    it("직전 편성을 복원하고 이력에서 뺀다", async () => {
      setup([snapshot]);

      await service.undoAutoBalancedTeams("host-1", "room-1");

      // 저장된 팀장·라인 그대로 팀을 다시 만든다.
      expect(prisma.team.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ captainId: "user-a" }),
        }),
      );
      expect(prisma.teamMember.createMany).toHaveBeenCalledWith({
        data: [{ teamId: "team-new", userId: "user-a", assignedRole: "TOP" }],
      });
      // 되감았으니 재편성 횟수도 줄인다.
      expect(prisma.room.update).toHaveBeenCalledWith({
        where: { id: "room-1" },
        data: { autoBalanceRerollCount: { decrement: 1 } },
      });
      // 이력에서 하나 빠진 상태로 다시 저장된다.
      expect(redis.set).toHaveBeenCalledWith(
        "room:auto-balance-history:room-1",
        JSON.stringify([]),
        expect.any(Number),
      );
    });

    it("되감을 이력이 없으면 막는다", async () => {
      setup([]);

      await expect(
        service.undoAutoBalancedTeams("host-1", "room-1"),
      ).rejects.toThrow("더 되감을 편성이 없습니다");
    });

    it("방장이 아니면 되감을 수 없다", async () => {
      setup([snapshot]);

      await expect(
        service.undoAutoBalancedTeams("other", "room-1"),
      ).rejects.toThrow("방장만");
    });

    it("대진표가 생성된 뒤에는 되감을 수 없다", async () => {
      setup([snapshot]);
      prisma.match.count.mockResolvedValue(2);

      await expect(
        service.undoAutoBalancedTeams("host-1", "room-1"),
      ).rejects.toThrow("대진표가 이미 생성");
    });
  });

  describe("자동 밸런스 자리 교체", () => {
    const setupRoom = (overrides: Record<string, any> = {}) => {
      prisma.room.findUnique.mockResolvedValue({
        hostId: "host-1",
        teamMode: TeamMode.AUTO_BALANCE,
        status: RoomStatus.DRAFT_COMPLETED,
        ...overrides,
      });
      prisma.match = { count: jest.fn().mockResolvedValue(0) };
      prisma.teamMember = {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tm-a",
            userId: "user-a",
            teamId: "team-1",
            assignedRole: "TOP",
            soldPrice: null,
            pickOrder: null,
            joinedAt: new Date("2026-12-01T00:00:00Z"),
            team: { id: "team-1", captainId: "user-a" },
          },
          {
            id: "tm-b",
            userId: "user-b",
            teamId: "team-2",
            assignedRole: "MID",
            soldPrice: null,
            pickOrder: null,
            joinedAt: new Date("2026-12-01T00:00:01Z"),
            team: { id: "team-2", captainId: "other" },
          },
        ]),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      };
      prisma.roomParticipant.updateMany = jest.fn();
      prisma.team.update = jest.fn();
      prisma.user = {
        findUnique: jest.fn().mockResolvedValue({ username: "userB" }),
      };
      jest
        .spyOn(service as any, "getRoomById")
        .mockResolvedValue({ id: "room-1" });
    };

    it("칸(행)은 그대로 두고 앉은 사람만 맞바꾼다", async () => {
      // 칸의 id·팀·라인·joinedAt 이 유지돼야 화면 순서가 다른 인원까지 흔들리지 않는다.
      setupRoom();

      await service.swapAutoBalanceMembers(
        "host-1",
        "room-1",
        "user-a",
        "user-b",
      );

      expect(prisma.teamMember.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ["tm-a", "tm-b"] } },
      });
      expect(prisma.teamMember.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            id: "tm-a",
            teamId: "team-1",
            assignedRole: "TOP",
            joinedAt: new Date("2026-12-01T00:00:00Z"),
            userId: "user-b",
          }),
          expect.objectContaining({
            id: "tm-b",
            teamId: "team-2",
            assignedRole: "MID",
            joinedAt: new Date("2026-12-01T00:00:01Z"),
            userId: "user-a",
          }),
        ],
      });
    });

    it("팀장이 팀을 옮기면 상대가 팀장을 이어받는다", async () => {
      setupRoom();

      await service.swapAutoBalanceMembers(
        "host-1",
        "room-1",
        "user-a",
        "user-b",
      );

      // user-a 가 team-1 의 팀장이었으므로 들어온 user-b 가 이어받는다.
      expect(prisma.team.update).toHaveBeenCalledWith({
        where: { id: "team-1" },
        data: { captainId: "user-b", name: "userB 팀" },
      });
    });

    it("같은 사람을 두 번 고르면 막는다", async () => {
      await expect(
        service.swapAutoBalanceMembers("host-1", "room-1", "user-a", "user-a"),
      ).rejects.toThrow("서로 다른 두 명");
    });

    it("대진표가 생성된 뒤에는 교체할 수 없다", async () => {
      setupRoom();
      prisma.match.count.mockResolvedValue(3);

      await expect(
        service.swapAutoBalanceMembers("host-1", "room-1", "user-a", "user-b"),
      ).rejects.toThrow("대진표가 이미 생성");
    });

    it("확인 단계가 아니면 막는다", async () => {
      setupRoom({ status: RoomStatus.IN_PROGRESS });

      await expect(
        service.swapAutoBalanceMembers("host-1", "room-1", "user-a", "user-b"),
      ).rejects.toThrow("편성 확인 단계");
    });
  });

  describe("자동 밸런스", () => {
    beforeEach(() => {
      // 밸런스 점수는 미리 계산해 둔 캐시에서 읽는다.
      balanceScores.readCached.mockImplementation(() =>
        Object.fromEntries(Object.values(Role).map((role) => [role, 20])),
      );
    });

    it("대표 라이엇 계정이 없는 참가자가 있으면 누구인지 알려주고 중단한다", async () => {
      // 참가 시점엔 대표 계정을 요구하지만, 이후 계정을 지우거나 대표를 옮기면
      // 비게 된다. 임의 점수로 때우면 밸런스가 조용히 틀어지므로 끊어야 한다.
      const participants = Array.from({ length: 10 }, (_, index) => ({
        userId: `user-${index}`,
        id: `participant-${index}`,
        user: {
          username: `user-${index}`,
          riotAccounts: index === 3 ? [] : [{ id: `riot-${index}` }],
        },
      }));
      prisma.room.findUnique.mockResolvedValueOnce({
        id: "room-1",
        hostId: "host-1",
        maxParticipants: 10,
        teamMode: TeamMode.AUTO_BALANCE,
        status: RoomStatus.WAITING,
        participants,
      });

      await expect(
        service.createAutoBalancedTeams("host-1", "room-1"),
      ).rejects.toThrow("user-3");
    });

    it("팀 멤버를 편성하고 역할 선택 직전 상태로 전환한다", async () => {
      const participants = Array.from({ length: 10 }, (_, index) => ({
        userId: `user-${index}`,
        id: `participant-${index}`,
        user: {
          username: `user-${index}`,
          riotAccounts: [
            {
              id: `riot-${index}`,
              tier: "GOLD",
              rank: "I",
              lp: 0,
              soloWins: 10,
              soloLosses: 10,
              mainRole: Object.values(Role)[index % 5],
              subRole: null,
              roleTiers: [],
            },
          ],
        },
      }));
      prisma.room.findUnique
        .mockResolvedValueOnce({
          id: "room-1",
          hostId: "host-1",
          maxParticipants: 10,
          status: RoomStatus.WAITING,
          teamMode: TeamMode.AUTO_BALANCE,
          participants,
        })
        // getRoomById 는 게임을 먼저 확인한다(배그 방이면 롤 계정을 읽지 않는다).
        .mockResolvedValueOnce({ gameTitle: "LOL" })
        .mockResolvedValueOnce({
          id: "room-1",
          hostId: "host-1",
          participants: [],
          teams: [],
        });
      prisma.team.create
        .mockResolvedValueOnce({ id: "team-1" })
        .mockResolvedValueOnce({ id: "team-2" });

      await service.createAutoBalancedTeams("host-1", "room-1");

      expect(prisma.teamMember.createMany).toHaveBeenCalledTimes(2);
      for (const [call] of prisma.teamMember.createMany.mock.calls) {
        expect(call.data).toHaveLength(5);
        expect(
          new Set(call.data.map((member: any) => member.assignedRole)),
        ).toEqual(new Set(Object.values(Role)));
      }
      expect(prisma.room.update).toHaveBeenCalledWith({
        where: { id: "room-1" },
        data: { status: RoomStatus.DRAFT_COMPLETED, autoBalanceRerollCount: 0 },
      });
    });

    it("모든 팀 자리가 차지 않으면 편성을 시작하지 않는다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: "room-1",
        hostId: "host-1",
        maxParticipants: 10,
        status: RoomStatus.WAITING,
        teamMode: TeamMode.AUTO_BALANCE,
        participants: [{ userId: "user-1", user: { riotAccounts: [] } }],
      });

      await expect(
        service.createAutoBalancedTeams("host-1", "room-1"),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.team.create).not.toHaveBeenCalled();
    });

    it("팀마다 모든 라인을 한 명씩 배정하고 선수를 중복시키지 않는다", () => {
      const roles = Object.values(Role);
      const players = Array.from({ length: 10 }, (_, index) => {
        const mainRole = roles[index % roles.length];
        return {
          participant: {
            id: `participant-${index}`,
            userId: `user-${index}`,
          },
          scores: Object.fromEntries(
            roles.map((role) => [role, role === mainRole ? 35 : 25]),
          ),
          mainRole,
          subRole: null,
          registeredRoleTiers: [mainRole],
        };
      });

      const assignments = (service as any).chooseAutoBalancedAssignments(
        players,
        2,
      );

      expect(assignments).toHaveLength(2);
      expect(
        new Set(
          assignments.flatMap((assignment: any) =>
            assignment.players.map(
              (placement: any) => placement.player.participant.userId,
            ),
          ),
        ).size,
      ).toBe(10);
      for (const assignment of assignments) {
        expect(
          new Set(assignment.players.map((placement: any) => placement.role)),
        ).toEqual(new Set(roles));
        expect(
          assignment.players.every(
            (placement: any) => placement.role === placement.player.mainRole,
          ),
        ).toBe(true);
      }
    });

    it("주 포지션 분포가 부족하면 오프롤을 허용해 모든 라인을 채운다", () => {
      const roles = Object.values(Role);
      const mainRoles = [
        Role.TOP,
        Role.TOP,
        Role.TOP,
        Role.JUNGLE,
        Role.MID,
        Role.MID,
        Role.ADC,
        Role.ADC,
        Role.SUPPORT,
        Role.SUPPORT,
      ];
      const players = mainRoles.map((mainRole, index) => ({
        participant: {
          id: `participant-${index}`,
          userId: `user-${index}`,
        },
        scores: Object.fromEntries(
          roles.map((role) => [role, role === mainRole ? 35 : 30]),
        ),
        mainRole,
        subRole: null,
        registeredRoleTiers: [mainRole],
      }));

      const assignments = (service as any).chooseAutoBalancedAssignments(
        players,
        2,
      );
      const placements = assignments.flatMap(
        (assignment: any) => assignment.players,
      );

      expect(
        placements.some(
          (placement: any) => placement.role !== placement.player.mainRole,
        ),
      ).toBe(true);
      for (const assignment of assignments) {
        expect(
          new Set(assignment.players.map((placement: any) => placement.role)),
        ).toEqual(new Set(roles));
      }
    });
  });
  describe("startGame — 거절 사유 코드", () => {
    // 로비 모달은 문구가 아니라 reason 으로 무엇이 막혔는지 판단한다.
    const player = (id: string, username: string, isReady: boolean) => ({
      id,
      userId: id,
      isReady,
      teamId: null,
      user: { username },
    });
    const room = (participants: ReturnType<typeof player>[]) => ({
      id: "room-1",
      hostId: "host",
      status: RoomStatus.WAITING,
      teamMode: TeamMode.AUCTION,
      maxParticipants: 10,
      participants,
    });

    const rejection = async () => {
      try {
        await service.startGame("host", "room-1");
      } catch (error: any) {
        return error.getResponse();
      }
      throw new Error("시작이 거절되지 않았다");
    };

    it("준비 안 한 선수가 있으면 READY 와 그 이름을 싣는다", async () => {
      prisma.room.findUnique.mockResolvedValue(
        room([
          player("host", "방장", true),
          player("u1", "철수", false),
          player("u2", "영희", false),
        ]),
      );

      await expect(rejection()).resolves.toMatchObject({
        reason: "READY",
        message: "아직 준비하지 않은 참가자가 2명 있습니다.",
        missingUsers: ["철수", "영희"],
      });
    });

    it("음성 대기실에 없는 선수가 있으면 VOICE 와 옛 필드를 같이 싣는다", async () => {
      prisma.room.findUnique.mockResolvedValue(
        room([player("host", "방장", true), player("u1", "철수", true)]),
      );
      (service as any).discordVoiceService = {
        validateVoicePresence: jest
          .fn()
          .mockResolvedValue({ valid: false, missingUsernames: ["철수"] }),
      };

      await expect(rejection()).resolves.toMatchObject({
        reason: "VOICE",
        missingUsers: ["철수"],
        missingVoiceUsers: ["철수"],
      });
    });
  });

  describe("listRoomsPage — 앱 방 카드 참가자 얼굴", () => {
    it("참가자마다 사진·닉네임을 함께 받는다(앱 방 카드 얼굴·친구 표시)", async () => {
      prisma.room.findMany = jest.fn().mockResolvedValue([]);
      prisma.room.count = jest.fn().mockResolvedValue(0);
      await service.listRoomsPage({ limit: 10 });
      const include = prisma.room.findMany.mock.calls[0][0].include;
      expect(include.participants.select).toMatchObject({
        userId: true,
        role: true,
        user: { select: { avatar: true, username: true } },
      });
    });
  });

  describe("updateRoomSettings — 정원 검증", () => {
    const pubgRoom = (mode: string, maxParticipants: number) => ({
      id: "room-1",
      hostId: "host-1",
      status: RoomStatus.WAITING,
      gameTitle: "PUBG",
      pubgGameMode: mode,
      maxParticipants,
      teamMode: TeamMode.AUCTION,
      seriesPreset: null,
    });

    it("배그 방 정원을 그 모드의 정원표로 검증한다", async () => {
      // 롤 정원표를 박아 두면 배그 방은 정원을 아예 바꾸지 못한다.
      prisma.room.findUnique.mockResolvedValue(pubgRoom("BATTLE_ROYALE", 32));
      prisma.room.update.mockResolvedValue({});
      prisma.roomParticipant.findMany.mockResolvedValue([]);

      await service.updateRoomSettings("host-1", "room-1", {
        maxParticipants: 64,
      });

      expect(prisma.room.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ maxParticipants: 64 }),
        }),
      );
    });

    it("모드 정원표에 없는 값은 막는다", async () => {
      // 40은 롤 정원표에는 있지만 킬내기(6·8·14·16)에는 없다.
      prisma.room.findUnique.mockResolvedValue(pubgRoom("KILL_MATCH", 16));

      await expect(
        service.updateRoomSettings("host-1", "room-1", {
          maxParticipants: 40,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.room.update).not.toHaveBeenCalled();
    });

    /** 벽킬내기 방 — 4명(스쿼드 하나)까지 열 수 있다 */
    const coopRoom = (maxParticipants: number, teamMode: TeamMode) => ({
      ...pubgRoom("KILL_MATCH", maxParticipants),
      killMatchWinRule: "COOP",
      teamMode,
    });

    it("벽킬내기 정원 안내는 4명을 포함한 실제 허용 목록을 보여준다", async () => {
      prisma.room.findUnique.mockResolvedValue(
        coopRoom(8, TeamMode.AUTO_BALANCE),
      );

      await expect(
        service.updateRoomSettings("host-1", "room-1", { maxParticipants: 6 }),
      ).rejects.toThrow("4, 8, 12, 16명 중에서");
    });

    it("경매 방의 정원만 4명으로 줄이는 것을 막는다", async () => {
      // 팀 편성은 요청에 없다 — 기존 값(경매)으로 판단해야 한다.
      prisma.room.findUnique.mockResolvedValue(coopRoom(8, TeamMode.AUCTION));

      await expect(
        service.updateRoomSettings("host-1", "room-1", { maxParticipants: 4 }),
      ).rejects.toThrow("4명 방은 자동 밸런스나 자유 팀 구성만");
      expect(prisma.room.update).not.toHaveBeenCalled();
    });

    it("4명 방의 팀 편성만 스네이크로 바꾸는 것을 막는다", async () => {
      // 정원은 요청에 없다 — 기존 값(4명)으로 판단해야 한다.
      prisma.room.findUnique.mockResolvedValue(
        coopRoom(4, TeamMode.AUTO_BALANCE),
      );

      await expect(
        service.updateRoomSettings("host-1", "room-1", {
          teamMode: TeamMode.SNAKE_DRAFT,
        }),
      ).rejects.toThrow("4명 방은 자동 밸런스나 자유 팀 구성만");
      expect(prisma.room.update).not.toHaveBeenCalled();
    });

    it("정원을 4명으로 줄이면서 자동 밸런스로 같이 바꾸면 통과한다", async () => {
      // 바뀐 뒤 최종 값(4명 + 자동 밸런스)으로 본다 — 기존 값이 경매여도 된다.
      prisma.room.findUnique.mockResolvedValue(coopRoom(8, TeamMode.AUCTION));
      prisma.room.update.mockResolvedValue({});
      prisma.roomParticipant.findMany.mockResolvedValue([]);

      await service.updateRoomSettings("host-1", "room-1", {
        maxParticipants: 4,
        teamMode: TeamMode.AUTO_BALANCE,
      });

      expect(prisma.room.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            maxParticipants: 4,
            teamMode: TeamMode.AUTO_BALANCE,
          }),
        }),
      );
    });

    it("롤 방은 롤 정원표를 그대로 쓴다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: "room-2",
        hostId: "host-1",
        status: RoomStatus.WAITING,
        gameTitle: "LOL",
        pubgGameMode: null,
        maxParticipants: 10,
        teamMode: TeamMode.AUCTION,
        seriesPreset: null,
      });

      await expect(
        service.updateRoomSettings("host-1", "room-2", {
          maxParticipants: 32,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("updateRoomSettings — 스트리머 모드", () => {
    const lolRoom = (streamerMode: boolean) => ({
      id: "room-3",
      hostId: "host-1",
      status: RoomStatus.WAITING,
      gameTitle: "LOL",
      pubgGameMode: null,
      maxParticipants: 10,
      teamMode: TeamMode.AUCTION,
      seriesPreset: null,
      streamerMode,
    });

    beforeEach(() => {
      prisma.room.update.mockResolvedValue({});
      prisma.roomParticipant.findMany.mockResolvedValue([]);
    });

    it("인증되지 않은 방장은 스트리머 모드를 켤 수 없다", async () => {
      prisma.room.findUnique.mockResolvedValue(lolRoom(false));
      prisma.streamerProfile.findFirst.mockResolvedValue(null);

      await expect(
        service.updateRoomSettings("host-1", "room-3", { streamerMode: true }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.room.update).not.toHaveBeenCalled();
    });

    it("인증된 스트리머는 대기실에서 스트리머 모드를 켠다", async () => {
      prisma.room.findUnique.mockResolvedValue(lolRoom(false));
      prisma.streamerProfile.findFirst.mockResolvedValue({ id: "sp-1" });

      await service.updateRoomSettings("host-1", "room-3", {
        streamerMode: true,
      });

      expect(prisma.room.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ streamerMode: true }),
        }),
      );
    });

    it("이미 켜진 방은 인증 없이 끌 수 있다 — 방장을 넘겨받은 사람도 끌 수 있게", async () => {
      prisma.room.findUnique.mockResolvedValue(lolRoom(true));

      await service.updateRoomSettings("host-1", "room-3", {
        streamerMode: false,
      });

      expect(prisma.streamerProfile.findFirst).not.toHaveBeenCalled();
      expect(prisma.room.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ streamerMode: false }),
        }),
      );
    });
  });
});
