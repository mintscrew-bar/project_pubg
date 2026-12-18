import { MatchMedalService } from "../medal/match-medal.service";
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Inject,
  forwardRef,
  Optional,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../prisma/prisma.service";
import { RiotTournamentService } from "../riot/riot-tournament.service";
import { MatchDataCollectionService } from "./match-data-collection.service";
import { NotificationService } from "../notification/notification.service";
import { MatchBracketService, Bracket } from "./match-bracket.service";
import { MatchAdvancementService } from "./match-advancement.service";
import { MatchSeriesService } from "./match-series.service";
import { RankingService } from "../ranking/ranking.service";
import { BalanceScoreService } from "../common/balance-score.service";
import { NO_TEST_BOT_MATCH_WHERE } from "../common/test-bot.util";
import {
  Prisma,
  RoomStatus,
  MatchStatus,
  BracketType,
  VoteType,
} from "@nexus/database";
import {
  getChampionKoreanName,
  getSummonerSpellKoreanName,
} from "@nexus/types";

// Re-export types for backward compatibility
export type { BracketMatch, Bracket } from "./match-bracket.service";
import {
  resolveMatchMembers,
  resolveWinnerSlot,
  type TeamSlot,
} from "./match-roster.util";

@Injectable()
export class MatchService {
  private readonly logger = new Logger(MatchService.name);
  private discordBotService: any;
  private discordVoiceService: any;

