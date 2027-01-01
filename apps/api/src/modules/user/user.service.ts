import { canSeePubgScore, pubgTierBand } from "@nexus/types";
import { isProvisionalTier } from "../pubg/pubg-card.service";
import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { GameTitle, MatchStatus, StreamerPlatform } from "@nexus/database";
import { PrismaService } from "../prisma/prisma.service";
import { BalanceScoreService } from "../common/balance-score.service";
import { DiscordAdminAlertService } from "../discord/discord-admin-alert.service";
import { ReputationService } from "../reputation/reputation.service";
import { UploadService } from "../upload/upload.service";
import { NO_TEST_BOT_MATCH_WHERE } from "../common/test-bot.util";
import { resolveWinnerSlot } from "../match/match-roster.util";

const STREAMER_PLATFORM_HOSTS: Record<StreamerPlatform, string[]> = {
  CHZZK: ["chzzk.naver.com"],
  SOOP: ["sooplive.com", "sooplive.co.kr", "afreecatv.com"],
  YOUTUBE: ["youtube.com", "youtu.be"],
};
const MAX_STREAMER_LINKS = 12;

@Injectable()
export class UserService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly adminAlerts: DiscordAdminAlertService,
    private readonly reputationService: ReputationService,
    private readonly uploadService: UploadService,
    private readonly balanceScores: BalanceScoreService,
  ) {}

  async findById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        riotAccounts: true,
      },
    });

    if (!user) {
      throw new NotFoundException("User not found");
    }

    return user;
  }

  async findByDiscordId(discordId: string) {
    const authProvider = await this.prisma.authProvider.findFirst({
      where: {
        provider: "DISCORD",
        providerId: discordId,
      },
      include: {
        user: {
          include: {
            riotAccounts: true,
          },
        },
      },
    });

    return authProvider?.user || null;
  }

  async getProfile(
    userId: string,
    requesterId?: string,
    requesterRole?: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        riotAccounts: {
          include: { championPreferences: true, roleTiers: true },
          orderBy: [{ isPrimary: "desc" }, { createdAt: "desc" }],
        },
        // 프로필은 게임별 탭으로 갈린다. 연동하지 않은 게임의 탭은 띄우지 않는다.
        pubgAccounts: {
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          select: {
            id: true,
            playerName: true,
            lastMatchShard: true,
            isPrimary: true,
            pubgTier: true,
            nexusTier: true,
            nexusScore: true,
            nexusTierBand: true,
            // 점수의 근거를 함께 보여준다. 산식이 바뀌었거나 표본이 적으면
            // 화면에서 그렇게 밝혀야 숫자를 곧이곧대로 믿지 않는다.
            nexusTierSource: true,
            balanceVersion: true,
            balanceSampleSize: true,
            balanceComputedAt: true,
          },
        },
        clanMemberships: {
          include: {
            clan: {
              select: { id: true, name: true, tag: true, gameTitle: true },
            },
          },
        },
        settings: true,
        streamerProfiles: true,
        streamerLinks: {
          where: { isActive: true },
          orderBy: [{ order: "asc" }, { createdAt: "asc" }],
        },
        _count: {
          select: {
            roomParticipations: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException("User not found");
    }

    // Get statistics
    const stats = await this.getUserStats(userId);

    // Strip sensitive fields before returning
    const {
      password: _pw,
      email: _email,
      isBanned: _ib,
      banReason: _br,
      bannedAt: _ba,
      banUntil: _be,
      isRestricted: _ir,
      restrictedUntil: _ru,
      emailVerified: _ev,
      settings: _settings,
      ...safeUser
    } = user;

    const isOwner = requesterId === userId;

    // PUUID/summonerId are stable account identifiers used only by server-side
    // Riot API integrations. They must not reach browsers, including the owner.
    safeUser.riotAccounts = safeUser.riotAccounts.map((account: any) => {
      const {
        puuid: _puuid,
        summonerId: _summonerId,
        userId: _userId,
        // 캐시 메타는 내부용이라 내보내지 않는다. 점수는 아래에서 검증해 붙인다.
        balanceScores: _balanceScores,
        balanceScoreVersion: _balanceScoreVersion,
        balanceScoresAt: _balanceScoresAt,
        ...publicAccount
      } = account;
      return {
        ...publicAccount,
        // 산식 버전이 맞는 캐시만 내보낸다. 오래된 값이면 null 이라 화면에서 숨는다.
        balanceScores: this.balanceScores.readCached(account),
      };
    });

    // Apply privacy settings for non-owner viewers.
    if (!isOwner && user.settings) {
      if (!user.settings.showRiotAccounts) {
        safeUser.riotAccounts = [];
      }
      if (!user.settings.showChampionStats) {
        safeUser.riotAccounts = safeUser.riotAccounts.map((acc: any) => ({
          ...acc,
          championPreferences: [],
        }));
      }
    }

    // 배그 계정 — 등급 안 상·중·하를 붙이고, 편성 점수는 운영자에게만 남긴다
    safeUser.pubgAccounts = safeUser.pubgAccounts.map((account) =>
      withPubgBand(account, requesterRole),
    );

    // 비활성화된 플랫폼 제거
    safeUser.streamerProfiles = (safeUser.streamerProfiles ?? []).filter(
      (p: any) => p.isActive,
    );

    return {
      ...safeUser,
      stats,
      /**
       * 이 사람이 연동한 게임.
       *
       * 프로필 화면이 어느 게임 탭을 띄울지, `/profile/:id` 가 어디로 보낼지가
       * 여기서 갈린다. 배그를 안 하는 사람 프로필에 빈 배그 탭이 뜨면 안 된다.
       */
      linkedGames: {
        // 공개 설정으로 가려진 뒤(safeUser)가 아니라 원본으로 판단한다.
        // 계정을 숨겼다고 "이 게임을 안 한다"가 되면 프로필이 엉뚱한 탭으로 열린다.
        LOL: user.riotAccounts.length > 0,
        PUBG: user.pubgAccounts.length > 0,
      },
    };
  }

  /**
   * 내전 승패 요약.
   *
   * 예전에는 팀 멤버(TeamMember) → 팀의 경기로 셌다. 그런데 방이 정리되면 팀과
   * 팀 멤버가 함께 지워져(Cascade) 끝난 내전이 승패에서 통째로 사라졌다.
   * 방이 지워져도 남는 로스터 스냅샷으로 센다 — 랭킹(computeInternalRecord)과 같은 근거다.
   */
  async getUserStats(userId: string, _requesterId?: string) {
    const rosters = await this.prisma.matchRosterSnapshot.findMany({
      where: {
        userId,
        // 봇을 채워 시험한 판은 승패에서 뺀다(test-bot.util 참고)
        match: { isInternal: true, ...NO_TEST_BOT_MATCH_WHERE },
      },
      select: {
        teamSlot: true,
        match: {
          select: {
            status: true,
            roomId: true,
            roomIdSnapshot: true,
            winnerId: true,
            winnerIdSnapshot: true,
            teamAId: true,
            teamBId: true,
            teamAIdSnapshot: true,
            teamBIdSnapshot: true,
          },
        },
      },
    });

    let wins = 0;
    let losses = 0;
    for (const roster of rosters) {
      if (roster.match.status !== MatchStatus.COMPLETED) continue;
      // 결과가 입력되지 않은 경기는 승패에 넣지 않는다
      const winnerSlot = resolveWinnerSlot(roster.match);
      if (!winnerSlot) continue;
      if (winnerSlot === roster.teamSlot) wins++;
      else losses++;
    }

    // 참여 = 내전에 나간 방 수. 한 방에서 여러 판(대진)을 뛰어도 한 번으로 센다.
    const rooms = new Set(
      rosters.map(
        (roster) => roster.match.roomIdSnapshot ?? roster.match.roomId,
      ),
    );
    rooms.delete(null);

    return {
      gamesPlayed: wins + losses,
      wins,
      losses,
      winRate: wins + losses > 0 ? (wins / (wins + losses)) * 100 : 0,
      participations: rooms.size,
    };
  }

  /**
   * 호버 프로필.
   *
   * `game` 은 보고 있는 화면의 게임이다. 배그 로비에서 이름 위에 올렸는데
   * 솔로랭크 티어와 라인이 뜨면 안 된다 — 해당 게임 데이터만 내보낸다.
   */
  async getHoverProfile(
    userId: string,
    game: GameTitle = GameTitle.PUBG,
    requesterRole?: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        username: true,
        avatar: true,
        profileBanner: true,
        riotAccounts: {
          where: { isPrimary: true },
          select: {
            gameName: true,
            tagLine: true,
            tier: true,
            rank: true,
            lp: true,
            peakTier: true,
            peakRank: true,
            peakLp: true,
            mainRole: true,
            subRole: true,
            balanceScores: true,
            balanceScoreVersion: true,
            roleTiers: {
              select: { role: true, tier: true, rank: true, lp: true },
            },
            championPreferences: {
              orderBy: { order: "asc" },
              select: { role: true, championId: true, order: true },
            },
          },
        },
        pubgAccounts: {
          where: { isPrimary: true },
          select: {
            playerName: true,
            lastMatchShard: true,
            pubgTier: true,
            nexusTier: true,
            nexusScore: true,
            nexusTierBand: true,
            nexusTierSource: true,
            balanceSampleSize: true,
          },
        },
        clanMemberships: {
          where: { clan: { gameTitle: game } },
          take: 1,
          select: {
            clan: {
              select: { id: true, name: true, tag: true, gameTitle: true },
            },
          },
        },
        streamerProfiles: {
          select: {
            platform: true,
            channelUrl: true,
            channelName: true,
            isActive: true,
          },
        },
        streamerLinks: {
          where: { isActive: true },
          orderBy: [{ order: "asc" }, { createdAt: "asc" }],
          select: {
            id: true,
            label: true,
            url: true,
            imageUrl: true,
            order: true,
            isActive: true,
          },
        },
      },
    });

    if (!user) throw new NotFoundException("User not found");

    const [stats, reputation, kdaAgg] = await Promise.all([
      this.getUserStats(userId),
      this.reputationService.getUserReputationStats(userId),
      // 내전 참여 기록(teamId 있는 것)에서 KDA 집계
      this.prisma.matchParticipant.aggregate({
        // 봇을 채워 시험한 판은 빼고 센다(test-bot.util 참고)
        // 예전 조건(teamId 있음)은 방이 정리되면 팀이 지워져 teamId 가 비는 바람에
        // 끝난 내전이 전부 빠졌다. 내전 여부로 가른다(챔피언 통계와 같은 기준).
        where: {
          userId,
          match: { isInternal: true, ...NO_TEST_BOT_MATCH_WHERE },
        },
        // 경매 매물 카드가 KDA 아래에 내전 평균 피해량·CS·시야·골드를 함께 보여준다.
        _avg: {
          kills: true,
          deaths: true,
          assists: true,
          totalDamageDealtToChampions: true,
          totalMinionsKilled: true,
          neutralMinionsKilled: true,
          visionScore: true,
          goldEarned: true,
          // 라이엇 challenges 의 킬관여(0~1). 오래된 기록은 NULL 이고 평균에서 빠진다.
          killParticipation: true,
        },
        _count: { id: true },
      }),
    ]);

    const isPubg = game === GameTitle.PUBG;
    const rawRiot = isPubg ? null : (user.riotAccounts[0] ?? null);
    const riot = rawRiot
      ? {
          ...rawRiot,
          balanceScores: this.balanceScores.readCached(rawRiot),
          balanceScoreVersion: undefined,
        }
      : null;
    const rawPubg = isPubg ? (user.pubgAccounts[0] ?? null) : null;
    const pubgAccount = rawPubg ? withPubgBand(rawPubg, requesterRole) : null;
    const clan = user.clanMemberships[0]?.clan ?? null;

    // KDA 는 롤 개념이다. 배그 로비에서 보여줄 값이 아니다.
    const kdaGames = isPubg ? 0 : kdaAgg._count.id;
    const kda =
      kdaGames > 0
        ? {
            kills: Math.round((kdaAgg._avg.kills ?? 0) * 10) / 10,
            deaths: Math.round((kdaAgg._avg.deaths ?? 0) * 10) / 10,
            assists: Math.round((kdaAgg._avg.assists ?? 0) * 10) / 10,
            games: kdaGames,
            // 판당 평균. 게임 길이가 제각각이라 분당 값이 더 공정하지만,
            // 분당은 매치 길이 조인이 필요해 우선 판당으로 둔다.
            damage: Math.round(kdaAgg._avg.totalDamageDealtToChampions ?? 0),
            cs: Math.round(
              (kdaAgg._avg.totalMinionsKilled ?? 0) +
                (kdaAgg._avg.neutralMinionsKilled ?? 0),
            ),
            vision: Math.round((kdaAgg._avg.visionScore ?? 0) * 10) / 10,
            gold: Math.round(kdaAgg._avg.goldEarned ?? 0),
            // 퍼센트(정수). 값이 있는 판이 하나도 없으면 null — 0% 와 구분한다.
            killParticipation:
              kdaAgg._avg.killParticipation != null
                ? Math.round(kdaAgg._avg.killParticipation * 100)
                : null,
          }
        : null;

    return {
      username: user.username,
      avatar: user.avatar,
      profileBanner: user.profileBanner,
      riotAccount: riot,
      pubgAccount,
      clan,
      streamerProfiles: (user.streamerProfiles ?? []).filter(
        (p: any) => p.isActive,
      ),
      streamerLinks: user.streamerLinks ?? [],
      stats: {
        wins: stats.wins,
        losses: stats.losses,
        winRate: stats.winRate,
      },
      kda,
      reputation: {
        overallAverage: reputation.overallAverage,
        totalRatings: reputation.totalRatings,
        // 경매 매물 카드의 평판 칸은 칭찬 수를 보여준다
        commendations: reputation.commendations,
      },
    };
  }

  async getStreamerProfiles(userId: string) {
    return this.prisma.streamerProfile.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
    });
  }

  async upsertStreamerProfile(
    userId: string,
    data: {
      platform: StreamerPlatform;
      channelUrl: string;
      channelName?: string;
      games?: GameTitle[];
    },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isBanned: true,
        isRestricted: true,
        restrictedUntil: true,
      },
    });

    if (!user) {
      throw new NotFoundException("User not found");
    }
    if (user.isBanned) {
      throw new BadRequestException(
        "밴 상태에서는 스트리머 등록을 할 수 없습니다.",
      );
    }

    const restrictionActive =
      user.isRestricted &&
      (!user.restrictedUntil || user.restrictedUntil > new Date());
    if (restrictionActive) {
      throw new BadRequestException(
        "제재 상태에서는 스트리머 등록을 할 수 없습니다.",
      );
    }

    const channelUrl = this.normalizeStreamerChannelUrl(data.channelUrl);
    this.assertStreamerPlatformUrl(data.platform, channelUrl);

    const channelName = data.channelName?.trim() || null;

    // 플랫폼당 1개 제한, 최대 3개 (플랫폼 3종이 전부이므로 자연스럽게 제한됨)
    const existing = await this.prisma.streamerProfile.count({
      where: { userId },
    });
    const hasSamePlatform = await this.prisma.streamerProfile.findUnique({
      where: { userId_platform: { userId, platform: data.platform } },
    });
    if (!hasSamePlatform && existing >= 3) {
      throw new BadRequestException(
        "스트리머 채널은 최대 3개까지 등록할 수 있습니다.",
      );
    }

    // 채널을 바꾸면 인증을 무효화한다.
    // 그러지 않으면 내 채널로 인증받은 뒤 URL만 남의 채널로 갈아끼워
    // "인증됨" 상태로 다른 사람 채널을 가리킬 수 있다.
    const channelChanged =
      !!hasSamePlatform &&
      (hasSamePlatform.channelUrl !== channelUrl ||
        hasSamePlatform.channelName !== channelName);

    const resetVerification = channelChanged
      ? {
          channelId: null,
          channelImageUrl: null,
          followerCount: null,
          verifiedAt: null,
          verificationCode: null,
          verificationExpiresAt: null,
          lastLiveAt: null,
          lastCheckedAt: null,
        }
      : {};

    return this.prisma.streamerProfile.upsert({
      where: { userId_platform: { userId, platform: data.platform } },
      create: {
        userId,
        platform: data.platform,
        channelUrl,
        channelName,
        // 배그 전용 서비스 — 게임을 안 고르면 배그로 둔다(DB 기본값은 넥서스 시절 LOL)
        games: data.games ?? [GameTitle.PUBG],
        isActive: true,
      },
      update: {
        channelUrl,
        channelName,
        ...(data.games ? { games: data.games } : {}),
        isActive: true,
        ...resetVerification,
      },
    });
  }

  async updateStreamerGames(
    userId: string,
    platform: StreamerPlatform,
    games: GameTitle[],
  ) {
    // 연동하지 않은 플랫폼이면 Prisma P2025(500)가 아니라 404 로 알린다.
    const profile = await this.prisma.streamerProfile.findUnique({
      where: { userId_platform: { userId, platform } },
      select: { id: true },
    });
    if (!profile) {
      throw new NotFoundException("연동된 스트리머 채널을 찾을 수 없습니다.");
    }

    return this.prisma.streamerProfile.update({
      where: { userId_platform: { userId, platform } },
      data: { games: Array.from(new Set(games)) },
    });
  }

  async deleteStreamerProfile(userId: string, platform: StreamerPlatform) {
    await this.prisma.streamerProfile.delete({
      where: { userId_platform: { userId, platform } },
    });

    return { success: true };
  }

  async getStreamerLinks(userId: string) {
    return this.prisma.streamerLink.findMany({
      where: { userId, isActive: true },
      orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    });
  }

  async createStreamerLink(
    userId: string,
    data: { label: string; url: string; order?: number },
  ) {
    await this.assertCanManageStreamerExtras(userId);

    const count = await this.prisma.streamerLink.count({
      where: { userId, isActive: true },
    });
    if (count >= MAX_STREAMER_LINKS) {
      throw new BadRequestException(
        `추가 링크는 최대 ${MAX_STREAMER_LINKS}개까지 등록할 수 있습니다.`,
      );
    }

    const label = this.normalizeStreamerLinkLabel(data.label);
    const url = this.normalizeGenericUrl(data.url, "링크 주소");

    return this.prisma.streamerLink.create({
      data: {
        userId,
        label,
        url,
        order: data.order ?? count,
      },
    });
  }

  async updateStreamerLink(
    userId: string,
    linkId: string,
    data: { label: string; url: string; order?: number },
  ) {
    await this.assertCanManageStreamerExtras(userId);

    const existing = await this.prisma.streamerLink.findFirst({
      where: { id: linkId, userId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException("스트리머 링크를 찾을 수 없습니다.");
    }

    return this.prisma.streamerLink.update({
      where: { id: linkId },
      data: {
        label: this.normalizeStreamerLinkLabel(data.label),
        url: this.normalizeGenericUrl(data.url, "링크 주소"),
        order: data.order ?? 0,
        isActive: true,
      },
    });
  }

  async updateStreamerLinkImage(
    userId: string,
    linkId: string,
    imageUrl: string,
  ) {
    await this.assertCanManageStreamerExtras(userId);

    const existing = await this.prisma.streamerLink.findFirst({
      where: { id: linkId, userId },
    });
    if (!existing) {
      await this.deleteUploadedUrl(imageUrl).catch(() => null);
      throw new NotFoundException("스트리머 링크를 찾을 수 없습니다.");
    }

    if (existing.imageUrl && existing.imageUrl !== imageUrl) {
      await this.deleteUploadedUrl(existing.imageUrl).catch(() => null);
    }

    return this.prisma.streamerLink.update({
      where: { id: linkId },
      data: { imageUrl },
    });
  }

  async deleteStreamerLink(userId: string, linkId: string) {
    const existing = await this.prisma.streamerLink.findFirst({
      where: { id: linkId, userId },
    });
    if (!existing) {
      throw new NotFoundException("스트리머 링크를 찾을 수 없습니다.");
    }

    await this.prisma.streamerLink.delete({ where: { id: linkId } });
    if (existing.imageUrl) {
      await this.deleteUploadedUrl(existing.imageUrl).catch(() => null);
    }

    return { success: true };
  }

  private async assertCanManageStreamerExtras(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isBanned: true,
        isRestricted: true,
        restrictedUntil: true,
      },
    });

    if (!user) {
      throw new NotFoundException("User not found");
    }
    if (user.isBanned) {
      throw new BadRequestException(
        "밴 상태에서는 스트리머 링크를 관리할 수 없습니다.",
      );
    }

    const restrictionActive =
      user.isRestricted &&
      (!user.restrictedUntil || user.restrictedUntil > new Date());
    if (restrictionActive) {
      throw new BadRequestException(
        "제재 상태에서는 스트리머 링크를 관리할 수 없습니다.",
      );
    }
  }

  private normalizeStreamerLinkLabel(label: string): string {
    const trimmed = label.trim();
    if (!trimmed) {
      throw new BadRequestException("링크 이름을 입력해주세요.");
    }
    if (trimmed.length > 40) {
      throw new BadRequestException("링크 이름은 40자 이하여야 합니다.");
    }
    return trimmed;
  }

  private normalizeGenericUrl(rawUrl: string, fieldName: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      throw new BadRequestException(`${fieldName}를 입력해주세요.`);
    }

    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;

    let url: URL;
    try {
      url = new URL(withProtocol);
    } catch {
      throw new BadRequestException(`유효한 ${fieldName}를 입력해주세요.`);
    }

    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new BadRequestException(`유효한 ${fieldName}를 입력해주세요.`);
    }

    url.hash = "";
    return url.toString();
  }

  private async deleteUploadedUrl(url: string) {
    if (!this.uploadService.isManagedUrl(url)) return;
    await this.uploadService.deleteFile(url);
  }

  private normalizeStreamerChannelUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      throw new BadRequestException("방송 채널 주소를 입력해주세요.");
    }

    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;

    let url: URL;
    try {
      url = new URL(withProtocol);
    } catch {
      throw new BadRequestException("유효한 방송 채널 주소를 입력해주세요.");
    }

    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new BadRequestException("유효한 방송 채널 주소를 입력해주세요.");
    }

    url.hash = "";
    return url.toString();
  }

  private assertStreamerPlatformUrl(
    platform: StreamerPlatform,
    channelUrl: string,
  ) {
    const url = new URL(channelUrl);
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    const allowedHosts = STREAMER_PLATFORM_HOSTS[platform] ?? [];

    const isAllowed = allowedHosts.some(
      (host) => hostname === host || hostname.endsWith(`.${host}`),
    );

    if (!isAllowed) {
      const labels: Record<StreamerPlatform, string> = {
        CHZZK: "치지직",
        SOOP: "SOOP",
        YOUTUBE: "유튜브",
      };
      throw new BadRequestException(
        `${labels[platform]} 채널 주소를 입력해주세요.`,
      );
    }
  }

  async updateProfile(
    userId: string,
    data: { username?: string; bio?: string },
  ) {
    // 유저네임 유효성 검증
    if (data.username !== undefined) {
      const trimmed = data.username.trim();
      if (trimmed.length < 2 || trimmed.length > 20) {
        throw new BadRequestException("유저네임은 2~20자여야 합니다.");
      }
      // 무엇을 막을지만 정한다.
      //
      // 전에는 영문·숫자·완성형 한글·밑줄만 받는 허용 목록이었다. 그래서
      // 디스코드 이름을 그대로 쓰는 사람들이 프로필을 저장할 수 없었다 —
      // 공백, 마침표, "ㅡ" 같은 자모, 그 밖의 기호가 전부 막혔다
      // (2026-09-20 운영에서 400 연속 발생). 기호를 하나씩 허용 목록에
      // 더하면 빠지는 게 계속 생기므로, 실제로 문제를 일으키는 것만 막는다.
      //
      // - 제어문자: 줄바꿈·탭이 이름에 들어가면 목록과 채팅이 깨진다.
      // - 보이지 않는 문자(zero-width)와 글자 방향 제어: 같은 이름으로
      //   보이게 만들어 남을 사칭할 수 있다.
      // - 이모지: 줄 높이를 밀어 목록 정렬이 흔들린다.
      if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
        throw new BadRequestException(
          "유저네임에 줄바꿈이나 제어문자는 쓸 수 없습니다.",
        );
      }
      if (/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/.test(trimmed)) {
        throw new BadRequestException(
          "유저네임에 보이지 않는 문자는 쓸 수 없습니다.",
        );
      }
      if (/\p{Extended_Pictographic}/u.test(trimmed)) {
        throw new BadRequestException("유저네임에 이모지는 쓸 수 없습니다.");
      }
      // 글자나 숫자가 하나도 없는 이름(예: "...", "---")은 사람을 가리키지 못한다.
      if (!/[\p{L}\p{N}]/u.test(trimmed)) {
        throw new BadRequestException(
          "유저네임에는 글자나 숫자가 최소 하나는 들어가야 합니다.",
        );
      }
      // 연속 공백은 한 칸으로 줄인다. 중복 확인도 저장할 값 기준이어야 한다 —
      // 그러지 않으면 "김  철수"로 우회 가입이 가능해진다.
      const normalized = trimmed.replace(/\s{2,}/g, " ");

      const existing = await this.prisma.user.findFirst({
        where: { username: normalized, id: { not: userId } },
        select: { id: true },
      });
      if (existing) {
        throw new BadRequestException("이미 사용 중인 유저네임입니다.");
      }
      data.username = normalized;
    }

    return this.prisma.user.update({
      where: { id: userId },
      data,
    });
  }

  async updateAvatar(userId: string, avatarUrl: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { avatar: avatarUrl },
    });
  }

  async updateProfileBanner(userId: string, profileBannerUrl: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { profileBanner: profileBannerUrl },
    });
  }

  async getAvatarUrl(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { avatar: true },
    });
    return user?.avatar || null;
  }

  /**
   * 프로필 능력치(맞라이너 대비 성장·파밍·딜·시야·교전) — 대표 롤 계정 기준.
   * 롤 계정을 숨긴 사람은 본인 말고는 null(능력치도 솔로랭크 전적에서 나온다).
   */
  async getLaneAbilities(userId: string, requesterId?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        settings: { select: { showRiotAccounts: true } },
        riotAccounts: {
          where: { isPrimary: true },
          select: { puuid: true },
          take: 1,
        },
      },
    });
    if (!user) return null;
    const isOwner = requesterId === userId;
    if (!isOwner && user.settings && !user.settings.showRiotAccounts) {
      return null;
    }
    const puuid = user.riotAccounts[0]?.puuid ?? null;
    if (!puuid) return null;
    return this.balanceScores.getLaneAbilities(puuid);
  }

  async getProfileBannerUrl(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { profileBanner: true },
    });
    return user?.profileBanner || null;
  }

  /**
   * Discord 봇 토큰으로 현재 Discord 프로필 사진을 가져와 아바타를 갱신한다.
   * 커스텀 업로드 아바타도 덮어쓴다 (사용자 명시 요청 시).
   */
  async syncDiscordAvatar(userId: string): Promise<{ avatarUrl: string }> {
    // 유저의 Discord AuthProvider에서 providerId(Discord 유저 ID) 조회
    const discordProvider = await this.prisma.authProvider.findFirst({
      where: { userId, provider: "DISCORD" },
      select: { providerId: true },
    });

    if (!discordProvider) {
      throw new BadRequestException("연결된 Discord 계정이 없습니다.");
    }

    const botToken = this.configService.get<string>("DISCORD_BOT_TOKEN");
    if (!botToken) {
      throw new BadRequestException("Discord Bot 토큰이 설정되지 않았습니다.");
    }

    // Discord API로 최신 프로필 조회
    const res = await fetch(
      `https://discord.com/api/v10/users/${discordProvider.providerId}`,
      { headers: { Authorization: `Bot ${botToken}` } },
    );

    if (!res.ok) {
      throw new BadRequestException("Discord 프로필 조회에 실패했습니다.");
    }

    const profile = await res.json();

    if (!profile.avatar) {
      throw new BadRequestException(
        "Discord 계정에 프로필 사진이 설정되어 있지 않습니다.",
      );
    }

    const ext = profile.avatar.startsWith("a_") ? "gif" : "png";
    const avatarUrl = `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.${ext}`;

    await this.prisma.user.update({
      where: { id: userId },
      data: { avatar: avatarUrl },
    });

    return { avatarUrl };
  }

  /**
   * 회원 탈퇴: 유저 레코드를 삭제한다.
   * - User 모델에 onDelete: Cascade가 설정된 연관 데이터는 자동으로 함께 삭제됨
   * - ChatMessage / DirectMessage 는 onDelete: SetNull이므로 익명 메시지로 보존됨
   *   (개인정보처리방침 및 이용약관에 명시된 내용과 일치)
   */
  async deleteAccount(userId: string): Promise<void> {
    // 존재 여부 확인 (없으면 NotFoundException 발생)
    await this.findById(userId);

    // 유저 레코드 삭제 — Cascade 연관 데이터 자동 삭제
    await this.prisma.user.delete({ where: { id: userId } });
  }

  // ── 이의신청 ─────────────────────────────────────────────────────────────

  /**
   * 이의신청 제출: 밴 또는 임시제재 상태인 유저만 제출 가능
   * - 이미 PENDING 이의신청이 있으면 ConflictException
   * - reason 최대 1000자 검증
   */
  async submitAppeal(userId: string, reason: string) {
    // 파라미터 변조 방어: reason은 반드시 문자열이어야 한다.
    // (배열/객체를 전달해 length·trim 검증을 우회하는 타입 혼동 공격 차단)
    if (typeof reason !== "string") {
      throw new BadRequestException("이의신청 사유 형식이 올바르지 않습니다.");
    }
    if (!reason || reason.trim().length === 0) {
      throw new BadRequestException("이의신청 사유를 입력해주세요.");
    }
    if (reason.length > 1000) {
      throw new BadRequestException(
        "이의신청 사유는 1000자 이내로 입력해주세요.",
      );
    }

    // 유저 상태 확인 — 밴 또는 임시제재 상태여야 제출 가능
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        username: true,
        isBanned: true,
        isRestricted: true,
        restrictedUntil: true,
      },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");
    // 제재는 기한이 지나면 자동 해제되므로, 기한이 남은 제재만 이의신청 대상으로 인정
    const restrictionActive =
      user.isRestricted &&
      (!user.restrictedUntil || user.restrictedUntil > new Date());
    if (!user.isBanned && !restrictionActive) {
      throw new BadRequestException(
        "밴 또는 임시제재 상태에서만 이의신청이 가능합니다.",
      );
    }

    // 기존 PENDING 이의신청 존재 여부 확인
    const existing = await this.prisma.appeal.findFirst({
      where: { userId, status: "PENDING" },
    });
    if (existing) {
      throw new ConflictException("이미 심사 중인 이의신청이 있습니다.");
    }

    const appeal = await this.prisma.appeal.create({
      data: { userId, reason: reason.trim() },
    });
    await this.adminAlerts.notifyAppealSubmitted({
      appealId: appeal.id,
      userId,
      username: user.username,
    });

    return appeal;
  }

  /**
   * 내 이의신청 조회: 가장 최근 이의신청 반환
   */
  async getMyAppeal(userId: string) {
    return this.prisma.appeal.findFirst({
      where: { userId },
      orderBy: { createdAt: "desc" },
    });
  }
}

/**
 * 배그 계정을 화면으로 내보내기 전에 — 등급 안 상·중·하와 「임시」 여부를 붙이고,
 * 편성 점수는 운영자(관리자·부운영자)가 아니면 지운다(사용자 결정 2026-12-26).
 */
function withPubgBand<
  T extends {
    nexusTier: string | null;
    nexusScore: number | null;
    nexusTierBand?: string | null;
    nexusTierSource: string | null;
    balanceSampleSize: number | null;
  },
>(account: T, requesterRole?: string) {
  return {
    ...account,
    nexusBand: pubgTierBand(
      account.nexusTier,
      account.nexusScore,
      account.nexusTierBand,
    ),
    provisional: isProvisionalTier(account),
    nexusScore: canSeePubgScore(requesterRole) ? account.nexusScore : null,
  };
}
