import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { randomBytes } from "crypto";
import { PrismaService } from "../prisma/prisma.service";
import {
  normalizeBroadcastSettings,
  type BroadcastSettings,
} from "@nexus/types";
import { BalanceScoreService } from "../common/balance-score.service";
import { MatchSeriesService } from "../match/match-series.service";
import { UserService } from "../user/user.service";
import { summarizeCommendations } from "../reputation/commendation.service";
import type { SeriesScore } from "../match/match-series.service";
import { LiveDraftService } from "./live-draft.service";
import { LiveGameService } from "./live-game.service";
import { ScrimService } from "../scrim/scrim.service";
import {
  hashBroadcastToken,
  broadcastStreamerWhere,
  activeRoomIdForUser,
  createPreviewToken,
} from "./broadcast-resolve.util";
import {
  BROADCAST_CONTROL_SCENES,
  BroadcastControlScene,
  BroadcastCueDto,
  UpdateBroadcastControlDto,
} from "./dto/broadcast-control.dto";

export type BroadcastScene =
  | "control"
  | "room"
  | "match-intro"
  | "lineup"
  | "match"
  | "bracket"
  | "result"
  | "side-swap"
  | "summary"
  | "idle"
  | "break";

/**
 * 자동 모드에서 경기 결과 장면을 띄워 두는 시간.
 * 결과 화면은 승리 → 게임 흐름 → MVP → ACE 순서로 약 14초 동안 재생된 뒤 전체 스코어보드에서
 * 멈춘다(scenes.tsx MatchResultScene). 스코어보드를 읽을 시간까지 22초.
 */
const RESULT_SCENE_MS = 22_000;
/** 데스크톱 앱 결과창이 이 안에 늦게 오면 결과 장면을 다시 띄운다(그 뒤면 안 띄운다) */
const LATE_PROVISIONAL_MAX_MS = 3 * 60_000;
const SIDE_SWAP_SCENE_MS = 4_000;
/**
 * 중계 중인 경기 화면에 다른 경기 결과를 띄워 두는 시간.
 *
 * 야구 중계에서 한쪽에 잠깐 떴다 사라지는 배너와 같은 역할이다. 관전 화면을
 * 오래 가리면 안 되므로 짧게 보여 주고 스스로 빠진다.
 */
const SIDE_RESULT_MS = 8_000;
const BRACKET_SCENE_AFTER_RESULT_MS = 15_000;
const BRACKET_SCENE_BEFORE_MATCH_MS = 0;
const MATCH_INTRO_SCENE_MS = 60_000;

/**
 * 방송 오버레이 서비스.
 * - 스트리머당 단일 read-only 토큰 발급/관리(hash 저장).
 * - OBS 브라우저 소스가 접속 시 현재 상태를 hydrate 하는 스냅샷 제공(read-only).
 *   토큰은 유저에 귀속되고, 오버레이는 그 유저의 활성 방을 자동 추종한다.
 */
/** 스코어보드 줄 순서 — 탑·정글·미드·원딜·서폿, 모르는 포지션은 맨 뒤 */
const POSITION_ORDER = (position: string | null | undefined) => {
  const index = ["TOP", "JUNGLE", "MID", "ADC", "SUPPORT"].indexOf(
    position ?? "",
  );
  return index === -1 ? 9 : index;
};

@Injectable()
export class BroadcastService {
  private readonly logger = new Logger(BroadcastService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly balanceScores: BalanceScoreService,
    private readonly matchSeries: MatchSeriesService,
    private readonly userService: UserService,
    // 롤 밴픽 라이브 — 스냅샷 복원·조작 패널 수신 표시(단위 테스트는 안 넘겨도 된다)
    @Optional() private readonly liveDraft?: LiveDraftService,
    // 롤 경기 중 실시간 — 스냅샷 복원
    @Optional() private readonly liveGame?: LiveGameService,
    // 배그 킬내기 순위·기록 — 킬내기 방이면 스냅샷에 싣는다(단위 테스트는 안 넘겨도 된다)
    @Optional() private readonly scrims?: ScrimService,
  ) {}

  /**
   * 방송 화면용 선수 프로필(경매 매물 카드의 라인별 티어·선호 챔피언·내전 지표·칭찬).
   *
   * 사이트의 hover-profile 은 로그인이 필요해 OBS 가 부를 수 없다. 토큰으로 방송인을
   * 찾고, 그 방송인이 지금 송출하는 방의 참가자일 때만 돌려준다 — 토큰만 있으면
   * 아무 유저나 조회하는 통로가 되지 않게.
   */
  async getPlayerProfile(token: string, userId: string) {
    const streamer = token
      ? await this.prisma.user.findUnique({
          where: broadcastStreamerWhere(token),
          select: { id: true, broadcastLiveRoomId: true },
        })
      : null;
    if (!streamer) {
      throw new NotFoundException("유효하지 않은 방송 링크입니다.");
    }
    const roomId = await activeRoomIdForUser(
      this.prisma,
      streamer.id,
      streamer.broadcastLiveRoomId,
    );
    const participant = roomId
      ? await this.prisma.roomParticipant.findFirst({
          where: { roomId, userId },
          select: { room: { select: { gameTitle: true } } },
        })
      : null;
    if (!participant) {
      throw new NotFoundException("송출 중인 방의 참가자가 아닙니다.");
    }
    const profile = await this.userService.getHoverProfile(
      userId,
      participant.room.gameTitle,
    );
    // 방송에 필요 없는 개인 링크는 뺀다
    const {
      streamerLinks: _links,
      streamerProfiles: _profiles,
      ...rest
    } = profile;
    return rest;
  }

  /**
   * 방송 토큰 발급/재생성. 로그인 유저 본인 것만.
   * - 이미 있고 rotate=false면 원문 복구 불가라 존재 여부만 반환.
   * - rotate=true면 기존 토큰을 무효화하고 새 토큰 반환.
   */
  async createToken(userId: string, rotate = false) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { broadcastTokenHash: true, broadcastTokenCreatedAt: true },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");

    if (user.broadcastTokenHash && !rotate) {
      return {
        exists: true,
        createdAt: user.broadcastTokenCreatedAt,
        token: null as string | null,
      };
    }

