import {
  hasRosterMajority,
  isRiotCustomGame,
  MatchDataCollectionService,
} from "./match-data-collection.service";

describe("isRiotCustomGame", () => {
  it("accepts the standard custom queue", () => {
    expect(
      isRiotCustomGame({
        info: { queueId: 0, gameType: "MATCHED_GAME" },
      } as never),
    ).toBe(true);
  });

  it("accepts a manually created custom lobby with an unknown queue", () => {
    expect(
      isRiotCustomGame({
        info: { queueId: 9999, gameType: "CUSTOM_GAME" },
      } as never),
    ).toBe(true);
  });

  it("rejects an unrelated matched game", () => {
    expect(
      isRiotCustomGame({
        info: { queueId: 490, gameType: "MATCHED_GAME" },
      } as never),
    ).toBe(false);
  });
});

describe("MatchDataCollectionService", () => {
  const createService = (
    match: Record<string, jest.Mock>,
    riot = {},
    riotMatchCache: Record<string, jest.Mock> = {},
    spectator?: Record<string, jest.Mock>,
  ) =>
    new MatchDataCollectionService(
      {
        // 이미 받아 둔 Riot 매치 캐시 — 기본은 비어 있어 Riot API 로 찾는다
        riotMatchCache: {
          findMany: jest.fn().mockResolvedValue([]),
          findUnique: jest.fn().mockResolvedValue(null),
          ...riotMatchCache,
        },
        match: {
          findMany: jest.fn().mockResolvedValue([]),
          // 크로스레퍼런스가 저장 직전 "이미 다른 매치가 가져간 Riot 게임인지"를
          // 확인한다. 기본은 미할당(null).
          findFirst: jest.fn().mockResolvedValue(null),
          // 수집 불가로 제외된 건수 로깅용
          count: jest.fn().mockResolvedValue(0),
          ...match,
        },
      } as never,
      riot as never,
      undefined,
      undefined,
      spectator as never,
    );

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("collectPendingMatches", () => {
    it("수동 사설방은 경기 당일(24시간) 판만 다시 찾는다", async () => {
      // 수동 사설방도 Riot 에 늦게 올라올 뿐 크로스레퍼런스로 찾을 수 있다.
      // 다만 오래된 판까지 계속 보면 Riot 예산만 쓰므로 최근 판으로 묶는다.
      const findMany = jest.fn().mockResolvedValue([]);
      const service = createService({ findMany });
      const now = Date.now();
      jest.spyOn(Date, "now").mockReturnValue(now);

      await service.collectPendingMatches();

      const where = findMany.mock.calls[0][0].where;
      expect(where.OR).toEqual([
        { tournamentCode: { not: null } },
        { riotMatchId: { not: null } },
        // 경기 중 관전으로 게임 ID 를 잡아 둔 판은 기간 제한 없이
        { spectatorGameId: { not: null } },
        { completedAt: { gte: new Date(now - 24 * 60 * 60 * 1000) } },
      ]);
    });

    /** 시도 이력이 없는(=백오프 대상 아님) 매치 */
    const fresh = (
      id: string,
      tournamentCode: string | null,
      riotMatchId: string | null,
    ) => ({
      id,
      tournamentCode,
      riotMatchId,
      collectAttempts: 0,
      lastCollectAttemptAt: null,
    });

    const immediateTimers = () =>
      jest.spyOn(global, "setTimeout").mockImplementation(((
        callback: () => void,
      ) => {
        callback();
        return 0;
      }) as typeof setTimeout);

    it("retries every completed internal match whose data was not collected", async () => {
      const findMany = jest
        .fn()
        .mockResolvedValue([
          fresh("tournament", "code", null),
          fresh("known", "code", "KR_1"),
          fresh("crossref", null, null),
        ]);
      const update = jest.fn().mockResolvedValue(undefined);
      const service = createService({ findMany, update });
      const tournamentSpy = jest
        .spyOn(service, "collectMatchData")
        .mockResolvedValue();
      const crossrefSpy = jest
        .spyOn(service, "collectMatchDataByPuuidCrossref")
        .mockResolvedValue();
      immediateTimers();

      await service.collectPendingMatches();

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: "COMPLETED",
            isInternal: true,
            // 아직 못 걷은 판 + 결과창으로만 채운 판(Riot 기록으로 덮어쓰려고)
            AND: [{ OR: [{ dataCollected: false }, { dataSource: "client" }] }],
            collectAttempts: { lt: 10 },
            // 수동 사설방은 최근 판만 (위 테스트 참고)
            OR: expect.arrayContaining([
              { tournamentCode: { not: null } },
              { riotMatchId: { not: null } },
            ]),
          },
        }),
      );
      expect(tournamentSpy).toHaveBeenCalledWith("tournament");
      // 주기 수집기는 메모리 재시도를 걸지 않는다 — 다음 주기에 백오프로 다시 본다
      expect(crossrefSpy).toHaveBeenCalledWith("known", 1, {
        scheduleRetries: false,
      });
      expect(crossrefSpy).toHaveBeenCalledWith("crossref", 1, {
        scheduleRetries: false,
      });
    });

    it("시도 횟수를 기록해 다음 백오프 간격을 늘린다", async () => {
      const findMany = jest
        .fn()
        .mockResolvedValue([fresh("crossref", null, null)]);
      const update = jest.fn().mockResolvedValue(undefined);
      const service = createService({ findMany, update });
      jest
        .spyOn(service, "collectMatchDataByPuuidCrossref")
        .mockResolvedValue();
      immediateTimers();

      await service.collectPendingMatches();

      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "crossref" },
          data: expect.objectContaining({
            collectAttempts: { increment: 1 },
          }),
        }),
      );
    });

    it("백오프가 남은 매치는 건너뛰고 다른 매치를 처리한다", async () => {
      const now = Date.now();
      const findMany = jest.fn().mockResolvedValue([
        // 5분 전에 1회 실패 → 백오프 15분이 아직 안 지났다
        {
          id: "backing-off",
          tournamentCode: null,
          riotMatchId: null,
          collectAttempts: 1,
          lastCollectAttemptAt: new Date(now - 5 * 60 * 1000),
        },
        // 1시간 전에 1회 실패 → 백오프 경과
        {
          id: "ready",
          tournamentCode: null,
          riotMatchId: null,
          collectAttempts: 1,
          lastCollectAttemptAt: new Date(now - 60 * 60 * 1000),
        },
      ]);
      const update = jest.fn().mockResolvedValue(undefined);
      const service = createService({ findMany, update });
      const crossrefSpy = jest
        .spyOn(service, "collectMatchDataByPuuidCrossref")
        .mockResolvedValue();
      immediateTimers();

      await service.collectPendingMatches();

      // 계속 실패하던 매치가 슬롯을 독점하지 않는다.
      expect(crossrefSpy).not.toHaveBeenCalledWith(
        "backing-off",
        expect.anything(),
        expect.anything(),
      );
      expect(crossrefSpy).toHaveBeenCalledWith("ready", 1, {
        scheduleRetries: false,
      });
    });
  });

  describe("collectMatchDataByPuuidCrossref", () => {
    it("discovers manual custom lobbies without a queue filter", async () => {
      const completedAt = new Date("2026-07-13T10:00:00.000Z");
      const storedMatch = {
        id: "match-manual",
        riotMatchId: null,
        teamAId: "a",
        teamBId: "b",
        startedAt: new Date("2026-07-13T09:30:00.000Z"),
        completedAt,
        teamA: {
          id: "a",
          members: [
            {
              userId: "user-a",
              user: { riotAccounts: [{ puuid: "puuid-a" }] },
            },
          ],
        },
        teamB: {
          id: "b",
          members: [
            {
              userId: "user-b",
              user: { riotAccounts: [{ puuid: "puuid-b" }] },
            },
          ],
        },
      };
      const candidateData = {
        info: {
          queueId: 9999,
          gameType: "CUSTOM_GAME",
          gameEndTimestamp: completedAt.getTime(),
          participants: [
            { puuid: "puuid-a", teamId: 100 },
            { puuid: "puuid-b", teamId: 200 },
          ],
        },
      };
      const findUnique = jest.fn().mockResolvedValue(storedMatch);
      const update = jest.fn().mockResolvedValue(undefined);
      const getMatchIdsByPuuid = jest.fn().mockResolvedValue(["KR_999"]);
      const getMatchById = jest.fn().mockResolvedValue(candidateData);
      const service = createService(
        { findUnique, update },
        { getMatchIdsByPuuid, getMatchById },
      );
      const saveSpy = jest
        .spyOn(service as never, "saveMatchData" as never)
        .mockResolvedValue(undefined as never);

      await service.collectMatchDataByPuuidCrossref("match-manual");

      expect(getMatchIdsByPuuid).toHaveBeenCalledWith(
        expect.any(String),
        0,
        20,
        undefined,
        undefined,
        3,
        expect.any(Number),
        expect.any(Number),
        "background",
      );
      expect(update).not.toHaveBeenCalled();
      expect(saveSpy).toHaveBeenCalledWith(
        "match-manual",
        storedMatch,
        candidateData,
        "KR_999",
      );
    });

    it("연속 내전에서는 종료 시각이 가장 가까운 경기를 고른다", async () => {
      // 같은 팀이 연달아 2판을 했다. 두 판 모두 같은 10명 / 커스텀 / 시간 허용치(±2h)
      // 안이라 둘 다 "유효"하다. 먼저 나온 후보를 그냥 쓰면 뒤 경기를 앞 대진에
      // 연결하게 되므로, 종료 시각이 가까운 쪽을 골라야 한다.
      const completedAt = new Date("2026-07-13T10:00:00.000Z");
      const member = (userId: string, puuid: string) => ({
        userId,
        user: { riotAccounts: [{ puuid }] },
      });
      const storedMatch = {
        id: "match-first-game",
        riotMatchId: null,
        teamAId: "a",
        teamBId: "b",
        startedAt: new Date("2026-07-13T09:30:00.000Z"),
        completedAt,
        teamA: { id: "a", members: [member("user-a", "puuid-a")] },
        teamB: { id: "b", members: [member("user-b", "puuid-b")] },
      };
      const game = (endMs: number) => ({
        info: {
          queueId: 0,
          gameType: "CUSTOM_GAME",
          gameEndTimestamp: endMs,
          participants: [
            { puuid: "puuid-a", teamId: 100 },
            { puuid: "puuid-b", teamId: 200 },
          ],
        },
      });
      // Riot 최신 목록은 뒷 경기(KR_SECOND)가 먼저 나온다.
      const secondGame = game(completedAt.getTime() + 40 * 60 * 1000); // 40분 뒤
      const firstGame = game(completedAt.getTime()); // 대진과 동일 시각

      const findUnique = jest.fn().mockResolvedValue(storedMatch);
      const update = jest.fn().mockResolvedValue(undefined);
      const getMatchIdsByPuuid = jest
        .fn()
        .mockResolvedValue(["KR_SECOND", "KR_FIRST"]);
      const getMatchById = jest.fn(async (id: string) =>
        id === "KR_SECOND" ? secondGame : firstGame,
      );
      const service = createService(
        { findUnique, update },
        { getMatchIdsByPuuid, getMatchById },
      );
      const saveSpy = jest
        .spyOn(service as never, "saveMatchData" as never)
        .mockResolvedValue(undefined as never);

      await service.collectMatchDataByPuuidCrossref("match-first-game");

      expect(update).not.toHaveBeenCalled();
      expect(saveSpy).toHaveBeenCalledWith(
        "match-first-game",
        storedMatch,
        firstGame,
        "KR_FIRST",
      );
    });

    it("멤버별 Riot 인덱싱이 다르면 모든 목록에서 현재 경기를 찾는다", async () => {
      const completedAt = new Date("2026-07-13T10:00:00.000Z");
      const member = (userId: string, puuid: string) => ({
        userId,
        user: { riotAccounts: [{ puuid }] },
      });
      const storedMatch = {
        id: "match-index-lag",
        riotMatchId: null,
        teamAId: "a",
        teamBId: "b",
        startedAt: new Date("2026-07-13T09:30:00.000Z"),
        completedAt,
        teamA: { id: "a", members: [member("user-a", "puuid-a")] },
        teamB: { id: "b", members: [member("user-b", "puuid-b")] },
      };
      const game = (endMs: number) => ({
        info: {
          queueId: 0,
          gameType: "CUSTOM_GAME",
          gameEndTimestamp: endMs,
          participants: [
            { puuid: "puuid-a", teamId: 100 },
            { puuid: "puuid-b", teamId: 200 },
          ],
        },
      });
      const previousGame = game(completedAt.getTime() - 40 * 60 * 1000);
      const currentGame = game(completedAt.getTime());
      const findUnique = jest.fn().mockResolvedValue(storedMatch);
      const update = jest.fn().mockResolvedValue(undefined);
      // 첫 멤버에게는 이전 경기만 인덱싱됐지만 두 번째 멤버에게는 현재 경기도 보인다.
      const getMatchIdsByPuuid = jest
        .fn()
        .mockResolvedValueOnce(["KR_PREVIOUS"])
        .mockResolvedValueOnce(["KR_CURRENT", "KR_PREVIOUS"]);
      const getMatchById = jest.fn(async (id: string) =>
        id === "KR_CURRENT" ? currentGame : previousGame,
      );
      const service = createService(
        { findUnique, update },
        { getMatchIdsByPuuid, getMatchById },
      );
      const saveSpy = jest
        .spyOn(service as never, "saveMatchData" as never)
        .mockResolvedValue(undefined as never);

      await service.collectMatchDataByPuuidCrossref("match-index-lag");

      expect(getMatchIdsByPuuid).toHaveBeenCalledTimes(2);
      expect(getMatchById).toHaveBeenCalledTimes(2);
      expect(update).not.toHaveBeenCalled();
      expect(saveSpy).toHaveBeenCalledWith(
        "match-index-lag",
        storedMatch,
        currentGame,
        "KR_CURRENT",
      );
    });

    it("여러 멤버 목록의 동일 후보는 상세를 한 번만 조회한다", async () => {
      const completedAt = new Date("2026-07-13T10:00:00.000Z");
      const member = (userId: string, puuid: string) => ({
        userId,
        user: { riotAccounts: [{ puuid }] },
      });
      const storedMatch = {
        id: "match-early-exit",
        riotMatchId: null,
        teamAId: "a",
        teamBId: "b",
        startedAt: new Date("2026-07-13T09:30:00.000Z"),
        completedAt,
        teamA: {
          id: "a",
          members: [
            member("user-a1", "puuid-a1"),
            member("user-a2", "puuid-a2"),
          ],
        },
        teamB: {
          id: "b",
          members: [
            member("user-b1", "puuid-b1"),
            member("user-b2", "puuid-b2"),
          ],
        },
      };
      // 4명 전원이 참가한 정상 커스텀 게임 → 첫 후보에서 검증 통과해야 한다.
      const candidateData = {
        info: {
          queueId: 0,
          gameType: "CUSTOM_GAME",
          gameEndTimestamp: completedAt.getTime(),
          participants: [
            { puuid: "puuid-a1", teamId: 100 },
            { puuid: "puuid-a2", teamId: 100 },
            { puuid: "puuid-b1", teamId: 200 },
            { puuid: "puuid-b2", teamId: 200 },
          ],
        },
      };
      const findUnique = jest.fn().mockResolvedValue(storedMatch);
      const update = jest.fn().mockResolvedValue(undefined);
      const getMatchIdsByPuuid = jest.fn().mockResolvedValue(["KR_777"]);
      const getMatchById = jest.fn().mockResolvedValue(candidateData);
      const service = createService(
        { findUnique, update },
        { getMatchIdsByPuuid, getMatchById },
      );
      const saveSpy = jest
        .spyOn(service as never, "saveMatchData" as never)
        .mockResolvedValue(undefined as never);

      await service.collectMatchDataByPuuidCrossref("match-early-exit");

      // 인덱싱 지연을 보완하기 위해 모든 샘플 멤버의 목록을 확인한다.
      expect(getMatchIdsByPuuid).toHaveBeenCalledTimes(4);
      // 동일한 매치 ID의 상세는 중복 조회하지 않는다.
      expect(getMatchById).toHaveBeenCalledTimes(1);
      expect(update).not.toHaveBeenCalled();
      expect(saveSpy).toHaveBeenCalledWith(
        "match-early-exit",
        storedMatch,
        candidateData,
        "KR_777",
      );
    });

    it("첫 멤버에게서 못 찾으면 다음 멤버로 넘어간다", async () => {
      const completedAt = new Date("2026-07-13T10:00:00.000Z");
      const member = (userId: string, puuid: string) => ({
        userId,
        user: { riotAccounts: [{ puuid }] },
      });
      const storedMatch = {
        id: "match-fallback",
        riotMatchId: null,
        teamAId: "a",
        teamBId: "b",
        startedAt: new Date("2026-07-13T09:30:00.000Z"),
        completedAt,
        teamA: { id: "a", members: [member("user-a", "puuid-a")] },
        teamB: { id: "b", members: [member("user-b", "puuid-b")] },
      };
      const validData = {
        info: {
          queueId: 0,
          gameType: "CUSTOM_GAME",
          gameEndTimestamp: completedAt.getTime(),
          participants: [
            { puuid: "puuid-a", teamId: 100 },
            { puuid: "puuid-b", teamId: 200 },
          ],
        },
      };
      const findUnique = jest.fn().mockResolvedValue(storedMatch);
      const update = jest.fn().mockResolvedValue(undefined);
      // 첫 멤버(puuid-a)의 목록은 Riot 인덱싱 지연으로 비어 있다.
      const getMatchIdsByPuuid = jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(["KR_888"]);
      const getMatchById = jest.fn().mockResolvedValue(validData);
      const service = createService(
        { findUnique, update },
        { getMatchIdsByPuuid, getMatchById },
      );
      const saveSpy = jest
        .spyOn(service as never, "saveMatchData" as never)
        .mockResolvedValue(undefined as never);

      await service.collectMatchDataByPuuidCrossref("match-fallback");

      // 첫 멤버가 빈손이어도 두 번째 멤버로 폴백해 복구한다.
      expect(getMatchIdsByPuuid).toHaveBeenCalledTimes(2);
      expect(update).not.toHaveBeenCalled();
      expect(saveSpy).toHaveBeenCalledWith(
        "match-fallback",
        storedMatch,
        validData,
        "KR_888",
      );
    });

    describe("경기 중 관전으로 잡아 둔 게임 ID", () => {
      const member = (userId: string, puuid: string) => ({
        userId,
        user: { riotAccounts: [{ puuid }] },
      });
      const completedAt = new Date("2026-07-13T10:00:00.000Z");
      const baseMatch = {
        riotMatchId: null,
        teamAId: "a",
        teamBId: "b",
        startedAt: new Date("2026-07-13T09:30:00.000Z"),
        completedAt,
        teamA: { id: "a", members: [member("user-a", "puuid-a")] },
        teamB: { id: "b", members: [member("user-b", "puuid-b")] },
      };
      const gameData = (blue: string, red: string) => ({
        info: {
          queueId: 0,
          gameType: "CUSTOM_GAME",
          gameEndTimestamp: completedAt.getTime() - 2 * 60 * 1000,
          participants: [
            { puuid: blue, teamId: 100 },
            { puuid: red, teamId: 200 },
          ],
        },
      });

      it("그 ID 로 바로 가져와 저장하고 참가자 목록은 뒤지지 않는다", async () => {
        const stored = { ...baseMatch, id: "m-live", spectatorGameId: "KR_42" };
        const getMatchIdsByPuuid = jest.fn();
        const getMatchById = jest
          .fn()
          .mockResolvedValue(gameData("puuid-a", "puuid-b"));
        const service = createService(
          { findUnique: jest.fn().mockResolvedValue(stored) },
          { getMatchIdsByPuuid, getMatchById },
        );
        const saveSpy = jest
          .spyOn(service as never, "saveMatchData" as never)
          .mockResolvedValue(undefined as never);

        await service.collectMatchDataByPuuidCrossref("m-live");

        expect(getMatchById).toHaveBeenCalledWith(
          "KR_42",
          3,
          "background",
          expect.anything(),
        );
        expect(getMatchIdsByPuuid).not.toHaveBeenCalled();
        expect(saveSpy).toHaveBeenCalledWith(
          "m-live",
          stored,
          gameData("puuid-a", "puuid-b"),
          "KR_42",
        );
      });

      it("Riot 에 아직 안 올라왔으면 참가자 대조 없이 재시도를 건다", async () => {
        const stored = { ...baseMatch, id: "m-wait", spectatorGameId: "KR_43" };
        const getMatchIdsByPuuid = jest.fn();
        const service = createService(
          { findUnique: jest.fn().mockResolvedValue(stored) },
          {
            getMatchIdsByPuuid,
            getMatchById: jest.fn().mockResolvedValue(null),
          },
        );
        const timerSpy = jest
          .spyOn(global, "setTimeout")
          .mockReturnValue(0 as never);

        await service.collectMatchDataByPuuidCrossref("m-wait");

        expect(getMatchIdsByPuuid).not.toHaveBeenCalled();
        expect(timerSpy).toHaveBeenCalledWith(
          expect.any(Function),
          2 * 60 * 1000,
        );
      });
    });

    describe("captureLiveGameIds", () => {
      const member = (userId: string, puuid: string) => ({
        userId,
        user: { riotAccounts: [{ puuid }] },
      });
      const liveMatch = {
        id: "m-progress",
        teamAId: "a",
        teamBId: "b",
        teamA: {
          id: "a",
          members: [member("a1", "p-a1"), member("a2", "p-a2")],
        },
        teamB: {
          id: "b",
          members: [member("b1", "p-b1"), member("b2", "p-b2")],
        },
        rosterSnapshots: [],
      };
      const activeGame = (overrides: Record<string, unknown> = {}) => ({
        gameId: 7777,
        platformId: "KR",
        gameType: "CUSTOM_GAME",
        gameQueueConfigId: 0,
        gameStartTime: 1_780_000_000_000,
        participants: ["p-a1", "p-a2", "p-b1", "p-b2"].map((puuid) => ({
          puuid,
        })),
        ...overrides,
      });

      it("진행 중인 내전의 커스텀 게임을 찾으면 Riot 매치 ID 로 저장한다", async () => {
        const update = jest.fn().mockResolvedValue(undefined);
        const getActiveGameByPUUID = jest.fn().mockResolvedValue(activeGame());
        const service = createService(
          { findMany: jest.fn().mockResolvedValue([liveMatch]), update },
          {},
          {},
          { getActiveGameByPUUID },
        );

        const captured = await service.captureLiveGameIds();

        expect(captured).toBe(1);
        expect(getActiveGameByPUUID).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledWith({
          where: { id: "m-progress" },
          data: {
            spectatorGameId: "KR_7777",
            liveStartedAt: new Date(1_780_000_000_000),
          },
        });
      });

      it("첫 사람이 다른 게임(솔랭)에 있으면 다음 사람을 본다", async () => {
        const update = jest.fn().mockResolvedValue(undefined);
        const getActiveGameByPUUID = jest
          .fn()
          .mockResolvedValueOnce(
            activeGame({
              gameType: "MATCHED_GAME",
              gameQueueConfigId: 420,
              gameId: 1,
            }),
          )
          .mockResolvedValueOnce(activeGame());
        const service = createService(
          { findMany: jest.fn().mockResolvedValue([liveMatch]), update },
          {},
          {},
          { getActiveGameByPUUID },
        );

        await service.captureLiveGameIds();

        expect(getActiveGameByPUUID).toHaveBeenCalledTimes(2);
        expect(update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ spectatorGameId: "KR_7777" }),
          }),
        );
      });

      it("참가자가 과반이 아니면(다른 사람들 커스텀) 저장하지 않는다", async () => {
        const update = jest.fn();
        const service = createService(
          { findMany: jest.fn().mockResolvedValue([liveMatch]), update },
          {},
          {},
          {
            getActiveGameByPUUID: jest.fn().mockResolvedValue(
              activeGame({
                participants: [{ puuid: "p-a1" }, { puuid: "stranger" }],
              }),
            ),
          },
        );

        expect(await service.captureLiveGameIds()).toBe(0);
        expect(update).not.toHaveBeenCalled();
      });

      it("진행 중인 내전이 없으면 관전 API 를 부르지 않는다", async () => {
        const getActiveGameByPUUID = jest.fn();
        const service = createService(
          { findMany: jest.fn().mockResolvedValue([]) },
          {},
          {},
          { getActiveGameByPUUID },
        );

        expect(await service.captureLiveGameIds()).toBe(0);
        expect(getActiveGameByPUUID).not.toHaveBeenCalled();
      });
    });

    describe("이미 받아 둔 캐시 활용", () => {
      const member = (userId: string, puuid: string) => ({
        userId,
        user: { riotAccounts: [{ puuid }] },
      });
      const completedAt = new Date("2026-07-13T10:00:00.000Z");
      const storedMatch = {
        id: "match-cached",
        riotMatchId: null,
        teamAId: "a",
        teamBId: "b",
        startedAt: new Date("2026-07-13T09:30:00.000Z"),
        completedAt,
        teamA: { id: "a", members: [member("user-a", "puuid-a")] },
        teamB: { id: "b", members: [member("user-b", "puuid-b")] },
      };
      // 결과 입력 시각과 종료 시각 차이(분)만 바꿔 가며 쓰는 커스텀 게임
      const customGame = (endDeltaMin: number) => ({
        info: {
          queueId: 0,
          gameType: "CUSTOM_GAME",
          gameEndTimestamp: completedAt.getTime() - endDeltaMin * 60 * 1000,
          participants: [
            { puuid: "puuid-a", teamId: 100 },
            { puuid: "puuid-b", teamId: 200 },
          ],
        },
      });

      it("캐시에 이 판이 있으면 Riot API 를 부르지 않고 저장한다", async () => {
        const getMatchIdsByPuuid = jest.fn();
        const service = createService(
          { findUnique: jest.fn().mockResolvedValue(storedMatch) },
          { getMatchIdsByPuuid, getMatchById: jest.fn() },
          {
            findMany: jest
              .fn()
              .mockResolvedValue([{ matchId: "KR_C1", data: customGame(3) }]),
          },
        );
        const saveSpy = jest
          .spyOn(service as never, "saveMatchData" as never)
          .mockResolvedValue(undefined as never);

        await service.collectMatchDataByPuuidCrossref("match-cached");

        expect(getMatchIdsByPuuid).not.toHaveBeenCalled();
        expect(saveSpy).toHaveBeenCalledWith(
          "match-cached",
          storedMatch,
          customGame(3),
          "KR_C1",
        );
      });

      it("캐시 후보가 결과 입력과 멀면(앞 판일 수 있음) Riot 목록으로 한 번 더 확인한다", async () => {
        const getMatchIdsByPuuid = jest.fn().mockResolvedValue(["KR_NOW"]);
        const getMatchById = jest.fn().mockResolvedValue(customGame(2));
        const service = createService(
          { findUnique: jest.fn().mockResolvedValue(storedMatch) },
          { getMatchIdsByPuuid, getMatchById },
          {
            // 50분 전에 끝난 앞 판만 캐시에 있다
            findMany: jest
              .fn()
              .mockResolvedValue([
                { matchId: "KR_PREV", data: customGame(50) },
              ]),
          },
        );
        const saveSpy = jest
          .spyOn(service as never, "saveMatchData" as never)
          .mockResolvedValue(undefined as never);

        await service.collectMatchDataByPuuidCrossref("match-cached");

        expect(getMatchIdsByPuuid).toHaveBeenCalled();
        // 종료 시각이 더 가까운 이번 판을 고른다
        expect(saveSpy).toHaveBeenCalledWith(
          "match-cached",
          storedMatch,
          customGame(2),
          "KR_NOW",
        );
      });

      it("캐시만 보는 호출은 캐시에 없으면 Riot API 를 부르지 않는다", async () => {
        const getMatchIdsByPuuid = jest.fn();
        const service = createService(
          { findUnique: jest.fn().mockResolvedValue(storedMatch) },
          { getMatchIdsByPuuid, getMatchById: jest.fn() },
        );
        const timerSpy = jest
          .spyOn(global, "setTimeout")
          .mockReturnValue(0 as never);

        await service.collectMatchDataByPuuidCrossref("match-cached", 1, {
          scheduleRetries: false,
          cacheOnly: true,
        });

        expect(getMatchIdsByPuuid).not.toHaveBeenCalled();
        expect(timerSpy).not.toHaveBeenCalled();
      });
    });

    describe("전적 조회로 새 판이 캐시되면", () => {
      const cachedRow = (gameType: string, queueId: number) => ({
        gameEnd: new Date("2026-07-13T09:58:00.000Z"),
        data: { info: { queueId, gameType, participants: [] } },
      });

      it("커스텀 게임이면 그 시각 근처 미수집 내전을 캐시만 보고 채운다", async () => {
        const findMany = jest
          .fn()
          .mockResolvedValue([{ id: "pending-1" }, { id: "pending-2" }]);
        const service = createService(
          { findMany },
          {},
          {
            findUnique: jest
              .fn()
              .mockResolvedValue(cachedRow("CUSTOM_GAME", 0)),
          },
        );
        const crossrefSpy = jest
          .spyOn(service, "collectMatchDataByPuuidCrossref")
          .mockResolvedValue();

        await service.onRiotMatchCached({ matchId: "KR_NEW" });

        const where = findMany.mock.calls[0][0].where;
        expect(where).toEqual(
          expect.objectContaining({
            isInternal: true,
            status: "COMPLETED",
            // 방장 결과창 전적(client)도 — 받아 둔 Riot 기록으로 공짜로 덮어쓴다
            OR: [{ dataCollected: false }, { dataSource: "client" }],
            riotMatchId: null,
          }),
        );
        for (const id of ["pending-1", "pending-2"]) {
          expect(crossrefSpy).toHaveBeenCalledWith(id, 1, {
            scheduleRetries: false,
            cacheOnly: true,
          });
        }
      });

      it("랭크 게임이면 아무것도 하지 않는다", async () => {
        const findMany = jest.fn();
        const service = createService(
          { findMany },
          {},
          {
            findUnique: jest
              .fn()
              .mockResolvedValue(cachedRow("MATCHED_GAME", 420)),
          },
        );
        const crossrefSpy = jest
          .spyOn(service, "collectMatchDataByPuuidCrossref")
          .mockResolvedValue();

        await service.onRiotMatchCached({ matchId: "KR_RANKED" });

        expect(findMany).not.toHaveBeenCalled();
        expect(crossrefSpy).not.toHaveBeenCalled();
      });

      it("이미 다른 내전이 가져간 판이면 건너뛴다", async () => {
        const findMany = jest.fn();
        const service = createService(
          {
            findMany,
            findFirst: jest.fn().mockResolvedValue({ id: "owner" }),
          },
          {},
          {
            findUnique: jest
              .fn()
              .mockResolvedValue(cachedRow("CUSTOM_GAME", 0)),
          },
        );

        await service.onRiotMatchCached({ matchId: "KR_TAKEN" });

        expect(findMany).not.toHaveBeenCalled();
      });
    });

    describe("못 찾았을 때 재시도 예약", () => {
      const member = (userId: string, puuid: string) => ({
        userId,
        user: { riotAccounts: [{ puuid }] },
      });
      const storedMatch = {
        id: "match-not-yet",
        riotMatchId: null,
        teamAId: "a",
        teamBId: "b",
        startedAt: new Date("2026-07-13T09:30:00.000Z"),
        completedAt: new Date("2026-07-13T10:00:00.000Z"),
        teamA: { id: "a", members: [member("user-a", "puuid-a")] },
        teamB: { id: "b", members: [member("user-b", "puuid-b")] },
      };
      // Riot 에 아직 올라오지 않아 두 멤버 모두 목록이 비었다
      const setup = () =>
        createService(
          { findUnique: jest.fn().mockResolvedValue(storedMatch) },
          {
            getMatchIdsByPuuid: jest.fn().mockResolvedValue([]),
            getMatchById: jest.fn(),
          },
        );

      it("경기 직후 호출은 2분 뒤 재시도를 예약한다", async () => {
        const service = setup();
        const timerSpy = jest
          .spyOn(global, "setTimeout")
          .mockReturnValue(0 as never);

        await service.collectMatchDataByPuuidCrossref("match-not-yet");

        expect(timerSpy).toHaveBeenCalledWith(
          expect.any(Function),
          2 * 60 * 1000,
        );
      });

      it("주기 수집기 호출은 재시도를 예약하지 않는다 (다음 주기에 백오프로 다시 본다)", async () => {
        const service = setup();
        const timerSpy = jest
          .spyOn(global, "setTimeout")
          .mockReturnValue(0 as never);

        await service.collectMatchDataByPuuidCrossref("match-not-yet", 1, {
          scheduleRetries: false,
        });

        expect(timerSpy).not.toHaveBeenCalled();
      });
    });

    it("reuses a persisted Riot match ID after participant storage failed", async () => {
      const storedMatch = {
        id: "match-1",
        riotMatchId: "KR_123",
        teamA: { id: "a", members: [] },
        teamB: { id: "b", members: [] },
      };
      const findUnique = jest.fn().mockResolvedValue(storedMatch);
      const matchData = { info: { participants: [] } };
      const getMatchById = jest.fn().mockResolvedValue(matchData);
      const getMatchIdsByPuuid = jest.fn();
      const service = createService(
        { findUnique },
        { getMatchById, getMatchIdsByPuuid },
      );
      const saveSpy = jest
        .spyOn(service as never, "saveMatchData" as never)
        .mockResolvedValue(undefined as never);

      await service.collectMatchDataByPuuidCrossref("match-1");

      expect(getMatchById).toHaveBeenCalledWith(
        "KR_123",
        3,
        "background",
        expect.any(Object),
      );
      expect(saveSpy).toHaveBeenCalledWith(
        "match-1",
        storedMatch,
        matchData,
        "KR_123",
      );
      expect(getMatchIdsByPuuid).not.toHaveBeenCalled();
    });
  });

  describe("Riot 후보 검증", () => {
    const score = (
      expectedMembers: { puuid: string; userId: string; teamId: string }[],
      participants: { puuid: string; teamId: number }[],
    ) => {
      const service = createService({});
      return (
        service as never as {
          scoreCrossrefCandidate: (...args: unknown[]) => { valid: boolean };
        }
      ).scoreCrossrefCandidate(
        "KR_TEST",
        1,
        1,
        { teamAId: "a", teamBId: "b" },
        expectedMembers,
        {
          info: {
            queueId: 0,
            gameType: "CUSTOM_GAME",
            gameEndTimestamp: Date.now(),
            participants,
          },
        },
        new Date(),
      );
    };

    // 전원 일치 → 과반수 일치로 바꿨다(2026-11-01 4판 누락). 부계정·대타 한두 명은 허용한다.
    it("기대 참가자가 과반수 있으면 받고, 절반 이하면 거부한다", () => {
      const expected = [
        { puuid: "a1", userId: "ua1", teamId: "a" },
        { puuid: "a2", userId: "ua2", teamId: "a" },
        { puuid: "b1", userId: "ub1", teamId: "b" },
        { puuid: "b2", userId: "ub2", teamId: "b" },
      ];

      // 3/4 — b2 가 부계정으로 들어온 경우
      expect(
        score(expected, [
          { puuid: "a1", teamId: 100 },
          { puuid: "a2", teamId: 100 },
          { puuid: "b1", teamId: 200 },
        ]).valid,
      ).toBe(true);

      // 2/4 — 절반은 과반수가 아니다
      expect(
        score(expected, [
          { puuid: "a1", teamId: 100 },
          { puuid: "b1", teamId: 200 },
        ]).valid,
      ).toBe(false);
    });

    // 12-11 실기: 결과를 게임 끝나고 2시간 넘어 입력한 판이 9/10 일치인데도 시간 차(126분)로 버려졌다.
    // 경기 시작 뒤 ~ 결과 입력 전에 끝난 게임이면 입력이 늦었어도 그 경기다.
    it("결과 입력이 늦어도 경기 시작 뒤 ~ 입력 전에 끝난 게임이면 받는다", () => {
      const service = createService({});
      const now = Date.now();
      const scoreAt = (startedAt: Date | null, endMs: number) =>
        (
          service as never as {
            scoreCrossrefCandidate: (...args: unknown[]) => { valid: boolean };
          }
        ).scoreCrossrefCandidate(
          "KR_TEST",
          1,
          1,
          { teamAId: "a", teamBId: "b", startedAt },
          [
            { puuid: "a1", userId: "ua1", teamId: "a" },
            { puuid: "b1", userId: "ub1", teamId: "b" },
          ],
          {
            info: {
              queueId: 0,
              gameType: "CUSTOM_GAME",
              gameEndTimestamp: endMs,
              participants: [
                { puuid: "a1", teamId: 100 },
                { puuid: "b1", teamId: 200 },
              ],
            },
          },
          new Date(now),
        ).valid;
      const min = 60_000;

      // 3시간 전 시작, 126분 전에 끝난 게임 — 받는다
      expect(scoreAt(new Date(now - 180 * min), now - 126 * min)).toBe(true);
      // 시작 시각을 모르면 지금처럼 2시간 안만
      expect(scoreAt(null, now - 126 * min)).toBe(false);
      // 경기 시작보다 한참 전에 끝난 게임(앞 판)은 안 받는다
      expect(scoreAt(new Date(now - 130 * min), now - 300 * min)).toBe(false);
    });

    it("참가자는 같아도 SQUADUP 팀 배치가 다른 후보를 거부한다", () => {
      const expected = [
        { puuid: "a1", userId: "ua1", teamId: "a" },
        { puuid: "b1", userId: "ub1", teamId: "b" },
      ];

      expect(
        score(expected, [
          { puuid: "a1", teamId: 100 },
          { puuid: "b1", teamId: 100 },
        ]).valid,
      ).toBe(false);
    });
  });

  describe("saveMatchData", () => {
    /**
     * 내전 매치 1개(팀당 1명) + Riot 참가자 목록으로 saveMatchData를 실제 호출한다.
     * @param linkRiotAccounts false면 멤버들이 라이엇 계정을 연동하지 않은 상태
     */
    const runSave = async (
      participantPuuids: string[],
      linkRiotAccounts = true,
      useSnapshots = false,
      riotMatchId?: string,
      misalignTeams = false,
      clientOpts?: { source: "client" },
      extraPuuids: string[] = [],
      teamsGone = false,
    ) => {
      const riotAccounts = (puuid: string) =>
        linkRiotAccounts ? [{ puuid }] : [];
      const liveMatch = {
        id: "match-1",
        teamAId: "a",
        teamBId: "b",
        teamA: {
          id: "a",
          members: [
            {
              userId: "user-a",
              user: { riotAccounts: riotAccounts("puuid-a") },
            },
          ],
        },
        teamB: {
          id: "b",
          members: [
            {
              userId: "user-b",
              user: { riotAccounts: riotAccounts("puuid-b") },
            },
          ],
        },
      };
      const storedMatch = useSnapshots
        ? {
            id: "match-1",
            teamAId: null,
            teamBId: null,
            teamAIdSnapshot: "a",
            teamAName: "A팀",
            teamBIdSnapshot: "b",
            teamBName: "B팀",
            teamA: null,
            teamB: null,
            rosterSnapshots: [
              {
                userId: "user-a",
                puuid: "puuid-a",
                teamIdSnapshot: "a",
              },
              {
                userId: "user-b",
                puuid: "puuid-b",
                teamIdSnapshot: "b",
              },
            ],
          }
        : liveMatch;

      const matchUpdate = jest.fn().mockResolvedValue(undefined);
      const tx = {
        matchParticipant: {
          deleteMany: jest.fn().mockResolvedValue(undefined),
          create: jest.fn().mockResolvedValue(undefined),
          // 자동 MVP·ACE 계산이 저장된 참가자를 다시 읽는다 (auto-mvp.util)
          findMany: jest.fn().mockResolvedValue([]),
        },
        matchTeamStats: {
          deleteMany: jest.fn().mockResolvedValue(undefined),
          create: jest.fn().mockResolvedValue(undefined),
        },
        match: { update: matchUpdate },
        // 저장 순간 아직 있는 팀 — 기본은 두 팀 다
        team: {
          findMany: jest
            .fn()
            .mockResolvedValue(teamsGone ? [] : [{ id: "a" }, { id: "b" }]),
        },
      };

      const riotAccountFind = jest
        .fn()
        .mockResolvedValue([{ puuid: "puuid-stranger", userId: "user-x" }]);
      const prisma = {
        match: {},
        riotAccount: { findMany: riotAccountFind },
        $transaction: jest.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
        statsRecomputeQueue: { upsert: jest.fn().mockResolvedValue(undefined) },
      };
      const rankingUpdate = jest.fn().mockResolvedValue(undefined);

      const service = new MatchDataCollectionService(
        prisma as never,
        {} as never,
        { updateRanking: rankingUpdate } as never,
      );

      const matchData = {
        info: {
          participants: [
            ...participantPuuids.map((puuid, i) => ({
              puuid,
              teamId: i === 0 || misalignTeams ? 100 : 200,
            })),
            // 로스터 밖 참가자(부계정·대타·조작된 결과창의 남의 puuid)
            ...extraPuuids.map((puuid) => ({ puuid, teamId: 200 })),
          ],
          teams: [],
        },
      };

      const call = (
        service as never as {
          saveMatchData: (
            id: string,
            m: unknown,
            d: unknown,
            riotId?: string,
            opts?: unknown,
          ) => Promise<void>;
        }
      ).saveMatchData(
        "match-1",
        storedMatch,
        matchData,
        riotMatchId,
        clientOpts,
      );

      return { call, tx, matchUpdate, rankingUpdate, riotAccountFind };
    };

    it("기대 참가자가 모두 매핑되면 전적을 저장하고 dataCollected를 확정한다", async () => {
      const { call, tx, matchUpdate, rankingUpdate } = await runSave(
        ["puuid-a", "puuid-b"],
        true,
        false,
        "KR_100",
      );

      await expect(call).resolves.toBeUndefined();
      expect(tx.matchParticipant.create).toHaveBeenCalledTimes(2);
      expect(matchUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            dataCollected: true,
            riotMatchId: "KR_100",
            // Riot 기록 — 출처 riot (결과창 전적을 덮어쓴 경우 포함)
            dataSource: "riot",
          }),
        }),
      );
      expect(rankingUpdate).toHaveBeenCalledWith("user-a");
      expect(rankingUpdate).toHaveBeenCalledWith("user-b");
    });

    it("결과창으로 저장하면 출처 client — Riot 경기 번호 없이 게임 번호만(나중에 Riot 이 덮어쓴다)", async () => {
      const { call, matchUpdate } = await runSave(
        ["puuid-a", "puuid-b"],
        true,
        false,
        undefined,
        false,
        { source: "client" },
      );

      await expect(call).resolves.toBeUndefined();
      const data = matchUpdate.mock.calls[0][0].data;
      expect(data).toMatchObject({
        dataCollected: true,
        dataSource: "client",
      });
      // 앱이 보낸 게임 번호는 믿을 수 있는 관전 게임 ID 칸에 쓰지 않는다(조작된 번호로 Riot 덮어쓰기를 막지 않게)
      expect(data.spectatorGameId).toBeUndefined();
      // Riot 확인·MVP·ACE 메달은 riotMatchId 가 있어야 정산 — 결과창 전적엔 넣지 않는다
      expect(data.riotMatchId).toBeUndefined();
    });

    it("결과창 전적은 로스터 밖 참가자를 등록된 다른 유저로 잇지 않는다", async () => {
      const { call, tx, riotAccountFind } = await runSave(
        ["puuid-a", "puuid-b"],
        true,
        false,
        undefined,
        false,
        { source: "client" },
        ["puuid-stranger"],
      );
      await expect(call).resolves.toBeUndefined();
      // 조작된 결과창이 그 판에 없던 사람에게 전적을 붙이지 못하게 — Riot 기록일 때만 잇는다
      expect(riotAccountFind).not.toHaveBeenCalled();
      const stranger = tx.matchParticipant.create.mock.calls
        .map((c: any) => c[0].data)
        .find((d: any) => d.puuid === "puuid-stranger");
      expect(stranger.userId).toBeNull();
    });

    it("팀 배치가 다르면 Riot ID와 전적을 확정하지 않는다", async () => {
      const { call, tx, matchUpdate } = await runSave(
        ["puuid-a", "puuid-b"],
        true,
        false,
        "KR_WRONG",
        true,
      );

      await expect(call).rejects.toThrow(/팀 배치 불일치/);
      expect(tx.matchParticipant.create).not.toHaveBeenCalled();
      expect(matchUpdate).not.toHaveBeenCalled();
    });

    it("방과 팀이 삭제된 뒤에도 종료 로스터 스냅샷으로 전적을 저장한다", async () => {
      const { call, tx } = await runSave(["puuid-a", "puuid-b"], true, true);

      await expect(call).resolves.toBeUndefined();
      expect(tx.matchParticipant.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: "user-a",
            teamId: null,
            teamIdSnapshot: "a",
            teamName: "A팀",
          }),
        }),
      );
    });

    // 12-11 실기: 결과 입력 직후 수집이 Riot 을 조회하는 사이 방장이 「로비로」를 눌러 팀이 지워졌고,
    // 읽어 둔 팀 id 로 저장하다 외래 키 오류로 매번 첫 수집이 실패했다(2분 뒤 재시도에서야 저장).
    it("읽은 뒤 팀이 지워졌으면(로비로 돌아가기) 팀 연결 없이 스냅샷으로 저장한다", async () => {
      const { call, tx } = await runSave(
        ["puuid-a", "puuid-b"],
        true,
        false,
        "KR_100",
        false,
        undefined,
        [],
        true,
      );

      await expect(call).resolves.toBeUndefined();
      expect(tx.matchParticipant.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: "user-a",
            teamId: null,
            teamIdSnapshot: "a",
          }),
        }),
      );
    });

    it("참가자 매핑이 불완전하면 저장하지 않고 dataCollected도 찍지 않는다", async () => {
      // puuid-b 가 Riot 응답에 없다 → 부분 저장 상황
      const { call, tx, matchUpdate } = await runSave(["puuid-a"]);

      await expect(call).rejects.toThrow(/참가자 매핑 불완전/);
      expect(tx.matchParticipant.create).not.toHaveBeenCalled();
      expect(matchUpdate).not.toHaveBeenCalled();
    });

    // 2026-11-01: Riot 게임을 정확히 찾고도 9/10·8/10 이라 4판이 통째로 버려졌다.
    // 과반수가 같은 팀 배치로 있으면 그 사람들 기록만 저장한다.
    describe("과반수 일치 (10명 로스터)", () => {
      const runTenSave = async (
        presentCount: number,
        // 이미 다른 Nexus 계정에 등록된 낯선 puuid → userId
        registered: Record<string, string> = {},
      ) => {
        // 0~4 → a팀(블루), 5~9 → b팀(레드)
        const roster = Array.from({ length: 10 }, (_, i) => ({
          userId: `user-${i}`,
          puuid: `puuid-${i}`,
          teamIdSnapshot: i < 5 ? "a" : "b",
        }));
        const storedMatch = {
          id: "match-10",
          teamAId: null,
          teamBId: null,
          teamAIdSnapshot: "a",
          teamBIdSnapshot: "b",
          teamA: null,
          teamB: null,
          rosterSnapshots: roster,
        };
        // 앞에서부터 presentCount 명만 게임에 있고, 나머지 자리는 부계정·대타
        const participants = roster.map((r, i) => ({
          puuid: i < presentCount ? r.puuid : `stranger-${i}`,
          riotIdGameName: i < presentCount ? `player${i}` : `부계정${i}`,
          riotIdTagline: "KR1",
          teamId: i < 5 ? 100 : 200,
        }));
        const riotAccountFindMany = jest.fn(
          async ({ where }: { where: { puuid: { in: string[] } } }) =>
            where.puuid.in
              .filter((puuid) => registered[puuid])
              .map((puuid) => ({ puuid, userId: registered[puuid] })),
        );

        const matchUpdate = jest.fn().mockResolvedValue(undefined);
        const tx = {
          matchParticipant: {
            deleteMany: jest.fn().mockResolvedValue(undefined),
            create: jest.fn().mockResolvedValue(undefined),
            // 자동 MVP·ACE 계산이 저장된 참가자를 다시 읽는다 (auto-mvp.util)
            findMany: jest.fn().mockResolvedValue([]),
          },
          matchTeamStats: {
            deleteMany: jest.fn().mockResolvedValue(undefined),
            create: jest.fn().mockResolvedValue(undefined),
          },
          match: { update: matchUpdate },
        };
        const service = new MatchDataCollectionService(
          {
            match: {},
            $transaction: jest.fn(async (cb: (t: unknown) => unknown) =>
              cb(tx),
            ),
            statsRecomputeQueue: {
              upsert: jest.fn().mockResolvedValue(undefined),
            },
            riotAccount: { findMany: riotAccountFindMany },
          } as never,
          {} as never,
          { updateRanking: jest.fn().mockResolvedValue(undefined) } as never,
        );
        const call = (
          service as never as {
            saveMatchData: (
              id: string,
              m: unknown,
              d: unknown,
              riotId?: string,
            ) => Promise<void>;
          }
        ).saveMatchData(
          "match-10",
          storedMatch,
          { info: { participants, teams: [] } },
          "KR_10",
        );
        return { call, tx, matchUpdate };
      };

      it("8/10 이면 확정하고, 매칭 안 된 2명도 계정 없이 Riot ID 로 저장한다", async () => {
        const { call, tx, matchUpdate } = await runTenSave(8);

        await expect(call).resolves.toBeUndefined();
        // 10명 전원 저장 — 부계정·대타도 나중에 계정 등록하면 잡히도록 남긴다
        expect(tx.matchParticipant.create).toHaveBeenCalledTimes(10);
        expect(tx.matchParticipant.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              puuid: "stranger-8",
              userId: null,
              // 레드(200) 진영 = 같은 진영 매칭자들의 b팀
              teamIdSnapshot: "b",
              riotIdSnapshot: "부계정8#KR1",
            }),
          }),
        );
        expect(tx.matchParticipant.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              puuid: "puuid-0",
              userId: "user-0",
              riotIdSnapshot: "player0#KR1",
            }),
          }),
        );
        expect(matchUpdate).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              dataCollected: true,
              riotMatchId: "KR_10",
            }),
          }),
        );
      });

      it("6/10 도 과반수라 저장한다", async () => {
        const { call, tx } = await runTenSave(6);
        await expect(call).resolves.toBeUndefined();
        expect(tx.matchParticipant.create).toHaveBeenCalledTimes(10);
      });

      it("낯선 puuid 가 이미 등록된 계정이면 그 유저로 잇는다", async () => {
        // 로스터에 없던 사람이 자기 등록 계정으로 대타를 뛴 경우
        const { call, tx } = await runTenSave(8, { "stranger-9": "user-sub" });
        await expect(call).resolves.toBeUndefined();
        expect(tx.matchParticipant.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              puuid: "stranger-9",
              userId: "user-sub",
            }),
          }),
        );
      });

      it("5/10 은 과반수가 아니라 저장하지 않는다", async () => {
        const { call, tx, matchUpdate } = await runTenSave(5);
        await expect(call).rejects.toThrow(/과반수 미만/);
        expect(tx.matchParticipant.create).not.toHaveBeenCalled();
        expect(matchUpdate).not.toHaveBeenCalled();
      });
    });

    it("hasRosterMajority: 절반 초과일 때만 참", () => {
      expect(hasRosterMajority(6, 10)).toBe(true);
      expect(hasRosterMajority(5, 10)).toBe(false);
      expect(hasRosterMajority(2, 3)).toBe(true);
      expect(hasRosterMajority(1, 2)).toBe(false);
      expect(hasRosterMajority(0, 0)).toBe(false);
    });

    it("라이엇 계정 연동 멤버가 없으면 빈 전적을 완료 처리하지 않는다", async () => {
      // 기대 참가자가 0명이면 불완전 검사(0 < 0)를 통과해버린다 → 별도로 막아야 한다
      const { call, tx, matchUpdate } = await runSave(
        ["puuid-a", "puuid-b"],
        false,
      );

      await expect(call).rejects.toThrow(/기대 참가자가 없다/);
      expect(tx.matchParticipant.create).not.toHaveBeenCalled();
      expect(matchUpdate).not.toHaveBeenCalled();
    });
  });
});
