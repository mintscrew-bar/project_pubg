import "reflect-metadata";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { RoomStatus, TeamMode } from "@nexus/database";
import { RoomGateway } from "./room.gateway";

/**
 * start-game 의 되돌리기는 "이 호출이 방을 시작시킨 뒤" 실패했을 때만 돈다.
 *
 * 예전에는 실패 원인을 가리지 않고 "방이 WAITING 이 아니면 WAITING 으로 되돌린다"
 * 였다. 그래서 방장이 아닌 아무 회원이 start-game 을 보내거나(권한 없음으로 실패),
 * 방장이 진행 중에 한 번 더 누르면(이미 시작됨으로 실패) 진행 중인 방의 팀·픽·
 * 입찰이 지워지고 대기실로 돌아갔다 (2026-12 보안 점검 H3).
 */
function makeGateway(over: { startGame: jest.Mock; teamMode?: TeamMode }) {
  const roomService = {
    startGame: over.startGame,
    // 진행 중인 방 — 예전 코드라면 이 상태만 보고 되돌렸다.
    getRoomById: jest.fn().mockResolvedValue({
      id: "room-1",
      hostId: "host-1",
      status: RoomStatus.DRAFT,
      teamMode: over.teamMode ?? TeamMode.SNAKE_DRAFT,
    }),
    rollbackToWaiting: jest.fn().mockResolvedValue(undefined),
  };
  const snakeDraftService = {
    startSnakeDraft: jest.fn(),
    clearDraftState: jest.fn(),
  };
  const auctionService = { clearAuctionState: jest.fn() };
  const shutdownService = { isShuttingDown: jest.fn().mockReturnValue(false) };

  // 생성자 인자 순서: roomService, authService, snakeDraftService,
  // snakeDraftGateway, shutdownService, auctionService, ...
  const deps = Array(12).fill({}) as any[];
  deps[0] = roomService;
  deps[2] = snakeDraftService;
  deps[4] = shutdownService;
  deps[5] = auctionService;
  const gateway = new (RoomGateway as any)(...deps) as RoomGateway;
  (gateway as any).server = { to: jest.fn(() => ({ emit: jest.fn() })) };
  return { gateway, roomService, snakeDraftService, auctionService };
}

const socket = (userId: string) => ({ id: `sock-${userId}`, userId }) as any;

describe("start-game 되돌리기 조건", () => {
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  beforeEach(() => {
    // 실패 경로는 일부러 console.error 를 남긴다 — 테스트 출력만 조용히.
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it("방장 아닌 사람의 start-game 은 롤백을 부르지 않는다", async () => {
    const { gateway, roomService, snakeDraftService, auctionService } =
      makeGateway({
        startGame: jest
          .fn()
          .mockRejectedValue(
            new ForbiddenException("방장만 내전을 시작할 수 있습니다."),
          ),
      });

    const result = await gateway.handleStartGame(socket("intruder"), {
      roomId: "room-1",
    });

    expect(result).toMatchObject({
      error: "방장만 내전을 시작할 수 있습니다.",
    });
    expect(roomService.rollbackToWaiting).not.toHaveBeenCalled();
    // 진행 중인 드래프트·경매의 메모리 상태도 건드리지 않는다.
    expect(snakeDraftService.clearDraftState).not.toHaveBeenCalled();
    expect(auctionService.clearAuctionState).not.toHaveBeenCalled();
  });

  it("이미 시작된 방에서 다시 눌러도 롤백하지 않는다", async () => {
    const { gateway, roomService, snakeDraftService, auctionService } =
      makeGateway({
        startGame: jest
          .fn()
          .mockRejectedValue(new BadRequestException("이미 시작된 방입니다.")),
      });

    const result = await gateway.handleStartGame(socket("host-1"), {
      roomId: "room-1",
    });

    expect(result).toMatchObject({ error: "이미 시작된 방입니다." });
    expect(roomService.rollbackToWaiting).not.toHaveBeenCalled();
    expect(snakeDraftService.clearDraftState).not.toHaveBeenCalled();
    expect(auctionService.clearAuctionState).not.toHaveBeenCalled();
  });

  it("이 호출이 방을 시작시킨 뒤 드래프트 초기화가 실패하면 대기실로 되돌린다", async () => {
    // 기존 정상 흐름의 되돌리기는 그대로여야 한다.
    const { gateway, roomService, snakeDraftService, auctionService } =
      makeGateway({
        startGame: jest.fn().mockResolvedValue({
          success: true,
          roomId: "room-1",
          teamMode: TeamMode.SNAKE_DRAFT,
        }),
      });
    snakeDraftService.startSnakeDraft.mockRejectedValue(
      new Error("드래프트 초기화 실패"),
    );

    const result = await gateway.handleStartGame(socket("host-1"), {
      roomId: "room-1",
    });

    expect(result).toMatchObject({ error: "드래프트 초기화 실패" });
    expect(roomService.rollbackToWaiting).toHaveBeenCalledWith("room-1");
    expect(snakeDraftService.clearDraftState).toHaveBeenCalledWith("room-1");
    expect(auctionService.clearAuctionState).toHaveBeenCalledWith("room-1");
  });

  it("「이미 시작 처리 중」으로 돌려보낸 요청은 남이 건 잠금을 풀지 않는다", async () => {
    // 첫 요청이 startGame 안에서 멈춰 있는 동안 두 번째 요청이 들어온다.
    let releaseFirst!: (error: Error) => void;
    const startGame = jest.fn().mockReturnValue(
      new Promise((_resolve, reject) => {
        releaseFirst = reject;
      }),
    );
    const { gateway } = makeGateway({ startGame });
    const startingRooms = (gateway as any).startingRooms as Set<string>;

    const first = gateway.handleStartGame(socket("host-1"), {
      roomId: "room-1",
    });
    // 첫 요청이 잠금을 걸 때까지 마이크로태스크를 넘긴다.
    await Promise.resolve();
    expect(startingRooms.has("room-1")).toBe(true);

    const second = await gateway.handleStartGame(socket("intruder"), {
      roomId: "room-1",
    });
    expect(second).toEqual({
      error: "이미 시작 처리 중입니다. 잠시만 기다려주세요.",
    });
    // 두 번째 요청이 끝났어도 첫 요청의 잠금은 남아 있어야 한다.
    expect(startingRooms.has("room-1")).toBe(true);
    expect(startGame).toHaveBeenCalledTimes(1);

    // 첫 요청이 끝나면 자기 잠금은 스스로 푼다.
    releaseFirst(new BadRequestException("이미 시작된 방입니다."));
    await first;
    expect(startingRooms.has("room-1")).toBe(false);
  });
});
