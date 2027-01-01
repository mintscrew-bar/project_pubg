import { EventEmitter2 } from "@nestjs/event-emitter";
import { NOTICE_DELETED_EVENT } from "../community/notice-discord-events";
import { computeRoomFunnel } from "./room-funnel";
import { toCsv } from "./csv";
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import {
  UserRole,
  UserStatus,
  AdminAction,
  MatchStatus,
  Prisma,
  GameTitle,
  ScrimStatus,
  Role,
} from "@nexus/database";
import {
  TEST_BOT_USER_WHERE,
  isTestBotUser as isTestBotUserUtil,
} from "../common/test-bot.util";
import { DiscordBotService } from "../discord/discord-bot.service";
import { DiscordAdminAlertService } from "../discord/discord-admin-alert.service";
import { DiscordVoiceService } from "../discord/discord-voice.service";
import { RoomService } from "../room/room.service";
import { DmService } from "../dm/dm.service";
import { DmGateway } from "../dm/dm.gateway";
import {
  NotificationService,
  POPUP_NOTICE_DATA,
} from "../notification/notification.service";
import {
  decryptSensitive,
  sensitiveLookup,
} from "../../common/security/data-protection";
import { summarizeUserAgent } from "./user-agent-summary";
import { RedisService } from "../redis/redis.service";
import {
  activeSanctionEnd,
  restoreUserAccess,
  revokeUserAccess,
} from "../../common/security/access-revocation";

const MAX_LIMIT = 100;
const TEST_BOT_ROLES = [
  Role.TOP,
  Role.JUNGLE,
  Role.MID,
  Role.ADC,
  Role.SUPPORT,
] as const;
const TEST_BOT_CHAMPIONS: Record<Role, readonly string[]> = {
  [Role.TOP]: ["Aatrox", "Darius", "Fiora", "Garen", "Sett"],
  [Role.JUNGLE]: ["LeeSin", "Viego", "Vi", "Sejuani", "Nidalee"],
  [Role.MID]: ["Ahri", "Orianna", "Sylas", "Azir", "Syndra"],
  [Role.ADC]: ["Jinx", "Ezreal", "Caitlyn", "KaiSa", "Jhin"],
  [Role.SUPPORT]: ["Thresh", "Nautilus", "Rakan", "Lulu", "Nami"],
};
const TEST_BOT_TIERS = [
  "BRONZE",
  "SILVER",
  "GOLD",
  "PLATINUM",
  "EMERALD",
  "DIAMOND",
] as const;

function buildTestBotRiotProfile(botNumber: number) {
  const mainRole = TEST_BOT_ROLES[(botNumber - 1) % TEST_BOT_ROLES.length];
  const subRole = TEST_BOT_ROLES[botNumber % TEST_BOT_ROLES.length];
  const baseTierIndex = botNumber % 5;

  const roleTiers = TEST_BOT_ROLES.map((role, roleIndex) => {
    const variation = ((botNumber + roleIndex) % 3) - 1;
    const tierIndex = Math.min(
      TEST_BOT_TIERS.length - 1,
      Math.max(0, baseTierIndex + variation),
    );

    return {
      role,
      tier: TEST_BOT_TIERS[tierIndex],
      rank: ["IV", "III", "II", "I"][(botNumber + roleIndex) % 4],
      lp: (botNumber * 17 + roleIndex * 13) % 100,
    };
  });

  const championPreferences = TEST_BOT_ROLES.flatMap((role, roleIndex) => {
    const champions = TEST_BOT_CHAMPIONS[role];
    const offset = (botNumber + roleIndex) % champions.length;
    return Array.from({ length: champions.length }, (_, order) => ({
      role,
      championId: champions[(offset + order) % champions.length],
      order: order + 1,
    }));
  });

  return { mainRole, subRole, roleTiers, championPreferences };
}

const PRESENCE_STATUS_MAP = {
  online: UserStatus.ONLINE,
  offline: UserStatus.OFFLINE,
  away: UserStatus.AWAY,
} as const;

function clampLimit(limit: number): number {
  return Math.min(Math.max(1, limit), MAX_LIMIT);
}

function validateFutureDate(dateStr: string, fieldName: string): Date {
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) {
    throw new BadRequestException(
      `${fieldName}: 유효하지 않은 날짜 형식입니다.`,
    );
  }
  if (date <= new Date()) {
    throw new BadRequestException(
      `${fieldName}: 미래 날짜만 설정할 수 있습니다.`,
    );
  }
  return date;
}