  // Tournament API 활성화 여부 — 환경변수 TOURNAMENT_API_ENABLED=true 로 제어
  private readonly tournamentApiEnabled: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly riotTournamentService: RiotTournamentService,
    @Inject(forwardRef(() => MatchDataCollectionService))
    private readonly matchDataCollectionService: MatchDataCollectionService,
    private readonly notificationService: NotificationService,
    private readonly matchBracketService: MatchBracketService,
    private readonly matchAdvancementService: MatchAdvancementService,
    private readonly matchSeriesService: MatchSeriesService,
    private readonly balanceScores: BalanceScoreService,
    @Optional() private readonly rankingService?: RankingService,
    @Optional() private readonly matchMedals?: MatchMedalService,
    @Optional() @Inject("DISCORD_BOT_SERVICE") discordBot?: any,
    @Optional() @Inject("DISCORD_VOICE_SERVICE") discordVoice?: any,
  ) {
    this.discordBotService = discordBot;
    this.discordVoiceService = discordVoice;
    this.tournamentApiEnabled =
      this.configService.get<string>("TOURNAMENT_API_ENABLED") === "true";
  }

  /**
   * 디스코드 모집 공지 패널을 지금 상태로 다시 그린다.
   *
   * 롤 경기 시작·결과·대회 종료를 새 메시지로 따로 보내던 것을 없애고 패널 하나로
   * 합쳤다. 패널은 30초 동기화로도 따라가지만, 결과가 난 순간 바로 보이게 한다.
   * 공지 실패로 경기 진행이 막히면 안 되므로 기다리지 않는다.
   */
  private refreshDiscordPanel(roomId: string): void {
    void this.discordBotService
      ?.updateRoomNotification?.(roomId)
      .catch((error: unknown) =>
        this.logger.warn(
          `Discord room panel refresh failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  // ========================================
  // Bracket Generation (delegated to MatchBracketService)
  // ========================================

  async generateBracket(hostId: string, roomId: string): Promise<Bracket> {
    const bracket = await this.matchBracketService.generateBracket(
      hostId,
      roomId,
    );

    if (this.tournamentApiEnabled) {
      await this.autoGenerateCodesForRoom(roomId);
    }

    return bracket;
  }

  // ========================================
  // Riot Tournament Code Integration
  // ========================================

  async generateTournamentCode(
    hostId: string,
    matchId: string,
  ): Promise<string> {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        teamA: {
          include: {
            members: {
              include: {
                user: true,
              },
            },
          },
        },
        teamB: {
          include: {
            members: {
              include: {
                user: true,
              },
            },
          },
        },
        room: true,
      },
    });

    if (!match) {
      throw new NotFoundException("Match not found");
    }

    // 토너먼트 코드 발급은 내부(roomId 있는) 매치에만 적용 — 외부 인제스트 매치는 해당 없음
    if (!match.room) {
      throw new BadRequestException(
        "Tournament code requires an internal match",
      );
    }

    if (match.room.hostId !== hostId) {
      throw new ForbiddenException("Only host can generate tournament code");
    }

    if (match.tournamentCode) {
      return match.tournamentCode;
    }

    if (!match.teamA || !match.teamB) {
      throw new BadRequestException("Match teams are not yet assigned (TBD)");
    }

    let tournamentCode: string;

    try {
      // Call Riot Tournament API to generate code
      tournamentCode =
        await this.riotTournamentService.createTournamentCode(matchId);
      this.logger.log(
        `Generated Riot tournament code for match ${matchId}: ${tournamentCode}`,
      );
    } catch (error: any) {
      // Fallback to placeholder code if Riot API is not configured or fails
      this.logger.warn(
        `Failed to generate Riot tournament code, using placeholder: ${error.message}`,
      );
      tournamentCode = `NEXUS-${match.id.substring(0, 8).toUpperCase()}`;
    }

    // Update match with tournament code
    await this.prisma.match.update({
      where: { id: matchId },
      data: { tournamentCode },
    });

    // 디스코드는 새 메시지 대신 모집 공지 패널에 코드를 싣는다(운영자 결정,
    // 2026-09-22: "패널 하나로 끝내자"). 발급 직후 바로 다시 그린다.
    this.refreshDiscordPanel(match.room.id);

    return tournamentCode;
  }

  /**
   * Auto-generate tournament codes for all matches in a room
   * that have both teams assigned but no tournament code yet.
   */
  private async autoGenerateCodesForRoom(roomId: string): Promise<void> {
    const matches = await this.prisma.match.findMany({
      where: {
        roomId,
        teamAId: { not: null },
        teamBId: { not: null },
        tournamentCode: null,
      },
      select: { id: true },
    });

    for (const match of matches) {
      try {
        let code: string;
        try {
          code = await this.riotTournamentService.createTournamentCode(
            match.id,
          );
        } catch {
          code = `NEXUS-${match.id.substring(0, 8).toUpperCase()}`;
        }

        await this.prisma.match.update({
          where: { id: match.id },
          data: { tournamentCode: code },
        });

        this.logger.log(
          `Auto-generated tournament code for match ${match.id}: ${code}`,
        );
      } catch (error) {
        this.logger.warn(
          `Failed to auto-generate code for match ${match.id}:`,
          error,
        );
      }
    }
  }

  // ========================================
  // Match Management
  // ========================================

  async startMatch(hostId: string, matchId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: { room: true },
    });

    if (!match) {
      throw new NotFoundException("Match not found");
    }

    // 매치 시작은 내부(roomId 있는) 매치에만 적용 — 외부 인제스트 매치는 시작 개념이 없음
    if (!match.room) {
      throw new BadRequestException(
        "Cannot start an external (ingested) match",
      );
    }

    if (match.room.hostId !== hostId) {
      throw new ForbiddenException("Only host can start match");
    }

    if (match.status !== MatchStatus.PENDING) {
      throw new BadRequestException(
        `Match already started or completed. Current status: ${match.status}`,
      );
    }

    // Validate teams are assigned before starting
    if (!match.teamAId || !match.teamBId) {
      throw new BadRequestException(
        "Cannot start match: teams are not yet assigned (TBD). Please wait for previous round to complete.",
      );
    }

    await this.prisma.match.update({
      where: { id: matchId },
      data: {
        status: MatchStatus.IN_PROGRESS,
        startedAt: new Date(),
      },
    });

    // 다전제: 세트가 시작되면 시리즈도 진행 중으로 올린다.
    // 대진표가 시리즈 상태를 슬롯 상태로 쓰므로, 여기서 안 올리면
    // 경기 중인데 슬롯이 "대기 중"으로 남는다.
    await this.matchSeriesService.markInProgress(matchId);

    await this.prisma.room.update({
      where: { id: match.room.id },
      data: { broadcastFocusMatchId: matchId },
    });

    this.logger.log(`Match ${matchId} started by host ${hostId}`);

    return {
      message: "Match started",
      tournamentCode: match.tournamentCode,
      matchId,
      roomId: match.room.id,
    };
  }

  async reportMatchResult(hostId: string, matchId: string, winnerId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        room: true,
        teamA: true,
        teamB: true,
      },
    });

    if (!match) {
      throw new NotFoundException("Match not found");
    }

    // 결과 보고는 내부(roomId 있는) 매치에만 적용 — 외부 인제스트 매치는 결과가 이미 확정 상태
    if (!match.room || !match.roomId) {
      throw new BadRequestException(
        "Cannot report result for an external (ingested) match",
      );
    }

    // 스트리머 모드 방은 방장(스트리머)만 보고한다 — 방송 내전에서 시청자 팀장이
    // 결과를 잘못 누르는 일을 막는다. 그 밖의 방은 방장과 양 팀 팀장이 보고한다.
    if (match.room.streamerMode) {
      if (match.room.hostId !== hostId) {
        throw new ForbiddenException(
          "스트리머 모드 방은 방장만 결과를 보고할 수 있습니다.",
        );
      }
    } else {
      const captainAId = match.teamA?.captainId;
      const captainBId = match.teamB?.captainId;
      const isAuthorized =
        match.room.hostId === hostId ||
        (captainAId && captainAId === hostId) ||
        (captainBId && captainBId === hostId);
      if (!isAuthorized) {
        throw new ForbiddenException(
          "호스트 또는 팀장만 결과를 보고할 수 있습니다.",
        );
      }
    }

    if (match.status !== MatchStatus.IN_PROGRESS) {
      throw new BadRequestException(
        `Match is not in progress. Current status: ${match.status}`,
      );
    }

    // Validate teams are assigned
    if (!match.teamAId || !match.teamBId) {
      throw new BadRequestException(
        "Match teams are not yet assigned (TBD). Cannot report result.",
      );
    }

    if (winnerId !== match.teamAId && winnerId !== match.teamBId) {
      throw new BadRequestException(
        `Invalid winner team. Winner ID ${winnerId} does not match either team A (${match.teamAId}) or team B (${match.teamBId})`,
      );
    }

    const updateResult = await this.completeInternalMatchWithSnapshot(
      matchId,
      winnerId,
    );

    if (updateResult.count === 0) {
      throw new BadRequestException(
        "Match result was already reported by another request.",
      );
    }

    // Re-fetch match after atomic update to get fresh data
    const updatedMatch = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: { room: true, teamA: true, teamB: true },
    });

    if (!updatedMatch) {
      throw new NotFoundException("Match not found after update");
    }

    // 위에서 roomId는 이미 검증됨 — 동일 매치이므로 updatedMatch.roomId도 NULL이 아님
    const roomId = updatedMatch.roomId;
    if (!roomId) {
      throw new BadRequestException("Internal match required for reporting");
    }

    await this.prisma.room.update({
      where: { id: roomId },
      data: { broadcastFocusMatchId: matchId },
    });

    // 승패는 Riot 데이터와 무관하게 여기서 확정된다. 예전에는 랭킹 갱신이
    // Riot 전적 수집 성공 후에만 돌아서, 수집이 불가능한 수동 사설방의 결과는
    // 랭킹에 영원히 반영되지 않았다.
    // 결과 응답 전에 끝까지 기다린다. 수동 사설방은 Riot 재수집이 불가능할 수 있어
    // fire-and-forget 작업이 서버 재시작과 겹치면 전적을 복구할 기회가 없다.
    await this.updateRankingsForMatch(matchId);

    // 경기 메달 정산 (완주·승리·첫 내전 등). 실패해도 결과 처리는 계속한다 —
    // 놓친 건 30분마다 도는 정리 작업이 메운다(MatchMedalService.reconcileRecent)
    this.matchMedals?.settleMatchQuietly(matchId);

    // 다전제: 게임 결과를 시리즈에 반영한다.
    // 아직 선취 승수에 도달하지 않았으면 진출시키지 않고 다음 세트를 만든다
    // (세트 생성은 applyGameResult 안에서 처리).
    // 시리즈가 없는 매치(외부 인제스트 / 시리즈 도입 이전 방)는 null이 오고,
    // 이 경우 기존처럼 한 판 = 진출로 동작한다.
    const seriesProgress =
      await this.matchSeriesService.applyGameResult(matchId);
    const seriesClinched = seriesProgress ? seriesProgress.clinched : true;
    // 진출하는 건 게임 승자가 아니라 시리즈 승자다 (단판이면 같다).
    const advancingWinnerId = seriesProgress?.seriesWinnerId ?? winnerId;

    // Advance winner to next round (delegated to MatchAdvancementService)
    let bracketAdvanced = false;
    if (!seriesClinched) {
      this.logger.log(
        `[Match] 시리즈 진행 중 — seriesId=${seriesProgress?.seriesId} ` +
          `${seriesProgress?.teamAWins}-${seriesProgress?.teamBWins} (Bo${seriesProgress?.bestOf}), 진출 보류`,
      );
    } else if (updatedMatch.bracketType === BracketType.SINGLE_ELIMINATION) {
      if (updatedMatch.round && updatedMatch.matchNumber) {
        try {
          bracketAdvanced =
            await this.matchAdvancementService.advanceWinnerToNextRound(
              roomId,
              updatedMatch.round,
              updatedMatch.matchNumber,
              advancingWinnerId,
            );
        } catch (advanceError) {
          // 브래킷 진급 실패: 매치 결과는 이미 기록됐으므로 롤백하지 않고 에러만 기록
          this.logger.error(
            `[Match] 브래킷 진급 실패 — matchId=${matchId}, round=${updatedMatch.round}, matchNumber=${updatedMatch.matchNumber}`,
            advanceError,
          );
        }
      } else {
        this.logger.warn(
          `Cannot advance winner: match ${matchId} missing round or matchNumber`,
        );
      }
    } else if (updatedMatch.bracketType === BracketType.DOUBLE_ELIMINATION) {
      const loserId =
        advancingWinnerId === updatedMatch.teamAId
          ? updatedMatch.teamBId
          : updatedMatch.teamAId;
      if (loserId) {
        await this.matchAdvancementService.advanceDoubleElimination(
          roomId,
          // 시리즈 방이면 대진 슬롯은 시리즈다.
          updatedMatch.seriesId ?? updatedMatch.id,
          updatedMatch.bracketRound,
          advancingWinnerId,
          loserId,
        );
        bracketAdvanced = true;
      } else {
        this.logger.warn(
          `Cannot advance double elimination: match ${matchId} missing loser team ID`,
        );
      }
    }

    // 토너먼트 코드는 세트마다 새로 필요하다.
    // 다음 세트가 생겼거나 다음 라운드에 팀이 채워졌으면 코드 없는 매치에 발급한다.
    if (
      this.tournamentApiEnabled &&
      (bracketAdvanced || seriesProgress?.nextMatchId)
    ) {
      await this.autoGenerateCodesForRoom(roomId);
    }

    // 결과는 새 메시지 대신 모집 공지 패널의 대진 스코어로 보여준다.
    this.refreshDiscordPanel(roomId);

    // Send app notifications to all participants about match result
    try {
      const matchWithMembers = await this.prisma.match.findUnique({
        where: { id: matchId },
        include: {
          room: true,
          teamA: {
            include: {
              members: {
                include: {
                  user: true,
                },
              },
            },
          },
          teamB: {
            include: {
              members: {
                include: {
                  user: true,
                },
              },
            },
          },
        },
      });

      if (matchWithMembers && matchWithMembers.room) {
        const winnerMembers =
          winnerId === matchWithMembers.teamAId
            ? (matchWithMembers.teamA?.members ?? [])
            : (matchWithMembers.teamB?.members ?? []);
        const loserMembers =
          winnerId === matchWithMembers.teamAId
            ? (matchWithMembers.teamB?.members ?? [])
            : (matchWithMembers.teamA?.members ?? []);
        // 클로저 안에서 좁힘 유실 방지
        const roomName = matchWithMembers.room.name;

        // Notify winners
        await Promise.all(
          winnerMembers.map((m: { user: { id: string } }) =>
            this.notificationService.notifyMatchResult(
              m.user.id,
              matchId,
              true,
              roomName,
              roomId,
            ),
          ),
        );

        // Notify losers
        await Promise.all(
          loserMembers.map((m: { user: { id: string } }) =>
            this.notificationService.notifyMatchResult(
              m.user.id,
              matchId,
              false,
              roomName,
              roomId,
            ),
          ),
        );
      }
    } catch (error) {
      this.logger.warn("Failed to send match result notifications:", error);
    }

    // Check if bracket is complete (delegated to MatchAdvancementService)
    const allComplete =
      await this.matchAdvancementService.checkBracketCompletion(roomId);
    let tournamentCompleted = false;

    if (allComplete) {
      const room = await this.prisma.room.findUnique({
        where: { id: roomId },
        select: { status: true },
      });

      // Only update if not already completed (avoid multiple updates)
      if (room && room.status !== RoomStatus.COMPLETED) {
        // First update room status
        await this.prisma.room.update({
          where: { id: roomId },
          data: {
            status: RoomStatus.COMPLETED,
            completedAt: new Date(),
          },
        });

        this.logger.log(`Tournament completed for room ${roomId}`);

        // 방(대회)이 끝났다 — 마지막 경기를 다시 정산해 방장 완주 보너스를 준다
        this.matchMedals?.settleMatchQuietly(matchId);

        // 우승은 새 메시지 대신 모집 공지 패널의 종료 카드로 보여준다.
        this.refreshDiscordPanel(roomId);

        // Move all participants back to lobby voice channel
        try {
          if (this.discordVoiceService) {
            const moveResult =
              await this.discordVoiceService.moveAllToLobby(roomId);
            this.logger.log(
              `Moved participants to lobby for room ${roomId}: ${moveResult.success} success, ${moveResult.failed} failed`,
            );
          }
        } catch (error) {
          this.logger.warn(
            "Failed to move participants to lobby after tournament completion:",
            error,
          );
        }

        tournamentCompleted = true;
      }
    }

    if (this.tournamentApiEnabled) {
      // Tournament API 활성화: 토너먼트 코드로 Riot 매치 ID 조회
      setImmediate(() => {
        this.matchDataCollectionService
          .collectMatchData(matchId)
          .catch((error) => {
            this.logger.error(
              `Background match data collection failed for ${matchId}:`,
              error,
            );
          });
      });
    } else {
      // Tournament API 비활성화: PUUID 크로스레퍼런스로 커스텀 게임 전적 수집
      setImmediate(() => {
        this.matchDataCollectionService
          .collectMatchDataByPuuidCrossref(matchId)
          .catch((error) => {
            this.logger.error(
              `[PuuidCrossref] Background 전적 수집 실패 matchId=${matchId}:`,
              error,
            );
          });
      });
    }

    return {
      message: "Match result recorded",
      winnerId,
      tournamentCompleted,
      bracketAdvanced,
      roomId: roomId,
      // 다전제 진행 상황 — 게이트웨이가 다음 세트 안내·진영 선택을 띄우는 데 쓴다.
      series: seriesProgress,
    };
  }

  // ========================================
  // Query Methods
  // ========================================

  async findById(id: string) {
    const match = await this.prisma.match.findUnique({
      where: { id },
      include: {
        teamA: {
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    avatar: true,
                    riotAccounts: {
                      where: { isPrimary: true },
                      select: {
                        gameName: true,
                        tagLine: true,
                        tier: true,
                        rank: true,
                        mainRole: true,
                      },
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
                  select: {
                    id: true,
                    username: true,
                    avatar: true,
                    riotAccounts: {
                      where: { isPrimary: true },
                      select: {
                        gameName: true,
                        tagLine: true,
                        tier: true,
                        rank: true,
                        mainRole: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
        winner: true,
      },
    });

    if (!match) {
      throw new NotFoundException("Match not found");
    }

    return match;
  }

  /**
   * 가위바위보 진영 결정에 필요한 매치 컨텍스트 (팀/팀장/호스트/상태).
   */
  async getRpsContext(matchId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: {
        teamAId: true,
        teamBId: true,
        status: true,
        blueSideTeamId: true,
        seriesId: true,
        gameNumber: true,
        teamA: {
          select: {
            captainId: true,
            name: true,
            captain: { select: { id: true, username: true } },
          },
        },
        teamB: {
          select: {
            captainId: true,
            name: true,
            captain: { select: { id: true, username: true } },
          },
        },
        room: { select: { hostId: true } },
      },
    });
    if (!match) {
      throw new NotFoundException("Match not found");
    }

    const autoSideSwap = Boolean(match.seriesId && match.gameNumber > 1);
    let blueSideTeamId = match.blueSideTeamId;

    // 기존에 생성된 다음 세트나 복구 상태에 진영이 비어 있어도 직전 세트와
    // 반대로 확정한다. 한 번 저장한 뒤에는 재접속해도 같은 진영을 사용한다.
    if (
      autoSideSwap &&
      blueSideTeamId !== match.teamAId &&
      blueSideTeamId !== match.teamBId
    ) {
      const previous = await this.prisma.match.findFirst({
        where: {
          seriesId: match.seriesId,
          gameNumber: { lt: match.gameNumber },
          blueSideTeamId: { not: null },
        },
        orderBy: { gameNumber: "desc" },
        select: { blueSideTeamId: true },
      });
      blueSideTeamId =
        previous?.blueSideTeamId === match.teamAId
          ? match.teamBId
          : match.teamAId;

      if (blueSideTeamId) {
        await this.prisma.match.update({
          where: { id: matchId },
          data: { blueSideTeamId },
        });
      }
    }

    return {
      teamAId: match.teamAId,
      teamBId: match.teamBId,
      teamAName: match.teamA?.name ?? null,
      teamBName: match.teamB?.name ?? null,
      captainAId: match.teamA?.captainId ?? null,
      captainBId: match.teamB?.captainId ?? null,
      captainAUsername: match.teamA?.captain?.username ?? null,
      captainBUsername: match.teamB?.captain?.username ?? null,
      captainAIsBot: /^testbot_\d+$/.test(match.teamA?.captain?.username ?? ""),
      captainBIsBot: /^testbot_\d+$/.test(match.teamB?.captain?.username ?? ""),
      hostId: match.room?.hostId ?? null,
      status: match.status,
      blueSideTeamId,
      gameNumber: match.gameNumber,
      // 다전제 2세트부터는 생성 시 저장된 진영으로 바로 시작한다.
      autoSideSwap,
    };
  }

  /**
   * 진영(블루 사이드) 팀 저장. 가위바위보 결과로 호출.
   */
  async setBlueSide(matchId: string, blueSideTeamId: string) {
    await this.prisma.match.update({
      where: { id: matchId },
      data: { blueSideTeamId },
    });
  }

  async getRoomMatches(roomId: string) {
    return this.prisma.match.findMany({
      where: { roomId },
      select: {
        id: true,
        roomId: true,
        // 기록과 입력된 승패를 대조한 결과(고쳤음·불일치) — 경기 창이 알려 준다
        resultCheck: true,
        round: true,
        matchNumber: true,
        bracketRound: true,
        bracketType: true,
        status: true,
        teamAId: true,
        teamBId: true,
        winnerId: true,
        tournamentCode: true,
        // 가위바위보로 정한 진영. 대진표 카드·매치 모달이 블루/레드 표시에 쓴다.
        blueSideTeamId: true,
        scheduledAt: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
        updatedAt: true,
        // 다전제: 대진표는 시리즈 단위로 카드를 그리고 세트는 그 안에 접어 넣는다.
        seriesId: true,
        gameNumber: true,
        series: {
          select: {
            id: true,
            bestOf: true,
            status: true,
            winnerId: true,
            teamAId: true,
            teamBId: true,
          },
        },
        teamA: {
          select: {
            id: true,
            name: true,
            color: true,
            captain: { select: { id: true, username: true } },
            members: {
              select: {
                id: true,
                assignedRole: true,
                user: {
                  select: {
                    id: true,
                    username: true,
                    riotAccounts: {
                      where: { isPrimary: true },
                      take: 1,
                      select: {
                        championPreferences: {
                          orderBy: { order: "asc" },
                          select: { role: true, championId: true, order: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        teamB: {
          select: {
            id: true,
            name: true,
            color: true,
            captain: { select: { id: true, username: true } },
            members: {
              select: {
                id: true,
                assignedRole: true,
                user: {
                  select: {
                    id: true,
                    username: true,
                    riotAccounts: {
                      where: { isPrimary: true },
                      take: 1,
                      select: {
                        championPreferences: {
                          orderBy: { order: "asc" },
                          select: { role: true, championId: true, order: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        winner: {
          select: {
            id: true,
            name: true,
            color: true,
            captain: { select: { id: true, username: true } },
          },
        },
      },
      orderBy: [
        { round: "asc" },
        { matchNumber: "asc" },
        { gameNumber: "asc" },
      ],
    });
  }

  async getUserMatches(
    userId: string,
    params?: { status?: string; limit?: number; offset?: number },
  ) {
    const { status, limit = 20, offset = 0 } = params || {};

    const where: any = {
      OR: [
        { teamA: { members: { some: { userId } } } },
        { teamB: { members: { some: { userId } } } },
        { rosterSnapshots: { some: { userId } } },
      ],
    };

    if (status && status !== "ALL") {
      where.status = status;
    }

    const matches = await this.prisma.match.findMany({
      where,
      include: {
        teamA: {
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    avatar: true,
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
                  select: {
                    id: true,
                    username: true,
                    avatar: true,
                  },
                },
              },
            },
          },
        },
        winner: true,
        room: {
          select: {
            id: true,
            name: true,
          },
        },
        rosterSnapshots: {
          include: {
            user: {
              select: { id: true, username: true, avatar: true },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    });

    const buildSnapshotTeam = (
      match: (typeof matches)[number],
      teamSlot: string,
      id: string | null,
      name: string | null,
    ) =>
      id && name
        ? {
            id,
            name,
            color: null,
            captainId: null,
            members: match.rosterSnapshots
              .filter((member) => member.teamSlot === teamSlot)
              .map((member) => ({
                userId: member.userId,
                user: member.user ?? {
                  id: member.userId,
                  username: member.username,
                  avatar: null,
                },
              })),
          }
        : null;

    return matches.map((match) => ({
      ...match,
      room:
        match.room ??
        (match.roomIdSnapshot && match.roomName
          ? { id: match.roomIdSnapshot, name: match.roomName }
          : null),
      teamA:
        match.teamA ??
        buildSnapshotTeam(match, "A", match.teamAIdSnapshot, match.teamAName),
      teamB:
        match.teamB ??
        buildSnapshotTeam(match, "B", match.teamBIdSnapshot, match.teamBName),
      winner:
        match.winner ??
        (match.winnerIdSnapshot && match.winnerName
          ? { id: match.winnerIdSnapshot, name: match.winnerName }
          : null),
    }));
  }

  // ========================================
  // Legacy Methods (kept for backward compatibility)
  // ========================================

  async create(data: {
    roomId: string;
    teamAId: string;
    teamBId: string;
    tournamentCode?: string;
  }) {
    return this.prisma.match.create({
      data: {
        isInternal: true,
        roomId: data.roomId,
        teamAId: data.teamAId,
        teamBId: data.teamBId,
        tournamentCode: data.tournamentCode,
        status: "PENDING",
      },
    });
  }

  /**
   * 매치 참가자 전원의 Nexus 랭킹을 갱신한다.
   * 랭킹은 결과 입력만으로 성립하므로 Riot 수집을 기다리지 않는다.
   * 실패해도 결과 보고 자체는 성공시켜야 하므로 예외를 삼킨다.
   */
  private async updateRankingsForMatch(matchId: string): Promise<void> {
    if (!this.rankingService) return;

    try {
      const rosters = await this.prisma.matchRosterSnapshot.findMany({
        where: { matchId, userId: { not: null } },
        select: { userId: true },
      });

      await Promise.all(
        rosters
          .map((roster) => roster.userId)
          .filter((userId): userId is string => Boolean(userId))
          .map((userId) => this.rankingService!.updateRanking(userId)),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`랭킹 갱신 실패 matchId=${matchId}: ${message}`);
    }
  }

  private async completeInternalMatchWithSnapshot(
    matchId: string,
    winnerId: string,
  ): Promise<{ count: number }> {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        room: {
          include: { host: { select: { id: true, username: true } } },
        },
        teamA: {
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    riotAccounts: {
                      where: { isPrimary: true },
                      take: 1,
                      select: { puuid: true },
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
                  select: {
                    id: true,
                    username: true,
                    riotAccounts: {
                      where: { isPrimary: true },
                      take: 1,
                      select: { puuid: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!match?.room || !match.teamA || !match.teamB) {
      throw new BadRequestException(
        "Cannot complete an internal match without room and team data",
      );
    }

    const roster = [
      ...match.teamA.members.map((member) => ({
        matchId,
        userId: member.userId,
        username: member.user.username,
        puuid: member.user.riotAccounts[0]?.puuid ?? null,
        // 라인별 전적용 — assignedRole 은 방과 함께 사라지므로 여기서 복사한다
        assignedRole: member.assignedRole ?? null,
        teamSlot: "A",
        teamIdSnapshot: match.teamA!.id,
        teamName: match.teamA!.name,
      })),
      ...match.teamB.members.map((member) => ({
        matchId,
        userId: member.userId,
        username: member.user.username,
        puuid: member.user.riotAccounts[0]?.puuid ?? null,
        assignedRole: member.assignedRole ?? null,
        teamSlot: "B",
        teamIdSnapshot: match.teamB!.id,
        teamName: match.teamB!.name,
      })),
    ];
    const winner = winnerId === match.teamA.id ? match.teamA : match.teamB;
    const completedAt = new Date();

    return this.prisma.$transaction(async (tx) => {
      const result = await tx.match.updateMany({
        where: { id: matchId, status: MatchStatus.IN_PROGRESS },
        data: { status: MatchStatus.COMPLETED, winnerId, completedAt },
      });
      if (result.count === 0) return result;

      await tx.match.update({
        where: { id: matchId },
        data: {
          isInternal: true,
          roomIdSnapshot: match.room!.id,
          roomName: match.room!.name,
          roomIsPrivate: match.room!.isPrivate,
          roomTeamMode: match.room!.teamMode,
          roomHostId: match.room!.host.id,
          roomHostName: match.room!.host.username,
          teamAIdSnapshot: match.teamA!.id,
          teamAName: match.teamA!.name,
          teamBIdSnapshot: match.teamB!.id,
          teamBName: match.teamB!.name,
          winnerIdSnapshot: winner.id,
          winnerName: winner.name,
        },
      });
      await tx.matchRosterSnapshot.deleteMany({ where: { matchId } });
      if (roster.length > 0) {
        await tx.matchRosterSnapshot.createMany({ data: roster });
      }
      return result;
    });
  }

  // ========================================
  // Match Details (Riot API Data)
  // ========================================

  /**
   * 검색엔진과 비로그인 방문자에게 공개할 수 있는 완료 경기 목록.
   * 비공개 여부를 알 수 없는 과거 기록은 노출하지 않는다.
   */
  async getPublicCompletedMatches(limit: number = 5000) {
    return this.prisma.match.findMany({
      where: {
        isInternal: true,
        status: MatchStatus.COMPLETED,
        completedAt: { not: null },
        roomName: { not: null },
        teamAName: { not: null },
        teamBName: { not: null },
        OR: [
          { roomIsPrivate: false },
          {
            roomIsPrivate: null,
            room: { is: { isPrivate: false } },
          },
        ],
        AND: [
          {
            // 내전은 완료 시 로스터를 matchRosterSnapshot에 기록한다.
            // participants/draftSnapshots만 보면 정상적인 공개 내전도 전부 걸러진다.
            OR: [
              { rosterSnapshots: { some: {} } },
              { participants: { some: {} } },
              { draftSnapshots: { some: {} } },
            ],
          },
        ],
      },
      select: {
        id: true,
        completedAt: true,
        updatedAt: true,
      },
      orderBy: { completedAt: "desc" },
      take: Math.min(Math.max(limit, 1), 5000),
    });
  }

  /**
   * 공개 방에서 완료된 경기만 상세 데이터를 반환한다.
   * 실시간 경기와 비공개 방 기록은 기존 인증 API에서만 조회할 수 있다.
   */
  async getPublicMatchDetails(matchId: string) {
    const match = await this.prisma.match.findFirst({
      where: {
        id: matchId,
        isInternal: true,
        status: MatchStatus.COMPLETED,
        roomName: { not: null },
        teamAName: { not: null },
        teamBName: { not: null },
        OR: [
          { roomIsPrivate: false },
          {
            roomIsPrivate: null,
            room: { is: { isPrivate: false } },
          },
        ],
        AND: [
          {
            // 내전은 완료 시 로스터를 matchRosterSnapshot에 기록한다.
            // participants/draftSnapshots만 보면 정상적인 공개 내전도 전부 걸러진다.
            OR: [
              { rosterSnapshots: { some: {} } },
              { participants: { some: {} } },
              { draftSnapshots: { some: {} } },
            ],
          },
        ],
      },
      select: { id: true },
    });

    if (!match) {
      throw new NotFoundException("Public match not found");
    }

    const details = await this.getMatchDetails(matchId);
    const {
      tournamentCode: _tournamentCode,
      spectatorGameId: _spectatorGameId,
      roomHostId: _roomHostId,
      collectAttempts: _collectAttempts,
      lastCollectAttemptAt: _lastCollectAttemptAt,
      rosterSnapshots: _rosterSnapshots,
      ...publicDetails
    } = details;

    return {
      ...publicDetails,
      // PUUID는 화면 표시에 필요하지 않은 안정 식별자라 공개 응답에서 제거한다.
      draftSnapshots: details.draftSnapshots.map(
        ({ puuid: _puuid, ...snapshot }) => snapshot,
      ),
    };
  }

  /**
   * Get match details with participant stats
   */
  async getMatchDetails(matchId: string) {
    // 라인별 로스터/호버 툴팁용 멤버 정보 select — 팀장, 배정 라인, 주 라이엇 계정의
    // 티어/주·부라인/선호 챔피언까지 포함한다.
    const memberInclude = {
      members: {
        include: {
          user: {
            select: {
              id: true,
              username: true,
              avatar: true,
              riotAccounts: {
                where: { isPrimary: true },
                select: {
                  gameName: true,
                  tagLine: true,
                  tier: true,
                  rank: true,
                  mainRole: true,
                  subRole: true,
                  balanceScores: true,
                  balanceScoreVersion: true,
                  championPreferences: {
                    orderBy: { order: "asc" as const },
                    select: {
                      role: true,
                      championId: true,
                      order: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    };

    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        teamA: {
          include: {
            captain: { select: { id: true, username: true } },
            ...memberInclude,
          },
        },
        teamB: {
          include: {
            captain: { select: { id: true, username: true } },
            ...memberInclude,
          },
        },
        participants: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                avatar: true,
              },
            },
          },
          orderBy: {
            teamId: "asc",
          },
        },
        teamStats: {
          include: {
            team: {
              select: {
                id: true,
                name: true,
                color: true,
              },
            },
          },
        },
        rosterSnapshots: {
          include: {
            user: {
              select: { id: true, username: true, avatar: true },
            },
          },
        },
        // 수동 사설방은 개인 스탯을 못 가져오는 대신 픽/밴이 남는다.
        draftSnapshots: {
          include: {
            user: {
              select: { id: true, username: true, avatar: true },
            },
          },
        },
      },
    });

    if (!match) {
      throw new NotFoundException("Match not found");
    }

    const enrichTeamBalanceScores = <T extends { members: any[] } | null>(
      team: T,
    ) => {
      if (!team) return team;

      return {
        ...team,
        members: team.members.map((member) => ({
          ...member,
          user: {
            ...member.user,
            riotAccounts: (member.user.riotAccounts ?? []).map(
              (account: any) => {
                const {
                  balanceScores: _rawScores,
                  balanceScoreVersion: _scoreVersion,
                  ...publicAccount
                } = account;
                return {
                  ...publicAccount,
                  balanceScores: this.balanceScores.readCached(account),
                };
              },
            ),
          },
        })),
      };
    };

    const buildSnapshotTeam = (
      teamSlot: string,
      id: string | null,
      name: string | null,
    ) =>
      id && name
        ? {
            id,
            name,
            color: null,
            captain: null,
            members: match.rosterSnapshots
              .filter((member) => member.teamSlot === teamSlot)
              .map((member) => ({
                userId: member.userId,
                assignedRole: null,
                user: member.user ?? {
                  id: member.userId,
                  username: member.username,
                  avatar: null,
                  riotAccounts: [],
                },
              })),
          }
        : null;

    const resolvedTeamA = enrichTeamBalanceScores(
      match.teamA ??
        buildSnapshotTeam("A", match.teamAIdSnapshot, match.teamAName),
    );
    const resolvedTeamB = enrichTeamBalanceScores(
      match.teamB ??
        buildSnapshotTeam("B", match.teamBIdSnapshot, match.teamBName),
    );

    return {
      ...match,
      teamA: resolvedTeamA,
      teamB: resolvedTeamB,
      // 팀 FK 도 방 정리 후 null 이 된다. 참가자 teamId 는 아래에서 스냅샷으로
      // 복원하는데 이쪽을 안 하면 화면이 참가자를 어느 팀에도 못 넣는다
      // (전적은 수집됐는데 양 팀 0명·0-0, 승패도 항상 B팀 승으로 보이던 버그).
      teamAId: match.teamAId ?? match.teamAIdSnapshot,
      teamBId: match.teamBId ?? match.teamBIdSnapshot,
      // 방 정리 후에는 FK인 winnerId가 null이 되고 스냅샷만 남는다.
      // 투표 화면이 승패 팀을 계속 올바르게 나누도록 복원한다.
      winnerId: match.winnerId ?? match.winnerIdSnapshot,
      participants: match.participants.map((participant) => ({
        ...participant,
        teamId: participant.teamId ?? participant.teamIdSnapshot,
      })),
      // 상세 전적을 못 가져온 수동 사설방인지 프런트가 판별할 수 있게 표식을 준다.
      // (Riot이 토너먼트 코드 없는 커스텀을 제공하지 않아 KDA/골드 등은 영구 부재)
      draftOnly:
        match.participants.length === 0 && match.draftSnapshots.length > 0,
      // championId/spellId 는 원본 그대로 넘긴다 — 웹에 이미 ID→아이콘/이름
      // 매핑(match-utils)이 있어서 API 쪽에 같은 표를 또 두지 않는다.
      draftSnapshots: match.draftSnapshots,
      teamStats: match.teamStats.map((stats) => ({
        ...stats,
        teamId: stats.teamId ?? stats.teamIdSnapshot,
        team:
          stats.team ??
          (stats.teamIdSnapshot && stats.teamName
            ? {
                id: stats.teamIdSnapshot,
                name: stats.teamName,
                color: null,
              }
            : null),
      })),
    };
  }

  /**
   * Get match participants
   */
  async getMatchParticipants(matchId: string) {
    const participants = await this.prisma.matchParticipant.findMany({
      where: { matchId },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
        team: {
          select: {
            id: true,
            name: true,
            color: true,
          },
        },
      },
      orderBy: {
        teamId: "asc",
      },
    });

    return participants.map((participant) => ({
      ...participant,
      team:
        participant.team ??
        (participant.teamIdSnapshot && participant.teamName
          ? {
              id: participant.teamIdSnapshot,
              name: participant.teamName,
              color: null,
            }
          : null),
    }));
  }

  /**
   * Get user match history with details
   */
  // 기본 내전 기록 — 모든 줄에 Riot 참가 기록(participant)이 있다.
  // 결과만 있는 판까지 보려면 getUserMatchHistoryWithResults 를 쓴다.
  // (한 메서드에서 둘 다 돌려주면 반환 타입이 participant | null 로 넓어져
  //  participant 를 바로 읽는 호출부·스펙이 타입 오류가 난다)
  async getUserMatchHistory(
    userId: string,
    limit: number = 20,
    offset: number = 0,
  ) {
    return this.buildParticipantHistory(
      {
        userId,
        // 봇을 채워 시험한 판은 전적에서 뺀다(test-bot.util 참고)
        match: {
          isInternal: true,
          ...NO_TEST_BOT_MATCH_WHERE,
        },
      },
      { take: limit, skip: offset },
    );
  }

  /**
   * 결과만 있고 Riot 전적이 수집되지 않은 판까지 포함한 내전 기록 (프로필 목록용).
   *
   * 승패 집계·랭킹은 결과 입력 시점의 로스터(MatchRosterSnapshot)로 세는데, 목록은 Riot
   * 참가 기록으로만 만들어서 수동 사설방·수집 실패 판은 "3전 2승 1패"인데 목록이 비었다.
   * 로스터에 있거나 Riot 참가 기록이 있는 완료된 내전을 완료 시각 순으로 페이지를 나누고,
   * Riot 기록이 있으면 기존과 같은 줄을, 없으면 participant 를 비운 줄을 돌려준다.
   * (participant 를 바로 읽는 다른 화면이 깨지지 않게 기본 응답은 그대로 둔다)
   */
  async getUserMatchHistoryWithResults(
    userId: string,
    limit: number,
    offset: number,
  ) {
    const pageMatches = await this.prisma.match.findMany({
      where: {
        isInternal: true,
        status: MatchStatus.COMPLETED,
        ...NO_TEST_BOT_MATCH_WHERE,
        OR: [
          { rosterSnapshots: { some: { userId } } },
          { participants: { some: { userId } } },
        ],
      },
      orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }],
      skip: offset,
      take: limit,
      select: {
        id: true,
        riotMatchId: true,
        completedAt: true,
        gameDuration: true,
        teamAId: true,
        teamBId: true,
        teamAIdSnapshot: true,
        teamBIdSnapshot: true,
        teamAName: true,
        teamBName: true,
        winnerId: true,
        winnerIdSnapshot: true,
        winnerName: true,
        teamA: { select: { id: true, name: true, color: true } },
        teamB: { select: { id: true, name: true, color: true } },
        winner: { select: { id: true, name: true } },
        rosterSnapshots: {
          where: { userId },
          select: {
            teamSlot: true,
            assignedRole: true,
            teamIdSnapshot: true,
            teamName: true,
          },
          take: 1,
        },
      },
    });
    if (pageMatches.length === 0) return [];

    // Riot 기록이 있는 판은 기존 줄 그대로 (챔피언·KDA·아이템 등)
    const collected = await this.buildParticipantHistory({
      userId,
      matchId: { in: pageMatches.map((match) => match.id) },
    });
    const collectedByMatch = new Map(
      collected.map((row) => [row.matchId, row]),
    );

    return pageMatches.map((match) => {
      const roster = match.rosterSnapshots[0] ?? null;
      const row = collectedByMatch.get(match.id);
      // 승패 — 로스터 칸과 승자 칸으로 정한다(랭킹과 같은 근거). 로스터가 없으면 Riot 기록으로.
      // resolveWinnerSlot 은 팀 id·스냅샷만 본다(팀 관계 객체는 모양이 달라 넘기지 않는다)
      const winnerSlot = resolveWinnerSlot({
        teamAId: match.teamAId,
        teamBId: match.teamBId,
        teamAIdSnapshot: match.teamAIdSnapshot,
        teamBIdSnapshot: match.teamBIdSnapshot,
        winnerId: match.winnerId,
        winnerIdSnapshot: match.winnerIdSnapshot,
      });
      const result: "WIN" | "LOSS" | null =
        roster && winnerSlot
          ? roster.teamSlot === winnerSlot
            ? "WIN"
            : "LOSS"
          : row
            ? row.participant.win
              ? "WIN"
              : "LOSS"
            : null;
      const assignedRole = roster?.assignedRole ?? null;

      if (row) return { ...row, result, assignedRole };

      const teamA =
        match.teamA ??
        (match.teamAIdSnapshot && match.teamAName
          ? { id: match.teamAIdSnapshot, name: match.teamAName, color: null }
          : null);
      const teamB =
        match.teamB ??
        (match.teamBIdSnapshot && match.teamBName
          ? { id: match.teamBIdSnapshot, name: match.teamBName, color: null }
          : null);
      const myTeam =
        roster?.teamSlot === "A"
          ? teamA
          : roster?.teamSlot === "B"
            ? teamB
            : null;
      return {
        matchId: match.id,
        match: {
          id: match.id,
          riotMatchId: match.riotMatchId,
          completedAt: match.completedAt,
          gameDuration: match.gameDuration,
          teamA,
          teamB,
          winner:
            match.winner ??
            (match.winnerIdSnapshot && match.winnerName
              ? { id: match.winnerIdSnapshot, name: match.winnerName }
              : null),
        },
        // Riot 전적이 수집되지 않은 판 — 챔피언·KDA 가 없다
        participant: null,
        team:
          myTeam ??
          (roster?.teamIdSnapshot
            ? { id: roster.teamIdSnapshot, name: roster.teamName, color: null }
            : null),
        result,
        assignedRole,
      };
    });
  }

  /**
   * Riot 참가 기록(MatchParticipant)으로 내전 기록 줄을 만든다.
   * 조건·페이지는 부르는 쪽이 정한다 — 기본 목록과 "결과만 있는 판 포함" 목록이 함께 쓴다.
   */
  private async buildParticipantHistory(
    where: Prisma.MatchParticipantWhereInput,
    page?: { take: number; skip: number },
  ) {
    const matches = await this.prisma.matchParticipant.findMany({
      where,
      include: {
        match: {
          include: {
            teamA: {
              select: {
                id: true,
                name: true,
                color: true,
              },
            },
            teamB: {
              select: {
                id: true,
                name: true,
                color: true,
              },
            },
            winner: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
        team: {
          select: {
            id: true,
            name: true,
            color: true,
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      ...(page ?? {}),
    });

    // 킬관여 분모 — 경기별·승패(=팀)별 킬 합. 팀이 삭제돼 teamId 가 비어도
    // 승패 플래그로 같은 편을 묶을 수 있어 win 으로 나눈다. 한 번의 묶음 조회로 끝낸다.
    const matchIds = [...new Set(matches.map((m) => m.matchId))];
    const teamKillRows = matchIds.length
      ? await this.prisma.matchParticipant.groupBy({
          by: ["matchId", "win"],
          where: { matchId: { in: matchIds } },
          _sum: { kills: true },
        })
      : [];
    const teamKills = new Map<string, number>();
    for (const row of teamKillRows ?? []) {
      teamKills.set(`${row.matchId}:${row.win}`, row._sum?.kills ?? 0);
    }

    return matches.map((participant: (typeof matches)[number]) => ({
      matchId: participant.matchId,
      match: {
        ...participant.match,
        teamA:
          participant.match.teamA ??
          (participant.match.teamAIdSnapshot && participant.match.teamAName
            ? {
                id: participant.match.teamAIdSnapshot,
                name: participant.match.teamAName,
                color: null,
              }
            : null),
        teamB:
          participant.match.teamB ??
          (participant.match.teamBIdSnapshot && participant.match.teamBName
            ? {
                id: participant.match.teamBIdSnapshot,
                name: participant.match.teamBName,
                color: null,
              }
            : null),
        winner:
          participant.match.winner ??
          (participant.match.winnerIdSnapshot && participant.match.winnerName
            ? {
                id: participant.match.winnerIdSnapshot,
                name: participant.match.winnerName,
              }
            : null),
      },
      participant: {
        championId: participant.championId,
        championName: participant.championName,
        // 영문 챔피언명을 한글로 변환하여 추가 (기존 영문 필드는 유지)
        championNameKorean: getChampionKoreanName(participant.championName),
        // 소환사 주문 ID를 한글명으로 변환하여 추가
        summoner1Korean: getSummonerSpellKoreanName(participant.summoner1Id),
        summoner2Korean: getSummonerSpellKoreanName(participant.summoner2Id),
        position: participant.position,
        kills: participant.kills,
        deaths: participant.deaths,
        assists: participant.assists,
        win: participant.win,
        // 내전 딜량 데이터 포함 — 프론트 딜량 추세 차트 활성화용 (#23)
        damage: participant.totalDamageDealtToChampions,
        // 일반 전적 줄과 같은 정보를 그리기 위한 값들 — 스펠·룬·아이템·레벨·CS·골드·시야·킬관여
        summoner1Id: participant.summoner1Id,
        summoner2Id: participant.summoner2Id,
        // 룬은 핵심 룬과 보조 계열만 (전체 perks JSON 은 크다)
        keystone:
          (participant.perks as any)?.styles?.[0]?.selections?.[0]?.perk ??
          null,
        subStyle: (participant.perks as any)?.styles?.[1]?.style ?? null,
        items: [
          participant.item0,
          participant.item1,
          participant.item2,
          participant.item3,
          participant.item4,
          participant.item5,
        ].map((item) => item ?? 0),
        trinket: participant.item6 ?? 0,
        champLevel: participant.champLevel ?? null,
        cs:
          (participant.totalMinionsKilled ?? 0) +
          (participant.neutralMinionsKilled ?? 0),
        gold: participant.goldEarned ?? null,
        vision: participant.visionScore ?? null,
        killParticipation: (() => {
          const total = teamKills.get(
            `${participant.matchId}:${participant.win}`,
          );
          return total
            ? Math.round(
                ((participant.kills + participant.assists) / total) * 100,
              )
            : null;
        })(),
        kda:
          participant.deaths === 0
            ? participant.kills + participant.assists
            : (participant.kills + participant.assists) / participant.deaths,
      },
      team:
        participant.team ??
        (participant.teamIdSnapshot && participant.teamName
          ? {
              id: participant.teamIdSnapshot,
              name: participant.teamName,
              color: null,
            }
          : null),
    }));
  }

  /**
   * 해당 유저가 참가한 Nexus 내전의 Riot 매치 ID 전체를 반환한다.
   *
   * Riot 전적 목록에서 "내전" 배지를 붙일지 판단하는 대조용이다.
   * 화면 표시용 매치 히스토리는 페이지네이션되지만 Riot 전적은 무한 스크롤되므로,
   * 그 목록을 재사용하면 오래된 내전이 "사용자 지정"으로 잘못 표시된다.
   * ID만 담은 경량 응답이라 전체를 내려도 부담이 없다.
   */
  /**
   * 유저가 뛴 내전의 Riot 매치 ID ↔ 넥서스 경기 ID 쌍.
   * 일반(Riot) 전적 목록에 섞인 내전 판을 펼칠 때 넥서스 내전 상세를 불러오려면
   * 넥서스 경기 ID 가 필요하다. 대상 조건은 getUserRiotMatchIds 와 같다.
   */
  async getUserInternalRiotMatches(
    userId: string,
  ): Promise<{ riotMatchId: string; matchId: string }[]> {
    const matches = await this.prisma.match.findMany({
      where: {
        isInternal: true,
        riotMatchId: { not: null },
        OR: [
          { teamA: { members: { some: { userId } } } },
          { teamB: { members: { some: { userId } } } },
          { rosterSnapshots: { some: { userId } } },
        ],
      },
      select: { id: true, riotMatchId: true },
    });
    return matches.flatMap((match) =>
      match.riotMatchId
        ? [{ riotMatchId: match.riotMatchId, matchId: match.id }]
        : [],
    );
  }

  async getUserRiotMatchIds(userId: string): Promise<string[]> {
    const matches = await this.prisma.match.findMany({
      where: {
        isInternal: true,
        riotMatchId: { not: null },
        OR: [
          { teamA: { members: { some: { userId } } } },
          { teamB: { members: { some: { userId } } } },
          { rosterSnapshots: { some: { userId } } },
        ],
      },
      select: { riotMatchId: true },
    });

    return matches
      .map((match) => match.riotMatchId)
      .filter((riotMatchId): riotMatchId is string => Boolean(riotMatchId));
  }

  // ========================================
  // MVP / ACE 투표
  // ========================================

  /**
   * MVP(이긴 팀) 또는 ACE(진 팀) 투표 제출.
   * 매치가 COMPLETED 상태여야 하며, 투표자는 해당 매치 참가자여야 한다.
   * 투표 대상은 voteType에 맞는 팀(이긴 팀/진 팀) 소속이어야 한다.
   */
  async submitVote(
    voterId: string,
    matchId: string,
    votedForId: string,
    voteType: VoteType,
  ) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        teamA: { include: { members: true } },
        teamB: { include: { members: true } },
        // 방이 정리되면 팀·팀멤버가 사라지므로 스냅샷이 유일한 참가자 근거가 된다.
        rosterSnapshots: true,
      },
    });

    if (!match) throw new NotFoundException("Match not found");
    if (match.status !== MatchStatus.COMPLETED) {
      throw new BadRequestException("투표는 경기 종료 후에만 가능합니다.");
    }

    // winnerId 도 방 삭제 시 NULL 이 되므로 스냅샷까지 본다.
    const winnerSlot = resolveWinnerSlot(match);
    if (!winnerSlot) {
      throw new BadRequestException("경기 결과가 아직 입력되지 않았습니다.");
    }

    const members = resolveMatchMembers(match);

    // 투표자가 해당 매치 참가자인지 확인
    if (!members.some((member) => member.userId === voterId)) {
      throw new ForbiddenException("해당 경기 참가자만 투표할 수 있습니다.");
    }

    // 투표 대상이 올바른 팀인지 확인
    const loserSlot: TeamSlot = winnerSlot === "A" ? "B" : "A";
    const isInSlot = (userId: string, slot: TeamSlot) =>
      members.some(
        (member) => member.userId === userId && member.slot === slot,
      );

    if (voteType === VoteType.MVP) {
      if (!isInSlot(votedForId, winnerSlot)) {
        throw new BadRequestException(
          "MVP는 이긴 팀 멤버만 선택할 수 있습니다.",
        );
      }
    } else {
      if (!isInSlot(votedForId, loserSlot)) {
        throw new BadRequestException("ACE는 진 팀 멤버만 선택할 수 있습니다.");
      }
    }

    // vote create + 집계 갱신을 트랜잭션으로 묶어 원자성 보장
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.matchVote.create({
          data: { matchId, voterId, votedForId, voteType },
        });
        await this.recalculateVoteWinnerTx(tx, matchId, voteType);
      });
    } catch (err: any) {
      // Prisma unique constraint 위반 (P2002) — 동시 요청으로 중복 투표 시도
      if (err?.code === "P2002") {
        throw new BadRequestException("이미 투표하셨습니다.");
      }
      throw err;
    }

    return { message: "투표가 완료되었습니다." };
  }

  /**
   * 매치의 현재 투표 현황 조회.
   * MVP/ACE 후보별 득표 수와 내 투표 여부를 반환한다.
   */
  async getMatchVotes(matchId: string, userId?: string) {
    const votes = await this.prisma.matchVote.findMany({
      where: { matchId },
      include: {
        votedFor: { select: { id: true, username: true, avatar: true } },
      },
    });

    // 타입별 득표 집계
    const tally = (type: VoteType) => {
      const filtered = votes.filter((v) => v.voteType === type);
      const counts: Record<
        string,
        { user: (typeof filtered)[0]["votedFor"]; count: number }
      > = {};
      for (const v of filtered) {
        const key = v.votedForId;
        if (!counts[key]) counts[key] = { user: v.votedFor, count: 0 };
        counts[key].count++;
      }
      return Object.values(counts).sort((a, b) => b.count - a.count);
    };

    return {
      mvp: tally(VoteType.MVP),
      ace: tally(VoteType.ACE),
      myVotes: userId
        ? {
            mvp:
              votes.find(
                (v) => v.voterId === userId && v.voteType === VoteType.MVP,
              )?.votedForId ?? null,
            ace:
              votes.find(
                (v) => v.voterId === userId && v.voteType === VoteType.ACE,
              )?.votedForId ?? null,
          }
        : null,
    };
  }

  /** 투표 집계 후 최다 득표자를 Match에 반영 (트랜잭션 내부용) */
  private async recalculateVoteWinnerTx(
    tx: Prisma.TransactionClient,
    matchId: string,
    voteType: VoteType,
  ) {
    const votes = await tx.matchVote.groupBy({
      by: ["votedForId"],
      where: { matchId, voteType },
      _count: { votedForId: true },
      // 동표 시 votedForId 오름차순으로 결정론적 선택
      orderBy: [{ _count: { votedForId: "desc" } }, { votedForId: "asc" }],
      take: 1,
    });

    if (votes.length === 0) return;
    const topUserId = votes[0].votedForId;

    await tx.match.update({
      where: { id: matchId },
      data:
        voteType === VoteType.MVP
          ? { mvpUserId: topUserId }
          : { aceUserId: topUserId },
    });
  }

  /** 트랜잭션 없이 독립 호출용 (외부에서 집계 재계산이 필요한 경우) */
  private async recalculateVoteWinner(matchId: string, voteType: VoteType) {
    await this.recalculateVoteWinnerTx(this.prisma, matchId, voteType);
  }
}
