import { BadRequestException } from "@nestjs/common";
import { AdminAction, MedalReason } from "@nexus/database";
import { AdminMatchEditService } from "./admin-match-edit.service";

/**
 * 관리자 내전 기록 정정(무효 매치 삭제·승패 수정).
 * 프리즈마·랭킹·메달은 가짜로 두고, "무엇을 지우고·회수하고·다시 계산하는지"만 본다.
 */
describe("AdminMatchEditService", () => {
  const baseMatch = {
    id: "m1",
    isInternal: true,
    status: "COMPLETED",
    roomId: "room-1",
    roomName: "테스트 방",
    round: 1,
    bracketRound: null,
    seriesId: null,
    riotMatchId: "KR_1",
    completedAt: new Date("2026-12-01T10:00:00Z"),
    teamAId: "team-a",
    teamBId: "team-b",
    teamAIdSnapshot: "team-a",
    teamBIdSnapshot: "team-b",
    teamAName: "A 팀",
    teamBName: "B 팀",
    winnerId: "team-a",
    winnerIdSnapshot: "team-a",
    winnerName: "A 팀",
    series: null,
  };

  const roster = [
    { userId: "a1", teamSlot: "A" },
    { userId: "a2", teamSlot: "A" },
    { userId: "b1", teamSlot: "B" },
    { userId: "b2", teamSlot: "B" },
  ];

  let prisma: any;
  let ranking: any;
  let matchMedals: any;
  let medalService: any;
  let tasks: any;
  let service: AdminMatchEditService;

  const setup = (match: Record<string, unknown> = {}) => {
    prisma = {
      match: {
        findUnique: jest.fn().mockResolvedValue({ ...baseMatch, ...match }),
        count: jest.fn().mockResolvedValue(0),
        delete: jest.fn(),
        update: jest.fn(),
      },
      matchSeries: { update: jest.fn() },
      matchRosterSnapshot: { findMany: jest.fn().mockResolvedValue(roster) },
      userReport: { updateMany: jest.fn() },
      adminAuditLog: { create: jest.fn() },
      medalMatchVoid: { findUnique: jest.fn().mockResolvedValue(null) },
      medalLedger: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (fn: (tx: any) => unknown) => fn(prisma)),
    };
    ranking = { updateRanking: jest.fn() };
    matchMedals = {
      voidMatch: jest.fn().mockResolvedValue({ clawed: 40, rows: 4 }),
      settleMatch: jest.fn().mockResolvedValue({ granted: 20 }),
    };
    medalService = {
      record: jest.fn().mockResolvedValue({ duplicated: false }),
    };
    tasks = { runMatchStatsCompute: jest.fn() };
    service = new AdminMatchEditService(
      prisma,
      ranking,
      matchMedals,
      medalService,
      tasks,
    );
  };

  describe("매치 삭제", () => {
    it("메달을 무효 처리해 회수하고, 매치를 지운 뒤 참가자 전적을 다시 계산한다", async () => {
      setup();

      const result = await service.deleteMatch("m1", "admin-1", "테스트 방");

      expect(matchMedals.voidMatch).toHaveBeenCalledWith(
        "m1",
        "admin-1",
        "[매치 삭제] 테스트 방",
      );
      expect(prisma.userReport.updateMany).toHaveBeenCalledWith({
        where: { matchId: "m1" },
        data: { matchId: null },
      });
      expect(prisma.match.delete).toHaveBeenCalledWith({ where: { id: "m1" } });
      expect(prisma.adminAuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: AdminAction.MATCH_DELETE,
            targetId: "m1",
          }),
        }),
      );
      // 참가자 4명 모두 랭킹·챔피언 통계를 다시 계산한다
      expect(ranking.updateRanking).toHaveBeenCalledTimes(4);
      expect(tasks.runMatchStatsCompute).toHaveBeenCalledTimes(4);
      expect(result).toEqual({ ok: true, medalClawed: 40, affectedUsers: 4 });
    });

    it("승자가 이미 다음 라운드에 올라가 있으면 막는다", async () => {
      setup();
      prisma.match.count.mockResolvedValue(1);

      await expect(service.deleteMatch("m1", "admin-1", "x")).rejects.toThrow(
        "다음 라운드",
      );
      expect(prisma.match.delete).not.toHaveBeenCalled();
      expect(matchMedals.voidMatch).not.toHaveBeenCalled();
    });

    it("다전제 세트는 막는다", async () => {
      setup({ seriesId: "s1", series: { id: "s1", bestOf: 3 } });

      await expect(service.deleteMatch("m1", "admin-1", "x")).rejects.toThrow(
        BadRequestException,
      );
    });

    it("외부(랭크) 매치는 찾을 수 없다고 한다", async () => {
      setup({ isInternal: false });

      await expect(service.deleteMatch("m1", "admin-1", "x")).rejects.toThrow(
        "게임 기록을 찾을 수 없습니다",
      );
    });
  });

  describe("승패 수정", () => {
    it("이긴 팀을 바꾸고, 잘못 받은 승리 메달은 회수하고 새 승자는 정산으로 받는다", async () => {
      setup();
      // A 팀 두 명이 승리 메달 10개씩 받아 둔 상태
      prisma.medalLedger.findMany.mockResolvedValue([
        { userId: "a1", amount: 10, reason: MedalReason.MATCH_WIN },
        { userId: "a2", amount: 10, reason: MedalReason.MATCH_WIN },
      ]);

      const result = await service.changeWinner("m1", "B", "admin-1", "반대");

      expect(prisma.match.update).toHaveBeenCalledWith({
        where: { id: "m1" },
        data: {
          winnerId: "team-b",
          winnerIdSnapshot: "team-b",
          winnerName: "B 팀",
        },
      });
      // A 팀 승리 메달 회수 (마이너스 허용)
      const clawbacks = medalService.record.mock.calls.map((c: any[]) => c[0]);
      expect(clawbacks).toEqual([
        expect.objectContaining({
          userId: "a1",
          amount: -10,
          reason: MedalReason.MATCH_VOID,
          allowNegative: true,
        }),
        expect.objectContaining({
          userId: "a2",
          amount: -10,
          reason: MedalReason.MATCH_VOID,
          allowNegative: true,
        }),
      ]);
      // B 팀은 받은 적이 없으니 정상 정산으로 받는다
      expect(matchMedals.settleMatch).toHaveBeenCalledWith("m1");
      expect(result).toEqual(
        expect.objectContaining({
          winnerName: "B 팀",
          medalClawed: 20,
          medalGranted: 20,
        }),
      );
      expect(ranking.updateRanking).toHaveBeenCalledTimes(4);
    });

    it("한 번 회수됐던 승자에게는 원래 받았던 만큼 돌려준다 (되돌리기)", async () => {
      // A→B 로 고쳤다가 다시 A 로 되돌리는 경우: A 팀은 지급 10, 회수 -10 으로 순액 0
      setup({
        winnerId: "team-b",
        winnerIdSnapshot: "team-b",
        winnerName: "B 팀",
      });
      prisma.medalLedger.findMany.mockResolvedValue([
        { userId: "a1", amount: 10, reason: MedalReason.MATCH_WIN },
        { userId: "a1", amount: -10, reason: MedalReason.MATCH_VOID },
        { userId: "b1", amount: 10, reason: MedalReason.MATCH_WIN },
      ]);

      await service.changeWinner("m1", "A", "admin-1", "되돌림");

      const calls = medalService.record.mock.calls.map((c: any[]) => c[0]);
      expect(calls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId: "a1",
            amount: 10,
            reason: MedalReason.MATCH_WIN,
          }),
          expect.objectContaining({
            userId: "b1",
            amount: -10,
            reason: MedalReason.MATCH_VOID,
          }),
        ]),
      );
    });

    it("메달 무효 처리된 판은 메달을 건드리지 않는다", async () => {
      setup();
      prisma.medalMatchVoid.findUnique.mockResolvedValue({ matchId: "m1" });

      await service.changeWinner("m1", "B", "admin-1", "x");

      expect(medalService.record).not.toHaveBeenCalled();
      expect(matchMedals.settleMatch).not.toHaveBeenCalled();
    });

    it("이미 그 팀이 이긴 것으로 돼 있으면 막는다", async () => {
      setup();

      await expect(
        service.changeWinner("m1", "A", "admin-1", "x"),
      ).rejects.toThrow("이미 그 팀이");
      expect(prisma.match.update).not.toHaveBeenCalled();
    });

    it("끝나지 않은 경기는 막는다", async () => {
      setup({ status: "IN_PROGRESS" });

      await expect(
        service.changeWinner("m1", "B", "admin-1", "x"),
      ).rejects.toThrow("끝난 경기만");
    });
  });
});
