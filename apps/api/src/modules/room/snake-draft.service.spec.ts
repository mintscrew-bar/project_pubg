import { Test, TestingModule } from "@nestjs/testing";
import {
  SnakeDraftService,
  splitTierGroups,
  tierDraftPickOrder,
} from "./snake-draft.service";
import { resolveLadderOrder } from "@nexus/types";
import { PrismaService } from "../prisma/prisma.service";
import { RoomStatus, TeamMode } from "@nexus/database";

describe("SnakeDraftService", () => {
  let service: SnakeDraftService;
  let prisma: any;
  let discordVoice: any;

  beforeEach(async () => {
    prisma = {
      room: {
        findUnique: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      team: {
        create: jest.fn(),
        findUnique: jest.fn(),
      },
      roomParticipant: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      teamMember: {
        create: jest.fn(),
      },
      snakeDraftPick: {
        create: jest.fn(),
      },
      authProvider: {
        findFirst: jest.fn(),
      },
      $transaction: jest.fn((cb) => cb(prisma)),
    };
    discordVoice = {
      assignCaptainRole: jest.fn(),
      renameTeamChannels: jest.fn(),
      handleTeamAssignment: jest.fn(),
      queueTeamAssignment: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SnakeDraftService,
        { provide: PrismaService, useValue: prisma },
        { provide: "DISCORD_VOICE_SERVICE", useValue: discordVoice },
      ],
    }).compile();

    service = module.get<SnakeDraftService>(SnakeDraftService);
  });

  describe("generatePickOrder (순환형 스네이크 공정성 검증)", () => {
    it("2팀일 때 표준 스네이크와 동일하게 동작한다 (1-2-2-1 반복)", () => {
      const teamIds = ["T1", "T2"];
      const order = (service as any).generatePickOrder(teamIds, 2, 5);

      // R0 (start T1): T1, T2
      // R1 (start T2): T2, T1 -> T2 더블
      // R2 (start T1): T1, T2 -> T1 더블
      // R3 (start T2): T2, T1 -> T2 더블
      expect(order.slice(0, 8)).toEqual([
        "T1",
        "T2",
        "T2",
        "T1",
        "T1",
        "T2",
        "T2",
        "T1",
      ]);
    });

    it("3팀일 때 12픽 내에서 모든 팀(T1, T2, T3)이 정확히 한 번씩 연속 픽을 갖는다", () => {
      const teamIds = ["T1", "T2", "T3"];
      const order = (service as any).generatePickOrder(teamIds, 3, 5);

      // R0 (start T1): T1, T2, T3
      // R1 (start T3): T3, T1, T2 (T3 더블: index 2, 3)
      // R2 (start T2): T2, T3, T1 (T2 더블: index 5, 6)
      // R3 (start T1): T1, T2, T3 (T1 더블: index 8, 9)

      const expected = [
        "T1",
        "T2",
        "T3", // R0
        "T3",
        "T1",
        "T2", // R1 (T3 연속)
        "T2",
        "T3",
        "T1", // R2 (T2 연속)
        "T1",
        "T2",
        "T3", // R3 (T1 연속)
      ];

      expect(order.slice(0, 12)).toEqual(expected);

      // 연속 픽 지점 검증
      expect(order[2]).toBe(order[3]); // T3 연속 (3, 4번째 픽)
      expect(order[5]).toBe(order[6]); // T2 연속 (6, 7번째 픽)
      expect(order[8]).toBe(order[9]); // T1 연속 (9, 10번째 픽)
    });
  });

  describe("startSnakeDraft", () => {
    const hostId = "host-1";
    const roomId = "room-1";

    it("정상 시작 시 팀을 생성하고 순환형 스네이크 순서를 생성한다", async () => {
      const players = new Array(10).fill(0).map((_, i) => ({
        id: `p${i}`,
        userId: `u${i}`,
        role: "PLAYER",
        user: {
          username: `user${i}`,
          riotAccounts: [{ isPrimary: true, mainRole: "TOP" }],
        },
      }));

      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        hostId,
        // 10명 2팀은 롤 방 기준이다 — 게임이 비면 기본 게임(배그)으로 본다
        gameTitle: "LOL",
        status: RoomStatus.WAITING,
        teamMode: TeamMode.SNAKE_DRAFT,
        participants: players,
        teams: [],
        captainSelection: "RANDOM",
      });

      prisma.team.create.mockImplementation((args: any) => ({
        id: `team-${args.data.captainId}`,
        captainId: args.data.captainId,
        name: args.data.name,
      }));

      const result: any = await service.startSnakeDraft(hostId, roomId);

      expect(result.teams).toHaveLength(2);
      expect(result.pickOrder).toHaveLength(8);

      // 픽 순서는 주장 선발과 따로 추첨한다(Task 27). 어느 팀이 먼저 뽑는지는
      // 매번 달라지므로 팀 순서를 못박지 않고 **스네이크 모양**을 검증한다.
      const first = result.pickOrder[0];
      const second = result.pickOrder[1];
      expect(first).not.toBe(second);
      expect(new Set(result.pickOrder)).toEqual(
        new Set(result.teams.map((team: any) => team.id)),
      );
      // R0: A B / R1: B A / R2: A B / R3: B A — 라운드 경계에서 같은 팀이 연속으로 뽑는다
      expect(result.pickOrder.slice(0, 8)).toEqual([
        first,
        second,
        second,
        first,
        first,
        second,
        second,
        first,
      ]);
      // 두 팀이 정확히 4픽씩 가져간다.
      expect(
        result.pickOrder.filter((id: string) => id === first),
      ).toHaveLength(4);

      // 픽 순서 추첨을 사다리로 보여준다. 사다리를 타고 내려간 결과가
      // 실제 첫 픽 순서와 어긋나면 연출이 거짓말을 하는 셈이다.
      const ladder = result.draftState.ladder;
      expect(ladder).toBeDefined();
      expect(resolveLadderOrder(ladder!)).toEqual([first, second]);
      expect(new Set(ladder!.columns)).toEqual(
        new Set(result.teams.map((team: any) => team.id)),
      );
      expect(discordVoice.renameTeamChannels).toHaveBeenCalledWith(
        roomId,
        result.teams.map((team: any) => ({ id: team.id, name: team.name })),
      );

      /*
       * **클라이언트가 받는 상태에도 사다리가 실려야 한다.**
       *
       * 위 검증은 `startSnakeDraft` 의 반환값만 본다. 그런데 화면이 상태를
       * 받는 경로(소켓 draft-started·draft-state, REST)는 전부
       * `getClientDraftState()` 를 거치는데, 거기서 `ladder` 가 빠져 있어
       * 서버가 사다리를 만들고 검증까지 해놓고도 한 번도 그려진 적이
       * 없었다. 반환값만 보는 테스트는 이 틈을 그대로 통과한다.
       */
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        hostId,
        status: RoomStatus.IN_PROGRESS,
        teamMode: TeamMode.SNAKE_DRAFT,
        participants: [],
        teams: result.teams.map((team: any) => ({
          ...team,
          color: null,
          members: [],
        })),
      });
      const clientState = await service.getClientDraftState(roomId);
      expect(clientState).not.toBeNull();
      expect(clientState.ladder).toBeDefined();
      expect(resolveLadderOrder(clientState.ladder)).toEqual([first, second]);
    });

    /**
     * 배그는 정원이 차야 편성을 시작한다.
     *
     * 덜 찬 채로 드래프트를 돌리면 팀이 실제 인원으로 만들어지는데,
     * 스크림은 "전 팀 4인 스쿼드"를 요구해 생성이 거부된다. 그 시점엔
     * 편성이 이미 끝나 되돌릴 수도 없어 방이 막다른 길에 들어간다.
     */
    const pubgPlayers = (count: number) =>
      new Array(count).fill(0).map((_, i) => ({
        id: `p${i}`,
        userId: `u${i}`,
        role: "PLAYER",
        user: { username: `user${i}`, riotAccounts: [] },
      }));

    it("배그 방은 정원이 덜 차면 드래프트를 시작하지 않는다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        hostId,
        gameTitle: "PUBG",
        pubgGameMode: "KILL_MATCH",
        maxParticipants: 16,
        status: RoomStatus.WAITING,
        teamMode: TeamMode.SNAKE_DRAFT,
        participants: pubgPlayers(12),
        teams: [],
        captainSelection: "RANDOM",
      });

      await expect(service.startSnakeDraft(hostId, roomId)).rejects.toThrow(
        "모든 팀 자리가 채워져야 드래프트를 시작할 수 있습니다. (현재 12/16명)",
      );
      expect(prisma.team.create).not.toHaveBeenCalled();
    });

    it("배그 방도 정원이 차면 4인 스쿼드로 시작한다", async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        hostId,
        gameTitle: "PUBG",
        pubgGameMode: "KILL_MATCH",
        maxParticipants: 16,
        status: RoomStatus.WAITING,
        teamMode: TeamMode.SNAKE_DRAFT,
        participants: pubgPlayers(16),
        teams: [],
        captainSelection: "RANDOM",
      });
      prisma.team.create.mockImplementation((args: any) => ({
        id: `team-${args.data.captainId}`,
        captainId: args.data.captainId,
        name: args.data.name,
      }));

      const result: any = await service.startSnakeDraft(hostId, roomId);

      // 16명 / 4인 스쿼드 = 4팀, 팀장 제외 팀당 3픽.
      expect(result.teams).toHaveLength(4);
      expect(result.pickOrder).toHaveLength(12);
    });

    it("롤 방은 정원이 덜 차도 드래프트를 돌릴 수 있다", async () => {
      // 정원 미달 테스트 로비는 롤에서 계속 허용한다 — 대진표는 만들어진다.
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        hostId,
        gameTitle: "LOL",
        maxParticipants: 20,
        status: RoomStatus.WAITING,
        teamMode: TeamMode.SNAKE_DRAFT,
        participants: new Array(10).fill(0).map((_, i) => ({
          id: `p${i}`,
          userId: `u${i}`,
          role: "PLAYER",
          user: {
            username: `user${i}`,
            riotAccounts: [{ isPrimary: true, mainRole: "TOP" }],
          },
        })),
        teams: [],
        captainSelection: "RANDOM",
      });
      prisma.team.create.mockImplementation((args: any) => ({
        id: `team-${args.data.captainId}`,
        captainId: args.data.captainId,
        name: args.data.name,
      }));

      const result: any = await service.startSnakeDraft(hostId, roomId);

      expect(result.teams).toHaveLength(2);
    });
  });

  /**
   * 팀장 선정 단계 (방장 직접 지명 · 자원 모집).
   *
   * 예전 드래프트 서버에는 이 단계가 없어, 방에서 골라도 무작위로 뽑혔다.
   * 사람이 고르는 동안에는 팀을 만들지 않고, 확정된 뒤에 픽을 연다.
   */
  describe("팀장 선정 단계", () => {
    const roomId = "room-cap";
    const hostId = "u0";
    const player = (i: number, nexusScore: number | null) => ({
      id: `p${i}`,
      userId: `u${i}`,
      role: "PLAYER",
      user: {
        username: `user${i}`,
        riotAccounts: [],
        pubgAccounts: nexusScore === null ? [] : [{ nexusScore }],
      },
    });
    // 8명 / 4인 스쿼드 = 2팀. 점수는 u7 이 가장 높다.
    const room = (captainSelection: string) => ({
      id: roomId,
      hostId,
      gameTitle: "PUBG",
      pubgGameMode: "KILL_MATCH",
      maxParticipants: 8,
      status: RoomStatus.WAITING,
      teamMode: TeamMode.SNAKE_DRAFT,
      participants: new Array(8).fill(0).map((_, i) => player(i, 10 * (i + 1))),
      teams: [],
      captainSelection,
    });
    const captainIds = () =>
      prisma.team.create.mock.calls.map((c: any[]) => c[0].data.captainId);

    beforeEach(() => {
      prisma.team.create.mockImplementation((args: any) => ({
        id: `team-${args.data.captainId}`,
        captainId: args.data.captainId,
        name: args.data.name,
      }));
      prisma.roomParticipant.findFirst.mockResolvedValue({ id: "p" });
    });

    it("직접 지명은 시작해도 팀을 만들지 않고 선정 단계를 연다", async () => {
      prisma.room.findUnique.mockResolvedValue(room("MANUAL"));

      const result: any = await service.startSnakeDraft(hostId, roomId);

      expect(result.captainSelectionPhase).toMatchObject({
        mode: "MANUAL",
        requiredCount: 2,
        timerEnd: null,
        hostId,
      });
      expect(result.captainSelectionPhase.participants).toHaveLength(8);
      expect(prisma.team.create).not.toHaveBeenCalled();
      expect(service.getDraftState(roomId)).toBeUndefined();
    });

    it("방장이 지명한 사람이 팀장이 되고 픽이 열린다", async () => {
      prisma.room.findUnique.mockResolvedValue(room("MANUAL"));
      await service.startSnakeDraft(hostId, roomId);

      await service.selectManualCaptains(hostId, roomId, ["u2", "u5"]);

      expect(captainIds()).toEqual(["u2", "u5"]);
      expect(service.getCaptainPhase(roomId)).toBeUndefined();
      // 팀장 2명을 뺀 6명이 픽 대상
      expect(service.getDraftState(roomId)?.availablePlayers).toHaveLength(6);
    });

    it("방장이 아니면 지명할 수 없고, 인원이 안 맞아도 거부한다", async () => {
      prisma.room.findUnique.mockResolvedValue(room("MANUAL"));
      await service.startSnakeDraft(hostId, roomId);

      await expect(
        service.selectManualCaptains("u3", roomId, ["u2", "u5"]),
      ).rejects.toThrow("방장만");
      await expect(
        service.selectManualCaptains(hostId, roomId, ["u2", "u2"]),
      ).rejects.toThrow("2명");
      await expect(
        service.selectManualCaptains(hostId, roomId, ["u2", "ghost"]),
      ).rejects.toThrow("방에 있는 선수");
      // 거부된 뒤에도 단계는 살아 있어 다시 고를 수 있다
      expect(service.getCaptainPhase(roomId)).toBeDefined();
      expect(prisma.team.create).not.toHaveBeenCalled();
    });

    it("자원자가 모자라면 남은 자리를 편성 점수 상위로 채운다", async () => {
      prisma.room.findUnique.mockResolvedValue(room("VOLUNTEER"));
      const started: any = await service.startSnakeDraft(hostId, roomId);
      expect(started.captainSelectionPhase.timerEnd).toBeGreaterThan(
        Date.now(),
      );

      await service.toggleVolunteer("u1", roomId);
      // 마감 타이머가 부른 경우(hostId 없음)
      await service.finalizeVolunteers(null, roomId);

      // 자원자 u1 + 점수 최상위 u7
      expect(captainIds()).toEqual(["u1", "u7"]);
    });

    it("자원은 한 번 더 누르면 취소된다", async () => {
      prisma.room.findUnique.mockResolvedValue(room("VOLUNTEER"));
      await service.startSnakeDraft(hostId, roomId);

      expect(await service.toggleVolunteer("u1", roomId)).toEqual({
        volunteers: ["u1"],
      });
      expect(await service.toggleVolunteer("u1", roomId)).toEqual({
        volunteers: [],
      });
    });

    it("자원자가 넘치면 방장이 골라야 하고, 타이머는 대신 정하지 않는다", async () => {
      prisma.room.findUnique.mockResolvedValue(room("VOLUNTEER"));
      await service.startSnakeDraft(hostId, roomId);
      for (const id of ["u1", "u2", "u3"]) {
        await service.toggleVolunteer(id, roomId);
      }

      await expect(service.finalizeVolunteers(null, roomId)).rejects.toThrow(
        "2명을 골라야",
      );
      await expect(
        service.finalizeVolunteers(hostId, roomId, ["u1", "u6"]),
      ).rejects.toThrow("자원한 사람");
      expect(prisma.team.create).not.toHaveBeenCalled();

      await service.finalizeVolunteers(hostId, roomId, ["u3", "u1"]);
      expect(captainIds()).toEqual(["u3", "u1"]);
    });

    it("게임 종료로 상태를 지우면 선정 단계도 함께 사라진다", async () => {
      prisma.room.findUnique.mockResolvedValue(room("MANUAL"));
      await service.startSnakeDraft(hostId, roomId);

      service.clearDraftState(roomId);

      expect(service.getCaptainPhase(roomId)).toBeUndefined();
      await expect(
        service.selectManualCaptains(hostId, roomId, ["u2", "u5"]),
      ).rejects.toThrow();
    });
  });

  it("드래프트 완료는 디스코드 팀 이동을 기다리지 않는다", async () => {
    // 이동을 기다리면 완료 알림·역할 선택이 디스코드가 느린 만큼 늦는다.
    prisma.room.update.mockResolvedValue({});
    discordVoice.handleTeamAssignment.mockReturnValue(new Promise(() => {}));

    await service.completeDraft("room-1");

    expect(discordVoice.queueTeamAssignment).toHaveBeenCalledWith("room-1");
    expect(discordVoice.handleTeamAssignment).not.toHaveBeenCalled();
  });
});

