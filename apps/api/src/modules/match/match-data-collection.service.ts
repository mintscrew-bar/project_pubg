import { MatchMedalService } from "../medal/match-medal.service";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { PrismaService } from "../prisma/prisma.service";
import { RiotMatchService, MatchDto } from "../riot/riot-match.service";
import {
  eogToMatchDto,
  hasFullClientStats,
  type ClientEog,
} from "./client-match-dto";
import {
  RiotSpectatorService,
  type CurrentGameInfo,
} from "../riot/riot-spectator.service";
import { RankingService } from "../ranking/ranking.service";
import { normalizeRiotPosition } from "./position-normalizer";
import { applyAutoMvpAce } from "./auto-mvp.util";
import { MAX_COLLECT_ATTEMPTS } from "./match-collect.constants";

type CrossrefExpectedMember = {
  puuid: string;
  userId: string;
  teamId: string;
};

type CrossrefCandidateScore = {
  matchId: string;
  matchData: MatchDto;
  score: number;
  valid: boolean;
  sampleHits: number;
  matchedPuuidCount: number;
  expectedPuuidCount: number;
  teamAlignedCount: number;
  timeDeltaMs: number | null;
  reasons: string[];
};

/** 복구 큐에서 이 횟수만큼 실패하면 대상에서 제외한다. */
/**
 * 한 사이클에서 실제로 처리할 매치 수.
 *
 * 백그라운드 Riot 요청은 8초 간격(RIOT_MATCH_BACKGROUND_REQUEST_DELAY_MS)이라,
 * 실패하는 매치 하나가 최대 6명 × (목록 1회 + 상세 5회) = 36회 ≈ 5분까지 걸린다.
 * 배치가 크면 한 사이클이 크론 주기와 락 TTL을 모두 넘겨 다음 실행과 겹친다.
 * 최악(5 × 5분 = 25분)이 락 TTL(30분) 안에 들어오도록 잡는다.
 * 15분마다 5건이면 시간당 20건으로 처리량도 충분하다.
 */
const COLLECT_BATCH_SIZE = 5;
/** 백오프로 걸러질 것을 감안해 넉넉히 조회한 뒤 배치 크기만큼 자른다. */
const COLLECT_CANDIDATE_POOL = 60;
/** 첫 재시도 대기 시간. 실패할수록 2배씩 늘어난다. */
const COLLECT_BASE_BACKOFF_MS = 15 * 60 * 1000; // 15분
/** 백오프 상한 */
const COLLECT_MAX_BACKOFF_MS = 24 * 60 * 60 * 1000; // 24시간
// 수동 사설방(토너먼트 코드 없음)을 주기 수집기가 다시 찾아보는 기간 — 경기 당일(24시간).
// Riot 에 늦게 올라오는 판은 대개 몇 시간 안에 잡히고, 하루 넘게 안 보이면 관리자 재수집으로 넘긴다.
// 이 안에서 백오프(15분→30분→1시간→…)로 6~7회 정도 다시 본다.
const CROSSREF_SWEEP_WINDOW_MS = 24 * 60 * 60 * 1000;
/**
 * 캐시(riot_match_cache)에서 찾은 후보를 Riot API 확인 없이 바로 확정하는 종료 시각 차이 상한.
 * 같은 사람들이 연달아 여러 판을 하면 앞 판도 "유효"하게 보인다. 캐시에 앞 판만 있고
 * 이번 판은 아직 없을 때 앞 판을 잘못 잇지 않도록, 결과 입력 시각과 가까운 판만 바로 쓴다.
 * 이보다 멀면 Riot 목록으로 한 번 더 확인한다(캐시만 보는 호출이면 다음 기회로 넘긴다).
 */
const CACHE_ACCEPT_MAX_DELTA_MS = 20 * 60 * 1000;

/**
 * Riot 게임에 로스터의 "과반수"가 있으면 같은 경기로 본다.
 *
 * 예전에는 연동 참가자 **전원**이 있어야 했다. 그런데 2026-11-01 내전 4판이 Riot 게임을
 * 정확히 찾고도(커스텀·팀 배치 일치·종료 1~4분 차) 9/10·8/10 이라 전부 버려졌다.
 * 한두 명이 부계정으로 들어오거나 대타가 뛰면 전원 일치는 깨진다.
 *
 * 부계정까지 쫓아가 매칭하지는 않는다 — 빠진 사람은 개인 기록(KDA 등)만 비고,
 * 승패·라인 전적은 Nexus 자체 데이터라 그대로 집계된다.
 * 오매칭은 커스텀 여부 + 매칭된 사람 전원의 팀 배치 일치 + 시간창이 막는다.
 */
export function hasRosterMajority(matched: number, expected: number): boolean {
  return expected > 0 && matched * 2 > expected;
}

export function isRiotCustomGame(matchData: MatchDto): boolean {
  return (
    matchData.info.queueId === 0 ||
    matchData.info.gameType?.toUpperCase() === "CUSTOM_GAME"
  );
}

/** 전적 수집·결과창 전적에서 경기를 읽을 때 — 팀·방 참가자의 대표 Riot 계정, 로스터 스냅샷 */
const MATCH_COLLECT_INCLUDE = {
  room: {
    include: {
      participants: {
        include: {
          user: {
            include: {
              riotAccounts: {
                where: { isPrimary: true },
              },
            },
          },
        },
      },
    },
  },
  teamA: {
    include: {
      members: {
        include: {
          user: {
            include: {
              riotAccounts: {
                where: { isPrimary: true },
              },
            },
          },
        },
      },
    },
  },
  teamB: {
    include: {
      members: {
        include: {
          user: {
            include: {
              riotAccounts: {
                where: { isPrimary: true },
              },
            },
          },
        },
      },
    },
  },
  rosterSnapshots: true,
} as const;