/** 깔때기 한 번에 읽는 최대 행 수 */
const ROOM_FUNNEL_ROW_LIMIT = 5000;

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly discordBotService: DiscordBotService,
    private readonly adminAlerts: DiscordAdminAlertService,
    private readonly discordVoiceService: DiscordVoiceService,
    private readonly roomService: RoomService,
    private readonly dmService: DmService,
    private readonly dmGateway: DmGateway,
    private readonly notificationService: NotificationService,
    private readonly redis: RedisService,
    // 공지를 지우면 디스코드 #공지 의 짝 메시지도 지운다. 테스트에서는 없어도 된다.
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  /**
   * 밴·제한을 바꾼 뒤 접속 차단 표시를 DB 의 지금 상태에 맞춘다(2026-12 보안 점검).
   * 걸린 제재가 있으면 늦게 끝나는 시각까지 표시하고 그 사람의 소켓을 끊는다 — 예전엔 밴해도
   * 새로고침 전까지 채팅이 됐다. 없으면 지운다. 밴과 제한이 같이 걸린 채 하나만 풀어도
   * 남은 쪽이 끝날 때까지 막힌다.
   */
  private async syncAccessRevocation(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        isBanned: true,
        banUntil: true,
        isRestricted: true,
        restrictedUntil: true,
      },
    });
    if (!user) return;
    const until = activeSanctionEnd(user);
    if (until === undefined) {
      await restoreUserAccess(this.redis, userId);
    } else {
      await revokeUserAccess(this.redis, userId, until);
    }
  }

  // ── Audit Log ───────────────────────────────────────────────────────────────

  private async logAction(
    adminId: string,
    action: AdminAction,
    targetType?: string,
    targetId?: string,
    details?: Record<string, any>,
  ) {
    await this.prisma.adminAuditLog.create({
      data: {
        adminId,
        action,
        targetType: targetType ?? null,
        targetId: targetId ?? null,
        details: details ?? undefined,
      },
    });
  }

  // ── Stats ─────────────────────────────────────────────────────────────────

  /**
   * 대시보드 통계.
   *
   * `gameTitle` 을 주면 **게임을 가릴 수 있는 지표만** 그 게임으로 좁힌다.
   * 방과 클랜은 `gameTitle` 컬럼이 있어 나눌 수 있지만, 유저·신고는 게임과
   * 무관하고 `Match` 에는 게임 컬럼이 아예 없다(방이 지워지면 스냅샷만 남는데
   * 거기에도 없다). 그래서 그 셋은 게임을 골라도 전체 수를 그대로 돌려주고,
   * 어느 지표가 좁혀졌는지 `scopedByGame` 로 알려준다 — 화면이 "이 숫자는
   * 전체입니다" 를 표시할 수 있어야 사용자가 합계를 오해하지 않는다.
   */
  async getStats(params: { gameTitle?: GameTitle } = {}) {
    const { gameTitle } = params;
    // 테스트 봇은 실제 이용자 수에서 제외한다 (대시보드 "전체 유저"는 봇 미포함)
    const botWhere = this.getTestBotWhere();
    const gameWhere = gameTitle ? { gameTitle } : {};
    // 봇이 연 방은 이용 지표가 아니다. 유저 수만 봇을 빼면 방 수가 부풀어
    // "방은 있는데 사람이 없다" 처럼 보인다.
    const realRoomWhere = { ...gameWhere, NOT: { host: botWhere } };

    const [
      totalUsers,
      botUsers,
      totalRooms,
      activeRooms,
      totalMatches,
      pendingUserReports,
      pendingPostReports,
      totalClans,
      totalScrims,
    ] = await Promise.all([
      this.prisma.user.count({ where: { NOT: botWhere } }),
      this.prisma.user.count({ where: botWhere }),
      this.prisma.room.count({ where: realRoomWhere }),
      this.prisma.room.count({
        where: { ...realRoomWhere, status: { in: ["WAITING", "IN_PROGRESS"] } },
      }),
      this.prisma.match.count(),
      this.prisma.userReport.count({ where: { status: "PENDING" } }),
      this.prisma.postReport.count({ where: { status: "PENDING" } }),
      this.prisma.clan.count({ where: gameWhere }),
      // 배그 내전 결과는 `Match` 가 아니라 `Scrim` 에 쌓인다.
      this.prisma.scrim.count(),
    ]);

    const gameDetail = gameTitle ? await this.getGameStats(gameTitle) : null;

    return {
      totalUsers,
      botUsers,
      totalRooms,
      activeRooms,
      totalMatches,
      totalScrims,
      /** 게임을 골랐을 때만 채워지는 게임 전용 지표 */
      game: gameDetail,
      pendingReports: pendingUserReports + pendingPostReports,
      pendingUserReports,
      pendingPostReports,
      totalClans,
      /** 지금 적용된 게임 필터. 없으면 전체. */
      gameTitle: gameTitle ?? null,
      /** 위 숫자 중 게임으로 좁혀진 것 */
      scopedByGame: ["totalRooms", "activeRooms", "totalClans"],
    };
  }

  /**
   * 한 게임만의 운영 지표.
   *
   * 기록이 쌓이는 곳이 게임마다 다르다 — 롤은 `Match`, 배그는 `Scrim`.
   * `Match` 에는 게임 컬럼이 없지만 배그는 `Match` 를 쓰지 않으므로
   * 롤 지표로만 쓴다.
   */
  private async getGameStats(gameTitle: GameTitle) {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    // 봇이 연 방은 뺀다 (getStats 와 같은 기준)
    const gameWhere = { gameTitle, NOT: { host: this.getTestBotWhere() } };
    const botRoom = { NOT: { host: this.getTestBotWhere() } };

    const [
      waitingRooms,
      inProgressRooms,
      newRooms7d,
      streamers,
      pendingStreamers,
      posts7d,
      linkedAccounts,
      records,
    ] = await Promise.all([
      this.prisma.room.count({ where: { ...gameWhere, status: "WAITING" } }),
      this.prisma.room.count({
        where: { ...gameWhere, status: "IN_PROGRESS" },
      }),
      this.prisma.room.count({
        where: { ...gameWhere, createdAt: { gte: since } },
      }),
      this.prisma.streamerProfile.count({
        where: { games: { has: gameTitle }, verifiedAt: { not: null } },
      }),
      this.prisma.streamerProfile.count({
        where: { games: { has: gameTitle }, verifiedAt: null },
      }),
      this.prisma.post.count({
        where: {
          isDeleted: false,
          createdAt: { gte: since },
          board: { gameTitle },
        },
      }),
      gameTitle === "PUBG"
        ? this.prisma.user.count({
            where: { pubgAccounts: { some: {} }, NOT: this.getTestBotWhere() },
          })
        : this.prisma.user.count({
            where: { riotAccounts: { some: {} }, NOT: this.getTestBotWhere() },
          }),
      gameTitle === "PUBG"
        ? Promise.all([
            this.prisma.scrim.count({ where: { room: botRoom } }),
            this.prisma.scrim.count({
              where: { createdAt: { gte: since }, room: botRoom },
            }),
            this.prisma.scrim.count({
              where: { status: "IN_PROGRESS", room: botRoom },
            }),
          ])
        : Promise.all([
            this.prisma.match.count({ where: { isInternal: true } }),
            this.prisma.match.count({
              where: { isInternal: true, createdAt: { gte: since } },
            }),
            // 끝났는데 Riot 결과를 아직 못 가져온 경기 — 운영자가 챙겨야 할 것
            this.prisma.match.count({
              where: {
                isInternal: true,
                status: "COMPLETED",
                dataCollected: false,
              },
            }),
          ]),
    ]);

    const [totalRecords, records7d, needsAttention] = records;
    return {
      waitingRooms,
      inProgressRooms,
      newRooms7d,
      streamers,
      pendingStreamers,
      posts7d,
      linkedAccounts,
      totalRecords,
      records7d,
      /** 롤: 결과 수집 대기 / 배그: 진행 중 스크림 */
      needsAttention,
      needsAttentionLabel:
        gameTitle === "PUBG" ? "진행 중 스크림" : "결과 수집 대기",
    };
  }

  async resolveStatsRecomputeUserId(params: {
    userId?: string;
    puuid?: string;
  }) {
    if (params.userId) {
      return params.userId;
    }

    if (!params.puuid) {
      throw new BadRequestException("userId 또는 puuid 중 하나는 필수입니다.");
    }

    const account = await this.prisma.riotAccount.findUnique({
      where: { puuid: params.puuid },
      select: { userId: true },
    });

    if (!account?.userId) {
      throw new NotFoundException(
        "해당 puuid와 연결된 유저를 찾을 수 없습니다.",
      );
    }

    return account.userId;
  }

  // ── Users ─────────────────────────────────────────────────────────────────

  private getTestBotWhere(): Prisma.UserWhereInput {
    return TEST_BOT_USER_WHERE;
  }

  private isTestBotUser(user: {
    username?: string | null;
    email?: string | null;
    riotAccounts?: Array<{
      puuid?: string | null;
      tagLine?: string | null;
    }>;
  }): boolean {
    return isTestBotUserUtil(user);
  }

  async getUsers(params: {
    page: number;
    limit: number;
    search?: string;
    kind?: "users" | "bots" | "all";
    role?: UserRole;
    statusFilter?:
      | "normal"
      | "banned"
      | "restricted"
      | "reported"
      | "streamer"
      | "no-riot"
      | "hidden-riot";
    presence?: "online" | "offline" | "away";
    /** 배그 대표 계정의 편성 등급 — "1"~"10", "none"=등급 산정 전 */
    pubgTier?: string;
  }) {
    const { page, search } = params;
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;
    const kind = params.kind ?? "users";

    const filters: Prisma.UserWhereInput[] = [];
    const botWhere = this.getTestBotWhere();

    if (kind === "bots") {
      filters.push(botWhere);
    } else if (kind === "users") {
      filters.push({ NOT: botWhere });
    }

    if (params.role) {
      filters.push({ role: params.role });
    }

    if (params.presence) {
      filters.push({ status: PRESENCE_STATUS_MAP[params.presence] });
    }

    switch (params.statusFilter) {
      case "normal":
        filters.push({ isBanned: false, isRestricted: false });
        break;
      case "banned":
        filters.push({ isBanned: true });
        break;
      case "restricted":
        filters.push({ isRestricted: true });
        break;
      case "reported":
        filters.push({ reportsReceived: { some: {} } });
        break;
      case "streamer":
        filters.push({ streamerProfiles: { some: { isActive: true } } });
        break;
      case "no-riot":
        filters.push({ riotAccounts: { none: {} } });
        break;
      case "hidden-riot":
        // 설정에서 롤 계정 공개를 끈 사람(설정 행이 없으면 기본값 공개라 빠진다)
        filters.push({ settings: { is: { showRiotAccounts: false } } });
        break;
    }

    if (params.pubgTier) {
      // 등급은 대표 계정 것을 본다 — 화면에 보이는 등급과 같은 기준
      filters.push({
        pubgAccounts: {
          some: {
            isPrimary: true,
            nexusTier: params.pubgTier === "none" ? null : params.pubgTier,
          },
        },
      });
    }

    if (search) {
      const emailLookupHash = sensitiveLookup(search);
      filters.push({
        OR: [
          { username: { contains: search, mode: "insensitive" as const } },
          { emailLookupHash },
          // 배그 닉네임으로도 찾는다 — 등급을 고칠 때는 게임 닉으로 찾는 일이 많다
          {
            pubgAccounts: {
              some: {
                playerName: { contains: search, mode: "insensitive" as const },
              },
            },
          },
        ],
      });
    }

    const where: Prisma.UserWhereInput =
      filters.length > 0 ? { AND: filters } : {};

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: {
          id: true,
          username: true,
          // Legacy test bots may only retain the reserved internal email marker.
          // The response mapper below replaces this with the decrypted public field.
          email: true,
          emailEncrypted: true,
          avatar: true,
          role: true,
          status: true,
          lastSeenAt: true,
          reputation: true,
          isRestricted: true,
          restrictedUntil: true,
          isBanned: true,
          banReason: true,
          banUntil: true,
          createdAt: true,
          authProviders: { select: { provider: true } },
          riotAccounts: {
            select: {
              id: true,
              gameName: true,
              tagLine: true,
              puuid: true,
              tier: true,
              rank: true,
              isPrimary: true,
            },
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          },
          streamerProfiles: {
            select: {
              platform: true,
              channelUrl: true,
              channelName: true,
              isActive: true,
            },
          },
          _count: { select: { reportsReceived: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      users: users.map((user) => ({
        ...user,
        email: user.emailEncrypted
          ? decryptSensitive(user.emailEncrypted)
          : null,
        emailEncrypted: undefined,
        isBot: this.isTestBotUser(user),
      })),
      total,
      page,
      limit,
      kind,
      role: params.role ?? "all",
    };
  }

  async updateUserRole(
    targetUserId: string,
    role: UserRole,
    requesterId: string,
  ) {
    if (!Object.values(UserRole).includes(role)) {
      throw new BadRequestException("유효한 권한 값을 선택해주세요.");
    }

    if (targetUserId === requesterId)
      throw new BadRequestException("자신의 권한은 변경할 수 없습니다.");

    // ADMIN 승격은 ADMIN만 가능 (MODERATOR의 권한 에스컬레이션 방지)
    if (role === UserRole.ADMIN) {
      const requester = await this.prisma.user.findUnique({
        where: { id: requesterId },
        select: { role: true },
      });
      if (requester?.role !== UserRole.ADMIN) {
        throw new ForbiddenException(
          "ADMIN 승격은 ADMIN만 수행할 수 있습니다.",
        );
      }
    }

    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");

    // ADMIN 대상의 역할 변경도 ADMIN만 가능
    if (user.role === UserRole.ADMIN) {
      const requester = await this.prisma.user.findUnique({
        where: { id: requesterId },
        select: { role: true },
      });
      if (requester?.role !== UserRole.ADMIN) {
        throw new ForbiddenException(
          "ADMIN의 권한은 다른 ADMIN만 변경할 수 있습니다.",
        );
      }
    }

    const result = await this.prisma.user.update({
      where: { id: targetUserId },
      data: { role },
      select: { id: true, username: true, role: true },
    });

    await this.logAction(
      requesterId,
      AdminAction.USER_ROLE_CHANGE,
      "user",
      targetUserId,
      {
        previousRole: user.role,
        newRole: role,
      },
    );

    return result;
  }

  /**
   * 관리자 계정 삭제 — 로그인을 못 해 스스로 탈퇴할 수 없는 사용자의 요청을 대신 처리한다.
   * 회원 탈퇴(UserService.deleteAccount)와 같은 처리: 사용자 행을 지우고 연관 데이터는 DB 규칙대로(Cascade·SetNull).
   * 실수 방지 — 닉네임을 그대로 다시 받고, 자기 자신·다른 관리자는 지울 수 없다.
   * 기록을 먼저 남긴다(지운 뒤엔 누구였는지 알 수 없다).
   */
  async deleteUser(
    targetUserId: string,
    requesterId: string,
    confirmUsername: string,
    reason: string,
  ) {
    if (targetUserId === requesterId)
      throw new BadRequestException("자신의 계정은 여기서 지울 수 없습니다.");
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, username: true, role: true },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");
    if (user.role === "ADMIN")
      throw new ForbiddenException("다른 관리자 계정은 지울 수 없습니다.");
    if (confirmUsername.trim() !== user.username)
      throw new BadRequestException(
        "확인 닉네임이 계정 닉네임과 다릅니다. 그대로 입력해 주세요.",
      );

    await this.logAction(
      requesterId,
      AdminAction.USER_DELETE,
      "user",
      user.id,
      {
        username: user.username,
        reason,
      },
    );
    await this.prisma.user.delete({ where: { id: user.id } });
    return { ok: true as const, username: user.username };
  }

  async banUser(
    targetUserId: string,
    requesterId: string,
    reason: string,
    banUntil?: string,
  ) {
    if (targetUserId === requesterId)
      throw new BadRequestException("자신을 밴할 수 없습니다.");

    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");

    const banUntilDate = banUntil
      ? validateFutureDate(banUntil, "banUntil")
      : null;

    const result = await this.prisma.user.update({
      where: { id: targetUserId },
      data: {
        isBanned: true,
        banReason: reason,
        bannedAt: new Date(),
        banUntil: banUntilDate,
      },
      select: {
        id: true,
        username: true,
        isBanned: true,
        banReason: true,
        banUntil: true,
      },
    });

    await this.logAction(
      requesterId,
      AdminAction.USER_BAN,
      "user",
      targetUserId,
      {
        reason,
        banUntil: banUntilDate,
      },
    );

    await this.syncAccessRevocation(targetUserId);

    return result;
  }

  async unbanUser(targetUserId: string, requesterId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");

    const result = await this.prisma.user.update({
      where: { id: targetUserId },
      data: {
        isBanned: false,
        banReason: null,
        bannedAt: null,
        banUntil: null,
      },
      select: { id: true, username: true, isBanned: true },
    });

    await this.logAction(
      requesterId,
      AdminAction.USER_UNBAN,
      "user",
      targetUserId,
    );

    await this.syncAccessRevocation(targetUserId);

    return result;
  }

  async restrictUser(
    targetUserId: string,
    requesterId: string,
    restrictedUntil: string,
  ) {
    if (targetUserId === requesterId)
      throw new BadRequestException("자신을 제재할 수 없습니다.");

    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");

    // 매니저(MODERATOR)는 일반 유저만 제재 가능 — 관리자/다른 매니저 제재 차단(권한 에스컬레이션 방지)
    const requester = await this.prisma.user.findUnique({
      where: { id: requesterId },
      select: { role: true },
    });
    if (requester?.role === UserRole.MODERATOR && user.role !== UserRole.USER) {
      throw new ForbiddenException("매니저는 일반 유저만 제재할 수 있습니다.");
    }

    const restrictedUntilDate = validateFutureDate(
      restrictedUntil,
      "restrictedUntil",
    );

    const result = await this.prisma.user.update({
      where: { id: targetUserId },
      data: { isRestricted: true, restrictedUntil: restrictedUntilDate },
      select: {
        id: true,
        username: true,
        isRestricted: true,
        restrictedUntil: true,
      },
    });

    await this.logAction(
      requesterId,
      AdminAction.USER_RESTRICT,
      "user",
      targetUserId,
      {
        restrictedUntil: restrictedUntilDate,
      },
    );

    await this.syncAccessRevocation(targetUserId);

    return result;
  }

  async unrestrictUser(targetUserId: string, requesterId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");

    const result = await this.prisma.user.update({
      where: { id: targetUserId },
      data: { isRestricted: false, restrictedUntil: null },
      select: { id: true, username: true, isRestricted: true },
    });

    await this.logAction(
      requesterId,
      AdminAction.USER_UNRESTRICT,
      "user",
      targetUserId,
    );

    await this.syncAccessRevocation(targetUserId);

    return result;
  }

  // ── Reports ───────────────────────────────────────────────────────────────

  async getReports(params: {
    page: number;
    limit: number;
    status?: string;
    category?: "user" | "post";
  }) {
    const { page, status, category } = params;
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;

    // 카테고리 미지정 시 기본 user
    const cat = category || "user";

    if (cat === "post") {
      return this.getPostReports(skip, limit, page, status);
    }
    return this.getUserReports(skip, limit, page, status);
  }

  private async getUserReports(
    skip: number,
    limit: number,
    page: number,
    status?: string,
  ) {
    const where = status ? { status: status as any } : {};

    const [reports, total] = await Promise.all([
      this.prisma.userReport.findMany({
        where,
        include: {
          reporter: { select: { id: true, username: true, avatar: true } },
          target: {
            select: { id: true, username: true, avatar: true, isBanned: true },
          },
          match: { select: { id: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.userReport.count({ where }),
    ]);

    return {
      reports: reports.map((r) => ({
        ...r,
        category: "user" as const,
      })),
      total,
      page,
      limit,
    };
  }

  private async getPostReports(
    skip: number,
    limit: number,
    page: number,
    status?: string,
  ) {
    const where = status ? { status: status as any } : {};

    const [reports, total] = await Promise.all([
      this.prisma.postReport.findMany({
        where,
        include: {
          reporter: { select: { id: true, username: true, avatar: true } },
          post: { select: { id: true, title: true } },
          comment: { select: { id: true, content: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.postReport.count({ where }),
    ]);

    return {
      reports: reports.map((r) => ({
        ...r,
        category: "post" as const,
        targetLabel: r.post
          ? `게시글: ${r.post.title}`
          : r.comment
            ? `댓글: ${r.comment.content?.slice(0, 30)}...`
            : "삭제된 콘텐츠",
      })),
      total,
      page,
      limit,
    };
  }

  async reviewReport(
    reportId: string,
    status: "APPROVED" | "REJECTED",
    reviewerNote: string,
    reviewerId: string,
    category: "user" | "post" = "user",
  ) {
    if (category === "post") {
      const report = await this.prisma.postReport.findUnique({
        where: { id: reportId },
      });
      if (!report) throw new NotFoundException("신고를 찾을 수 없습니다.");

      const result = await this.prisma.postReport.update({
        where: { id: reportId },
        data: { status, reviewerNote, reviewedAt: new Date() },
      });

      await this.logAction(
        reviewerId,
        AdminAction.REPORT_REVIEW,
        "postReport",
        reportId,
        {
          category,
          status,
          reviewerNote,
        },
      );

      return result;
    }

    // user report
    const report = await this.prisma.userReport.findUnique({
      where: { id: reportId },
    });
    if (!report) throw new NotFoundException("신고를 찾을 수 없습니다.");

    const result = await this.prisma.userReport.update({
      where: { id: reportId },
      data: { status, reviewerNote, reviewerId, reviewedAt: new Date() },
    });

    await this.logAction(
      reviewerId,
      AdminAction.REPORT_REVIEW,
      "userReport",
      reportId,
      {
        category,
        status,
        reviewerNote,
      },
    );

    return result;
  }

  // ── Announcements ─────────────────────────────────────────────────────────

  /**
   * 전체 공지 — 모든 유저에게 SYSTEM 알림. popup 이면 접속 시 모달로도 띄운다.
   */
  async sendAnnouncement(
    title: string,
    message: string,
    adminId: string,
    link?: string,
    popup = false,
  ) {
    const BATCH_SIZE = 1000;
    let sent = 0;
    let cursor: string | undefined;

    // 배치 처리: 한 번에 1000명씩 조회 + 알림 생성
    while (true) {
      const users = await this.prisma.user.findMany({
        select: { id: true },
        take: BATCH_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        orderBy: { id: "asc" },
      });

      if (users.length === 0) break;

      await this.prisma.notification.createMany({
        data: users.map((u) => ({
          userId: u.id,
          type: "SYSTEM" as any,
          title,
          message,
          link: link ?? null,
          ...(popup ? { data: POPUP_NOTICE_DATA } : {}),
        })),
      });

      sent += users.length;
      cursor = users[users.length - 1].id;

      if (users.length < BATCH_SIZE) break;
    }

    await this.logAction(
      adminId,
      AdminAction.ANNOUNCEMENT_SEND,
      undefined,
      undefined,
      {
        title,
        sentCount: sent,
        popup,
      },
    );

    return { sent };
  }

  /**
   * 특정 유저(단일/다중)에게 개인 메시지를 보낸다.
   * - mode "dm": 기존 DM 시스템으로 쪽지 발송(운영자 계정 발신) + 실시간 푸시
   * - mode "notification": SYSTEM 알림(🔔)으로 개인 공지 발송(제목/링크 지원) + 실시간 푸시.
   *   개인 공지는 항상 모달로도 뜬다(data.popup, 운영자 결정 2026-11-07)
   * 두 경로 모두 실시간 전달이 되며, 존재하지 않는 대상과 발신자 본인은 건너뛴다.
   */
  async sendUserMessage(
    adminId: string,
    dto: {
      userIds: string[];
      mode: "dm" | "notification";
      title?: string;
      content: string;
      link?: string;
    },
  ) {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
      select: { username: true },
    });
    const adminName = admin?.username ?? "운영자";

    // 실제로 존재하는 대상만, 발신자 본인은 제외
    const targets = await this.prisma.user.findMany({
      where: { id: { in: dto.userIds }, NOT: { id: adminId } },
      select: { id: true },
    });

    let sent = 0;
    for (const target of targets) {
      if (dto.mode === "dm") {
        const message = await this.dmService.sendMessage(
          adminId,
          target.id,
          dto.content,
          adminName,
        );
        await this.dmGateway.pushDmToUser(target.id, message);
      } else {
        await this.notificationService.create({
          userId: target.id,
          type: "SYSTEM",
          title: dto.title?.trim() || "운영자 공지",
          message: dto.content,
          link: dto.link?.trim() || undefined,
          data: POPUP_NOTICE_DATA,
        });
      }
      sent++;
    }

    await this.logAction(
      adminId,
      AdminAction.ANNOUNCEMENT_SEND,
      undefined,
      undefined,
      {
        channel: dto.mode,
        targetCount: sent,
        title: dto.mode === "notification" ? dto.title : undefined,
        preview: dto.content.slice(0, 100),
      },
    );

    return { sent };
  }

  // ── Chat Logs ─────────────────────────────────────────────────────────────

  async getClientErrorLogs(params: {
    page: number;
    limit: number;
    search?: string;
  }) {
    const { page, limit, search } = params;
    const where = search
      ? {
          OR: [
            { message: { contains: search, mode: "insensitive" as const } },
            { path: { contains: search, mode: "insensitive" as const } },
            {
              user: {
                username: {
                  contains: search,
                  mode: "insensitive" as const,
                },
              },
            },
          ],
        }
      : {};

    const [logs, total] = await Promise.all([
      this.prisma.clientErrorLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          user: { select: { id: true, username: true, role: true } },
        },
      }),
      this.prisma.clientErrorLog.count({ where }),
    ]);

    return { logs, total, page, limit };
  }

  async getChatLogs(params: {
    page: number;
    limit: number;
    // DM은 개인정보보호법·통신비밀보호법상 임의 열람 위법 소지로 제외
    category?: "all" | "room" | "clan";
    roomName?: string;
    userId?: string;
    search?: string;
  }) {
    const { page, roomName, userId, search } = params;
    const _category = params.category || "all";
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;

    const dateLimit30d = {
      gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
    };

    // DM·클랜 채팅은 개인정보보호법·통신비밀보호법 위법 소지로 자유 열람 차단
    // 클랜 채팅은 신고 접수 시 신고 처리 흐름을 통해서만 확인 가능

    // category === "room" 또는 "all"
    const roomResult = await this.getRoomChatLogs({
      page,
      limit,
      skip,
      roomName,
      userId,
      search,
      dateLimit30d,
    });
    return roomResult;
  }

  private async getRoomChatLogs(params: {
    page: number;
    limit: number;
    skip: number;
    roomName?: string;
    userId?: string;
    search?: string;
    dateLimit30d: { gte: Date };
  }) {
    const { page, limit, skip, roomName, userId, search, dateLimit30d } =
      params;
    const where: any = {};
    if (roomName) where.roomName = { contains: roomName, mode: "insensitive" };
    if (userId) where.userId = userId;
    if (search) {
      where.content = { contains: search, mode: "insensitive" };
      if (!where.createdAt) where.createdAt = dateLimit30d;
    }

    const [messages, total] = await Promise.all([
      this.prisma.chatMessage.findMany({
        where,
        include: {
          user: { select: { id: true, username: true, avatar: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.chatMessage.count({ where }),
    ]);

    return {
      logs: messages.map((m) => ({
        id: m.id,
        category: "room" as const,
        content: m.content,
        location: m.roomName ?? "(삭제된 방)",
        userId: m.userId,
        username: m.user?.username ?? "(탈퇴)",
        avatar: m.user?.avatar ?? null,
        createdAt: m.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  private async getDmLogs(params: {
    page: number;
    limit: number;
    skip: number;
    userId?: string;
    search?: string;
    dateLimit30d: { gte: Date };
  }) {
    const { page, limit, skip, userId, search, dateLimit30d } = params;
    const where: any = {};
    if (userId) where.OR = [{ senderId: userId }, { receiverId: userId }];
    if (search) {
      where.content = { contains: search, mode: "insensitive" };
      if (!where.createdAt) where.createdAt = dateLimit30d;
    }

    const [messages, total] = await Promise.all([
      this.prisma.directMessage.findMany({
        where,
        include: {
          sender: { select: { id: true, username: true, avatar: true } },
          receiver: { select: { id: true, username: true, avatar: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.directMessage.count({ where }),
    ]);

    return {
      logs: messages.map((m) => ({
        id: m.id,
        category: "dm" as const,
        content: m.content,
        location: `→ ${m.receiver?.username ?? "(탈퇴)"}`,
        userId: m.senderId,
        username: m.sender?.username ?? m.senderUsername,
        avatar: m.sender?.avatar ?? null,
        createdAt: m.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  private async getClanChatLogs(params: {
    page: number;
    limit: number;
    skip: number;
    userId?: string;
    search?: string;
    dateLimit30d: { gte: Date };
  }) {
    const { page, limit, skip, userId, search, dateLimit30d } = params;
    const where: any = {};
    if (userId) where.userId = userId;
    if (search) {
      where.content = { contains: search, mode: "insensitive" };
      if (!where.createdAt) where.createdAt = dateLimit30d;
    }

    const [messages, total] = await Promise.all([
      this.prisma.clanChatMessage.findMany({
        where,
        include: {
          user: { select: { id: true, username: true, avatar: true } },
          clan: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.clanChatMessage.count({ where }),
    ]);

    return {
      logs: messages.map((m) => ({
        id: m.id,
        category: "clan" as const,
        content: m.content,
        location: m.clan?.name ?? "(삭제된 클랜)",
        userId: m.userId,
        username: m.user?.username ?? "(탈퇴)",
        avatar: m.user?.avatar ?? null,
        createdAt: m.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  // ── Community ─────────────────────────────────────────────────────────────

  async getPosts(params: {
    page: number;
    limit: number;
    search?: string;
    gameTitle?: GameTitle;
  }) {
    const { page, search, gameTitle } = params;
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;

    const where: any = { isDeleted: false };
    // 게임은 게시판이 정한다 — 글에는 게임 컬럼이 없다.
    if (gameTitle) where.board = { gameTitle };
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" as const } },
        { content: { contains: search, mode: "insensitive" as const } },
      ];
    }

    const [posts, total] = await Promise.all([
      this.prisma.post.findMany({
        where,
        include: {
          author: { select: { id: true, username: true } },
          board: { select: { name: true, gameTitle: true } },
          _count: { select: { comments: true, likes: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.post.count({ where }),
    ]);

    return { posts, total, page, limit };
  }

  async deletePost(postId: string, adminId: string) {
    const post = await this.prisma.post.findUnique({ where: { id: postId } });
    if (!post) throw new NotFoundException("게시글을 찾을 수 없습니다.");
    if (post.isDeleted)
      throw new BadRequestException("이미 삭제된 게시글입니다.");

    await this.prisma.post.update({
      where: { id: postId },
      data: { isDeleted: true, deletedAt: new Date(), deletedBy: adminId },
    });

    await this.logAction(adminId, AdminAction.POST_DELETE, "post", postId, {
      title: post.title,
    });
    this.eventEmitter?.emit(NOTICE_DELETED_EVENT, { postId });

    return { success: true };
  }

  async pinPost(postId: string, isPinned: boolean, adminId: string) {
    const post = await this.prisma.post.findUnique({ where: { id: postId } });
    if (!post) throw new NotFoundException("게시글을 찾을 수 없습니다.");

    const result = await this.prisma.post.update({
      where: { id: postId },
      data: { isPinned },
    });

    await this.logAction(adminId, AdminAction.POST_PIN, "post", postId, {
      isPinned,
    });

    return result;
  }

  async deleteComment(commentId: string, adminId: string) {
    const comment = await this.prisma.comment.findUnique({
      where: { id: commentId },
    });
    if (!comment) throw new NotFoundException("댓글을 찾을 수 없습니다.");
    if (comment.isDeleted)
      throw new BadRequestException("이미 삭제된 댓글입니다.");

    await this.prisma.comment.update({
      where: { id: commentId },
      data: { isDeleted: true, deletedAt: new Date(), deletedBy: adminId },
    });

    await this.logAction(
      adminId,
      AdminAction.COMMENT_DELETE,
      "comment",
      commentId,
      {
        postId: comment.postId,
      },
    );

    return { success: true };
  }

  // ── Clans ─────────────────────────────────────────────────────────────────

  async getClans(params: {
    page: number;
    limit: number;
    search?: string;
    /** 롤·배그 클랜은 완전히 다른 집단이다. 비우면 전체를 본다. */
    gameTitle?: GameTitle;
  }) {
    const { page, search, gameTitle } = params;
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;

    const where: Prisma.ClanWhereInput = {
      ...(search
        ? { name: { contains: search, mode: "insensitive" as const } }
        : {}),
      ...(gameTitle ? { gameTitle } : {}),
    };

    const [clans, total] = await Promise.all([
      this.prisma.clan.findMany({
        where,
        include: {
          owner: { select: { id: true, username: true } },
          _count: { select: { members: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.clan.count({ where }),
    ]);

    return { clans, total, page, limit };
  }

  async deleteClan(clanId: string, adminId: string) {
    const clan = await this.prisma.clan.findUnique({ where: { id: clanId } });
    if (!clan) throw new NotFoundException("클랜을 찾을 수 없습니다.");

    await this.prisma.clan.delete({ where: { id: clanId } });

    await this.logAction(adminId, AdminAction.CLAN_DELETE, "clan", clanId, {
      name: clan.name,
    });

    return { success: true };
  }

  // ── Rooms ─────────────────────────────────────────────────────────────────

  async getRooms(params: {
    page: number;
    limit: number;
    status?: string;
    /** 비우면 전체를 본다. */
    gameTitle?: GameTitle;
  }) {
    const { page, status, gameTitle } = params;
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;

    const where: Prisma.RoomWhereInput = {
      ...(status ? { status: status as any } : {}),
      ...(gameTitle ? { gameTitle } : {}),
    };

    const [rooms, total] = await Promise.all([
      this.prisma.room.findMany({
        where,
        include: {
          host: { select: { id: true, username: true } },
          _count: { select: { participants: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.room.count({ where }),
    ]);

    return { rooms, total, page, limit };
  }

  // ── 스크림 기록 (배그) ────────────────────────────────────────────────────
  //
  // 롤 내전은 `Match` 에 쌓이지만 배그는 라운드·포인트 구조라 `Scrim` 으로
  // 따로 쌓인다. 대진표 대 리더보드로 모양이 아예 달라 한 화면에 합치면
  // 둘 다 어정쩡해진다. 그래서 관리자에서도 탭을 나눈다.

  async getScrims(params: {
    page: number;
    limit: number;
    status?: string;
    search?: string;
  }) {
    const { page, status, search } = params;
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;

    const where: Prisma.ScrimWhereInput = {
      ...(status ? { status: status as ScrimStatus } : {}),
      // 방 이름으로 찾는다 — 운영자가 아는 건 스크림 id 가 아니라 방 이름이다.
      // 방이 지워진 스크림은 적어 둔 방 이름으로 찾는다.
      ...(search
        ? {
            OR: [
              {
                room: {
                  name: { contains: search, mode: "insensitive" as const },
                },
              },
              { roomName: { contains: search, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };

    const [scrims, total] = await Promise.all([
      this.prisma.scrim.findMany({
        where,
        include: {
          room: {
            select: {
              id: true,
              name: true,
              status: true,
              pubgGameMode: true,
              maxParticipants: true,
              host: { select: { id: true, username: true } },
            },
          },
          // 라운드는 개수와 진행 상태만 본다. 상세는 방 화면에서 본다.
          rounds: {
            select: { id: true, roundNumber: true, status: true },
            orderBy: { roundNumber: "asc" },
          },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.scrim.count({ where }),
    ]);

    return {
      scrims: scrims.map((scrim) => ({
        ...scrim,
        room: scrim.room ?? snapshotRoomOf(scrim),
        completedRounds: scrim.rounds.filter((r) => r.status === "COMPLETED")
          .length,
      })),
      total,
      page,
      limit,
    };
  }

  // ── 내전 기록 (실제 진행된 내부 토너먼트 매치) ─────────────────────────────
  //
  // Match 테이블은 두 종류가 섞여 있다.
  //   · 내부 내전 매치 — isInternal=true이며 방 삭제 후에도 스냅샷으로 보존되는 경기
  //   · 외부 랭크 인제스트 매치 — queueId로 식별되는 캐시 데이터

  /**
   * 전적 수집을 포기한(시도 상한 초과) 내전을 다시 수집 대상으로 되돌린다.
   *
   * 수집기는 시도 횟수가 상한을 넘으면 대상에서 뺀다. Riot 장애나 키 문제가
   * 풀린 뒤에도 그 경기들은 영영 안 걷히므로 운영자가 횟수를 0으로 돌려준다.
   * 토너먼트 코드도 매치 ID 도 없는 경기는 어차피 수집할 수 없어 거부한다.
   */
  async retryMatchCollection(matchId: string, adminId: string) {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      select: {
        id: true,
        isInternal: true,
        status: true,
        dataCollected: true,
        collectAttempts: true,
        tournamentCode: true,
        riotMatchId: true,
        dataSource: true,
      },
    });
    if (!match || !match.isInternal)
      throw new NotFoundException("게임 기록을 찾을 수 없습니다.");
    if (match.status !== "COMPLETED")
      throw new BadRequestException("끝난 경기만 다시 수집할 수 있습니다.");
    // 이미 수집된 경기도 Riot 매치 ID 가 있으면 다시 받는다. 2026-11-02 이전 저장분은
    // 로스터와 매칭 안 된 참가자(부계정·대타)를 버렸다 — 다시 받으면 그 사람까지
    // 채워진다. 저장은 기존 행을 지우고 새로 쓰는 교체라 여러 번 해도 안전하다.
    // 방장 결과창으로 만든 전적(client)은 Riot 매치 ID 가 없어도 참가자 대조로 Riot 기록을 다시 찾는다.
    // 결과창 전적은 그대로 보이게 둔다 — 수집 대상엔 dataSource=client 로 이미 들어간다.
    const fromClient = match.dataCollected && match.dataSource === "client";
    const recollect = match.dataCollected && !fromClient;
    if (recollect && !match.riotMatchId)
      throw new BadRequestException(
        "Riot 매치 ID 가 없어 다시 수집할 수 없습니다.",
      );

    // 코드·Riot ID 가 없는 경기는 15분 주기 수집 큐가 아예 보지 않는다(헛돌기 방지).
    // 그런데 외부(딥롤 등)에서 발급한 토너먼트 코드로 한 판은 Nexus 에 코드가 없어도
    // Riot 에 기록이 있다 — 2026-11-01 4판이 그랬다. 이런 경기는 큐에 넣는 대신
    // 컨트롤러가 PUUID 크로스레퍼런스를 바로 한 번 돌린다. 정말 수동 사설방이면
    // 후보가 없어 몇 번 재시도하고 끝난다.
    const mode: "queue" | "crossref" =
      match.tournamentCode || match.riotMatchId ? "queue" : "crossref";

    await this.prisma.match.update({
      where: { id: matchId },
      data: {
        collectAttempts: 0,
        lastCollectAttemptAt: null,
        // 수집 큐는 dataCollected=false 만 본다. 기존 참가자 행은 남아 있어
        // 다시 받기 전까지 상세 화면은 그대로 보인다.
        ...(recollect ? { dataCollected: false } : {}),
      },
    });
    await this.logAction(
      adminId,
      AdminAction.MATCH_COLLECT_RETRY,
      "match",
      matchId,
      { previousAttempts: match.collectAttempts, mode, recollect },
    );
    return { ok: true, mode };
  }

  /**
   * 신고 처리 중에 한 화면에서 볼 대상 유저의 최근 활동.
   * 신고 → 유저 → 채팅 로그 → 글 탭을 오가지 않고 판단할 수 있게 핵심만 모은다.
   * 채팅은 한 줄 미리보기로 자르고(전문은 채팅 로그 탭), 글은 삭제된 것도 표시한다.
   */
  /**
   * 관리자 유저 상세(2026-12-11) — 목록에 없는 정보를 상세 창을 열 때만 불러온다.
   * 공개 범위 설정 · 가입/접속 · 로그인 · 활동 수치 · 제재 이력 · 앱 기기 · 배그 계정.
   *
   * 보안: 아래 값은 고르지도 않는다(관리자 계정이 털려도 새지 않게).
   * - 비밀번호 해시, 로그인 유지 토큰(세션 refreshToken), 방송 토큰 해시, 앱 기기 열쇠 해시
   * - 이메일 조회 해시·암호문(이메일은 목록이 이미 복호화해 보여 준다)
   * - 로그인 IP, 소셜 로그인 계정 번호·메타데이터, 브라우저 원문(「Chrome · Windows」로 줄인다)
   *
   * 관리자 조치 기록은 관리자(ADMIN)에게만 — 관리 기록 화면(GET /admin/audit-logs)이 관리자 전용이라
   * 매니저가 여기로 우회해 보면 안 된다. 매니저면 읽지도 않고 actions=null.
   */
  async getUserDetail(userId: string, requesterId: string) {
    // 역할은 토큰이 아니라 DB 에서 — 권한을 내린 뒤에도 토큰엔 옛 역할이 남는다(RolesGuard 와 같게)
    const requester = await this.prisma.user.findUnique({
      where: { id: requesterId },
      select: { role: true },
    });
    const isAdmin = requester?.role === UserRole.ADMIN;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        emailVerified: true,
        createdAt: true,
        updatedAt: true,
        lastSeenAt: true,
        signupSource: true,
        signupMedium: true,
        signupReferrer: true,
        isBanned: true,
        banReason: true,
        bannedAt: true,
        banUntil: true,
        isRestricted: true,
        restrictedUntil: true,
        settings: {
          select: {
            showOnlineStatus: true,
            showMatchHistory: true,
            showRiotAccounts: true,
            showChampionStats: true,
            allowFriendRequests: true,
            updatedAt: true,
          },
        },
        authProviders: { select: { provider: true, createdAt: true } },
        desktopDevices: {
          select: {
            id: true,
            name: true,
            appVersion: true,
            createdAt: true,
            lastSeenAt: true,
            revokedAt: true,
          },
          orderBy: { createdAt: "desc" },
        },
        pubgAccounts: {
          select: {
            id: true,
            playerName: true,
            isPrimary: true,
            pubgTier: true,
            nexusTier: true,
            verificationStatus: true,
          },
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
        },
        clanMemberships: {
          select: {
            role: true,
            joinedAt: true,
            clan: { select: { id: true, name: true } },
          },
        },
        medalWallet: { select: { balance: true } },
        _count: {
          select: {
            matchParticipations: true,
            hostedRooms: true,
            posts: true,
            comments: true,
            commendationsReceived: true,
            cosmetics: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");

    const [activeSessions, lastSession, friends, appeals, actions] =
      await Promise.all([
        this.prisma.session.count({
          where: { userId, expiresAt: { gt: new Date() } },
        }),
        this.prisma.session.findFirst({
          where: { userId },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true, userAgent: true },
        }),
        // 친구 관계는 한 줄로 저장되고 어느 쪽이 보냈는지에 따라 방향이 다르다
        this.prisma.friendship.count({
          where: {
            status: "ACCEPTED",
            OR: [{ userId }, { friendId: userId }],
          },
        }),
        this.prisma.appeal.findMany({
          where: { userId },
          orderBy: { createdAt: "desc" },
          take: 10,
          select: {
            id: true,
            reason: true,
            status: true,
            adminNote: true,
            createdAt: true,
            reviewedAt: true,
          },
        }),
        isAdmin
          ? this.prisma.adminAuditLog.findMany({
              where: { targetType: "user", targetId: userId },
              orderBy: { createdAt: "desc" },
              take: 20,
              // 조치 상세(details)는 화면에 안 쓰고 메모·금액 같은 게 들어 있어 고르지 않는다
              select: {
                id: true,
                action: true,
                createdAt: true,
                admin: { select: { id: true, username: true } },
              },
            })
          : Promise.resolve(null),
      ]);

    const s = user.settings;
    return {
      id: user.id,
      username: user.username,
      // 설정 행이 없으면 한 번도 안 바꾼 것 — 스키마 기본값(전부 공개)
      privacy: {
        customized: !!s,
        showOnlineStatus: s?.showOnlineStatus ?? true,
        showMatchHistory: s?.showMatchHistory ?? true,
        showRiotAccounts: s?.showRiotAccounts ?? true,
        showChampionStats: s?.showChampionStats ?? true,
        allowFriendRequests: s?.allowFriendRequests ?? true,
        updatedAt: s?.updatedAt ?? null,
      },
      signup: {
        createdAt: user.createdAt,
        source: user.signupSource,
        medium: user.signupMedium,
        referrer: user.signupReferrer,
        emailVerified: user.emailVerified,
        providers: user.authProviders,
      },
      login: {
        activeSessions,
        lastLoginAt: lastSession?.createdAt ?? null,
        lastLoginClient: summarizeUserAgent(lastSession?.userAgent),
      },
      lastSeenAt: user.lastSeenAt,
      activity: {
        matches: user._count.matchParticipations,
        hostedRooms: user._count.hostedRooms,
        posts: user._count.posts,
        comments: user._count.comments,
        friends,
        commendationsReceived: user._count.commendationsReceived,
        cosmetics: user._count.cosmetics,
        medalBalance: user.medalWallet?.balance ?? 0,
        clans: user.clanMemberships.map((m) => ({
          id: m.clan.id,
          name: m.clan.name,
          role: m.role,
          joinedAt: m.joinedAt,
        })),
      },
      sanctions: {
        isBanned: user.isBanned,
        banReason: user.banReason,
        bannedAt: user.bannedAt,
        banUntil: user.banUntil,
        isRestricted: user.isRestricted,
        restrictedUntil: user.restrictedUntil,
        appeals,
        actions,
      },
      desktopDevices: user.desktopDevices,
      pubgAccounts: user.pubgAccounts,
    };
  }

  async getUserActivity(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        isBanned: true,
        isRestricted: true,
        createdAt: true,
      },
    });
    if (!user) throw new NotFoundException("유저를 찾을 수 없습니다.");

    const [reportCount, reports, posts, chats, rooms] = await Promise.all([
      this.prisma.userReport.count({ where: { targetUserId: userId } }),
      this.prisma.userReport.findMany({
        where: { targetUserId: userId },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, reason: true, status: true, createdAt: true },
      }),
      this.prisma.post.findMany({
        where: { authorId: userId },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, title: true, isDeleted: true, createdAt: true },
      }),
      this.prisma.chatMessage.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, content: true, roomName: true, createdAt: true },
      }),
      this.prisma.roomParticipant.findMany({
        where: { userId },
        select: {
          room: {
            select: { id: true, name: true, status: true, gameTitle: true },
          },
        },
      }),
    ]);

    return {
      user,
      reportCount,
      reports,
      posts,
      chats: chats.map((c) => ({
        ...c,
        content:
          c.content.length > 120 ? `${c.content.slice(0, 120)}…` : c.content,
      })),
      currentRooms: rooms.map((r) => r.room),
    };
  }

  /**
   * CSV 내보내기. 개인 식별 정보(유저 ID·이름)는 담지 않는다 — 집계와 방 단위 기록뿐이다.
   * 외부 도구에서 분석할 때 DB 에 직접 붙지 않아도 되게 하는 것이 목적이다.
   */
  async exportDataset(
    dataset: string,
    params: { gameTitle?: GameTitle; days?: number },
  ) {
    const days = Math.min(Math.max(params.days ?? 30, 1), 365);
    const since = new Date(Date.now() - days * 86_400_000);
    const stamp = new Date().toISOString().slice(0, 10);

    if (dataset === "daily-stats") {
      const scope = params.gameTitle ?? "ALL";
      const rows = await this.prisma.adminDailyStat.findMany({
        where: { scope, date: { gte: since } },
        orderBy: { date: "asc" },
        take: 400,
      });
      return {
        filename: `daily-stats-${scope.toLowerCase()}-${stamp}.csv`,
        csv: toCsv(
          [
            { key: "date", header: "날짜" },
            { key: "scope", header: "범위" },
            { key: "totalUsers", header: "가입 누계" },
            { key: "newUsers", header: "신규 가입" },
            { key: "active1d", header: "일간 활성" },
            { key: "active7d", header: "주간 활성" },
            { key: "active30d", header: "월간 활성" },
            { key: "roomsEnded", header: "끝난 방" },
            { key: "roomsStarted", header: "시작한 방" },
            { key: "records", header: "기록 수" },
          ],
          rows.map((r) => ({ ...r, date: r.date.toISOString().slice(0, 10) })),
        ),
      };
    }

    if (dataset === "room-outcomes") {
      const rows = await this.prisma.roomOutcome.findMany({
        where: {
          endedAt: { gte: since },
          ...(params.gameTitle ? { gameTitle: params.gameTitle } : {}),
        },
        orderBy: { endedAt: "asc" },
        take: 20000,
      });
      return {
        filename: `room-outcomes-${(params.gameTitle ?? "all").toLowerCase()}-${stamp}.csv`,
        csv: toCsv(
          [
            { key: "gameTitle", header: "게임" },
            { key: "createdAt", header: "생성" },
            { key: "startedAt", header: "시작" },
            { key: "completedAt", header: "완료" },
            { key: "endedAt", header: "삭제" },
            { key: "finalStatus", header: "삭제 시 상태" },
            { key: "maxParticipants", header: "정원" },
            { key: "participantCount", header: "참가자" },
            { key: "humanCount", header: "사람" },
            { key: "peakHumanCount", header: "최고 인원" },
            { key: "hostIsBot", header: "봇 방" },
            { key: "isPrivate", header: "비공개" },
            { key: "scheduled", header: "예약" },
            { key: "hadResult", header: "결과 있음" },
          ],
          rows as unknown as Record<string, unknown>[],
        ),
      };
    }

    throw new NotFoundException("내보낼 수 없는 데이터입니다.");
  }

  /** 봇이 만든 흔적 미리보기 — 지우기 전에 건수를 본다 */
  async getBotCleanupPreview() {
    const [rooms, matches] = await Promise.all([
      this.prisma.room.count({ where: { host: this.getTestBotWhere() } }),
      this.prisma.match.count({ where: this.botOnlyMatchWhere() }),
    ]);
    return { rooms, matches };
  }

  /**
   * 참가자가 **전부 봇**인 끝난 내전. 로스터 스냅샷이 하나도 없거나 사람이 한 명이라도
   * 섞였으면(유저 연결이 끊긴 스냅샷 포함) 대상이 아니다 — 모르면 지우지 않는다.
   */
  private botOnlyMatchWhere(): Prisma.MatchWhereInput {
    return {
      isInternal: true,
      rosterSnapshots: {
        some: {},
        every: { user: { is: this.getTestBotWhere() } },
      },
    };
  }

  /**
   * 봇이 연 방과 봇끼리만 한 내전 기록을 정리한다.
   *
   * 유저 계정 자체는 지우지 않는다(리허설이 계속 쓴다). 지우는 건 방(참가자는 방에서
   * 제거)과 기록뿐이고, 한 번에 처리하는 양에 상한을 둬 요청이 길어지지 않게 한다.
   * 남았으면 `remaining` 으로 알려 다시 누르게 한다.
   */
  async cleanupBotData(
    options: { rooms: boolean; matches: boolean },
    adminId: string,
  ) {
    const BATCH = 200;
    let roomsDeleted = 0;
    let matchesDeleted = 0;

    if (options.rooms) {
      const rooms = await this.prisma.room.findMany({
        where: { host: this.getTestBotWhere() },
        select: { id: true },
        take: BATCH,
      });
      for (const room of rooms) {
        await this.roomService.deleteRoomData(room.id);
        roomsDeleted++;
      }
    }

    if (options.matches) {
      const matches = await this.prisma.match.findMany({
        where: this.botOnlyMatchWhere(),
        select: { id: true },
        take: BATCH,
      });
      if (matches.length > 0) {
        const result = await this.prisma.match.deleteMany({
          where: { id: { in: matches.map((m) => m.id) } },
        });
        matchesDeleted = result.count;
      }
    }

    await this.logAction(adminId, AdminAction.BOT_CLEANUP, "bot", undefined, {
      roomsDeleted,
      matchesDeleted,
    });

    const remaining = await this.getBotCleanupPreview();
    return { roomsDeleted, matchesDeleted, remaining };
  }

  /**
   * 관리 기록 조회. 누가 언제 무엇을 했는지 — 매니저가 늘수록 필요하다.
   * 주의: `AdminAuditLog.admin` 이 Cascade 라서 관리자 계정을 지우면 그 사람의 기록도
   * 함께 사라진다. 스키마 결정이라 여기서는 읽기만 한다(바꾸려면 별도 마이그레이션).
   */
  async getAuditLogs(params: {
    page: number;
    limit: number;
    action?: AdminAction;
    adminId?: string;
    targetType?: string;
    from?: string;
    to?: string;
  }) {
    const { page, action, adminId, targetType, from, to } = params;
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;

    const where: Prisma.AdminAuditLogWhereInput = {
      ...(action ? { action } : {}),
      ...(adminId ? { adminId } : {}),
      ...(targetType ? { targetType } : {}),
      ...(from || to
        ? {
            createdAt: {
              ...(from ? { gte: new Date(from) } : {}),
              ...(to ? { lte: new Date(to) } : {}),
            },
          }
        : {}),
    };

    const [logs, total] = await Promise.all([
      this.prisma.adminAuditLog.findMany({
        where,
        include: { admin: { select: { id: true, username: true } } },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.adminAuditLog.count({ where }),
    ]);

    return { logs, total, page, limit };
  }

  /**
   * 방 깔때기. `RoomOutcome` 이 쌓이기 시작한 뒤의 방만 집계된다.
   * 응답의 `since` 는 요청 기간이고 `firstRecordAt` 은 실제 첫 기록 시각이다 —
   * 둘이 다르면 기록이 아직 기간을 못 채운 것이라 화면이 그렇게 알려야 한다.
   */
  async getRoomFunnel(params: { gameTitle?: GameTitle; days?: number }) {
    const days = Math.min(Math.max(params.days ?? 30, 1), 90);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const where = {
      endedAt: { gte: since },
      ...(params.gameTitle ? { gameTitle: params.gameTitle } : {}),
    };

    const [rows, first] = await Promise.all([
      this.prisma.roomOutcome.findMany({
        where,
        select: {
          createdAt: true,
          startedAt: true,
          maxParticipants: true,
          participantCount: true,
          humanCount: true,
          peakHumanCount: true,
          hadResult: true,
          hostIsBot: true,
        },
        // 상한을 둬서 기간이 길어도 메모리를 지킨다. 넘치면 잘렸다고 알린다.
        orderBy: { endedAt: "desc" },
        take: ROOM_FUNNEL_ROW_LIMIT + 1,
      }),
      this.prisma.roomOutcome.findFirst({
        orderBy: { endedAt: "asc" },
        select: { endedAt: true },
      }),
    ]);

    const truncated = rows.length > ROOM_FUNNEL_ROW_LIMIT;
    return {
      days,
      gameTitle: params.gameTitle ?? null,
      since,
      firstRecordAt: first?.endedAt ?? null,
      truncated,
      ...computeRoomFunnel(rows.slice(0, ROOM_FUNNEL_ROW_LIMIT)),
    };
  }

  /** 스크림 상세 — 라운드별 팀 결과와 수집 상태까지 */
  async getScrimDetail(scrimId: string) {
    const scrim = await this.prisma.scrim.findUnique({
      where: { id: scrimId },
      include: {
        room: {
          select: {
            id: true,
            name: true,
            status: true,
            pubgGameMode: true,
            maxParticipants: true,
            host: { select: { id: true, username: true } },
          },
        },
        rounds: {
          orderBy: { roundNumber: "asc" },
          include: { results: { orderBy: { placement: "asc" } } },
        },
      },
    });
    if (!scrim) throw new NotFoundException("스크림을 찾을 수 없습니다.");

    const state = scrim.collectorState as { pending?: unknown[] } | null;
    const { collectorState: _omit, ...rest } = scrim;
    return {
      ...rest,
      room: rest.room ?? snapshotRoomOf(rest),
      // 수집기 내부 상태는 통째로 내보내지 않고 운영자가 볼 것만 뽑는다.
      pendingMatches: state?.pending?.length ?? 0,
    };
  }

  /**
   * 한 라운드의 결과를 지우고 처음 상태로 되돌린다.
   *
   * 잘못 붙은 매치(남의 판을 주워 온 경우)나 틀린 수동 입력을 바로잡는 도구다.
   * 수집기가 이미 처리한 매치로 기억하고 있으면 다시 안 가져오므로 `seen` 에서도 뺀다.
   */
  async resetScrimRound(scrimId: string, roundId: string, adminId: string) {
    const round = await this.prisma.scrimRound.findFirst({
      where: { id: roundId, scrimId },
      include: { scrim: true, _count: { select: { results: true } } },
    });
    if (!round) throw new NotFoundException("라운드를 찾을 수 없습니다.");
    if (round.scrim.status === "CANCELLED")
      throw new BadRequestException("취소된 스크림은 고칠 수 없습니다.");

    const state = round.scrim.collectorState as {
      seen?: string[];
      pending?: { id: string }[];
    } | null;
    const collectorState =
      state && round.pubgMatchId
        ? {
            ...state,
            seen: (state.seen ?? []).filter((id) => id !== round.pubgMatchId),
          }
        : undefined;

    await this.prisma.$transaction([
      this.prisma.scrimTeamResult.deleteMany({ where: { roundId } }),
      // 개인 기록(사람별 킬·사망)도 같이 지운다. 팀 결과만 지우고 이걸 남기면,
      // 수집기가 같은 매치를 다시 받아 **새 라운드**를 만들 때 개인 기록이 한 벌 더 생겨
      // (유니크 키가 roundId+playerId 라 라운드가 다르면 겹침으로 안 걸린다)
      // 화면의 개인 킬·데스가 두 배로 보인다.
      this.prisma.scrimPlayerResult.deleteMany({ where: { roundId } }),
      this.prisma.scrimRound.update({
        where: { id: roundId },
        data: {
          status: "PENDING",
          pubgMatchId: null,
          resultSource: null,
          startedAt: null,
          endedAt: null,
        },
      }),
      ...(collectorState
        ? [
            this.prisma.scrim.update({
              where: { id: scrimId },
              data: { collectorState, collectionError: null },
            }),
          ]
        : []),
    ]);

    await this.logAction(
      adminId,
      AdminAction.SCRIM_ROUND_RESET,
      "scrim",
      scrimId,
      {
        roundNumber: round.roundNumber,
        pubgMatchId: round.pubgMatchId,
        removedResults: round._count.results,
      },
    );
    return { ok: true, roundNumber: round.roundNumber };
  }

  /** 수집 오류를 지우고 다음 수집 주기에 바로 다시 보게 한다. */
  async retryScrimCollection(scrimId: string, adminId: string) {
    const scrim = await this.prisma.scrim.findUnique({
      where: { id: scrimId },
    });
    if (!scrim) throw new NotFoundException("스크림을 찾을 수 없습니다.");
    if (scrim.status !== "IN_PROGRESS")
      throw new BadRequestException(
        "진행 중인 스크림만 다시 수집할 수 있습니다.",
      );

    await this.prisma.scrim.update({
      where: { id: scrimId },
      data: { collectionError: null, lastCollectedAt: null },
    });
    await this.logAction(
      adminId,
      AdminAction.SCRIM_COLLECT_RETRY,
      "scrim",
      scrimId,
      { previousError: scrim.collectionError },
    );
    return { ok: true };
  }

  /** 스크림을 취소한다. 방은 그대로 두고(방 관리에서 닫는다) 기록만 취소 처리한다. */
  async cancelScrim(scrimId: string, adminId: string) {
    const scrim = await this.prisma.scrim.findUnique({
      where: { id: scrimId },
    });
    if (!scrim) throw new NotFoundException("스크림을 찾을 수 없습니다.");
    if (scrim.status === "CANCELLED")
      throw new BadRequestException("이미 취소된 스크림입니다.");
    if (scrim.status === "COMPLETED")
      throw new BadRequestException(
        "확정된 스크림은 취소할 수 없습니다. 틀린 라운드는 결과 초기화로 고치세요.",
      );

    await this.prisma.scrim.update({
      where: { id: scrimId },
      data: { status: "CANCELLED" },
    });
    await this.logAction(adminId, AdminAction.SCRIM_CANCEL, "scrim", scrimId, {
      previousStatus: scrim.status,
    });
    return { ok: true };
  }

  async getInternalMatches(params: {
    page: number;
    limit: number;
    status?: MatchStatus;
    collected?: "collected" | "pending";
    search?: string;
  }) {
    const { page, status, collected, search } = params;
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;

    const where: Prisma.MatchWhereInput = {
      isInternal: true,
      ...(status ? { status } : {}),
      ...(collected ? { dataCollected: collected === "collected" } : {}),
      ...(search
        ? {
            OR: [
              { roomName: { contains: search, mode: "insensitive" } },
              { roomHostName: { contains: search, mode: "insensitive" } },
              {
                room: {
                  is: {
                    OR: [
                      { name: { contains: search, mode: "insensitive" } },
                      {
                        host: {
                          is: {
                            username: {
                              contains: search,
                              mode: "insensitive",
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [matches, total] = await Promise.all([
      this.prisma.match.findMany({
        where,
        select: {
          id: true,
          status: true,
          matchNumber: true,
          bracketRound: true,
          riotMatchId: true,
          gameDuration: true,
          dataCollected: true,
          collectAttempts: true,
          startedAt: true,
          completedAt: true,
          createdAt: true,
          winnerId: true,
          roomIdSnapshot: true,
          roomName: true,
          roomTeamMode: true,
          roomHostId: true,
          roomHostName: true,
          teamAIdSnapshot: true,
          teamAName: true,
          teamBIdSnapshot: true,
          teamBName: true,
          winnerIdSnapshot: true,
          winnerName: true,
          room: {
            select: {
              id: true,
              name: true,
              status: true,
              teamMode: true,
              host: { select: { id: true, username: true } },
            },
          },
          teamA: { select: { id: true, name: true } },
          teamB: { select: { id: true, name: true } },
          winner: { select: { id: true, name: true } },
          mvpUser: { select: { id: true, username: true } },
          aceUser: { select: { id: true, username: true } },
          // 참가자 수(_count)는 여기서 세지 않는다 — 아래에서 이 페이지 매치만 따로 센다.
        },
        // 실제로 진행된 순서를 보려면 완료 시각이 가장 자연스럽다.
        // 미완료 매치는 completedAt이 NULL이므로 생성 시각으로 이어서 정렬한다.
        orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }],
        skip,
        take: limit,
      }),
      this.prisma.match.count({ where }),
    ]);

    // 참가자 수 — select 안의 `_count` 는 match_participants 전체를 매치별로 묶어 센 뒤
    // 붙이는 SQL 이 될 수 있다. 이 테이블엔 외부 랭크 게임 참가자까지 쌓여 수백만 줄이라
    // 탭을 처음 열 때마다 4초가량 걸렸다. 이 페이지 매치 id 로만 좁혀 센다(인덱스 matchId).
    const participantCounts = new Map<string, number>();
    if (matches.length > 0) {
      const grouped = await this.prisma.matchParticipant.groupBy({
        by: ["matchId"],
        where: { matchId: { in: matches.map((match) => match.id) } },
        _count: { _all: true },
      });
      for (const row of grouped) {
        participantCounts.set(row.matchId, row._count._all);
      }
    }

    return {
      matches: matches.map((match) => ({
        ...match,
        // 응답 모양은 예전(_count.participants)과 같게 유지한다 — 화면이 이 값을 읽는다.
        _count: { participants: participantCounts.get(match.id) ?? 0 },
        room:
          match.room ??
          (match.roomIdSnapshot && match.roomName
            ? {
                id: match.roomIdSnapshot,
                name: match.roomName,
                status: "COMPLETED",
                teamMode: match.roomTeamMode,
                host:
                  match.roomHostId && match.roomHostName
                    ? { id: match.roomHostId, username: match.roomHostName }
                    : null,
              }
            : null),
        teamA:
          match.teamA ??
          (match.teamAIdSnapshot && match.teamAName
            ? { id: match.teamAIdSnapshot, name: match.teamAName }
            : null),
        teamB:
          match.teamB ??
          (match.teamBIdSnapshot && match.teamBName
            ? { id: match.teamBIdSnapshot, name: match.teamBName }
            : null),
        winner:
          match.winner ??
          (match.winnerIdSnapshot && match.winnerName
            ? { id: match.winnerIdSnapshot, name: match.winnerName }
            : null),
        winnerId: match.winnerId ?? match.winnerIdSnapshot,
      })),
      total,
      page,
      limit,
    };
  }

  async getInternalMatchDetail(matchId: string) {
    const match = await this.prisma.match.findFirst({
      // isInternal 조건으로 외부 인제스트 매치가 이 경로로 노출되지 않게 한다.
      where: { id: matchId, isInternal: true },
      select: {
        id: true,
        status: true,
        matchNumber: true,
        bracketRound: true,
        bracketType: true,
        round: true,
        riotMatchId: true,
        tournamentCode: true,
        patchVersion: true,
        gameDuration: true,
        dataCollected: true,
        // client = 방장 결과창으로 만든 전적(Riot 기록이 아직 없음)
        dataSource: true,
        collectAttempts: true,
        lastCollectAttemptAt: true,
        blueSideTeamId: true,
        scheduledAt: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
        winnerId: true,
        roomIdSnapshot: true,
        roomName: true,
        roomTeamMode: true,
        roomHostId: true,
        roomHostName: true,
        teamAIdSnapshot: true,
        teamAName: true,
        teamBIdSnapshot: true,
        teamBName: true,
        winnerIdSnapshot: true,
        winnerName: true,
        room: {
          select: {
            id: true,
            name: true,
            status: true,
            teamMode: true,
            createdAt: true,
            host: { select: { id: true, username: true } },
          },
        },
        teamA: { select: { id: true, name: true } },
        teamB: { select: { id: true, name: true } },
        winner: { select: { id: true, name: true } },
        mvpUser: { select: { id: true, username: true } },
        aceUser: { select: { id: true, username: true } },
        teamStats: {
          select: {
            teamId: true,
            teamIdSnapshot: true,
            teamName: true,
            win: true,
            towerKills: true,
            inhibitorKills: true,
            baronKills: true,
            dragonKills: true,
            riftHeraldKills: true,
            firstBlood: true,
            firstTower: true,
          },
        },
        participants: {
          select: {
            id: true,
            teamId: true,
            teamIdSnapshot: true,
            teamName: true,
            riotTeamId: true,
            championId: true,
            championName: true,
            position: true,
            kills: true,
            deaths: true,
            assists: true,
            totalMinionsKilled: true,
            neutralMinionsKilled: true,
            goldEarned: true,
            totalDamageDealtToChampions: true,
            visionScore: true,
            // 로스터와 매칭되지 않은 참가자(부계정·대타)는 user 가 없고 이 이름만 있다
            riotIdSnapshot: true,
            user: { select: { id: true, username: true, avatar: true } },
          },
        },
      },
    });

    if (!match) throw new NotFoundException("게임 기록을 찾을 수 없습니다.");

    return {
      ...match,
      room:
        match.room ??
        (match.roomIdSnapshot && match.roomName
          ? {
              id: match.roomIdSnapshot,
              name: match.roomName,
              status: "COMPLETED",
              teamMode: match.roomTeamMode,
              createdAt: match.createdAt,
              host:
                match.roomHostId && match.roomHostName
                  ? { id: match.roomHostId, username: match.roomHostName }
                  : null,
            }
          : null),
      teamA:
        match.teamA ??
        (match.teamAIdSnapshot && match.teamAName
          ? { id: match.teamAIdSnapshot, name: match.teamAName }
          : null),
      teamB:
        match.teamB ??
        (match.teamBIdSnapshot && match.teamBName
          ? { id: match.teamBIdSnapshot, name: match.teamBName }
          : null),
      winner:
        match.winner ??
        (match.winnerIdSnapshot && match.winnerName
          ? { id: match.winnerIdSnapshot, name: match.winnerName }
          : null),
      winnerId: match.winnerId ?? match.winnerIdSnapshot,
      participants: match.participants.map((participant) => ({
        ...participant,
        teamId: participant.teamId ?? participant.teamIdSnapshot,
      })),
      teamStats: match.teamStats.map((stats) => ({
        ...stats,
        teamId: stats.teamId ?? stats.teamIdSnapshot,
      })),
    };
  }

  async closeRoom(roomId: string, adminId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: { select: { id: true } },
        discordChannels: { select: { channelId: true, teamName: true } },
      },
    });
    if (!room) throw new NotFoundException("방을 찾을 수 없습니다.");

    await this.discordVoiceService.deleteRoomChannels(roomId, false, {
      discordCategoryId: room.discordCategoryId,
      discordChannels: room.discordChannels,
    });

    await this.roomService.deleteRoomData(roomId);

    const result = {
      id: room.id,
      name: room.name,
      status: room.status,
      deleted: true,
    };

    // ⚠️ 인메모리 상태(경매/드래프트/역할선택)는 서비스 의존성 순환 문제로
    // 직접 정리 불가. 인메모리 상태는 다음 접근 시 roomId 기반으로 무효화되거나,
    // 서버 재시작 시 정리됨. 장기적으로 Redis 이관 시 해결 예정.

    await this.logAction(adminId, AdminAction.ROOM_CLOSE, "room", roomId, {
      name: room.name,
      previousStatus: room.status,
      participantCount: room.participants.length,
      deleted: true,
    });

    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
      select: { username: true },
    });
    await this.adminAlerts.notifyAdminOperation({
      operation: "ROOM_CLOSE",
      adminId,
      adminName: admin?.username,
      targetType: "room",
      targetId: roomId,
      summary: `관리자가 방을 삭제했습니다: ${room.name}`,
    });

    return result;
  }

  // ── Test Bots ──────────────────────────────────────────────────────────────

  /** 경매 카드 확인용 봇 프로필. 실제 이용자 데이터와 섞이지 않는 testbot 전용 값이다. */
  private async ensureBotRiotProfile(
    client: Prisma.TransactionClient | PrismaService,
    riotAccountId: string,
    botNumber: number,
  ): Promise<void> {
    const profile = buildTestBotRiotProfile(botNumber);
    const mainRoleTier = profile.roleTiers.find(
      (roleTier) => roleTier.role === profile.mainRole,
    );

    await client.riotAccount.update({
      where: { id: riotAccountId },
      data: {
        tier: mainRoleTier?.tier,
        rank: mainRoleTier?.rank,
        lp: mainRoleTier?.lp,
        mainRole: profile.mainRole,
        subRole: profile.subRole,
        roleTiers: {
          deleteMany: {},
          createMany: { data: profile.roleTiers },
        },
        championPreferences: {
          deleteMany: {},
          createMany: { data: profile.championPreferences },
        },
      },
    });
  }

  /** testbot_01 ~ testbot_{count} 유저를 없으면 생성, 있으면 반환 */
  async ensureBotUsers(
    count: number,
    client: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<{ id: string; username: string }[]> {
    const bots: { id: string; username: string }[] = [];

    // 이메일 암호화 백필이 모든 유저의 plaintext email을 null로 바꾸므로
    // email 기준으로는 기존 봇을 찾지 못한다(→ 재생성 시도 → 유니크 충돌).
    //
    // RiotAccount에는 봇 재생성을 막아야 할 유니크 제약이 둘 있다:
    //   - puuid            (@unique)
    //   - (gameName, tagLine) (@@unique)
    // puuid 하나만 조회하면, gameName/tagLine은 같은데 puuid 규칙이 다른
    // 레거시 봇(또는 중간에 실패한 이전 실행이 남긴 행)을 놓쳐 재생성으로 빠지고
    // nested create가 (gameName, tagLine)에서 터진다. 두 키를 모두 조회한다.
    const usernames = Array.from(
      { length: count },
      (_, i) => `testbot_${String(i + 1).padStart(2, "0")}`,
    );
    const puuids = Array.from(
      { length: count },
      (_, i) => `bot_puuid_${i + 1}`,
    );

    const existingAccounts = await client.riotAccount.findMany({
      where: {
        OR: [
          { puuid: { in: puuids } },
          { gameName: { in: usernames }, tagLine: "BOT" },
        ],
      },
      select: {
        id: true,
        puuid: true,
        gameName: true,
        mainRole: true,
        _count: {
          select: { roleTiers: true, championPreferences: true },
        },
        user: { select: { id: true, username: true } },
      },
    });

    const botByPuuid = new Map(
      existingAccounts.map((account) => [account.puuid, account]),
    );
    const botByGameName = new Map(
      existingAccounts.map((account) => [account.gameName, account]),
    );

    for (let i = 1; i <= count; i++) {
      const username = `testbot_${String(i).padStart(2, "0")}`;
      const email = `${username}@nexus.test`;

      // 이미 존재하는 봇은 그대로 재사용 (쿼리 왕복도 줄어든다).
      // 두 유니크 키 중 어느 쪽으로든 걸리면 기존 봇으로 간주한다.
      const existingAccount =
        botByPuuid.get(`bot_puuid_${i}`) ?? botByGameName.get(username);
      if (existingAccount) {
        if (
          !existingAccount.mainRole ||
          existingAccount._count.roleTiers < TEST_BOT_ROLES.length ||
          existingAccount._count.championPreferences < TEST_BOT_ROLES.length * 5
        ) {
          await this.ensureBotRiotProfile(client, existingAccount.id, i);
        }
        bots.push(existingAccount.user);
        continue;
      }

      // 봇의 기본 Tier: SILVER (중간 등급)
      const botTiers = ["BRONZE", "SILVER", "GOLD", "PLATINUM", "DIAMOND"];
      const botTier = botTiers[i % botTiers.length]; // 봇마다 다른 티어 할당
      const botRank = "IV";

      // 위 조회에서 puuid·(gameName, tagLine) 두 유니크 키가 모두 비어있음을
      // 확인했으므로 nested create가 충돌하지 않는다.
      // 백필 이후에도 plaintext email이 남아 있는 유저가 있을 수 있어 upsert를 유지한다.
      const user = await client.user.upsert({
        where: { email },
        update: {}, // 이미 있으면 업데이트 안 함 (기존 봇 유지)
        create: {
          username,
          email,
          emailVerified: true,
          termsAgreements: {
            create: {
              termsOfService: true,
              privacyPolicy: true,
              ageVerification: true,
              marketingConsent: false,
            },
          },
          // 봇용 RiotAccount 생성 (드래프트/경매에서 사용)
          riotAccounts: {
            create: {
              gameName: username,
              tagLine: "BOT",
              puuid: `bot_puuid_${i}`,
              tier: botTier,
              rank: botRank,
              lp: 0,
              isPrimary: true,
              mainRole: null,
              subRole: null,
            },
          },
        },
        select: { id: true, username: true },
      });

      // upsert가 update 분기를 타면(= email로 기존 유저를 찾은 경우) create 안의
      // nested riotAccounts.create가 실행되지 않아 RiotAccount 없는 봇이 된다.
      // 그 상태로 두면 드래프트/경매에서 조용히 깨지므로 여기서 보강한다.
      let account = await client.riotAccount.findFirst({
        where: { userId: user.id },
        select: { id: true },
      });
      if (!account) {
        account = await client.riotAccount.create({
          data: {
            userId: user.id,
            gameName: username,
            tagLine: "BOT",
            puuid: `bot_puuid_${i}`,
            tier: botTier,
            rank: botRank,
            lp: 0,
            isPrimary: true,
            mainRole: null,
            subRole: null,
          },
          select: { id: true },
        });
      }

      await this.ensureBotRiotProfile(client, account.id, i);

      bots.push(user);
    }

    return bots;
  }

  /** 방에 봇을 count명 추가. 이미 있는 봇은 스킵, maxParticipants 초과하지 않음 */
  async addBotToRoom(roomId: string, adminId: string, count: number = 1) {
    const requestedCount = Number(count);
    if (!Number.isInteger(requestedCount) || requestedCount < 1) {
      throw new BadRequestException("count must be a positive integer.");
    }

    const result = await this.prisma.$transaction(
      async (tx) => {
        const room = await tx.room.findUnique({
          where: { id: roomId },
          include: {
            participants: {
              select: {
                userId: true,
                role: true,
                user: { select: { username: true } },
              },
            },
          },
        });

        if (!room) throw new NotFoundException("방을 찾을 수 없습니다.");
        if (room.status !== ("WAITING" as any)) {
          throw new BadRequestException(
            "대기 중인 방에만 봇을 추가할 수 있습니다.",
          );
        }

        // 정원은 선수 자리다. 관전자(운영자 방장 포함)까지 세면 운영자 방장
        // 방이 늘 한 자리 모자라게 채워졌다(10명 방에 봇 9명). joinRoom 도
        // 선수만 센다 — 두 곳의 기준이 같아야 한다.
        const playerCount = room.participants.filter(
          (p) => p.role === "PLAYER",
        ).length;
        const available = (room.maxParticipants || 10) - playerCount;
        if (available <= 0)
          throw new BadRequestException("방이 가득 찼습니다.");

        const toAdd = Math.min(requestedCount, available);
        const existingBotIds = new Set(room.participants.map((p) => p.userId));

        // 봇은 testbot_01 부터 순서대로 쓴다. 이미 방에 있는 봇 수 + 새로 넣을 수
        // 만큼 확보하면 그 안에 빈 봇이 반드시 toAdd 개 이상 있다.
        // 예전에는 39개로 묶여 있었다("방 최대 40명" 시절 기준). 운영자 방장
        // 40명 방은 40번째 자리를, 배그 100명 방은 40번째부터 못 채웠다.
        const botsInRoom = room.participants.filter((p) =>
          p.user?.username?.startsWith("testbot_"),
        ).length;
        const bots = await this.ensureBotUsers(botsInRoom + toAdd, tx);

        const newBots = bots
          .filter((b) => !existingBotIds.has(b.id))
          .slice(0, toAdd);
        if (newBots.length === 0)
          throw new BadRequestException("추가할 수 있는 봇이 없습니다.");

        await tx.roomParticipant.createMany({
          data: newBots.map((bot) => ({
            roomId,
            userId: bot.id,
            role: "PLAYER" as any,
            isReady: true,
          })),
          skipDuplicates: true,
        });

        const updatedParticipants = await tx.roomParticipant.findMany({
          where: { roomId },
          include: {
            user: {
              select: { id: true, username: true, avatar: true, role: true },
            },
          },
        });

        await tx.adminAuditLog.create({
          data: {
            adminId,
            action: AdminAction.ROOM_ADD_BOT,
            targetType: "room",
            targetId: roomId,
            details: { addedCount: newBots.length },
          },
        });

        return {
          addedCount: newBots.length,
          participants: updatedParticipants,
        };
      },
      {
        // 최초 실행 시 봇 최대 39개를 순차 생성하므로 기본 5초로는 부족하다.
        maxWait: 10_000,
        timeout: 30_000,
      },
    );

    const [admin, room] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: adminId },
        select: { username: true },
      }),
      this.prisma.room.findUnique({
        where: { id: roomId },
        select: { name: true },
      }),
    ]);
    await this.adminAlerts.notifyAdminOperation({
      operation: "ROOM_ADD_BOT",
      adminId,
      adminName: admin?.username,
      targetType: "room",
      targetId: roomId,
      summary: `관리자가 방에 테스트 봇 ${result.addedCount}명을 추가했습니다: ${room?.name ?? roomId}`,
    });

    return result;
  }

  // ── Appeals (이의신청) ────────────────────────────────────────────────────

  /**
   * 이의신청 목록 조회: 상태 필터 + 페이지네이션
   * - user 정보 포함 (username, avatar, isBanned, banReason, isRestricted)
   */
  async getAppeals(params: { page: number; limit: number; status?: string }) {
    const { page, status } = params;
    const limit = clampLimit(params.limit);
    const skip = (page - 1) * limit;

    const where = status ? { status: status as any } : {};

    const [appeals, total] = await Promise.all([
      this.prisma.appeal.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              username: true,
              avatar: true,
              isBanned: true,
              banReason: true,
              banUntil: true,
              isRestricted: true,
              restrictedUntil: true,
            },
          },
          reviewer: { select: { id: true, username: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      this.prisma.appeal.count({ where }),
    ]);

    return { appeals, total, page, limit };
  }

  /**
   * 이의신청 처리: 승인(APPROVED) 또는 거절(REJECTED)
   * - 승인 시: user.isBanned=false / isRestricted=false 자동 해제 (트랜잭션)
   * - AdminAuditLog에 APPEAL_APPROVE 또는 APPEAL_REJECT 기록
   */
  async reviewAppeal(
    appealId: string,
    status: "APPROVED" | "REJECTED",
    adminId: string,
    adminNote?: string,
  ) {
    const appeal = await this.prisma.appeal.findUnique({
      where: { id: appealId },
      include: {
        user: { select: { id: true, isBanned: true, isRestricted: true } },
      },
    });
    if (!appeal) throw new NotFoundException("이의신청을 찾을 수 없습니다.");
    if (appeal.status !== "PENDING") {
      throw new BadRequestException("이미 처리된 이의신청입니다.");
    }

    const action =
      status === "APPROVED"
        ? AdminAction.APPEAL_APPROVE
        : AdminAction.APPEAL_REJECT;

    return this.prisma.$transaction(async (tx) => {
      // 이의신청 상태 업데이트
      const updated = await tx.appeal.update({
        where: { id: appealId },
        data: {
          status,
          adminNote: adminNote ?? null,
          reviewedBy: adminId,
          reviewedAt: new Date(),
        },
      });

      // 승인 시 제재 자동 해제
      if (status === "APPROVED") {
        await tx.user.update({
          where: { id: appeal.userId },
          data: {
            isBanned: false,
            banReason: null,
            bannedAt: null,
            banUntil: null,
            isRestricted: false,
            restrictedUntil: null,
          },
        });
      }

      // 감사 로그 기록
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action,
          targetType: "appeal",
          targetId: appealId,
          details: { userId: appeal.userId, adminNote: adminNote ?? null },
        },
      });

      return updated;
    });
  }

  // ── Discord 길드 연동 (멀티 길드) ──────────────────────────────────────────

  async getDiscordGuildLinks() {
    const links = await this.prisma.discordGuildLink.findMany({
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      include: {
        owner: { select: { id: true, username: true, avatar: true } },
        clan: { select: { id: true, name: true, tag: true } },
      },
    });

    return Promise.all(
      links.map(async (link) => {
        if (link.guildName) return link;

        const metadata = await this.discordBotService
          .verifyGuildPermissions(link.guildId)
          .catch(() => null);
        if (!metadata?.inGuild || !metadata.guildName) return link;

        await this.prisma.discordGuildLink
          .update({
            where: { id: link.id },
            data: { guildName: metadata.guildName },
          })
          .catch((error) => {
            this.logger.warn(
              `Discord 길드명 복구 실패 (${link.guildId}): ${error?.message ?? error}`,
            );
          });

        return { ...link, guildName: metadata.guildName };
      }),
    );
  }

  async sendDiscordTestAlert(adminId: string) {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
      select: { username: true },
    });

    const sent = await this.adminAlerts.notifyTestAlert({
      adminId,
      adminName: admin?.username,
    });

    if (!sent) {
      throw new BadRequestException(
        "Discord 관리자 알림 전송에 실패했습니다. 봇/길드/채널 환경변수와 봇 권한을 확인해주세요.",
      );
    }

    return { ok: true };
  }

  async approveDiscordGuildLink(linkId: string, requesterId: string) {
    const link = await this.prisma.discordGuildLink.findUnique({
      where: { id: linkId },
      include: { owner: { select: { id: true, username: true } } },
    });
    if (!link) throw new NotFoundException("길드 연동을 찾을 수 없습니다.");

    // 활성화 전 봇이 실제로 그 길드에 있고 채널 운영 권한을 가졌는지 검증.
    const requester = await this.prisma.user.findUnique({
      where: { id: requesterId },
      select: { username: true },
    });
    const perms = await this.discordBotService
      .verifyGuildPermissions(link.guildId)
      .catch(async (error: any) => {
        await this.adminAlerts.notifyDiscordGuildPermissionFailure({
          linkId,
          guildId: link.guildId,
          guildName: link.guildName,
          requesterId,
          requesterName: requester?.username,
          reason: `권한 검증 중 오류가 발생했습니다: ${error?.message ?? error}`,
        });
        throw error;
      });
    if (!perms.inGuild) {
      // 봇이 서버에 없는 연동은 유지할 이유가 없으므로 삭제한다.
      await this.prisma.discordGuildLink
        .delete({ where: { id: linkId } })
        .catch(() => {});
      await this.adminAlerts.notifyDiscordGuildPermissionFailure({
        linkId,
        guildId: link.guildId,
        guildName: link.guildName,
        requesterId,
        requesterName: requester?.username,
        reason: "봇이 해당 Discord 서버에 없어 연동을 삭제했습니다.",
      });
      throw new BadRequestException(
        "봇이 해당 디스코드 서버에 없어 연동을 삭제했습니다. 서버에 봇을 다시 초대한 뒤 재설치해주세요.",
      );
    }
    if (!perms.hasManageChannels || !perms.hasMoveMembers) {
      const missing = [
        !perms.hasManageChannels ? "채널 관리" : null,
        !perms.hasMoveMembers ? "멤버 이동" : null,
      ]
        .filter(Boolean)
        .join(", ");
      await this.adminAlerts.notifyDiscordGuildPermissionFailure({
        linkId,
        guildId: link.guildId,
        guildName: perms.guildName ?? link.guildName,
        requesterId,
        requesterName: requester?.username,
        reason: "봇에게 필요한 권한이 없습니다.",
        missingPermissions: missing,
      });
      throw new BadRequestException(
        `봇에게 필요한 권한이 없습니다: ${missing}. 서버 역할 설정에서 권한을 부여한 뒤 다시 시도해주세요.`,
      );
    }

    const result = await this.prisma.discordGuildLink.update({
      where: { id: linkId },
      data: {
        status: "ACTIVE",
        activatedAt: new Date(),
        // 검증 과정에서 확인한 최신 길드명 반영
        ...(perms.guildName ? { guildName: perms.guildName } : {}),
      },
    });

    await this.logAction(
      requesterId,
      AdminAction.DISCORD_GUILD_LINK,
      "discord_guild_link",
      linkId,
      { guildId: link.guildId, action: "approve" },
    );

    // 승인되면 신청자(길드 연동 소유자)에게 알림을 보낸다.
    // 알림 실패가 승인 자체를 되돌리면 안 되므로 best-effort로 처리한다.
    if (link.owner?.id) {
      const guildName = perms.guildName ?? link.guildName;
      await this.notificationService
        .create({
          userId: link.owner.id,
          type: "SYSTEM",
          title: "디스코드 봇 승인 완료",
          message: guildName
            ? `'${guildName}' 서버의 봇 연동이 승인되었습니다. 이제 방 생성 시 이 서버를 선택할 수 있습니다.`
            : "디스코드 봇 연동이 승인되었습니다. 이제 방 생성 시 이 서버를 선택할 수 있습니다.",
          link: "/settings",
        })
        .catch((error) => {
          this.logger.warn(
            `봇 승인 알림 발송 실패 (linkId=${linkId}, owner=${link.owner?.id}): ${error?.message ?? error}`,
          );
        });
    }

    return result;
  }

  async disableDiscordGuildLink(linkId: string, requesterId: string) {
    const link = await this.prisma.discordGuildLink.findUnique({
      where: { id: linkId },
    });
    if (!link) throw new NotFoundException("길드 연동을 찾을 수 없습니다.");

    const result = await this.prisma.discordGuildLink.update({
      where: { id: linkId },
      data: { status: "DISABLED" },
    });

    await this.logAction(
      requesterId,
      AdminAction.DISCORD_GUILD_LINK,
      "discord_guild_link",
      linkId,
      { guildId: link.guildId, action: "disable" },
    );

    return result;
  }
}

/**
 * 방이 지워진 스크림의 방 칸 — 스크림에 적어 둔 값으로 채운다.
 * 관리자 화면이 방 이름·모드·방장을 그대로 보여줄 수 있게 방과 같은 모양으로 돌려준다.
 */
function snapshotRoomOf(scrim: {
  roomIdSnapshot: string | null;
  roomName: string | null;
  roomHostId: string | null;
  roomHostName: string | null;
  roomMaxParticipants: number | null;
  pubgGameMode: string | null;
}) {
  if (!scrim.roomName) return null;
  return {
    id: scrim.roomIdSnapshot ?? "",
    name: `${scrim.roomName} (지워진 방)`,
    status: "COMPLETED" as const,
    pubgGameMode: scrim.pubgGameMode,
    maxParticipants: scrim.roomMaxParticipants,
    host: scrim.roomHostId
      ? { id: scrim.roomHostId, username: scrim.roomHostName ?? "-" }
      : null,
  };
}