    const token = randomBytes(24).toString("base64url");
    const createdAt = new Date();
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        broadcastTokenHash: hashBroadcastToken(token),
        broadcastTokenCreatedAt: createdAt,
      },
    });
    return { exists: true, createdAt, token };
  }

  /** 방송 토큰 현재 상태(존재 여부/발급 시각). 원문은 노출하지 않는다. */
  async getTokenStatus(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        broadcastTokenHash: true,
        broadcastTokenCreatedAt: true,
        broadcastControlTokenHash: true,
        broadcastControlTokenCreatedAt: true,
      },
    });
    return {
      exists: !!user?.broadcastTokenHash,
      createdAt: user?.broadcastTokenCreatedAt ?? null,
      controlExists: !!user?.broadcastControlTokenHash,
      controlCreatedAt: user?.broadcastControlTokenCreatedAt ?? null,
    };
  }

  /** 방송 토큰 비활성화. 송출 오버라이드도 함께 해제. */
  async revokeToken(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        broadcastTokenHash: null,
        broadcastTokenCreatedAt: null,
        broadcastControlTokenHash: null,
        broadcastControlTokenCreatedAt: null,
        broadcastLiveRoomId: null,
        broadcastScene: "auto",
        broadcastLowerThirdVisible: true,
        broadcastAnnouncement: null,
      },
    });
    return { ok: true };
  }

  /** 외부 장비/보조 패널용 컨트롤 토큰. OBS 출력 토큰과 별도로 회전/폐기한다. */
  async createControlToken(userId: string, rotate = false) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        broadcastControlTokenHash: true,
        broadcastControlTokenCreatedAt: true,
      },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");

    if (user.broadcastControlTokenHash && !rotate) {
      return {
        exists: true,
        createdAt: user.broadcastControlTokenCreatedAt,
        token: null as string | null,
      };
    }

    const token = randomBytes(24).toString("base64url");
    const createdAt = new Date();
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        broadcastControlTokenHash: hashBroadcastToken(token),
        broadcastControlTokenCreatedAt: createdAt,
      },
    });
    return { exists: true, createdAt, token };
  }

  async revokeControlToken(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        broadcastControlTokenHash: null,
        broadcastControlTokenCreatedAt: null,
      },
    });
    return { ok: true };
  }

  private normalizeControlScene(value?: string | null): BroadcastControlScene {
    return BROADCAST_CONTROL_SCENES.includes(value as BroadcastControlScene)
      ? (value as BroadcastControlScene)
      : "auto";
  }

  private controlState(user: {
    broadcastScene?: string | null;
    broadcastLowerThirdVisible?: boolean | null;
    broadcastAnnouncement?: string | null;
    broadcastBreakEndsAt?: Date | null;
  }) {
    return {
      scene: this.normalizeControlScene(user.broadcastScene),
      lowerThirdVisible: user.broadcastLowerThirdVisible ?? true,
      announcement: user.broadcastAnnouncement ?? null,
      // 휴식 카운트다운 종료 시각(ISO). 휴식 화면이 남은 시간을 그린다
      breakEndsAt: user.broadcastBreakEndsAt?.toISOString() ?? null,
    };
  }

  private cleanAnnouncement(value: string | null | undefined) {
    if (value == null) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private async controlRoomSummary(roomId: string | null) {
    if (!roomId) return null;
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        name: true,
        status: true,
        broadcastFocusMatchId: true,
        broadcastFocusChangedAt: true,
      },
    });
    return room
      ? {
          id: room.id,
          name: room.name,
          status: room.status,
          focusMatchId: room.broadcastFocusMatchId ?? null,
          focusChangedAt: room.broadcastFocusChangedAt ?? null,
        }
      : null;
  }

  /** 방송 커스터마이징 조회 — 저장된 게 없으면 기본값 */
  async getSettings(userId: string): Promise<BroadcastSettings> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { broadcastSettings: true },
    });
    return normalizeBroadcastSettings(user?.broadcastSettings);
  }

  /**
   * 방송 커스터마이징 저장. 전체 설정을 받아 정규화한 값만 저장한다 —
   * 화면에서 보낸 값이 일부 잘못돼도 그 칸만 기본값으로 돌아간다.
   * 반환값의 roomId 로 컨트롤러가 송출 중인 오버레이에 바로 알린다.
   */
  async updateSettings(userId: string, raw: unknown) {
    const settings = normalizeBroadcastSettings(raw);
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { broadcastSettings: settings as any },
      select: { broadcastLiveRoomId: true },
    });
    const roomId = await activeRoomIdForUser(
      this.prisma,
      userId,
      user.broadcastLiveRoomId,
    );
    return { settings, roomId };
  }

  async getControlState(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        broadcastLiveRoomId: true,
        broadcastScene: true,
        broadcastLowerThirdVisible: true,
        broadcastAnnouncement: true,
        broadcastBreakEndsAt: true,
      },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");
    const roomId = await activeRoomIdForUser(
      this.prisma,
      userId,
      user.broadcastLiveRoomId,
    );
    const [room, draftSeenAt] = await Promise.all([
      this.controlRoomSummary(roomId),
      this.liveDraft?.lastSeenAt(userId) ?? Promise.resolve(null),
    ]);
    return {
      ...this.controlState(user),
      roomId,
      room,
      focusMatchId: room?.focusMatchId ?? null,
      // 데스크톱 앱이 마지막으로 밴픽을 보낸 시각(epoch ms) — 「밴픽 오버레이」 칸 연결 표시
      draftSeenAt,
    };
  }

  async updateControlState(userId: string, dto: UpdateBroadcastControlDto) {
    const data: Record<string, unknown> = {};
    if (dto.scene !== undefined) data.broadcastScene = dto.scene;
    if (dto.lowerThirdVisible !== undefined) {
      data.broadcastLowerThirdVisible = dto.lowerThirdVisible;
    }
    if (dto.announcement !== undefined) {
      data.broadcastAnnouncement = this.cleanAnnouncement(dto.announcement);
    }
    if (dto.breakMinutes !== undefined) {
      data.broadcastBreakEndsAt =
        dto.breakMinutes == null
          ? null
          : new Date(Date.now() + dto.breakMinutes * 60_000);
    }

    const user = await this.prisma.user.update({
      where: { id: userId },
      data,
      select: {
        broadcastLiveRoomId: true,
        broadcastScene: true,
        broadcastLowerThirdVisible: true,
        broadcastAnnouncement: true,
        broadcastBreakEndsAt: true,
      },
    });
    const roomId = await activeRoomIdForUser(
      this.prisma,
      userId,
      user.broadcastLiveRoomId,
    );
    const room = await this.controlRoomSummary(roomId);
    return {
      ...this.controlState(user),
      roomId,
      room,
      focusMatchId: room?.focusMatchId ?? null,
    };
  }

  /**
   * 조작 패널 미리보기 토큰 — 패널이 "지금 송출 화면"을 iframe 으로 띄울 때 쓴다.
   * 본인 방송 화면만 보이고 12시간 뒤 만료된다(broadcast-resolve.util 주석 참고).
   */
  issuePreviewToken(userId: string) {
    const issued = createPreviewToken(userId);
    if (!issued) {
      throw new NotFoundException("미리보기를 사용할 수 없습니다.");
    }
    return {
      token: issued.token,
      expiresAt: new Date(issued.expiresAt).toISOString(),
    };
  }

  /**
   * 즉석 연출 신호 — 저장하지 않고 송출 중인 방의 오버레이로 한 번 보낸다.
   * 선수 카드는 그 방 참가자만 허용한다(오버레이도 프로필 조회에서 한 번 더 막는다).
   */
  async prepareCue(userId: string, dto: BroadcastCueDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { broadcastLiveRoomId: true },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");
    const roomId = await activeRoomIdForUser(
      this.prisma,
      userId,
      user.broadcastLiveRoomId,
    );
    if (!roomId) {
      throw new NotFoundException("송출 중인 방이 없습니다.");
    }
    if (dto.type === "player") {
      const participant = dto.userId
        ? await this.prisma.roomParticipant.findFirst({
            where: { roomId, userId: dto.userId },
            select: { userId: true },
          })
        : null;
      if (!participant) {
        throw new NotFoundException("송출 중인 방의 참가자가 아닙니다.");
      }
    }
    return {
      roomId,
      cue: {
        type: dto.type,
        userId: dto.type === "player" ? dto.userId : undefined,
        // 같은 신호를 연달아 보내도 오버레이가 새 신호로 알아보게 하는 값
        at: Date.now(),
      },
    };
  }

  async updateControlStateByToken(
    controlToken: string,
    dto: UpdateBroadcastControlDto,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { broadcastControlTokenHash: hashBroadcastToken(controlToken) },
      select: { id: true },
    });
    if (!user)
      throw new NotFoundException("유효하지 않은 방송 조작 토큰입니다.");
    return this.updateControlState(user.id, dto);
  }

  /** 팀 요약 공통 형태 */
  private teamSummary(team: any) {
    if (!team) return null;
    const members = (team.members ?? []).map((m: any) => {
      const account = m.user?.riotAccounts?.[0];
      const scores = account ? this.balanceScores.readCached(account) : null;
      const lineScore =
        scores && m.assignedRole
          ? scores[m.assignedRole as keyof typeof scores]
          : null;
      return {
        userId: m.userId,
        username: m.user?.username ?? null,
        gameName: account?.gameName ?? null,
        avatar: m.user?.avatar ?? null,
        assignedRole: m.assignedRole ?? null,
        soldPrice: m.soldPrice ?? null,
        tier: account?.tier ?? null,
        rank: account?.rank ?? null,
        lp: account?.lp ?? null,
        roleTiers: account?.roleTiers ?? [],
        championPreferences: account?.championPreferences ?? [],
        lineScore:
          typeof lineScore === "number" && Number.isFinite(lineScore)
            ? lineScore
            : null,
      };
    });
    const hasCompleteBalanceTotal =
      members.length > 0 &&
      members.every((member: any) => member.lineScore !== null);
    const balanceTotal = hasCompleteBalanceTotal
      ? members.reduce(
          (total: number, member: any) => total + member.lineScore,
          0,
        )
      : null;

    return {
      id: team.id,
      name: team.name,
      color: team.color ?? null,
      captainId: team.captainId,
      // 방송인이 "팀장 이름으로 표시"를 고르면 팀 이름 대신 쓴다
      captainName:
        members.find((m: any) => m.userId === team.captainId)?.username ?? null,
      initialBudget: team.initialBudget,
      remainingBudget: team.remainingBudget,
      balanceTotal,
      members,
    };
  }

  /** 매치 상세(방송 Match Scene용) — 진영/상태/승패 중심. 라이브 스코어 없음. */
  private matchDetail(
    match: any,
    teamById: Map<string, any>,
    series?: SeriesScore | null,
  ) {
    if (!match) return null;
    const teamA = teamById.get(match.teamAId) ?? null;
    const teamB = teamById.get(match.teamBId) ?? null;
    // blueSideTeamId 가 지정되면 그 팀이 블루, 나머지가 레드. 미지정이면 A=블루 관례.
    const blueId = match.blueSideTeamId ?? match.teamAId ?? null;
    const blueIsTeamB = blueId === match.teamBId;
    return {
      id: match.id,
      status: match.status,
      round: match.round ?? null,
      bracketRound: match.bracketRound ?? null,
      matchNumber: match.matchNumber ?? null,
      winnerId: match.winnerId ?? null,
      blueSideTeamId: match.blueSideTeamId ?? null,
      bracketType: match.bracketType ?? null,
      bracketSection: match.bracketRound ?? null,
      blue: this.teamSummary(blueIsTeamB ? teamB : teamA),
      red: this.teamSummary(blueIsTeamB ? teamA : teamB),
      // 다전제 세트 스코어. 시리즈는 A/B 기준이라 진영(블루/레드)으로 옮겨 담는다.
      // 이 값이 비어 있던 동안 오버레이가 승패로 0/1 을 만들어 써서, 2-1 로
      // 이긴 경기가 1-0 으로 보였다.
      ...(series
        ? {
            bestOf: series.bestOf,
            currentGameNumber: series.currentGameNumber,
            blueScore: blueIsTeamB ? series.teamBWins : series.teamAWins,
            redScore: blueIsTeamB ? series.teamAWins : series.teamBWins,
          }
        : {}),
    };
  }

  /**
   * 선수 소개용 배지 — 전체 랭킹 순위·점수와 받은 칭찬 수·대표 태그.
   * 랭킹에 없거나 칭찬이 없으면 그 칸은 비운다.
   */
  private async playerBadges(userIds: (string | null | undefined)[]) {
    const ids = [...new Set(userIds.filter((id): id is string => !!id))];
    if (ids.length === 0) return {};
    const [rankings, commendations] = await Promise.all([
      this.prisma.nexusRanking.findMany({
        where: { userId: { in: ids } },
        select: {
          userId: true,
          globalRank: true,
          score: true,
          totalGames: true,
        },
      }),
      summarizeCommendations(this.prisma, ids),
    ]);
    const rankingByUser = new Map(rankings.map((r) => [r.userId, r]));
    const badges: Record<
      string,
      {
        rank: number | null;
        score: number | null;
        commendations: number;
        topTag: string | null;
      }
    > = {};
    for (const id of ids) {
      const ranking = rankingByUser.get(id);
      const praise = commendations.get(id);
      badges[id] = {
        rank: ranking?.globalRank ?? null,
        score: ranking && ranking.totalGames > 0 ? ranking.score : null,
        commendations: praise?.total ?? 0,
        topTag: praise?.topTags[0]?.tag ?? null,
      };
    }
    return badges;
  }

  /**
   * 결과 화면용 Riot 기록 요약 — 수집된 판만. 없으면 null.
   * MVP·ACE 는 기록으로 자동 결정된 값(match/auto-mvp.util)이고, 팀 합계는 진영 기준으로 담는다.
   * 골드 차이 그래프는 오버레이가 riotMatchId 로 공개 타임라인을 직접 받는다.
   */
  /** 결과 장면 기록 요약 — 데스크톱 앱 결과 화면도 같은 모양을 쓴다 */
  async riotResult(
    matchId: string,
    blueTeamId: string | null,
    redTeamId: string | null,
  ) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: {
        dataCollected: true,
        // 공식 전적 출처 — client(방장 앱 결과창)면 팀 오브젝트가 없다
        dataSource: true,
        // 데스크톱 앱 결과창으로 만든 방송용 임시 결과 — Riot 기록 수집 전에만 쓴다
        provisionalResult: true,
        riotMatchId: true,
        gameDuration: true,
        mvpUserId: true,
        aceUserId: true,
        participants: {
          select: {
            userId: true,
            puuid: true,
            riotTeamId: true,
            teamIdSnapshot: true,
            championName: true,
            kills: true,
            deaths: true,
            assists: true,
            goldEarned: true,
            totalDamageDealtToChampions: true,
            totalMinionsKilled: true,
            neutralMinionsKilled: true,
            position: true,
            user: { select: { username: true } },
            riotIdSnapshot: true,
            // 결과 화면 세부 기록
            champLevel: true,
            summoner1Id: true,
            summoner2Id: true,
            item0: true,
            item1: true,
            item2: true,
            item3: true,
            item4: true,
            item5: true,
            item6: true,
            totalDamageTaken: true,
            visionScore: true,
            wardsPlaced: true,
            wardsKilled: true,
            largestMultiKill: true,
            // 통계 탭
            largestKillingSpree: true,
            totalDamageDealt: true,
            totalHeal: true,
            damageSelfMitigated: true,
            goldSpent: true,
            turretKills: true,
            inhibitorKills: true,
            detectorWardsPlaced: true,
            totalTimeSpentDead: true,
          },
        },
        teamStats: {
          select: {
            teamIdSnapshot: true,
            towerKills: true,
            dragonKills: true,
            baronKills: true,
            riftHeraldKills: true,
          },
        },
      },
    });
    if (!match) return null;
    if (!match.dataCollected || match.participants.length === 0) {
      // Riot 기록은 게임 뒤 몇 분 걸린다 — 그 사이엔 앱이 보낸 결과창(임시 결과)으로 결과 장면을 재생한다
      const provisional = match.provisionalResult as Record<
        string,
        unknown
      > | null;
      if (provisional?.provisional !== true) return null;
      // 결과창 원본(모든 선수 식별값·기록 79개)은 공식 전적 만들기용 — 오버레이·앱 응답엔 싣지 않는다
      const { raw: _raw, ...shown } = provisional;
      return shown;
    }

    const fromClient = match.dataSource === "client";
    const side = (teamId: string | null) => {
      const members = match.participants.filter(
        (p) => teamId && p.teamIdSnapshot === teamId,
      );
      const stats = match.teamStats.find((t) => t.teamIdSnapshot === teamId);
      return {
        kills: members.reduce((sum, p) => sum + p.kills, 0),
        gold: members.reduce((sum, p) => sum + p.goldEarned, 0),
        // 방장 결과창으로 만든 공식 전적은 드래곤·바론·전령이 없다(0 으로 저장) — 화면엔 없음으로
        towers: fromClient ? null : (stats?.towerKills ?? 0),
        dragons: fromClient ? null : (stats?.dragonKills ?? 0),
        barons: fromClient ? null : (stats?.baronKills ?? 0),
        heralds: fromClient ? null : (stats?.riftHeraldKills ?? 0),
        riotTeamId: members[0]?.riotTeamId ?? null,
        puuids: members.flatMap((p) => (p.puuid ? [p.puuid] : [])),
        // 결과 화면 스코어보드 — 라인 순서(탑→서폿)로
        players: [...members]
          .sort(
            (a, b) => POSITION_ORDER(a.position) - POSITION_ORDER(b.position),
          )
          .map((p) => ({
            userId: p.userId,
            username: p.user?.username ?? p.riotIdSnapshot ?? null,
            gameName: p.riotIdSnapshot?.split("#")[0] ?? null,
            championName: p.championName,
            position: p.position,
            kills: p.kills,
            deaths: p.deaths,
            assists: p.assists,
            damage: p.totalDamageDealtToChampions,
            gold: p.goldEarned,
            cs: p.totalMinionsKilled + p.neutralMinionsKilled,
            // 세부 기록 — 앱 결과창 임시 결과와 같은 이름
            championLevel: p.champLevel,
            spells: [p.summoner1Id, p.summoner2Id],
            items: [
              p.item0,
              p.item1,
              p.item2,
              p.item3,
              p.item4,
              p.item5,
              p.item6,
            ],
            damageTaken: p.totalDamageTaken,
            visionScore: p.visionScore,
            wardsPlaced: p.wardsPlaced,
            wardsKilled: p.wardsKilled,
            largestMultiKill: p.largestMultiKill,
            // 통계 탭 — 롤 결과창과 같은 키 이름(공식 기록에 없는 물리·마법 나눔 등은 비움)
            stats: {
              LEVEL: p.champLevel,
              CHAMPIONS_KILLED: p.kills,
              NUM_DEATHS: p.deaths,
              ASSISTS: p.assists,
              LARGEST_KILLING_SPREE: p.largestKillingSpree,
              LARGEST_MULTI_KILL: p.largestMultiKill,
              TOTAL_DAMAGE_DEALT_TO_CHAMPIONS: p.totalDamageDealtToChampions,
              TOTAL_DAMAGE_DEALT: p.totalDamageDealt,
              TOTAL_DAMAGE_TAKEN: p.totalDamageTaken,
              TOTAL_HEAL: p.totalHeal,
              TOTAL_DAMAGE_SELF_MITIGATED: p.damageSelfMitigated,
              VISION_SCORE: p.visionScore,
              WARD_PLACED: p.wardsPlaced,
              WARD_KILLED: p.wardsKilled,
              DETECTOR_WARDS_PLACED: p.detectorWardsPlaced,
              GOLD_EARNED: p.goldEarned,
              GOLD_SPENT: p.goldSpent,
              MINIONS_KILLED: p.totalMinionsKilled,
              NEUTRAL_MINIONS_KILLED: p.neutralMinionsKilled,
              TURRETS_KILLED: p.turretKills,
              BARRACKS_KILLED: p.inhibitorKills,
              TOTAL_TIME_SPENT_DEAD: p.totalTimeSpentDead,
            },
          })),
      };
    };
    const pick = (userId: string | null) => {
      const p = userId
        ? match.participants.find((row) => row.userId === userId)
        : null;
      if (!p) return null;
      return {
        userId: p.userId,
        username: p.user?.username ?? p.riotIdSnapshot ?? null,
        championName: p.championName,
        kills: p.kills,
        deaths: p.deaths,
        assists: p.assists,
        damage: p.totalDamageDealtToChampions,
      };
    };

    return {
      riotMatchId: match.riotMatchId,
      // client = 방장 앱 결과창으로 만든 공식 전적(Riot 기록이 들어오면 riot)
      source: match.dataSource ?? "riot",
      gameDuration: match.gameDuration,
      mvp: pick(match.mvpUserId),
      ace: pick(match.aceUserId),
      blue: side(blueTeamId),
      red: side(redTeamId),
    };
  }

  /** 클랜 → 방송 테마(엠블럼/배너/강조색). 클랜 없으면 null. */

  private clanTheme(clan: any) {
    if (!clan) return null;
    return {
      accentColor: clan.accentColor ?? null,
      logo: clan.logo ?? null,
      banner: clan.banner ?? null,
      clanName: clan.name,
      clanTag: clan.tag,
    };
  }

  async getSnapshot(
    token: string,
    scene: BroadcastScene = "control",
    matchId?: string,
  ) {
    // 토큰 → 스트리머(유저). 무효한 토큰만 에러; 활성 방이 없는 건 정상(대기 상태).
    const streamer = token
      ? await this.prisma.user.findUnique({
          where: broadcastStreamerWhere(token),
          select: {
            id: true,
            username: true,
            broadcastLiveRoomId: true,
            broadcastScene: true,
            broadcastLowerThirdVisible: true,
            broadcastAnnouncement: true,
            broadcastBreakEndsAt: true,
            broadcastSettings: true,
            clanMemberships: {
              take: 1,
              select: {
                clan: {
                  select: {
                    name: true,
                    tag: true,
                    accentColor: true,
                    logo: true,
                    banner: true,
                  },
                },
              },
            },
          },
        })
      : null;
    if (!streamer)
      throw new NotFoundException("유효하지 않은 방송 링크입니다.");

    const control = this.controlState(streamer);
    // 방송인 커스터마이징 — 오버레이가 색·문구·배경·전환을 여기서 읽는다
    const settings = normalizeBroadcastSettings(streamer.broadcastSettings);
    const streamerTheme = this.clanTheme(
      streamer.clanMemberships?.[0]?.clan ?? null,
    );

    const roomId = await activeRoomIdForUser(
      this.prisma,
      streamer.id,
      streamer.broadcastLiveRoomId,
    );
    // 송출할 활성 방이 없으면 브랜딩된 대기(idle) 스냅샷 반환
    if (!roomId) {
      return {
        idle: true,
        scene: scene === "control" ? "idle" : scene,
        room: null,
        theme: streamerTheme,
        settings,
        streamer: { name: streamer.username },
        teams: [],
        broadcast: control,
        focusMatchId: null,
      };
    }

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        name: true,
        status: true,
        teamMode: true,
        maxParticipants: true,
        // 자동 밸런스 검토 씬에서 "다시 돌림 N회"를 시청자에게도 보여준다
        autoBalanceRerollCount: true,
        broadcastFocusMatchId: true,
        broadcastFocusChangedAt: true,
        // 배그 킬내기 오버레이 — 승부 방식·목표·진행시간
        pubgGameMode: true,
        killMatchWinRule: true,
        killMatchTargetPoints: true,
        killMatchDurationMinutes: true,
        host: {
          select: {
            username: true,
            clanMemberships: {
              take: 1,
              select: {
                clan: {
                  select: {
                    name: true,
                    tag: true,
                    accentColor: true,
                    logo: true,
                    banner: true,
                  },
                },
              },
            },
          },
        },
        participants: {
          where: { role: "PLAYER" },
          orderBy: { joinedAt: "asc" },
          select: {
            // 킬내기 오버레이의 「내 팀」 — 링크 주인이 어느 팀인지
            teamId: true,
            userId: true,
            isReady: true,
            isCaptain: true,
            user: {
              select: {
                username: true,
                avatar: true,
                // 대기화면에서 티어/랭크/LP를 노출하기 위해 대표 라이엇 계정을 함께 조회한다.
                // isPrimary 에 유니크 제약이 없어 where 로만 거르면 결과가 비결정적이고,
                // primary 를 지정하지 않은 유저는 계정이 있어도 '미연동'으로 보인다.
                // → 전체를 정렬해 첫 건만 대표로 쓴다. (primary → 인증 완료 → 먼저 등록된 순)
                riotAccounts: {
                  orderBy: [
                    { isPrimary: "desc" },
                    // Postgres 는 DESC 시 NULL 이 먼저 오므로 미인증 계정이
                    // 앞으로 튀지 않게 nulls: last 를 명시한다.
                    { verifiedAt: { sort: "desc", nulls: "last" } },
                    { createdAt: "asc" },
                  ],
                  take: 1,
                  // gameName — 방송인이 "Riot ID 로 표시"를 고르면 쓴다
                  select: { tier: true, rank: true, lp: true, gameName: true },
                },
                // 배그 방 대기실 — 대표 배그 닉네임(대표가 없으면 먼저 등록한 것)
                pubgAccounts: {
                  orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
                  take: 1,
                  // 경매·드래프트 화면의 선수 카드 — 편성 등급·점수·항목별 점수
                  select: {
                    playerName: true,
                    pubgTier: true,
                    nexusTier: true,
                    nexusScore: true,
                    combatScore: true,
                    iglScore: true,
                    teamplayScore: true,
                    consistencyScore: true,
                    experienceScore: true,
                  },
                },
              },
            },
          },
        },
        teams: {
          select: {
            id: true,
            name: true,
            color: true,
            captainId: true,
            initialBudget: true,
            remainingBudget: true,
            members: {
              select: {
                userId: true,
                assignedRole: true,
                soldPrice: true,
                user: {
                  select: {
                    username: true,
                    avatar: true,
                    riotAccounts: {
                      orderBy: [
                        { isPrimary: "desc" },
                        { verifiedAt: { sort: "desc", nulls: "last" } },
                        { createdAt: "asc" },
                      ],
                      take: 1,
                      select: {
                        tier: true,
                        rank: true,
                        lp: true,
                        gameName: true,
                        balanceScores: true,
                        balanceScoreVersion: true,
                        championPreferences: {
                          orderBy: { order: "asc" },
                          select: {
                            role: true,
                            championId: true,
                            order: true,
                          },
                        },
                        roleTiers: {
                          select: {
                            role: true,
                            tier: true,
                            rank: true,
                            lp: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!room) throw new NotFoundException("방을 찾을 수 없습니다.");

    const clan = room.host?.clanMemberships?.[0]?.clan ?? null;
    const teamById = new Map((room.teams ?? []).map((t: any) => [t.id, t]));
    const resolved =
      scene === "control"
        ? await this.resolveControlledScene(control.scene, room.id, {
            status: room.status,
            teamMode: room.teamMode,
            broadcastFocusChangedAt: room.broadcastFocusChangedAt,
          })
        : { scene, nextChangeAt: null as number | null };
    const effectiveScene = resolved.scene;

    const common = {
      settings,
      room: {
        id: room.id,
        name: room.name,
        status: room.status,
        teamMode: room.teamMode,
        participantCount: room.participants.length,
        maxParticipants: room.maxParticipants,
        autoBalanceRerollCount: room.autoBalanceRerollCount ?? 0,
        hostName: room.host?.username ?? null,
        participants: (room.participants ?? []).map((p: any) => {
          const riot = p.user?.riotAccounts?.[0] ?? null;
          return {
            userId: p.userId,
            username: p.user?.username ?? null,
            gameName: riot?.gameName ?? null,
            avatar: p.user?.avatar ?? null,
            isReady: p.isReady,
            isCaptain: p.isCaptain,
            // 미연동/언랭이면 null — 오버레이에서 티어 배지를 숨긴다.
            tier: riot?.tier ?? null,
            rank: riot?.rank || null,
            lp: typeof riot?.lp === "number" ? riot.lp : null,
          };
        }),
      },
      theme: this.clanTheme(clan),
      teams: (room.teams ?? []).map((t: any) => this.teamSummary(t)),
      focusMatchId: room.broadcastFocusMatchId ?? null,
      broadcast: control,
      scene: effectiveScene,
      // auto 모드의 시간 기반 전환 시각(epoch ms). 오버레이가 이 시점에 맞춰 갱신한다.
      sceneNextChangeAt: resolved.nextChangeAt,
      // 진행 중인 롤 밴픽(데스크톱 앱) — 오버레이를 새로 열어도 밴픽 장면이 바로 복원되게
      liveDraft: (await this.liveDraft?.snapshotFor(roomId)) ?? null,
      // 관전 중인 롤 경기(데스크톱 앱) — 새로고침해도 경기 중 화면이 바로 복원되게
      liveGame: (await this.liveGame?.snapshotFor(roomId)) ?? null,
    };

    // 배그 방(킬내기·배틀로얄·자유 매치) — 롤 장면 대신 배그 화면(대기실·HUD·현황·결과)으로 그린다.
    // 링크 주인이 참가자면 그 사람 팀이 「내 팀」이다(스트리머마다 자기 팀 기준 화면).
    if (room.pubgGameMode) {
      const viewer = (room.participants ?? []).find(
        (p: any) => p.userId === streamer.id,
      );
      // 자유 매치는 결과를 남기지 않는다 — 스크림이 없다.
      // 경기 중·끝난 방에서만 스크림을 읽는다. 로비로 돌아간 방(WAITING)에는 지난 판의
      // 확정 스크림이 남아 있어서, 그대로 넘기면 새 판 대기실 대신 지난 결과가 뜬다.
      const scrim =
        room.pubgGameMode === "FREE_MATCH" ||
        (room.status !== "IN_PROGRESS" && room.status !== "COMPLETED")
          ? null
          : ((await this.scrims?.getScrimByRoom(room.id)) ?? null);
      return {
        ...common,
        pubg: {
          mode: room.pubgGameMode,
          // 팀 구성 방식 — 경매·스네이크·자동 배정·자유 구성마다 화면이 다르다
          teamMode: room.teamMode,
          autoBalanceRerollCount: room.autoBalanceRerollCount ?? 0,
          scrim,
          rule: {
            winRule:
              room.pubgGameMode === "KILL_MATCH"
                ? (room.killMatchWinRule ?? "TARGET_OR_TIME")
                : "ROUNDS",
            targetPoints:
              room.pubgGameMode === "KILL_MATCH"
                ? (room.killMatchTargetPoints ?? null)
                : null,
            durationMinutes:
              room.pubgGameMode === "KILL_MATCH"
                ? (room.killMatchDurationMinutes ?? null)
                : null,
          },
          viewerTeamId: viewer?.teamId ?? null,
          // 대기실 명단 — 팀 배정 전에도 참가자를 보여준다
          players: (room.participants ?? []).map((p: any) => ({
            userId: p.userId,
            username: p.user?.username ?? null,
            pubgName: p.user?.pubgAccounts?.[0]?.playerName ?? null,
            // 편성 등급("1"~"10")·점수 — 없으면 산정 전
            nexusTier: p.user?.pubgAccounts?.[0]?.nexusTier ?? null,
            nexusScore: p.user?.pubgAccounts?.[0]?.nexusScore ?? null,
            pubgTier: p.user?.pubgAccounts?.[0]?.pubgTier ?? null,
            scores: p.user?.pubgAccounts?.[0]
              ? {
                  combat: p.user.pubgAccounts[0].combatScore ?? null,
                  igl: p.user.pubgAccounts[0].iglScore ?? null,
                  teamplay: p.user.pubgAccounts[0].teamplayScore ?? null,
                  consistency: p.user.pubgAccounts[0].consistencyScore ?? null,
                  experience: p.user.pubgAccounts[0].experienceScore ?? null,
                }
              : null,
            avatar: p.user?.avatar ?? null,
            teamId: p.teamId ?? null,
            isReady: !!p.isReady,
            isCaptain: !!p.isCaptain,
          })),
        },
      };
    }

    if (effectiveScene === "side-swap") {
      const completed = await this.latestCompletedMatch(roomId);
      const next = await this.nextSeriesMatch(roomId, completed);
      return {
        ...common,
        match: next
          ? {
              ...this.matchDetail(next, teamById),
              currentGameNumber: next.gameNumber,
            }
          : null,
      };
    }

    if (
      effectiveScene === "match" ||
      effectiveScene === "match-intro" ||
      effectiveScene === "lineup" ||
      effectiveScene === "result"
    ) {
      // 우선순위: URL matchId → 방 focus → 진행 중 경기 → null
      const resolvedId =
        matchId ||
        room.broadcastFocusMatchId ||
        (effectiveScene === "result"
          ? await this.latestCompletedMatchId(roomId)
          : await this.firstLiveMatchId(roomId));
      const match = resolvedId
        ? await this.prisma.match.findFirst({
            where: { id: resolvedId, roomId },
            select: {
              id: true,
              status: true,
              round: true,
              bracketRound: true,
              matchNumber: true,
              winnerId: true,
              blueSideTeamId: true,
              bracketType: true,
              teamAId: true,
              teamBId: true,
            },
          })
        : null;
      const seriesByMatchId = await this.seriesScoreByMatchId(roomId);

      // 중계 중인 경기 옆으로 흘려보낼 "다른 경기 속보".
      // 지금 보고 있는 경기가 아닌, 방금 끝난 경기가 있을 때만 붙는다.
      const sideResult =
        effectiveScene === "match"
          ? await this.recentOtherResult(
              roomId,
              match?.id ?? null,
              teamById,
              seriesByMatchId,
            )
          : null;

      const detail = this.matchDetail(
        match,
        teamById,
        match ? seriesByMatchId.get(match.id) : null,
      );
      // 선수 소개(경기 소개·라인업)에 붙는 랭킹 순위·칭찬, 결과 화면의 기록 요약
      const [badges, riotResult] = detail
        ? await Promise.all([
            this.playerBadges(
              [
                ...(detail.blue?.members ?? []),
                ...(detail.red?.members ?? []),
              ].map((m: any) => m.userId),
            ),
            match?.status === "COMPLETED"
              ? this.riotResult(
                  match.id,
                  detail.blue?.id ?? null,
                  detail.red?.id ?? null,
                )
              : Promise.resolve(null),
          ])
        : [{}, null];

      return {
        ...common,
        match: detail ? { ...detail, badges, riot: riotResult } : null,
        ...(sideResult ? { sideResult } : {}),
      };
    }

    if (effectiveScene === "bracket" || effectiveScene === "summary") {
      const matches = await this.prisma.match.findMany({
        where: { roomId },
        orderBy: [{ round: "asc" }, { matchNumber: "asc" }],
        select: {
          id: true,
          status: true,
          round: true,
          bracketRound: true,
          matchNumber: true,
          winnerId: true,
          blueSideTeamId: true,
          bracketType: true,
          teamAId: true,
          teamBId: true,
        },
      });
      const seriesByMatchId = await this.seriesScoreByMatchId(roomId);

      return {
        ...common,
        matches: this.collapseSeries(matches, seriesByMatchId, teamById),
      };
    }

    // scene === "room" | "break": 공통(팀/참가자/상태)만으로 대기·경매·전환 렌더 가능
    return common;
  }

  /**
   * control 모드의 실제 출력 장면을 결정한다.
   * auto일 때는 경기 진행 상태 + 경과 시간으로 자동 전환하며,
   * 시간 기반 구간은 `nextChangeAt`(다음 전환 시각, epoch ms)을 함께 돌려준다.
   * 오버레이가 폴링(5초)만으로 기다리지 않고 그 시각에 정확히 갱신할 수 있게 하기 위함.
   */
  private async resolveControlledScene(
    scene: BroadcastControlScene,
    roomId: string,
    room: {
      status?: string | null;
      teamMode?: string | null;
      broadcastFocusChangedAt?: Date | null;
    },
  ): Promise<{ scene: BroadcastScene; nextChangeAt: number | null }> {
    const fixed = (value: BroadcastScene) => ({
      scene: value,
      nextChangeAt: null,
    });

    if (
      scene === "bracket" ||
      scene === "match-intro" ||
      scene === "lineup" ||
      scene === "match" ||
      scene === "result" ||
      scene === "summary"
    ) {
      return fixed(scene);
    }
    // 대기(idle)와 휴식(break)은 서로 다른 화면이다.
    if (scene === "break") return fixed("break");
    if (scene === "idle") return fixed("idle");
    if (scene !== "auto") return fixed("room");

    const [latestCompleted, liveMatch] = await Promise.all([
      this.latestCompletedMatch(roomId),
      this.firstLiveMatch(roomId),
    ]);
    const now = Date.now();

    // ── 결과 화면은 무엇보다 먼저 ──
    //
    // 아래 focus 분기가 이보다 앞에 있었을 때, 방금 끝난 경기의 결과가 화면에
    // 뜨자마자 사라졌다. 다전제는 한 세트가 끝나도 시리즈 슬롯이 IN_PROGRESS로
    // 남아 liveMatch 가 계속 잡히고, 단판도 다음 경기가 시작되는 순간 같은 일이
    // 벌어진다. 그래서 결과를 볼 새도 없이 대진표·경기 소개로 넘어갔다.
    //
    // 다만 방장이 결과를 본 뒤 직접 다음 중계 경기를 고른 경우(포커스 변경이
    // 경기 종료보다 나중)는 그 의사를 따른다.
    const focusPickedAfterResult =
      !!room.broadcastFocusChangedAt &&
      !!latestCompleted?.completedAt &&
      room.broadcastFocusChangedAt.getTime() >
        latestCompleted.completedAt.getTime();

    if (latestCompleted?.completedAt && !focusPickedAfterResult) {
      // 데스크톱 앱 결과창(임시 결과)이 결과 장면이 지난 뒤 도착했으면 그 시각부터 다시 보여 준다.
      // 다음 경기가 이미 시작됐으면(그 뒤에 시작한 진행 중 경기) 지난 판으로 돌아가지 않는다.
      const completedMs = latestCompleted.completedAt.getTime();
      const provisionalMs =
        latestCompleted.provisionalReceivedAt?.getTime() ?? 0;
      const nextMatchStarted =
        !!liveMatch?.startedAt && liveMatch.startedAt.getTime() > completedMs;
      // 결과창이 승패 입력 뒤에 왔으면 도착 시각부터 22초 — 결과 장면 도중에 와도(보통 몇 초 뒤)
      // MVP·스코어보드 순서가 그때부터 재생되므로 끝까지 보이게 다시 준다(12-11 실기: 스코어보드가 잘렸다).
      // 완료 3분이 넘어 온 결과(오프라인이던 앱)로는 지난 결과에 돌아가지 않는다
      const lateButFresh =
        provisionalMs > completedMs &&
        provisionalMs - completedMs <= LATE_PROVISIONAL_MAX_MS;
      const resultFrom =
        lateButFresh && !nextMatchStarted ? provisionalMs : completedMs;
      const resultUntil = resultFrom + RESULT_SCENE_MS;
      if (now <= resultUntil) {
        return { scene: "result", nextChangeAt: resultUntil };
      }
      const swapUntil = resultUntil + SIDE_SWAP_SCENE_MS;
      if (now <= swapUntil && room.status !== "COMPLETED") {
        const next = await this.nextSeriesMatch(roomId, latestCompleted);
        if (next) return { scene: "side-swap", nextChangeAt: swapUntil };
      }
    }

    // 조작 패널에서 중계 경기를 바꾸면 바로 경기 화면으로 점프하지 않는다.
    // 선택된 경기를 강조한 대진표를 잠깐 보여 준 뒤 자연스럽게 송출한다.
    if (room.broadcastFocusChangedAt && liveMatch) {
      // 경기가 이미 시작됐다면 가위바위보/진영 선택 완료 뒤 기록되는 startedAt을
      // 우선한다. 미리 대진을 선택해 둔 시간 때문에 60초 소개가 줄어들면 안 된다.
      const focusAt = Math.max(
        room.broadcastFocusChangedAt.getTime(),
        liveMatch.startedAt?.getTime() ?? 0,
      );
      const bracketUntil = focusAt + BRACKET_SCENE_BEFORE_MATCH_MS;
      if (now <= bracketUntil) {
        return { scene: "bracket", nextChangeAt: bracketUntil };
      }
      const introUntil = bracketUntil + MATCH_INTRO_SCENE_MS;
      if (now <= introUntil) {
        return { scene: "match-intro", nextChangeAt: introUntil };
      }
    }

    // 결승 결과도 먼저 보여 준 뒤, 우승 팀과 전체 완료 대진을 유지한다.
    if (room.status === "COMPLETED") return fixed("summary");

    if (liveMatch) {
      if (liveMatch.startedAt) {
        const bracketUntil =
          liveMatch.startedAt.getTime() + BRACKET_SCENE_BEFORE_MATCH_MS;
        if (now <= bracketUntil) {
          return { scene: "bracket", nextChangeAt: bracketUntil };
        }
        const introUntil = bracketUntil + MATCH_INTRO_SCENE_MS;
        if (now <= introUntil) {
          return { scene: "match-intro", nextChangeAt: introUntil };
        }
      }
      return fixed("match");
    }

    if (latestCompleted?.completedAt) {
      const bracketUntil =
        latestCompleted.completedAt.getTime() +
        RESULT_SCENE_MS +
        BRACKET_SCENE_AFTER_RESULT_MS;
      if (now <= bracketUntil) {
        return { scene: "bracket", nextChangeAt: bracketUntil };
      }
    }

    if (await this.hasBracket(roomId)) return fixed("bracket");

    return fixed("room");
  }

  /**
   * 중계 중인 경기 말고 방금 끝난 다른 경기.
   *
   * 여러 코트가 동시에 도는 대진에서, 한 경기를 중계하는 동안 다른 경기가
   * 먼저 끝나면 시청자는 그 사실을 알 길이 없었다. 끝난 직후 잠깐만 붙여
   * 보내고, 언제 걷을지(`hideAt`)도 함께 알려 준다.
   */
  private async recentOtherResult(
    roomId: string,
    currentMatchId: string | null,
    teamById: Map<string, any>,
    seriesByMatchId?: Map<string, SeriesScore>,
  ) {
    const since = new Date(Date.now() - SIDE_RESULT_MS);
    const match = await this.prisma.match.findFirst({
      where: {
        roomId,
        status: "COMPLETED",
        completedAt: { not: null, gte: since },
        ...(currentMatchId ? { id: { not: currentMatchId } } : {}),
      },
      orderBy: { completedAt: "desc" },
      select: {
        id: true,
        status: true,
        round: true,
        bracketRound: true,
        matchNumber: true,
        winnerId: true,
        blueSideTeamId: true,
        bracketType: true,
        teamAId: true,
        teamBId: true,
        completedAt: true,
      },
    });
    if (!match?.completedAt) return null;

    return {
      ...this.matchDetail(match, teamById, seriesByMatchId?.get(match.id)),
      hideAt: match.completedAt.getTime() + SIDE_RESULT_MS,
    };
  }

  /**
   * 대진표용으로 다전제 시리즈를 한 장으로 묶는다.
   *
   * 다전제는 대진 하나가 여러 세트(Match)다. 그대로 그리면 BO3 한 대진이 카드
   * 세 장으로 늘어나 대진표가 어긋난다. 웹 대진표(tournaments/[id]/bracket)는
   * 시리즈로 묶어 그리는데 방송만 raw 매치를 넘기고 있었다.
   *
   * 시리즈당 한 장만 남기고, 상태·승자는 세트가 아니라 시리즈 것을 쓴다 —
   * 2-1 로 끝난 대진에서 마지막 세트를 진 팀이 승자로 보이면 안 된다.
   * 시리즈를 쓰지 않는 단판 방은 그대로 통과한다.
   */
  private collapseSeries(
    matches: any[],
    seriesByMatchId: Map<string, SeriesScore>,
    teamById: Map<string, any>,
  ) {
    const seen = new Set<string>();
    return matches
      .filter((match) => {
        const score = seriesByMatchId.get(match.id);
        if (!score) return true;
        if (seen.has(score.seriesId)) return false;
        seen.add(score.seriesId);
        return true;
      })
      .map((match) => {
        const score = seriesByMatchId.get(match.id);
        return this.matchDetail(
          score
            ? { ...match, status: score.status, winnerId: score.winnerId }
            : match,
          teamById,
          score,
        );
      });
  }

  /**
   * 매치 id → 그 매치가 속한 시리즈의 세트 스코어.
   *
   * 시리즈는 여러 세트(Match)를 묶으므로, 어느 세트를 보고 있든 같은 스코어가
   * 나와야 한다. 시리즈를 안 쓰는 단판 방이면 빈 맵이라 종전대로 동작한다.
   */
  private async seriesScoreByMatchId(
    roomId: string,
  ): Promise<Map<string, SeriesScore>> {
    const byMatchId = new Map<string, SeriesScore>();
    try {
      const scores = await this.matchSeries.getRoomSeriesScores(roomId);
      if (scores.length === 0) return byMatchId;

      const sets = await this.prisma.match.findMany({
        where: { roomId, seriesId: { not: null } },
        select: { id: true, seriesId: true },
      });
      const scoreBySeriesId = new Map(scores.map((s) => [s.seriesId, s]));
      for (const set of sets) {
        const score = set.seriesId
          ? scoreBySeriesId.get(set.seriesId)
          : undefined;
        if (score) byMatchId.set(set.id, score);
      }
    } catch (error) {
      // 스코어를 못 읽어도 오버레이는 떠야 한다. 세트 표시만 빠진다.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`시리즈 스코어 조회 실패 roomId=${roomId}: ${message}`);
    }
    return byMatchId;
  }

  /** 진행 중(IN_PROGRESS) 경기 중 첫 번째 id. */
  private async firstLiveMatchId(roomId: string): Promise<string | null> {
    const m = await this.firstLiveMatch(roomId);
    return m?.id ?? null;
  }

  private async firstLiveMatch(roomId: string) {
    return this.prisma.match.findFirst({
      where: { roomId, status: "IN_PROGRESS" },
      orderBy: [{ round: "asc" }, { matchNumber: "asc" }],
      select: { id: true, startedAt: true },
    });
  }

  private async latestCompletedMatch(roomId: string) {
    return this.prisma.match.findFirst({
      where: { roomId, status: "COMPLETED", completedAt: { not: null } },
      orderBy: { completedAt: "desc" },
      select: {
        id: true,
        completedAt: true,
        seriesId: true,
        gameNumber: true,
        provisionalReceivedAt: true,
      },
    });
  }

  /** 같은 시리즈의 바로 다음 세트만 안내한다. 단판·최종 세트에는 존재하지 않는다. */
  private async nextSeriesMatch(roomId: string, completed: any) {
    if (!completed?.seriesId) return null;
    return this.prisma.match.findFirst({
      where: {
        roomId,
        seriesId: completed.seriesId,
        gameNumber: completed.gameNumber + 1,
        status: { in: ["PENDING", "IN_PROGRESS"] },
        blueSideTeamId: { not: null },
        series: { bestOf: { gt: 1 }, status: { not: "COMPLETED" } },
      },
    });
  }

  private async latestCompletedMatchId(roomId: string): Promise<string | null> {
    const match = await this.latestCompletedMatch(roomId);
    return match?.id ?? null;
  }

  private async hasBracket(roomId: string): Promise<boolean> {
    const match = await this.prisma.match.findFirst({
      where: { roomId },
      select: { id: true },
    });
    return !!match;
  }
}