describe("팀 인원과 픽 순서 추첨", () => {
  const service = new SnakeDraftService({} as any, {} as any);

  it("배그 4인 스쿼드는 팀당 3픽 — 롤보다 한 번 적다", () => {
    // 캡틴을 뺀 나머지가 픽 대상이다. 5인 하드코딩을 그대로 두면
    // 4인 스쿼드에서 있지도 않은 4번째 자리를 뽑는다.
    const lol = (service as any).generatePickOrder(["T1", "T2"], 2, 5);
    const pubg = (service as any).generatePickOrder(["T1", "T2"], 2, 4);
    expect(lol).toHaveLength(8); // 4픽 × 2팀
    expect(pubg).toHaveLength(6); // 3픽 × 2팀
  });

  it("픽 순서 추첨은 주장 순서를 그대로 쓰지 않는다", () => {
    // 티어 우선으로 주장을 뽑으면 가장 센 주장이 첫 픽까지 가져가 이점이 두 번 쌓인다.
    // 셔플이 실제로 섞는지(항등 순열만 나오지 않는지) 확인한다.
    const teamIds = Array.from({ length: 8 }, (_, i) => `T${i + 1}`);
    const shuffles = new Set(
      Array.from({ length: 20 }, () =>
        (service as any).shuffle(teamIds).join(","),
      ),
    );
    expect(shuffles.size).toBeGreaterThan(1);
  });

  it("셔플은 원소를 잃거나 만들지 않는다", () => {
    const teamIds = ["A", "B", "C", "D", "E"];
    const shuffled = (service as any).shuffle(teamIds);
    expect([...shuffled].sort()).toEqual([...teamIds].sort());
    expect(teamIds).toEqual(["A", "B", "C", "D", "E"]);
  });
  it("배그 방의 「등록 점수 기준」 팀장은 편성 점수 상위 순이고, 점수 없는 사람은 뒤로 간다", async () => {
    // 예전에는 롤 계정만 봐서 배그 방에서는 전원 동점이었다(점수와 무관하게 뽑혔다)
    const player = (id: string, nexusScore: number | null) => ({
      id,
      userId: id,
      user: {
        username: id,
        riotAccounts: [],
        pubgAccounts: nexusScore === null ? [] : [{ nexusScore }],
      },
    });
    const captains = await (service as any).selectCaptains(
      [
        player("none", null),
        player("low", 30),
        player("top", 90),
        player("mid", 60),
      ],
      2,
      "TIER",
      "PUBG",
    );
    expect(captains.map((c: any) => c.userId)).toEqual(["top", "mid"]);
  });
});

describe("티어 드래프트 순서", () => {
  it("점수순 선수를 팀 수만큼씩 묶는다", () => {
    expect(splitTierGroups(["a", "b", "c", "d", "e", "f"], 2)).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
    ]);
  });

  it("묶음마다 시작을 한 칸씩 민다 (1234 → 2341 → 3412)", () => {
    expect(tierDraftPickOrder(["1", "2", "3", "4"], 3).join("")).toBe(
      "123423413412",
    );
  });

  it("2팀이면 묶음마다 먼저 고르는 팀이 번갈아 바뀐다", () => {
    expect(tierDraftPickOrder(["A", "B"], 3).join("")).toBe("ABBAAB");
  });
});