@Injectable()
export class MatchDataCollectionService {
  private readonly logger = new Logger(MatchDataCollectionService.name);
  private readonly retryTimers = new Map<string, NodeJS.Timeout>();
  /** 지금 크로스레퍼런스가 돌고 있는 매치 — 중복 실행 방지 */
  private readonly crossrefInFlight = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly riotMatchService: RiotMatchService,
    @Optional() private readonly rankingService?: RankingService,
    @Optional() private readonly matchMedals?: MatchMedalService,
    @Optional() private readonly spectatorService?: RiotSpectatorService,
  ) {}

  private buildExpectedMembers(match: any): CrossrefExpectedMember[] {
    const expectedMembers: CrossrefExpectedMember[] = [];
    const seenPuuids = new Set<string>();

    const collect = (members: any[] = [], teamId?: string | null) => {
      if (!teamId) return;

      for (const member of members) {
        const puuid = member.user?.riotAccounts?.[0]?.puuid;
        if (!puuid || seenPuuids.has(puuid)) continue;

        seenPuuids.add(puuid);
        expectedMembers.push({
          puuid,
          userId: member.userId,
          teamId,
        });
      }
    };

    collect(match.teamA?.members, match.teamAId ?? match.teamA?.id);
    collect(match.teamB?.members, match.teamBId ?? match.teamB?.id);

    for (const snapshot of match.rosterSnapshots ?? []) {
      if (
        !snapshot.puuid ||
        !snapshot.userId ||
        !snapshot.teamIdSnapshot ||
        seenPuuids.has(snapshot.puuid)
      ) {
        continue;
      }

      seenPuuids.add(snapshot.puuid);
      expectedMembers.push({
        puuid: snapshot.puuid,
        userId: snapshot.userId,
        teamId: snapshot.teamIdSnapshot,
      });
    }

    return expectedMembers;
  }

  private selectCrossrefSampleMembers(
    members: CrossrefExpectedMember[],
    maxSamples = 6,
  ): CrossrefExpectedMember[] {
    const byTeam = new Map<string, CrossrefExpectedMember[]>();
    for (const member of members) {
      const teamMembers = byTeam.get(member.teamId) ?? [];
      teamMembers.push(member);
      byTeam.set(member.teamId, teamMembers);
    }

    const selected: CrossrefExpectedMember[] = [];
    let index = 0;
    while (selected.length < Math.min(maxSamples, members.length)) {
      let added = false;
      for (const teamMembers of byTeam.values()) {
        const member = teamMembers[index];
        if (!member) continue;

        selected.push(member);
        added = true;
        if (selected.length >= maxSamples) break;
      }

      if (!added) break;
      index++;
    }

    return selected;
  }

  private getRiotMatchEndMs(matchData: MatchDto): number | null {
    if (matchData.info.gameEndTimestamp) {
      return matchData.info.gameEndTimestamp;
    }

    if (matchData.info.gameStartTimestamp && matchData.info.gameDuration) {
      return (
        matchData.info.gameStartTimestamp + matchData.info.gameDuration * 1000
      );
    }

    return null;
  }

  private scoreCrossrefCandidate(
    matchId: string,
    sampleHits: number,
    sampleSize: number,
    match: any,
    expectedMembers: CrossrefExpectedMember[],
    matchData: MatchDto,
    completedAt: Date,
  ): CrossrefCandidateScore {
    const expectedByPuuid = new Map(
      expectedMembers.map((member) => [member.puuid, member]),
    );
    const teamAId = match.teamAId ?? match.teamA?.id ?? match.teamAIdSnapshot;
    const teamBId = match.teamBId ?? match.teamB?.id ?? match.teamBIdSnapshot;

    let matchedPuuidCount = 0;
    let blueToA = 0;
    let blueToB = 0;
    let redToA = 0;
    let redToB = 0;

    for (const participant of matchData.info.participants) {
      const expected = expectedByPuuid.get(participant.puuid);
      if (!expected) continue;

      matchedPuuidCount++;
      if (participant.teamId === 100) {
        if (expected.teamId === teamAId) blueToA++;
        if (expected.teamId === teamBId) blueToB++;
      }
      if (participant.teamId === 200) {
        if (expected.teamId === teamAId) redToA++;
        if (expected.teamId === teamBId) redToB++;
      }
    }

    const expectedPuuidCount = expectedMembers.length;
    const majorityOk = hasRosterMajority(matchedPuuidCount, expectedPuuidCount);
    const teamAlignedCount = Math.max(blueToA + redToB, blueToB + redToA);
    const teamAlignmentRatio =
      matchedPuuidCount > 0 ? teamAlignedCount / matchedPuuidCount : 0;
    const matchedRatio =
      expectedPuuidCount > 0 ? matchedPuuidCount / expectedPuuidCount : 0;
    const queueId = matchData.info.queueId;
    const customGameOk = isRiotCustomGame(matchData);
    const endMs = this.getRiotMatchEndMs(matchData);
    const timeDeltaMs = endMs ? Math.abs(endMs - completedAt.getTime()) : null;
    // 결과 입력과 2시간 안이면 받는다. 입력이 늦었어도(12-11 실기: 126분 뒤 입력, 9/10 일치인데 버려짐)
    // 경기 시작(5분 여유) 뒤 ~ 입력(20분 여유) 전에 끝난 게임이면 그 경기다 — 목록 탐색 시간창과 같다.
    const startedMs = match.startedAt
      ? new Date(match.startedAt).getTime()
      : null;
    const withinMatchWindow =
      !!endMs &&
      startedMs !== null &&
      endMs >= startedMs - 5 * 60 * 1000 &&
      endMs <= completedAt.getTime() + 20 * 60 * 1000;
    const timeOk =
      timeDeltaMs === null ||
      timeDeltaMs <= 2 * 60 * 60 * 1000 ||
      withinMatchWindow;
    const teamOk =
      matchedPuuidCount > 0 && teamAlignedCount === matchedPuuidCount;

    const reasons: string[] = [];
    if (!customGameOk) {
      reasons.push(
        `notCustomGame(queueId=${queueId},gameType=${matchData.info.gameType})`,
      );
    }
    if (!majorityOk) {
      reasons.push(`matched=${matchedPuuidCount}/${expectedPuuidCount}`);
    }
    if (!teamOk) {
      reasons.push(
        `teamAligned=${teamAlignedCount}/${Math.max(matchedPuuidCount, 1)}`,
      );
    }
    if (!timeOk && timeDeltaMs !== null) {
      reasons.push(`timeDeltaMin=${Math.round(timeDeltaMs / 60000)}`);
    }

    const timeScore =
      timeDeltaMs === null
        ? 0
        : Math.max(0, 20 - Math.floor(timeDeltaMs / (10 * 60 * 1000)) * 2);
    const score =
      matchedRatio * 100 +
      teamAlignmentRatio * 45 +
      (sampleHits / Math.max(sampleSize, 1)) * 25 +
      (customGameOk ? 25 : 0) +
      timeScore;

    return {
      matchId,
      matchData,
      score,
      valid: customGameOk && majorityOk && teamOk && timeOk,
      sampleHits,
      matchedPuuidCount,
      expectedPuuidCount,
      teamAlignedCount,
      timeDeltaMs,
      reasons,
    };
  }

  private formatCrossrefCandidate(candidate: CrossrefCandidateScore): string {
    const timeDelta =
      candidate.timeDeltaMs === null
        ? "unknown"
        : `${Math.round(candidate.timeDeltaMs / 60000)}m`;
    const reason =
      candidate.reasons.length > 0 ? ` ${candidate.reasons.join(",")}` : "";

    return `${candidate.matchId} score=${candidate.score.toFixed(
      1,
    )} hits=${candidate.sampleHits} matched=${candidate.matchedPuuidCount}/${
      candidate.expectedPuuidCount
    } team=${candidate.teamAlignedCount}/${Math.max(
      candidate.matchedPuuidCount,
      1,
    )} delta=${timeDelta}${reason}`;
  }

  /**
   * Collect and save match data from Riot API
   */
  /**
   * 방장 앱 결과창으로 공식 전적을 만든다(경기가 끝난 뒤 결과창이 도착했을 때 데스크톱 쪽에서 부른다).
   * @returns 만들었는지
   */
  async saveFromClient(matchId: string): Promise<boolean> {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: MATCH_COLLECT_INCLUDE,
    });
    if (!match) return false;
    return this.promoteClientRecord(match);
  }

  /**
   * 조건: 경기 종료 · 아직 공식 전적 없음 · 방장 결과창 · 원본 기록 79개 · 결과창 승리 팀 = 입력된 승리 팀.
   * 저장은 Riot 기록과 같은 흐름(saveMatchData) — 참가자 과반·팀 배치 검사를 그대로 거친다.
   */
  private async promoteClientRecord(match: any): Promise<boolean> {
    const provisional = match.provisionalResult as {
      byHost?: boolean;
      gameId?: number;
      winnerSide?: "blue" | "red";
      raw?: ClientEog;
    } | null;
    if (
      match.status !== "COMPLETED" ||
      match.dataCollected ||
      !provisional?.byHost ||
      !provisional.raw ||
      !hasFullClientStats(provisional.raw)
    ) {
      return false;
    }
    const blueTeamId = match.blueSideTeamId ?? match.teamAId;
    const redTeamId =
      blueTeamId === match.teamAId ? match.teamBId : match.teamAId;
    const clientWinner =
      provisional.winnerSide === "blue" ? blueTeamId : redTeamId;
    if (!match.winnerId || clientWinner !== match.winnerId) {
      this.logger.warn(
        `[clientRecord] 결과창 승리 팀(${clientWinner})과 입력된 승리 팀(${match.winnerId})이 달라 공식 전적을 만들지 않음 matchId=${match.id}`,
      );
      return false;
    }
    try {
      await this.saveMatchData(
        match.id,
        match,
        eogToMatchDto(provisional.raw),
        undefined,
        { source: "client" },
      );
      this.logger.log(
        `[clientRecord] 방장 결과창으로 공식 전적 저장 matchId=${match.id}`,
      );
      return true;
    } catch (error) {
      this.logger.warn(
        `[clientRecord] 결과창으로 공식 전적을 만들지 못함 matchId=${match.id}: ${String(error)}`,
      );
      return false;
    }
  }

  async collectMatchData(matchId: string, attemptNumber = 1): Promise<void> {
    try {
      this.logger.log(
        `Starting data collection for match ${matchId} (attempt ${attemptNumber})`,
      );

      // Get match from database
      const match = await this.prisma.match.findUnique({
        where: { id: matchId },
        include: MATCH_COLLECT_INCLUDE,
      });

      if (!match) {
        this.logger.error(`Match ${matchId} not found in database`);
        this.clearRetryTimer(matchId);
        return;
      }

      // 방장 앱 결과창이 와 있으면 그걸로 먼저 공식 전적을 채운다 — Riot 기록은 아래에서 계속 찾고, 찾으면 덮어쓴다
      if (!match.dataCollected) await this.promoteClientRecord(match);

      if (!match.tournamentCode) {
        // 토너먼트 API 를 켜 둔 서버에서도 코드 없이 친 판(수동 사설방)이 있다.
        // 예전엔 여기서 끝나 경기 직후 수집이 아예 없었다 → 참가자 대조(관전 ID 포함)로 넘긴다.
        this.logger.log(
          `Match ${matchId} has no tournament code — PUUID 크로스레퍼런스로 수집`,
        );
        this.clearRetryTimer(matchId);
        await this.collectMatchDataByPuuidCrossref(matchId);
        return;
      }

      // Get match IDs from tournament code
      const riotMatchIds =
        await this.riotMatchService.getMatchIdsByTournamentCode(
          match.tournamentCode,
        );

      if (riotMatchIds.length === 0) {
        this.logger.warn(
          `No Riot match IDs found for tournament code ${match.tournamentCode}`,
        );
        // Wait and retry - match might not be available yet
        await this.scheduleRetry(matchId, attemptNumber);
        return;
      }

      let lastError: unknown = null;
      for (const riotMatchId of riotMatchIds) {
        this.logger.log(`Found Riot match ID: ${riotMatchId}`);
        const matchData = await this.riotMatchService.getMatchById(
          riotMatchId,
          3,
          "foreground",
          {
            emitCacheEvent: false,
            propagateKnownPuuids: false,
          },
        );
        if (!matchData) continue;

        try {
          await this.saveMatchData(matchId, match, matchData, riotMatchId);
          this.clearRetryTimer(matchId);
          this.logger.log(`Successfully collected data for match ${matchId}`);
          return;
        } catch (error) {
          lastError = error;
          this.logger.warn(
            `Riot match ${riotMatchId} did not match SQUADUP roster; trying the next tournament-code result`,
          );
        }
      }

      throw (
        lastError ?? new Error("No tournament-code match data was readable")
      );
    } catch (error) {
      this.logger.error(`Error collecting data for match ${matchId}:`, error);
      await this.scheduleRetry(matchId, attemptNumber);
    }
  }

  /**
   * Save match data to database
   */
  private async saveMatchData(
    matchId: string,
    match: any,
    matchData: MatchDto,
    riotMatchId?: string,
    // 방장 앱 결과창으로 만든 전적 — 출처 client. Riot 경기 번호·관전 게임 ID 는 쓰지 않는다
    // (Riot 확인 메달은 Riot 기록 때, 앱이 보낸 게임 번호로 믿을 수 있는 칸을 덮지 않게)
    client?: { source: "client" },
  ): Promise<void> {
    try {
      const teamAId = match.teamAId ?? match.teamA?.id ?? match.teamAIdSnapshot;
      const teamBId = match.teamBId ?? match.teamB?.id ?? match.teamBIdSnapshot;
      if (!teamAId || !teamBId) {
        throw new Error(
          `Match ${matchId} has incomplete team assignment, cannot save data`,
        );
      }

      // Build PUUID to User mapping
      const puuidToUser = new Map<string, { userId: string; teamId: string }>();

      for (const member of this.buildExpectedMembers(match)) {
        puuidToUser.set(member.puuid, {
          userId: member.userId,
          teamId: member.teamId,
        });
      }

      const getTeamName = (teamId: string) =>
        teamId === teamAId
          ? (match.teamA?.name ?? match.teamAName ?? "Team A")
          : (match.teamB?.name ?? match.teamBName ?? "Team B");
      // 저장 순간 아직 있는 팀 id — 트랜잭션 안에서 채운다(아래 참고)
      let liveTeamIds = new Set<string>();
      const getLiveTeamId = (teamId: string) =>
        (teamId === match.teamAId || teamId === match.teamBId) &&
        liveTeamIds.has(teamId)
          ? teamId
          : null;

      // Riot 응답에 우리가 기대한 참가자가 과반수 들어있는지 먼저 확인한다.
      // 과반수면 부분 저장을 허용한다 — 빠진 사람(부계정·대타)은 개인 기록만 없고
      // dataCollected=true 로 확정돼 재수집 대상에서 빠진다. (hasRosterMajority 참고)
      // (Riot 참가자 중 Nexus 계정이 없는 사람은 애초에 기대 대상이 아니므로 무시)
      const expectedPuuids = new Set(puuidToUser.keys());
      const matchedPuuids = new Set(
        matchData.info.participants
          .map((p) => p.puuid)
          .filter((puuid) => expectedPuuids.has(puuid)),
      );

      // 라이엇 계정이 연동된 멤버가 한 명도 없으면 저장할 전적이 존재하지 않는다.
      // 이때 아래 불완전 검사는 0 < 0 이라 통과해버려서, 참가자 0명짜리 매치가
      // dataCollected=true로 확정된다. 그 전에 막는다.
      if (expectedPuuids.size === 0) {
        throw new Error(
          `기대 참가자가 없다 (라이엇 계정 연동 멤버 0명) — 전적을 저장하지 않는다`,
        );
      }

      const missing = [...expectedPuuids].filter(
        (puuid) => !matchedPuuids.has(puuid),
      );
      if (!hasRosterMajority(matchedPuuids.size, expectedPuuids.size)) {
        throw new Error(
          `참가자 매핑 불완전: ${matchedPuuids.size}/${expectedPuuids.size} ` +
            `(누락 PUUID: ${missing.join(", ")}) — 과반수 미만이라 중단`,
        );
      }
      if (missing.length > 0) {
        this.logger.warn(
          `[saveMatchData] 과반수 일치로 부분 저장 ${matchedPuuids.size}/${expectedPuuids.size} ` +
            `matchId=${matchId} (누락 PUUID: ${missing.join(", ")})`,
        );
      }

      // 같은 참가자라도 다른 사설방 경기일 수 있다. 두 Nexus 팀이 Riot의
      // 100/200 진영 중 한 방향으로 전원 일치하지 않으면 해당 후보를 저장하지 않는다.
      let blueToA = 0;
      let blueToB = 0;
      let redToA = 0;
      let redToB = 0;
      for (const participant of matchData.info.participants) {
        const expected = puuidToUser.get(participant.puuid);
        if (!expected) continue;
        if (participant.teamId === 100) {
          if (expected.teamId === teamAId) blueToA++;
          if (expected.teamId === teamBId) blueToB++;
        } else if (participant.teamId === 200) {
          if (expected.teamId === teamAId) redToA++;
          if (expected.teamId === teamBId) redToB++;
        }
      }
      // 게임에 실제로 있던 사람끼리만 본다 — 빠진 사람은 진영을 알 수 없다
      const alignedCount = Math.max(blueToA + redToB, blueToB + redToA);
      if (alignedCount !== matchedPuuids.size) {
        throw new Error(
          `팀 배치 불일치: ${alignedCount}/${matchedPuuids.size} ` +
            `- 다른 사설방 경기일 수 있어 저장하지 않는다`,
        );
      }

      // 참가자 PUUID로 Riot 팀 ID(100/200) → Nexus 팀 ID 매핑을 역산한다.
      // 토너먼트 코드로 만든 방이어도 블루/레드 사이드는 랜덤이므로
      // teamA === 100 이라고 가정하면 안 된다.
      // 과반수 + 팀 배치 검사를 통과했으므로 양 진영에 매칭된 사람이 최소 한 명씩 있다.
      const riotTeamToNexusTeam = new Map<number, string>();
      for (const participant of matchData.info.participants) {
        const userMapping = puuidToUser.get(participant.puuid);
        if (userMapping && !riotTeamToNexusTeam.has(participant.teamId)) {
          riotTeamToNexusTeam.set(participant.teamId, userMapping.teamId);
        }
      }
      const nexusTeamOf = (riotTeamId: number) =>
        riotTeamToNexusTeam.get(riotTeamId) ??
        (riotTeamId === 100 ? teamAId : teamBId); // 폴백

      // 로스터와 매칭되지 않은 참가자(부계정·대타)도 버리지 않고 저장한다.
      // 그 puuid 가 이미 다른 Nexus 계정에 등록돼 있으면 그 유저로 잇고,
      // 아니면 userId 없이 Riot ID 스냅샷으로만 남긴다 — 나중에 누가 그 Riot 계정을
      // 등록하면 riot.service 가 userId 를 채운다 (linkUnclaimedMatchParticipants).
      const unmatchedPuuids = matchData.info.participants
        .map((p) => p.puuid)
        .filter((puuid) => !puuidToUser.has(puuid));
      // 결과창 전적은 잇지 않는다 — 조작된 결과창이 그 판에 없던 사람에게 전적을 붙이지 못하게(Riot 기록일 때만)
      const registeredByPuuid = new Map<string, string>(
        unmatchedPuuids.length > 0 && !client
          ? (
              await this.prisma.riotAccount.findMany({
                where: { puuid: { in: unmatchedPuuids } },
                select: { puuid: true, userId: true },
              })
            ).map((account) => [account.puuid, account.userId])
          : [],
      );

      // 멱등성 보장:
      // 기존 전적을 트랜잭션 내에서 교체(replace)해 중복/부분 저장을 방지한다.
      await this.prisma.$transaction(async (tx) => {
        // 경기를 읽은 뒤 Riot 을 조회하는 사이 방장이 「로비로」를 누르면 팀이 지워진다.
        // 읽어 둔 팀 id 로 쓰면 외래 키 오류로 저장 전체가 실패한다(12-11 실기, 첫 수집이 매번 실패) —
        // 지금 남아 있는 팀만 잇고, 지워진 팀은 스냅샷(teamIdSnapshot·팀 이름)으로만 남긴다.
        const teamIds = [match.teamAId, match.teamBId].filter(
          (id): id is string => !!id,
        );
        liveTeamIds = new Set(
          teamIds.length > 0
            ? (
                await tx.team.findMany({
                  where: { id: { in: teamIds } },
                  select: { id: true },
                })
              ).map((t) => t.id)
            : [],
        );
        await tx.matchParticipant.deleteMany({ where: { matchId } });
        await tx.matchTeamStats.deleteMany({ where: { matchId } });

        for (const participant of matchData.info.participants) {
          const userMapping = puuidToUser.get(participant.puuid);
          const nexusTeamId =
            userMapping?.teamId ?? nexusTeamOf(participant.teamId);
          const userId =
            userMapping?.userId ??
            registeredByPuuid.get(participant.puuid) ??
            null;
          const riotIdSnapshot = participant.riotIdGameName
            ? `${participant.riotIdGameName}#${participant.riotIdTagline ?? ""}`
            : null;

          await tx.matchParticipant.create({
            data: {
              matchId,
              userId,
              teamId: getLiveTeamId(nexusTeamId),
              teamIdSnapshot: nexusTeamId,
              teamName: getTeamName(nexusTeamId),
              puuid: participant.puuid,
              riotIdSnapshot,
              riotTeamId: participant.teamId,
              championId: participant.championId,
              championName: participant.championName,
              position: normalizeRiotPosition(participant),
              summoner1Id: participant.summoner1Id,
              summoner2Id: participant.summoner2Id,
              kills: participant.kills,
              deaths: participant.deaths,
              assists: participant.assists,
              totalMinionsKilled: participant.totalMinionsKilled,
              neutralMinionsKilled: participant.neutralMinionsKilled,
              goldEarned: participant.goldEarned,
              goldSpent: participant.goldSpent,
              totalDamageDealt: participant.totalDamageDealt,
              totalDamageDealtToChampions:
                participant.totalDamageDealtToChampions,
              totalDamageTaken: participant.totalDamageTaken,
              totalHeal: participant.totalHeal,
              damageSelfMitigated: participant.damageSelfMitigated,
              visionScore: participant.visionScore,
              wardsPlaced: participant.wardsPlaced,
              wardsKilled: participant.wardsKilled,
              detectorWardsPlaced: participant.detectorWardsPlaced,
              item0: participant.item0,
              item1: participant.item1,
              item2: participant.item2,
              item3: participant.item3,
              item4: participant.item4,
              item5: participant.item5,
              item6: participant.item6,
              ...(participant.item7 != null
                ? { item7: participant.item7 }
                : {}),
              perks: participant.perks,
              champLevel: participant.champLevel,
              largestKillingSpree: participant.largestKillingSpree,
              largestMultiKill: participant.largestMultiKill,
              longestTimeSpentLiving: participant.longestTimeSpentLiving,
              totalTimeSpentDead: participant.totalTimeSpentDead,
              turretKills: participant.turretKills || 0,
              inhibitorKills: participant.inhibitorKills || 0,
              dragonKills: participant.dragonKills || 0,
              baronKills: participant.baronKills || 0,
              doubleKills: participant.doubleKills,
              tripleKills: participant.tripleKills,
              quadraKills: participant.quadraKills,
              pentaKills: participant.pentaKills,
              firstBloodKill: participant.firstBloodKill,
              firstTowerKill: participant.firstTowerKill,
              win: participant.win,
            },
          });
        }

        for (const team of matchData.info.teams) {
          const teamId = nexusTeamOf(team.teamId);
          await tx.matchTeamStats.create({
            data: {
              matchId,
              teamId: getLiveTeamId(teamId),
              teamIdSnapshot: teamId,
              teamName: getTeamName(teamId),
              win: team.win,
              towerKills: team.objectives.tower.kills,
              inhibitorKills: team.objectives.inhibitor.kills,
              baronKills: team.objectives.baron.kills,
              dragonKills: team.objectives.dragon.kills,
              riftHeraldKills: team.objectives.riftHerald.kills,
              firstBlood: team.objectives.champion?.first ?? false,
              firstTower: team.objectives.tower?.first ?? false,
              firstBaron: team.objectives.baron?.first ?? false,
              firstDragon: team.objectives.dragon?.first ?? false,
              bans: team.bans,
            },
          });
        }

        // 투표 대신 방금 저장한 기록으로 MVP·ACE 를 매긴다 (auto-mvp.util)
        await applyAutoMvpAce(tx, matchId);

        await tx.match.update({
          where: { id: matchId },
          data: {
            dataCollected: true,
            ...(client
              ? {
                  dataSource: "client",
                  gameDuration: matchData.info.gameDuration ?? null,
                }
              : { dataSource: "riot" }),
            ...(riotMatchId
              ? {
                  riotMatchId,
                  gameDuration: matchData.info.gameDuration ?? null,
                }
              : {}),
          },
        });
      });

      // Riot 기록이 확인됐다 — Riot 확인·MVP·ACE 메달 정산
      this.matchMedals?.settleMatchQuietly(matchId);

      const affectedUserIds = Array.from(
        new Set([
          ...Array.from(puuidToUser.values()).map(({ userId }) => userId),
          ...registeredByPuuid.values(),
        ]),
      );
      await Promise.all(
        affectedUserIds.map((userId) =>
          this.prisma.statsRecomputeQueue.upsert({
            where: { userId },
            create: {
              userId,
              reason: "custom-match-added",
              queuedAt: new Date(),
            },
            update: {
              reason: "custom-match-added",
              queuedAt: new Date(),
            },
          }),
        ),
      );
      if (this.rankingService) {
        await Promise.all(
          affectedUserIds.map((userId) =>
            this.rankingService!.updateRanking(userId),
          ),
        );
      }

      this.logger.log(`Saved match data for match ${matchId}`);
    } catch (error) {
      this.logger.error(`Error saving match data for match ${matchId}:`, error);
      throw error;
    }
  }

  /**
   * Tournament API 없이 PUUID 교집합으로 커스텀 게임 매치 ID를 찾아 전적을 수집한다.
   * 흐름: 참가자 PUUID 3명 → 각자 최근 커스텀 게임 목록(queue=0) → 교집합 matchId 확인 → ingest
   */
  async collectMatchDataByPuuidCrossref(
    matchId: string,
    attemptNumber = 1,
    opts: {
      scheduleRetries?: boolean;
      /** true 면 이미 받아 둔 캐시만 보고 Riot API 는 부르지 않는다 (전적 조회 이벤트용) */
      cacheOnly?: boolean;
    } = {},
  ): Promise<void> {
    // 같은 판을 동시에 두 번 돌리지 않는다 — 전적 조회 이벤트·주기 수집기·관리자 재수집이 겹칠 수 있다
    if (this.crossrefInFlight.has(matchId)) return;
    this.crossrefInFlight.add(matchId);
    try {
      // 토너먼트 API 가 꺼진 서버(기본)는 경기가 끝나면 여기로 온다 — 방장 결과창이 와 있으면 그걸로 먼저 공식 전적.
      // (결과창은 보통 승패 입력 전에 와서, 결과창 수신 때는 경기가 아직 진행 중이다) Riot 기록은 아래에서 계속 찾는다.
      if (!opts.cacheOnly) {
        await this.saveFromClient(matchId).catch(() => false);
      }
      await this.runCrossref(matchId, attemptNumber, opts);
    } finally {
      this.crossrefInFlight.delete(matchId);
    }
  }

  private async runCrossref(
    matchId: string,
    attemptNumber: number,
    opts: { scheduleRetries?: boolean; cacheOnly?: boolean },
  ): Promise<void> {
    // 주기 수집기(collectPendingMatches)가 부를 때는 2분 간격 메모리 재시도를 걸지 않는다.
    // 주기 수집기가 이미 DB 백오프로 다시 부르므로, 여기서 또 걸면 실패할 때마다
    // Riot 호출이 몇 배로 불어난다.
    const retryLater = () =>
      opts.scheduleRetries === false
        ? Promise.resolve()
        : this.schedulePuuidCrossrefRetry(matchId, attemptNumber);
    try {
      this.logger.log(
        `[PuuidCrossref] 커스텀 전적 수집 시작 matchId=${matchId} (시도 ${attemptNumber})`,
      );

      const match = await this.prisma.match.findUnique({
        where: { id: matchId },
        include: {
          teamA: {
            include: {
              members: {
                include: {
                  user: {
                    include: {
                      riotAccounts: { where: { isPrimary: true }, take: 1 },
                    },
                  },
                },
              },
            },
          },
          teamB: {
            include: {
              members: {
                include: {
                  user: {
                    include: {
                      riotAccounts: { where: { isPrimary: true }, take: 1 },
                    },
                  },
                },
              },
            },
          },
          rosterSnapshots: true,
        },
      });

      if (!match) {
        this.logger.error(`[PuuidCrossref] 매치 없음: ${matchId}`);
        return;
      }

      if (
        !(match.teamAId ?? match.teamA?.id ?? match.teamAIdSnapshot) ||
        !(match.teamBId ?? match.teamB?.id ?? match.teamBIdSnapshot)
      ) {
        this.logger.warn(`[PuuidCrossref] 팀 미배정: ${matchId}`);
        return;
      }

      // A previous attempt can persist the Riot ID before participant storage
      // fails. Reuse that ID instead of trying to discover the same match again.
      if (match.riotMatchId) {
        const knownMatchData = await this.riotMatchService.getMatchById(
          match.riotMatchId,
          3,
          "background",
          {
            emitCacheEvent: false,
            propagateKnownPuuids: false,
          },
        );

        if (!knownMatchData) {
          this.logger.warn(
            `[PuuidCrossref] 저장된 Riot 매치 재조회 실패: ${match.riotMatchId}`,
          );
          await retryLater();
          return;
        }

        await this.saveMatchData(
          matchId,
          match,
          knownMatchData,
          match.riotMatchId,
        );
        this.clearRetryTimer(`crossref:${matchId}`);
        this.logger.log(
          `[PuuidCrossref] 저장된 Riot 매치로 전적 복구 완료 matchId=${matchId} riotMatchId=${match.riotMatchId}`,
        );
        return;
      }

      // 참가자 PUUID 수집 (teamA + teamB)
      const expectedMembers = this.buildExpectedMembers(match);

      if (expectedMembers.length < 2) {
        this.logger.warn(
          `[PuuidCrossref] Riot 계정 연동 유저 부족 (${expectedMembers.length}명), 수집 불가 matchId=${matchId}`,
        );
        return;
      }

      // 경기 중에 관전(Spectator) API 로 잡아 둔 게임 ID 가 있으면 그 판을 바로 가져온다.
      // 참가자 목록을 뒤질 필요가 없고, 연달아 친 앞 판을 잘못 이을 위험도 없다.
      // (캐시만 보는 호출은 Riot API 를 부르지 않기로 했으니 건너뛴다 — 아래 캐시 탐색이 대신 찾는다)
      if (match.spectatorGameId && !opts.cacheOnly) {
        const liveData = await this.riotMatchService.getMatchById(
          match.spectatorGameId,
          3,
          "background",
          { emitCacheEvent: false, propagateKnownPuuids: false },
        );
        if (!liveData) {
          // 게임은 끝났지만 Riot 에 아직 안 올라왔다 — 같은 ID 로 나중에 다시 본다
          this.logger.log(
            `[PuuidCrossref] 관전 ID ${match.spectatorGameId} 아직 조회 불가 — 재시도 matchId=${matchId}`,
          );
          await retryLater();
          return;
        }
        const scored = this.scoreCrossrefCandidate(
          match.spectatorGameId,
          1,
          1,
          match,
          expectedMembers,
          liveData,
          match.completedAt ?? new Date(),
        );
        const claimedBy = await this.prisma.match.findFirst({
          where: {
            isInternal: true,
            riotMatchId: match.spectatorGameId,
            NOT: { id: matchId },
          },
          select: { id: true },
        });
        if (scored.valid && !claimedBy) {
          await this.saveMatchData(
            matchId,
            match,
            liveData,
            match.spectatorGameId,
          );
          this.clearRetryTimer(`crossref:${matchId}`);
          this.logger.log(
            `[PuuidCrossref] 관전 ID 로 전적 수집 완료 matchId=${matchId} riotMatchId=${match.spectatorGameId}`,
          );
          return;
        }
        // 검증 실패(다른 판을 잡았던 경우 등) — 평소 방식으로 다시 찾는다
        this.logger.warn(
          `[PuuidCrossref] 관전 ID 검증 실패 — 참가자 대조로 진행 matchId=${matchId}: ${this.formatCrossrefCandidate(scored)}${claimedBy ? ` claimedBy=${claimedBy.id}` : ""}`,
        );
      }

      const assignedRiotMatches = await this.prisma.match.findMany({
        where: {
          id: { not: matchId },
          isInternal: true,
          riotMatchId: { not: null },
        },
        select: { riotMatchId: true },
      });
      const assignedRiotMatchIds = new Set(
        assignedRiotMatches
          .map((assigned) => assigned.riotMatchId)
          .filter((id): id is string => Boolean(id)),
      );

      // 탐색 시간 범위: 게임 시작 5분 전 ~ 종료 20분 후 (Riot API 처리 지연 고려)
      // startedAt이 없으면 completedAt 기준 90분 전으로 fallback
      const completedAt = match.completedAt ?? new Date();
      const startAnchor = (match as any).startedAt
        ? new Date((match as any).startedAt)
        : new Date(completedAt.getTime() - 90 * 60 * 1000);
      const startTime = Math.floor(
        (startAnchor.getTime() - 5 * 60 * 1000) / 1000,
      );
      const endTime = Math.floor(
        (completedAt.getTime() + 20 * 60 * 1000) / 1000,
      );

      // 같은 방의 다른 매치가 이미 가져간 Riot 게임은 후보에서 제외한다.
      //
      // 다전제(3판 2선 등)에서는 같은 10명이 연달아 경기하므로 1세트 게임이
      // 2세트의 탐색 시간창(시작 5분 전 ~ 종료 20분 후)에도 그대로 잡힌다.
      // 참가자·커스텀 여부 검증은 모두 통과하기 때문에 시간 근접도만으로는
      // 같은 riotMatchId가 두 세트에 중복 할당될 수 있다.
      const claimedRiotMatchIds = match.roomId
        ? new Set(
            (
              await this.prisma.match.findMany({
                where: {
                  roomId: match.roomId,
                  riotMatchId: { not: null },
                  NOT: { id: matchId },
                },
                select: { riotMatchId: true },
              })
            )
              .map((m: { riotMatchId: string | null }) => m.riotMatchId)
              .filter((id: string | null): id is string => id !== null),
          )
        : new Set<string>();

      // 크로스레퍼런스: 멤버를 한 명씩 순회하며 후보를 찾는다.
      //
      // 같은 매치를 치른 사람들이므로 한 명의 매치 목록만 있어도 후보는 나온다.
      // 실제 검증(연동 참가자 전원 일치 / 팀 배치 정합 / 커스텀 여부 / 종료 시각)은
      // 어차피 매치 상세로 하기 때문에, 여러 명의 목록을 교집합낼 필요가 없다.
      //
      // 이전에는 샘플 3명 목록에 모두 나타나야(minCandidateHits=3) 후보로 인정했는데,
      // Riot 인덱싱 지연으로 한 명에게만 아직 안 보여도 후보가 0이 되어 통째로
      // 재시도로 빠졌다. 순차 탐색은 API 호출도 줄고(대개 목록 1회) 한 명이 실패해도
      // 다음 멤버로 넘어가므로 더 견고하다.
      const sampleMembers = this.selectCrossrefSampleMembers(expectedMembers);
      const evaluatedCandidates: CrossrefCandidateScore[] = [];
      const inspectedMatchIds = new Set<string>();
      // 한 멤버의 목록에서 상세 조회할 후보 수 상한 (API 호출 폭주 방지)
      const MAX_DETAIL_LOOKUPS_PER_MEMBER = 5;

      // 1) 이미 받아 둔 캐시부터 본다 — 누가 전적을 조회하면서 이 판(커스텀 게임)을
      //    이미 받아 왔을 수 있다. 찾으면 Riot API 를 한 번도 부르지 않고 끝난다.
      const cachedCandidates = await this.findCachedCustomGames(
        startAnchor.getTime() - 5 * 60 * 1000,
        completedAt.getTime() + 2 * 60 * 60 * 1000,
      );
      for (const cached of cachedCandidates) {
        if (assignedRiotMatchIds.has(cached.matchId)) continue;
        if (claimedRiotMatchIds.has(cached.matchId)) continue;
        inspectedMatchIds.add(cached.matchId);
        evaluatedCandidates.push(
          this.scoreCrossrefCandidate(
            cached.matchId,
            1,
            1,
            match,
            expectedMembers,
            cached.data,
            completedAt,
          ),
        );
      }
      const cacheHit = evaluatedCandidates.some(
        (candidate) =>
          candidate.valid &&
          candidate.timeDeltaMs !== null &&
          candidate.timeDeltaMs <= CACHE_ACCEPT_MAX_DELTA_MS,
      );
      if (cacheHit) {
        this.logger.log(
          `[PuuidCrossref] 캐시에서 후보 발견 — Riot API 조회 생략 matchId=${matchId}`,
        );
      }

      // 2) 캐시에 없으면 멤버별 최근 목록을 Riot 에서 받아 찾는다 (캐시만 보는 호출이면 건너뜀)
      const membersToScan = cacheHit || opts.cacheOnly ? [] : sampleMembers;
      for (let i = 0; i < membersToScan.length; i++) {
        const ids = await this.riotMatchService.getMatchIdsByPuuid(
          membersToScan[i].puuid,
          0,
          20, // 최근 20개로 늘려 누락 방지 (기존 10개에서 증가)
          undefined, // 수동 사설방은 queueId가 0이 아닐 수 있어 상세 데이터로 검증
          undefined,
          3,
          startTime,
          endTime,
          "background",
        );

        this.logger.debug(
          `[PuuidCrossref] puuid[${i}] 시간창 내 매치 ${ids.length}개`,
        );

        let lookups = 0;
        for (const candidateMatchId of new Set(ids)) {
          if (assignedRiotMatchIds.has(candidateMatchId)) continue;
          // 앞선 멤버에서 이미 검증에 실패한 매치는 다시 볼 필요가 없다.
          if (inspectedMatchIds.has(candidateMatchId)) continue;
          // 다른 세트가 이미 가져간 게임은 상세 조회조차 하지 않는다 (API 호출 절약).
          if (claimedRiotMatchIds.has(candidateMatchId)) continue;
          if (lookups >= MAX_DETAIL_LOOKUPS_PER_MEMBER) break;
          inspectedMatchIds.add(candidateMatchId);
          lookups++;

          const candidateData = await this.riotMatchService.getMatchById(
            candidateMatchId,
            3,
            "background",
            {
              emitCacheEvent: false,
              propagateKnownPuuids: false,
            },
          );

          if (!candidateData) {
            this.logger.warn(
              `[PuuidCrossref] 후보 매치 상세 조회 실패: ${candidateMatchId}`,
            );
            continue;
          }

          const scored = this.scoreCrossrefCandidate(
            candidateMatchId,
            1, // 순차 탐색에서는 목록 교집합 히트 수를 쓰지 않는다
            1,
            match,
            expectedMembers,
            candidateData,
            completedAt,
          );
          evaluatedCandidates.push(scored);
        }

        // Riot 인덱싱은 멤버별 반영 시점이 다를 수 있다. 첫 멤버에게 이전 경기만
        // 보이는 순간에도 다른 멤버에게는 현재 경기가 보일 수 있으므로, 유효 후보를
        // 찾았더라도 샘플 멤버의 목록은 끝까지 확인한다. 상세 조회는 위 Set으로
        // 매치 ID별 한 번만 수행한다.
      }

      // 같은 팀이 연달아 여러 판을 하면 모든 판이 "유효"하다(같은 10명 / 커스텀 /
      // 시간 허용치 ±2시간). 그래서 먼저 찾은 후보를 그냥 쓰면 뒤 경기를 앞 대진에
      // 연결할 수 있다. 점수 → 종료 시각 근접 순으로 정렬해 최적 후보를 고른다.
      const bestCandidate =
        evaluatedCandidates
          .filter((candidate) => candidate.valid)
          .sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            return (
              (a.timeDeltaMs ?? Number.MAX_SAFE_INTEGER) -
              (b.timeDeltaMs ?? Number.MAX_SAFE_INTEGER)
            );
          })[0] ?? null;

      if (!bestCandidate) {
        const summary =
          evaluatedCandidates.length > 0
            ? evaluatedCandidates
                .map((candidate) => this.formatCrossrefCandidate(candidate))
                .join(" | ")
            : "no detailed candidates";
        if (opts.cacheOnly) {
          // 전적 조회 이벤트에서 캐시만 본 경우 — 못 찾는 게 정상이라 조용히 넘긴다
          this.logger.debug(
            `[PuuidCrossref] 캐시에 맞는 판 없음 matchId=${matchId}: ${summary}`,
          );
          return;
        }
        this.logger.warn(
          `[PuuidCrossref] 검증 통과 후보 없음 matchId=${matchId}: ${summary}`,
        );
        await retryLater();
        return;
      }
      const riotMatchId = bestCandidate.matchId;
      const matchData = bestCandidate.matchData;

      this.logger.log(
        `[PuuidCrossref] Riot matchId 확정: ${this.formatCrossrefCandidate(
          bestCandidate,
        )}`,
      );

      // 저장 직전 재확인 — 같은 방의 여러 세트가 동시에 수집을 돌면 위 필터를
      // 통과한 뒤에 다른 세트가 먼저 같은 게임을 확정했을 수 있다.
      //
      // 범위는 DB의 부분 유니크 인덱스(matches_internal_riotMatchId_key)와 맞춘다.
      // 방 단위로만 보면 방을 넘는 중복에서 P2002 예외로 터지므로,
      // 여기서 걸러 깔끔하게 재시도로 넘긴다.
      const alreadyClaimed = await this.prisma.match.findFirst({
        where: {
          isInternal: true,
          riotMatchId,
          NOT: { id: matchId },
        },
        select: { id: true },
      });
      if (alreadyClaimed) {
        this.logger.warn(
          `[PuuidCrossref] Riot 매치 ${riotMatchId}는 이미 매치 ${alreadyClaimed.id}에 할당됨 — matchId=${matchId} 재시도`,
        );
        await retryLater();
        return;
      }

      await this.saveMatchData(matchId, match, matchData, riotMatchId);

      this.clearRetryTimer(`crossref:${matchId}`);
      this.logger.log(
        `[PuuidCrossref] 전적 수집 완료 matchId=${matchId} riotMatchId=${riotMatchId}`,
      );
    } catch (error) {
      this.logger.error(
        `[PuuidCrossref] 전적 수집 오류 matchId=${matchId}:`,
        error,
      );
      await retryLater();
    }
  }

  /**
   * 진행 중인 내전의 실제 게임 ID 를 관전(Spectator) API 로 잡아 둔다 (2분마다, TasksService).
   *
   * 관전 API 의 gameId 에 플랫폼(KR)만 붙이면 그대로 Riot 매치 ID(KR_123…)다.
   * 경기 중에 한 번만 잡아 두면 끝난 뒤 참가자 목록을 뒤지지 않고 정확한 판을 바로
   * 가져올 수 있다 — 방송 오버레이의 결과·MVP 도 그만큼 빨리 뜬다.
   * 관전 API 는 경기가 진행 중일 때만 답하므로 결과 입력 뒤에는 잡을 수 없다.
   * 진행 중인 내전이 없으면 Riot 호출은 0 이다.
   *
   * @returns 이번에 게임 ID 를 잡은 경기 수
   */
  async captureLiveGameIds(): Promise<number> {
    if (!this.spectatorService) return 0;

    const accountInclude = {
      members: {
        include: {
          user: {
            include: {
              riotAccounts: { where: { isPrimary: true }, take: 1 },
            },
          },
        },
      },
    };
    const live = await this.prisma.match.findMany({
      where: {
        isInternal: true,
        status: "IN_PROGRESS",
        spectatorGameId: null,
        riotMatchId: null,
      },
      include: {
        teamA: { include: accountInclude },
        teamB: { include: accountInclude },
        rosterSnapshots: true,
      },
      orderBy: { startedAt: "desc" },
      // 한 틱의 Riot 호출 상한 — 경기당 최대 2명 조회
      take: 10,
    });

    let captured = 0;
    for (const match of live) {
      const members = this.buildExpectedMembers(match);
      if (members.length < 2) continue;
      const expected = new Set(members.map((member) => member.puuid));

      // 두 팀에서 한 명씩 — 한 명이 다른 게임(솔랭 등)에 있으면 다음 사람을 본다
      for (const member of this.selectCrossrefSampleMembers(members, 2)) {
        let game: CurrentGameInfo | null = null;
        try {
          game = await this.spectatorService.getActiveGameByPUUID(member.puuid);
        } catch (error) {
          this.logger.warn(
            `[LiveCapture] 관전 조회 실패 matchId=${match.id}`,
            error,
          );
          break; // 레이트 리밋 등 — 다음 틱에 다시
        }
        if (!game) continue; // 아직 로딩 전이거나 게임 밖

        const isCustom =
          game.gameQueueConfigId === 0 ||
          game.gameType?.toUpperCase() === "CUSTOM_GAME";
        const matched = game.participants.filter(
          (participant) => participant.puuid && expected.has(participant.puuid),
        ).length;
        if (!isCustom || !hasRosterMajority(matched, members.length)) continue;

        const riotMatchId = `${game.platformId}_${game.gameId}`;
        await this.prisma.match.update({
          where: { id: match.id },
          data: {
            spectatorGameId: riotMatchId,
            ...(game.gameStartTime > 0
              ? { liveStartedAt: new Date(game.gameStartTime) }
              : {}),
          },
        });
        captured++;
        this.logger.log(
          `[LiveCapture] 게임 ID 확보 matchId=${match.id} riotMatchId=${riotMatchId} (참가자 ${matched}/${members.length})`,
        );
        break;
      }
    }
    return captured;
  }

  /**
   * 캐시(riot_match_cache)에 이미 받아 둔 커스텀 게임 중 종료 시각이 [fromMs, toMs] 인 판.
   * 검증(참가자·팀 배치·시간)은 호출부가 scoreCrossrefCandidate 로 한다.
   * 캐시 조회가 실패해도 수집은 Riot API 로 이어가야 하므로 빈 목록을 돌려준다.
   */
  private async findCachedCustomGames(
    fromMs: number,
    toMs: number,
  ): Promise<Array<{ matchId: string; data: MatchDto }>> {
    try {
      const rows = await this.prisma.riotMatchCache.findMany({
        where: {
          gameEnd: { gte: new Date(fromMs), lte: new Date(toMs) },
          // 표준 커스텀(queueId 0) + 수동 로비(queueId 가 다를 수 있어 gameType 으로)
          OR: [
            { queueId: 0 },
            { data: { path: ["info", "gameType"], equals: "CUSTOM_GAME" } },
          ],
        },
        select: { matchId: true, data: true },
        orderBy: { gameEnd: "desc" },
        take: 30,
      });
      return rows
        .map((row) => ({
          matchId: row.matchId,
          data: row.data as unknown as MatchDto,
        }))
        .filter((row) => row.data?.info && isRiotCustomGame(row.data));
    } catch (error) {
      this.logger.warn(
        `[PuuidCrossref] 캐시 조회 실패 — Riot API 로 진행`,
        error,
      );
      return [];
    }
  }

  /**
   * 누군가 전적을 조회해 새 Riot 매치가 캐시에 저장되면, 그 판이 커스텀 게임일 때
   * 그 시각 근처의 미수집 내전에 바로 맞춰 본다.
   *
   * 유저 전적 화면·동기화는 최근 판을 통째로 받아 오므로 내전 판도 함께 딸려 온다.
   * 수집기가 따로 Riot 을 다시 부를 필요 없이 그 결과를 그대로 쓴다(추가 API 호출 0).
   */
  @OnEvent("riot.match.cached")
  async onRiotMatchCached(payload: { matchId: string }): Promise<void> {
    if (!payload?.matchId) return;
    try {
      const cached = await this.prisma.riotMatchCache.findUnique({
        where: { matchId: payload.matchId },
        select: { data: true, gameEnd: true },
      });
      const data = cached?.data as unknown as MatchDto | undefined;
      if (!cached || !data?.info || !isRiotCustomGame(data)) return;

      // 이미 다른 내전이 가져간 판이면 볼 필요 없다
      const claimed = await this.prisma.match.findFirst({
        where: { isInternal: true, riotMatchId: payload.matchId },
        select: { id: true },
      });
      if (claimed) return;

      // 결과 입력(completedAt)은 게임 종료 뒤에 하므로 종료 시각 이후 ~2시간 안의 미수집 판
      const gameEndMs = cached.gameEnd.getTime();
      const pending = await this.prisma.match.findMany({
        where: {
          isInternal: true,
          status: "COMPLETED",
          // 방장 결과창 전적(client)도 — 받아 둔 Riot 기록으로 공짜로 덮어쓴다
          OR: [{ dataCollected: false }, { dataSource: "client" }],
          riotMatchId: null,
          completedAt: {
            gte: new Date(gameEndMs - CACHE_ACCEPT_MAX_DELTA_MS),
            lte: new Date(gameEndMs + 2 * 60 * 60 * 1000),
          },
        },
        select: { id: true },
        orderBy: { completedAt: "asc" },
        take: 5,
      });

      for (const { id } of pending) {
        await this.collectMatchDataByPuuidCrossref(id, 1, {
          scheduleRetries: false,
          cacheOnly: true,
        });
      }
    } catch (error) {
      this.logger.warn(
        `[PuuidCrossref] 전적 조회 이벤트로 내전 채우기 실패 riotMatchId=${payload.matchId}`,
        error,
      );
    }
  }

  /**
   * PUUID 크로스레퍼런스 재시도 스케줄러 (최대 5회, 2분 간격)
   */
  private async schedulePuuidCrossrefRetry(
    matchId: string,
    attemptNumber: number,
  ): Promise<void> {
    const maxAttempts = 5;
    const delayMs = 2 * 60 * 1000; // 2분
    const timerKey = `crossref:${matchId}`;

    if (attemptNumber >= maxAttempts) {
      this.logger.error(
        `[PuuidCrossref] 최대 재시도(${maxAttempts}회) 초과 matchId=${matchId}`,
      );
      this.clearRetryTimer(timerKey);
      return;
    }

    if (this.retryTimers.has(timerKey)) {
      return;
    }

    const nextAttempt = attemptNumber + 1;
    this.logger.log(
      `[PuuidCrossref] 재시도 예약 ${nextAttempt}/${maxAttempts} matchId=${matchId} (${delayMs / 1000}초 후)`,
    );

    const timer = setTimeout(async () => {
      this.retryTimers.delete(timerKey);
      await this.collectMatchDataByPuuidCrossref(matchId, nextAttempt);
    }, delayMs);
    this.retryTimers.set(timerKey, timer);
  }

  /**
   * Schedule a retry for data collection
   */
  private async scheduleRetry(
    matchId: string,
    attemptNumber: number,
  ): Promise<void> {
    const maxAttempts = 5;
    const delayMs = 60000; // 1 minute

    if (attemptNumber >= maxAttempts) {
      this.logger.error(
        `Max retry attempts (${maxAttempts}) reached for match ${matchId}`,
      );
      this.clearRetryTimer(matchId);
      return;
    }

    if (this.retryTimers.has(matchId)) {
      this.logger.debug(
        `Retry already scheduled for match ${matchId}, skipping duplicate`,
      );
      return;
    }

    const nextAttempt = attemptNumber + 1;

    this.logger.log(
      `Scheduling retry ${nextAttempt}/${maxAttempts} for match ${matchId} in ${delayMs}ms`,
    );

    const timer = setTimeout(async () => {
      this.retryTimers.delete(matchId);
      try {
        await this.collectMatchData(matchId, nextAttempt);
      } catch (error) {
        this.logger.error(
          `Retry ${nextAttempt} failed for match ${matchId}`,
          error,
        );
        await this.scheduleRetry(matchId, nextAttempt);
      }
    }, delayMs);
    this.retryTimers.set(matchId, timer);
  }

  /**
   * 전적 미수집 완료 매치를 일괄 재처리한다.
   * - tournamentCode 있음 → Tournament API 경로
   * - tournamentCode 없음 → PUUID 크로스레퍼런스 경로
   */
  async collectPendingMatches(): Promise<void> {
    try {
      const now = Date.now();

      // 백오프가 끝난 매치만 대상으로 삼는다.
      // 계속 실패하는 최신 매치가 매 사이클 20개 슬롯을 독점하면 이전 미수집
      // 경기가 영영 처리되지 못하므로, 실패할수록 뒤로 미루고 상한을 넘기면 제외한다.
      const candidates = await this.prisma.match.findMany({
        where: {
          status: "COMPLETED",
          // 방이 삭제된 뒤에도 보존되는 내부 내전 매치만 대상
          isInternal: true,
          // 아직 못 걷은 판 + 결과창으로만 채운 판(Riot 기록으로 덮어쓰려고)
          AND: [{ OR: [{ dataCollected: false }, { dataSource: "client" }] }],
          collectAttempts: { lt: MAX_COLLECT_ATTEMPTS },
          // 토너먼트 코드·riotMatchId 가 있으면 언제든, 없는 수동 사설방은 최근 판만 본다.
          //
          // 예전에는 "수동 사설방은 match-v5 에 안 나온다"고 보고 수동 사설방을 통째로
          // 뺐다. 그런데 관리자 재수집(같은 크로스레퍼런스)은 성공한다 — 즉 Riot 에 늦게
          // 올라올 뿐 찾을 수 있다. 빼 두면 경기 직후 2분×5회(메모리 타이머, 재시작 시 소실)
          // 안에 못 찾은 판은 영영 미수집으로 남아 관리자가 하나씩 재수집해야 했다.
          // Riot 예산은 아래 지수 백오프(15분→…→24시간)와 시도 상한(MAX_COLLECT_ATTEMPTS),
          // 그리고 경기 당일(CROSSREF_SWEEP_WINDOW_MS) 판으로 묶는다.
          OR: [
            { tournamentCode: { not: null } },
            { riotMatchId: { not: null } },
            // 경기 중 관전으로 게임 ID 를 잡아 둔 판 — 정확한 ID 라 기간 제한 없이 다시 본다
            { spectatorGameId: { not: null } },
            { completedAt: { gte: new Date(now - CROSSREF_SWEEP_WINDOW_MS) } },
          ],
        },
        select: {
          id: true,
          tournamentCode: true,
          riotMatchId: true,
          collectAttempts: true,
          lastCollectAttemptAt: true,
        },
        // 1순위: 시도 횟수가 적은 것 — 한 번도 시도하지 않은 매치가 항상 먼저 처리된다.
        // 2순위: 같은 시도 횟수라면 최근 경기부터 (사용자가 기다리는 건 방금 끝난 판이다).
        orderBy: [{ collectAttempts: "asc" }, { completedAt: "desc" }],
        take: COLLECT_CANDIDATE_POOL,
      });

      const matches = candidates
        .filter((match) => this.isCollectBackoffElapsed(match, now))
        .slice(0, COLLECT_BATCH_SIZE);

      // 제외된 건수를 로그에 남긴다 — "왜 안 걷히지?"를 로그만 보고 판단할 수 있어야 한다.
      // (수동 사설방 중 자동 재시도 기간이 지난 판 — 관리자 재수집으로만 걷힌다)
      const uncollectableCount = await this.prisma.match.count({
        where: {
          status: "COMPLETED",
          dataCollected: false,
          isInternal: true,
          tournamentCode: null,
          riotMatchId: null,
          spectatorGameId: null,
          completedAt: { lt: new Date(now - CROSSREF_SWEEP_WINDOW_MS) },
        },
      });

      this.logger.log(
        `Found ${matches.length} matches pending data collection ` +
          `(백오프 대기 중 ${candidates.length - matches.length}건, ` +
          `자동 재시도 기간 지나 제외 ${uncollectableCount}건)`,
      );

      for (const match of matches) {
        // 시도 횟수를 먼저 기록한다. 수집이 성공하면 dataCollected=true가 되어
        // 어차피 대상에서 빠지고, 실패하면 이 값이 다음 백오프 간격을 늘린다.
        await this.prisma.match.update({
          where: { id: match.id },
          data: {
            collectAttempts: { increment: 1 },
            lastCollectAttemptAt: new Date(),
          },
        });

        if (match.tournamentCode && !match.riotMatchId) {
          await this.collectMatchData(match.id);
        } else {
          // 실패하면 다음 주기에 백오프 간격만큼 뒤에 다시 본다 — 메모리 재시도는 걸지 않는다
          await this.collectMatchDataByPuuidCrossref(match.id, 1, {
            scheduleRetries: false,
          });
        }
        // 연속 요청으로 rate limit 초과 방지
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    } catch (error) {
      this.logger.error("Error collecting pending matches:", error);
    }
  }

  /** 실패 횟수에 따른 지수 백오프가 지났는지 판단한다. */
  private isCollectBackoffElapsed(
    match: { collectAttempts: number; lastCollectAttemptAt: Date | null },
    now: number,
  ): boolean {
    if (match.collectAttempts === 0 || !match.lastCollectAttemptAt) return true;

    // 15분 → 30분 → 1시간 → 2시간 … (상한 24시간)
    const backoffMs = Math.min(
      COLLECT_BASE_BACKOFF_MS * 2 ** (match.collectAttempts - 1),
      COLLECT_MAX_BACKOFF_MS,
    );

    return now - match.lastCollectAttemptAt.getTime() >= backoffMs;
  }

  private clearRetryTimer(matchId: string): void {
    const timer = this.retryTimers.get(matchId);
    if (timer) {
      clearTimeout(timer);
      this.retryTimers.delete(matchId);
    }
  }
}
