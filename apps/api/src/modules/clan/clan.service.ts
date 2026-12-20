import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from "@nestjs/common";
import { randomBytes } from "crypto";
import { PrismaService } from "../prisma/prisma.service";
import { Prisma } from "@nexus/database";
import {
  ClanActivityType,
  ClanInvitationStatus,
  ClanInvitationType,
  ClanRole,
  GameTitle,
} from "@nexus/database";
import {
  DiscordInviteStatsService,
  extractDiscordInviteCode,
} from "./discord-invite-stats.service";

export interface CreateClanDto {
  gameTitle: GameTitle;
  name: string;
  tag: string; // 2-5 characters, unique
  description?: string;
  isRecruiting: boolean;
  minTier?: string;
  discord?: string;
  logo?: string;
  banner?: string;
  accentColor?: string;
  recruitRoles?: string[];
}

export interface UpdateClanDto {
  name?: string;
  description?: string;
  isRecruiting?: boolean;
  minTier?: string | null;
  maxMembers?: number;
  discord?: string | null;
  logo?: string | null;
  banner?: string | null;
  accentColor?: string | null;
  recruitRoles?: string[];
  officerCanManageSettings?: boolean;
  officerCanManageMembers?: boolean;
  officerCanManageAnnouncements?: boolean;
  officerCanManageInvitations?: boolean;
}

export interface InviteMemberDto {
  userId: string;
}

interface OfficerPermissions {
  officerCanManageSettings: boolean;
  officerCanManageMembers: boolean;
  officerCanManageAnnouncements: boolean;
  officerCanManageInvitations: boolean;
}

@Injectable()
export class ClanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly discordInviteStatsService: DiscordInviteStatsService,
  ) {}

  private canManageSettings(role: ClanRole, permissions: OfficerPermissions) {
    return (
      role === ClanRole.OWNER ||
      (role === ClanRole.OFFICER && permissions.officerCanManageSettings)
    );
  }

  private canManageMembers(role: ClanRole, permissions: OfficerPermissions) {
    return (
      role === ClanRole.OWNER ||
      (role === ClanRole.OFFICER && permissions.officerCanManageMembers)
    );
  }

  private canManageAnnouncements(
    role: ClanRole,
    permissions: OfficerPermissions,
  ) {
    return (
      role === ClanRole.OWNER ||
      (role === ClanRole.OFFICER && permissions.officerCanManageAnnouncements)
    );
  }

  private canManageInvitations(
    role: ClanRole,
    permissions: OfficerPermissions,
  ) {
    return (
      role === ClanRole.OWNER ||
      (role === ClanRole.OFFICER && permissions.officerCanManageInvitations)
    );
  }

  private async getOfficerPermissions(
    clanId: string,
  ): Promise<OfficerPermissions> {
    const rows = await this.prisma.$queryRaw<OfficerPermissions[]>(Prisma.sql`
      SELECT
        "officerCanManageSettings",
        "officerCanManageMembers",
        "officerCanManageAnnouncements",
        "officerCanManageInvitations"
      FROM "clans"
      WHERE "id" = ${clanId}
      LIMIT 1
    `);

    return (
      rows[0] ?? {
        officerCanManageSettings: true,
        officerCanManageMembers: true,
        officerCanManageAnnouncements: true,
        officerCanManageInvitations: true,
      }
    );
  }

  // ========================================
  // Clan CRUD
  // ========================================

  async createClan(ownerId: string, dto: CreateClanDto) {
    if (dto.discord && !extractDiscordInviteCode(dto.discord)) {
      throw new BadRequestException("올바른 Discord 초대 링크를 입력해주세요.");
    }

    // Check if user is already in a clan
    const existingMembership = await this.prisma.clanMember.findFirst({
      where: { userId: ownerId, clan: { gameTitle: dto.gameTitle } },
    });

    if (existingMembership) {
      throw new ConflictException("You are already in a clan for this game");
    }

    // Check if tag is already taken
    const existingTag = await this.prisma.clan.findFirst({
      where: { gameTitle: dto.gameTitle, tag: dto.tag.toUpperCase() },
    });

    if (existingTag) {
      throw new ConflictException("Clan tag already taken");
    }

    // Validate tag format (2-5 characters, alphanumeric)
    if (!/^[A-Z0-9]{2,5}$/.test(dto.tag.toUpperCase())) {
      throw new BadRequestException("Tag must be 2-5 alphanumeric characters");
    }

    // Create clan with owner as first member
    const clan = await this.prisma.clan.create({
      data: {
        name: dto.name,
        tag: dto.tag.toUpperCase(),
        gameTitle: dto.gameTitle,
        description: dto.description,
        ownerId,
        isRecruiting: dto.isRecruiting,
        minTier: dto.minTier,
        discord: dto.discord,
        logo: dto.logo,
        banner: dto.banner,
        accentColor: dto.accentColor,
        recruitRoles: dto.recruitRoles ?? [],
        members: {
          create: {
            userId: ownerId,
            role: ClanRole.OWNER,
          },
        },
      },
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
                    tier: true,
                    rank: true,
                  },
                },
              },
            },
          },
        },
        owner: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
      },
    });

    return clan;
  }

  async getClanById(clanId: string) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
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
          orderBy: { joinedAt: "asc" },
        },
        owner: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
      },
    });

    if (!clan) {
      throw new NotFoundException("Clan not found");
    }

    const permissions = await this.getOfficerPermissions(clanId);

    return {
      ...clan,
      ...permissions,
    };
  }

  async listClans(filters?: {
    gameTitle?: GameTitle;
    search?: string;
    isRecruiting?: boolean;
    minTier?: string;
    recruitRoles?: string[];
    sort?: string; // 'latest' | 'members' | 'active'
  }) {
    const where: any = {
      gameTitle: filters?.gameTitle ?? GameTitle.PUBG,
    };

    if (filters?.search) {
      where.OR = [
        { name: { contains: filters.search, mode: "insensitive" } },
        { tag: { contains: filters.search, mode: "insensitive" } },
      ];
    }

    if (filters?.isRecruiting !== undefined) {
      where.isRecruiting = filters.isRecruiting;
    }

    if (filters?.minTier) {
      where.minTier = filters.minTier;
    }

    // 모집 포지션: 지정한 포지션 중 하나라도 모집 중인 클랜
    if (filters?.recruitRoles && filters.recruitRoles.length > 0) {
      where.recruitRoles = { hasSome: filters.recruitRoles };
    }

    // 정렬 기준 설정
    let orderBy: any = { createdAt: "desc" };
    if (filters?.sort === "members") {
      orderBy = { members: { _count: "desc" } };
    } else if (filters?.sort === "active") {
      // 활동순: 최근 활동(lastActiveAt) 우선, 미활동(null)은 뒤로
      orderBy = { lastActiveAt: { sort: "desc", nulls: "last" } };
    }

    return this.prisma.clan.findMany({
      where,
      select: {
        id: true,
        name: true,
        tag: true,
        gameTitle: true,
        description: true,
        logo: true,
        banner: true,
        accentColor: true,
        recruitRoles: true,
        lastActiveAt: true,
        isRecruiting: true,
        maxMembers: true,
        minTier: true,
        discord: true,
        owner: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
        _count: {
          select: {
            members: true,
          },
        },
      },
      orderBy,
    });
  }

  async updateClan(userId: string, clanId: string, dto: UpdateClanDto) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
      include: {
        members: {
          where: { userId },
        },
      },
    });

    if (!clan) {
      throw new NotFoundException("Clan not found");
    }

    const member = clan.members[0];

    const permissions = await this.getOfficerPermissions(clanId);

    if (!member || !this.canManageSettings(member.role, permissions)) {
      throw new ForbiddenException(
        "Only clan owner or officers can update clan",
      );
    }

    if (dto.discord && !extractDiscordInviteCode(dto.discord)) {
      throw new BadRequestException("올바른 Discord 초대 링크를 입력해주세요.");
    }

    const ownerOnlyFieldsChanged =
      dto.name !== undefined ||
      dto.minTier !== undefined ||
      dto.maxMembers !== undefined ||
      dto.officerCanManageSettings !== undefined ||
      dto.officerCanManageMembers !== undefined ||
      dto.officerCanManageAnnouncements !== undefined ||
      dto.officerCanManageInvitations !== undefined;

    if (ownerOnlyFieldsChanged && member.role !== ClanRole.OWNER) {
      throw new ForbiddenException("Only clan owner can change clan policies");
    }

    if (dto.maxMembers !== undefined) {
      const currentMemberCount = await this.prisma.clanMember.count({
        where: { clanId },
      });

      if (dto.maxMembers < currentMemberCount) {
        throw new BadRequestException(
          `클랜 정원은 현재 인원(${currentMemberCount}명)보다 작을 수 없습니다.`,
        );
      }
    }

    const updateData: Prisma.ClanUpdateInput = {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.description !== undefined
        ? { description: dto.description?.trim() || null }
        : {}),
      ...(dto.isRecruiting !== undefined
        ? { isRecruiting: dto.isRecruiting }
        : {}),
      ...(dto.minTier !== undefined
        ? { minTier: dto.minTier?.trim() || null }
        : {}),
      ...(dto.maxMembers !== undefined ? { maxMembers: dto.maxMembers } : {}),
      ...(dto.discord !== undefined
        ? { discord: dto.discord?.trim() || null }
        : {}),
      ...(dto.logo !== undefined ? { logo: dto.logo?.trim() || null } : {}),
      ...(dto.banner !== undefined
        ? { banner: dto.banner?.trim() || null }
        : {}),
      ...(dto.accentColor !== undefined
        ? { accentColor: dto.accentColor?.trim() || null }
        : {}),
      ...(dto.recruitRoles !== undefined
        ? { recruitRoles: dto.recruitRoles }
        : {}),
    };

    const updated = await this.prisma.clan.update({
      where: { id: clanId },
      data: updateData,
    });

    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "clans"
      SET
        "officerCanManageSettings" = ${dto.officerCanManageSettings ?? permissions.officerCanManageSettings},
        "officerCanManageMembers" = ${dto.officerCanManageMembers ?? permissions.officerCanManageMembers},
        "officerCanManageAnnouncements" = ${dto.officerCanManageAnnouncements ?? permissions.officerCanManageAnnouncements},
        "officerCanManageInvitations" = ${dto.officerCanManageInvitations ?? permissions.officerCanManageInvitations}
      WHERE "id" = ${clanId}
    `);

    // 클랜 정보 변경 활동 로그 기록
    await this.logActivity(clanId, userId, ClanActivityType.CLAN_UPDATE);

    return {
      ...updated,
      officerCanManageSettings:
        dto.officerCanManageSettings ?? permissions.officerCanManageSettings,
      officerCanManageMembers:
        dto.officerCanManageMembers ?? permissions.officerCanManageMembers,
      officerCanManageAnnouncements:
        dto.officerCanManageAnnouncements ??
        permissions.officerCanManageAnnouncements,
      officerCanManageInvitations:
        dto.officerCanManageInvitations ??
        permissions.officerCanManageInvitations,
    };
  }

  async getDiscordInviteStats(clanId: string) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
      select: { discord: true },
    });

    if (!clan) throw new NotFoundException("Clan not found");
    if (!clan.discord) {
      return { available: false, checkedAt: new Date().toISOString() };
    }

    return this.discordInviteStatsService.getStats(clan.discord);
  }

  async deleteClan(userId: string, clanId: string) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
    });

    if (!clan) {
      throw new NotFoundException("Clan not found");
    }

    if (clan.ownerId !== userId) {
      throw new ForbiddenException("Only clan owner can delete clan");
    }

    await this.prisma.clan.delete({
      where: { id: clanId },
    });

    return { message: "Clan deleted successfully" };
  }

  // ========================================
  // Member Management
  // ========================================

  async joinClan(userId: string, clanId: string) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
    });

    if (!clan) {
      throw new NotFoundException("Clan not found");
    }

    const existingMembership = await this.prisma.clanMember.findFirst({
      where: { userId, clan: { gameTitle: clan.gameTitle } },
    });

    if (existingMembership) {
      throw new ConflictException("You are already in a clan for this game");
    }

    if (!clan.isRecruiting) {
      throw new BadRequestException("Clan is not recruiting");
    }

    // 정원 초과 체크
    const memberCount = await this.prisma.clanMember.count({
      where: { clanId },
    });
    if (memberCount >= clan.maxMembers) {
      throw new BadRequestException("클랜 정원이 가득 찼습니다.");
    }

    // 클랜 멤버로 추가
    const membership = await this.prisma.clanMember.create({
      data: {
        clanId,
        userId,
        role: ClanRole.MEMBER,
        joinedAt: new Date(),
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
        clan: true,
      },
    });

    // 가입 활동 로그 기록
    await this.logActivity(clanId, userId, ClanActivityType.MEMBER_JOIN);

    return membership;
  }

  async leaveClan(userId: string, clanId: string) {
    const membership = await this.prisma.clanMember.findFirst({
      where: {
        userId,
        clanId,
      },
      include: {
        clan: true,
      },
    });

    if (!membership) {
      throw new NotFoundException("You are not a member of this clan");
    }

    if (membership.role === ClanRole.OWNER) {
      throw new BadRequestException(
        "Owner cannot leave clan. Transfer ownership or delete the clan.",
      );
    }

    await this.prisma.clanMember.delete({
      where: { id: membership.id },
    });

    // 탈퇴 활동 로그 기록
    await this.logActivity(clanId, userId, ClanActivityType.MEMBER_LEAVE);

    return { message: "Left clan successfully" };
  }

  async kickMember(userId: string, clanId: string, targetUserId: string) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
      include: {
        members: {
          where: { userId },
        },
      },
    });

    if (!clan) {
      throw new NotFoundException("Clan not found");
    }

    const member = clan.members[0];

    const permissions = await this.getOfficerPermissions(clanId);

    if (!member || !this.canManageMembers(member.role, permissions)) {
      throw new ForbiddenException("Only owner or officers can kick members");
    }

    const targetMember = await this.prisma.clanMember.findFirst({
      where: {
        userId: targetUserId,
        clanId,
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
          },
        },
      },
    });

    if (!targetMember) {
      throw new NotFoundException("Target user is not a member");
    }

    if (targetMember.role === ClanRole.OWNER) {
      throw new BadRequestException("Cannot kick clan owner");
    }

    // Officers can only kick members, not other officers
    if (
      member.role === ClanRole.OFFICER &&
      targetMember.role === ClanRole.OFFICER
    ) {
      throw new ForbiddenException("Officers cannot kick other officers");
    }

    await this.prisma.clanMember.delete({
      where: { id: targetMember.id },
    });

    // 추방 활동 로그 기록
    await this.logActivity(
      clanId,
      userId,
      ClanActivityType.MEMBER_KICK,
      targetUserId,
    );

    return {
      message: "Member kicked successfully",
      kickedUser: targetMember.user,
    };
  }

  async promoteMember(
    userId: string,
    clanId: string,
    targetUserId: string,
    newRole: ClanRole,
  ) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
    });

    if (!clan) {
      throw new NotFoundException("Clan not found");
    }

    if (clan.ownerId !== userId) {
      throw new ForbiddenException("Only clan owner can promote members");
    }

    if (newRole === ClanRole.OWNER) {
      throw new BadRequestException(
        "Use transfer ownership endpoint to change owner",
      );
    }

    const targetMember = await this.prisma.clanMember.findFirst({
      where: {
        userId: targetUserId,
        clanId,
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
          },
        },
      },
    });

    if (!targetMember) {
      throw new NotFoundException("Target user is not a member");
    }

    const oldRole = targetMember.role;

    await this.prisma.clanMember.update({
      where: { id: targetMember.id },
      data: { role: newRole },
    });

    // 승급/강등 활동 로그 기록
    const isPromotion =
      newRole === ClanRole.OFFICER && oldRole === ClanRole.MEMBER;
    await this.logActivity(
      clanId,
      userId,
      isPromotion
        ? ClanActivityType.MEMBER_PROMOTE
        : ClanActivityType.MEMBER_DEMOTE,
      targetUserId,
      { oldRole, newRole },
    );

    return {
      message: "Member role updated successfully",
      promotedUser: targetMember.user,
    };
  }

  async transferOwnership(userId: string, clanId: string, newOwnerId: string) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
    });

    if (!clan) {
      throw new NotFoundException("Clan not found");
    }

    if (clan.ownerId !== userId) {
      throw new ForbiddenException("Only clan owner can transfer ownership");
    }

    const newOwnerMembership = await this.prisma.clanMember.findFirst({
      where: {
        userId: newOwnerId,
        clanId,
      },
    });

    if (!newOwnerMembership) {
      throw new BadRequestException("Target user is not a clan member");
    }

    // 원자적 트랜잭션: clan.ownerId + 역할 두 건을 한 번에 처리
    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.clan.update({
        where: { id: clanId },
        data: { ownerId: newOwnerId },
      });

      await tx.clanMember.update({
        where: { id: newOwnerMembership.id },
        data: { role: ClanRole.OWNER },
      });

      const oldOwnerMembership = await tx.clanMember.findFirst({
        where: { userId, clanId },
      });

      if (oldOwnerMembership) {
        await tx.clanMember.update({
          where: { id: oldOwnerMembership.id },
          data: { role: ClanRole.OFFICER },
        });
      }
    });

    // 소유권 이전 활동 로그 기록
    await this.logActivity(
      clanId,
      userId,
      ClanActivityType.OWNERSHIP_TRANSFER,
      newOwnerId,
    );

    return { message: "Ownership transferred successfully" };
  }

  // ========================================
  // Clan Chat
  // ========================================

  async sendChatMessage(userId: string, clanId: string, content: string) {
    // Verify user is a member
    const membership = await this.prisma.clanMember.findFirst({
      where: {
        userId,
        clanId,
      },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }

    // Validate message content
    if (!content || content.trim().length === 0) {
      throw new BadRequestException("Message cannot be empty");
    }

    if (content.length > 500) {
      throw new BadRequestException("Message too long (max 500 characters)");
    }

    const message = await this.prisma.clanChatMessage.create({
      data: {
        clanId,
        userId,
        content: content.trim(),
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
      },
    });

    // 채팅은 활동 로그를 남기지 않으므로 활동성만 별도로 갱신
    await this.touchClanActivity(clanId);

    return message;
  }

  async getChatMessages(
    userId: string,
    clanId: string,
    cursor?: string,
    limit = 50,
  ) {
    // 멤버 여부 확인
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }

    // limit+1 트릭: 다음 페이지 존재 여부 확인
    const messages = await this.prisma.clanChatMessage.findMany({
      where: {
        clanId,
        isDeleted: false, // 소프트 삭제된 메시지 제외
      },
      orderBy: { createdAt: "desc" },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: {
        user: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
      },
    });

    const hasMore = messages.length > limit;
    if (hasMore) messages.pop();

    return {
      messages: messages.reverse(), // 오래된 메시지가 앞에 오도록 역순 정렬
      nextCursor: hasMore ? messages[0]?.id : null,
    };
  }

  async deleteChatMessage(userId: string, clanId: string, messageId: string) {
    // 메시지 조회
    const message = await this.prisma.clanChatMessage.findUnique({
      where: { id: messageId },
    });

    if (!message || message.clanId !== clanId) {
      throw new NotFoundException("Message not found");
    }

    if (message.isDeleted) {
      throw new BadRequestException("Message already deleted");
    }

    // 삭제 권한 확인: 본인 메시지이거나 OWNER/OFFICER
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }

    const isOwnerOrOfficer =
      membership.role === ClanRole.OWNER ||
      membership.role === ClanRole.OFFICER;

    if (message.userId !== userId && !isOwnerOrOfficer) {
      throw new ForbiddenException("You can only delete your own messages");
    }

    // 소프트 삭제 처리
    await this.prisma.clanChatMessage.update({
      where: { id: messageId },
      data: {
        isDeleted: true,
        deletedAt: new Date(),
        content: "", // 내용 비우기
      },
    });

    return { messageId };
  }

  // ========================================
  // Stats & Ranking
  // ========================================

  async getClanStats(clanId: string) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
      select: { id: true, name: true, tag: true },
    });
    if (!clan) throw new NotFoundException("Clan not found");

    // ClanRanking 테이블 집계
    const rankings = await this.prisma.clanRanking.findMany({
      where: { clanId },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
      },
      orderBy: { clanRank: "asc" },
    });

    // 전체 클랜 통계 집계
    const totals = rankings.reduce(
      (
        acc: { totalGames: number; totalWins: number; totalLosses: number },
        r: any,
      ) => ({
        totalGames: acc.totalGames + r.totalGames,
        totalWins: acc.totalWins + r.wins,
        totalLosses: acc.totalLosses + r.losses,
      }),
      { totalGames: 0, totalWins: 0, totalLosses: 0 },
    );

    const winRate =
      totals.totalGames > 0
        ? Math.round((totals.totalWins / totals.totalGames) * 100)
        : 0;

    return {
      ...totals,
      winRate,
      memberRankings: rankings,
    };
  }

  // ========================================
  // Announcement System
  // ========================================

  async createAnnouncement(userId: string, clanId: string, content: string) {
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }
    const permissions = await this.getOfficerPermissions(clanId);

    if (!this.canManageAnnouncements(membership.role, permissions)) {
      throw new ForbiddenException(
        "Only owner or officers can create announcements",
      );
    }

    if (!content || content.trim().length === 0) {
      throw new BadRequestException("Announcement content cannot be empty");
    }
    if (content.length > 1000) {
      throw new BadRequestException(
        "Announcement too long (max 1000 characters)",
      );
    }

    // 핀된 공지 최대 10개 제한
    const pinnedCount = await this.prisma.clanAnnouncement.count({
      where: { clanId, isPinned: true },
    });
    if (pinnedCount >= 10) {
      throw new BadRequestException("Maximum 10 pinned announcements allowed");
    }

    const announcement = await this.prisma.clanAnnouncement.create({
      data: {
        clanId,
        authorId: userId,
        content: content.trim(),
        isPinned: true,
      },
      include: {
        author: {
          select: { id: true, username: true, avatar: true },
        },
      },
    });

    // 활동 로그 기록
    await this.logActivity(
      clanId,
      userId,
      ClanActivityType.ANNOUNCEMENT_CREATE,
    );

    return announcement;
  }

  async getAnnouncements(userId: string, clanId: string) {
    // 멤버 확인
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });
    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }

    return this.prisma.clanAnnouncement.findMany({
      where: { clanId, isPinned: true },
      include: {
        author: {
          select: { id: true, username: true, avatar: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
  }

  async deleteAnnouncement(
    userId: string,
    clanId: string,
    announcementId: string,
  ) {
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }
    const permissions = await this.getOfficerPermissions(clanId);

    if (!this.canManageAnnouncements(membership.role, permissions)) {
      throw new ForbiddenException(
        "Only owner or officers can delete announcements",
      );
    }

    const announcement = await this.prisma.clanAnnouncement.findFirst({
      where: { id: announcementId, clanId },
    });
    if (!announcement) {
      throw new NotFoundException("Announcement not found");
    }

    await this.prisma.clanAnnouncement.delete({
      where: { id: announcementId },
    });

    return { announcementId };
  }

  async unpinAnnouncement(
    userId: string,
    clanId: string,
    announcementId: string,
  ) {
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }
    const permissions = await this.getOfficerPermissions(clanId);

    if (!this.canManageAnnouncements(membership.role, permissions)) {
      throw new ForbiddenException(
        "Only owner or officers can unpin announcements",
      );
    }

    const announcement = await this.prisma.clanAnnouncement.findFirst({
      where: { id: announcementId, clanId },
    });
    if (!announcement) {
      throw new NotFoundException("Announcement not found");
    }

    return this.prisma.clanAnnouncement.update({
      where: { id: announcementId },
      data: { isPinned: false },
    });
  }

  // ========================================
  // Invitation & Join Request System
  // ========================================

  /**
   * 특정 유저를 클랜에 초대
   */
  async inviteUser(inviterId: string, clanId: string, inviteeId: string) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
      include: { members: { where: { userId: inviterId } } },
    });

    if (!clan) throw new NotFoundException("Clan not found");

    const inviter = clan.members[0];
    const permissions = await this.getOfficerPermissions(clanId);

    if (!inviter || !this.canManageInvitations(inviter.role, permissions)) {
      throw new ForbiddenException("Only owner or officers can invite users");
    }

    // 같은 게임의 다른 클랜에 이미 가입한 사용자에게도 초대를 보내지 않는다.
    const existing = await this.prisma.clanMember.findFirst({
      where: {
        userId: inviteeId,
        clan: { gameTitle: clan.gameTitle },
      },
    });
    if (existing)
      throw new ConflictException("User is already in a clan for this game");

    // 중복 초대 확인
    const duplicate = await this.prisma.clanInvitation.findFirst({
      where: {
        clanId,
        inviteeId,
        type: ClanInvitationType.INVITE,
        status: ClanInvitationStatus.PENDING,
      },
    });
    if (duplicate) throw new ConflictException("Invitation already sent");

    const invitation = await this.prisma.clanInvitation.create({
      data: {
        clanId,
        inviterId,
        inviteeId,
        type: ClanInvitationType.INVITE,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7일
      },
    });

    // 초대받은 사람은 친구창의 "받은 클랜 초대"에서 수락·거절한다.
    // 알림(종)으로는 보내지 않는다 — 친구·클랜 관련은 친구창으로 모았다
    // (운영자 결정, 2026-09-22). 예전에는 알림만 보내고 수락할 화면이 없었다.

    // 활동 로그 기록
    await this.logActivity(
      clanId,
      inviterId,
      ClanActivityType.INVITE_SENT,
      inviteeId,
    );

    return invitation;
  }

  /**
   * 초대 코드 생성 (7일 만료)
   */
  async generateInviteCode(userId: string, clanId: string) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
      include: { members: { where: { userId } } },
    });

    if (!clan) throw new NotFoundException("Clan not found");

    const member = clan.members[0];
    const permissions = await this.getOfficerPermissions(clanId);

    if (!member || !this.canManageInvitations(member.role, permissions)) {
      throw new ForbiddenException(
        "Only owner or officers can generate invite codes",
      );
    }

    // 8자리 암호학적 난수 코드 생성 (crypto.randomBytes 사용)
    const code = randomBytes(4).toString("hex").toUpperCase();

    const invitation = await this.prisma.clanInvitation.create({
      data: {
        clanId,
        inviterId: userId,
        type: ClanInvitationType.INVITE,
        inviteCode: code,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7일
      },
    });

    return { code, expiresAt: invitation.expiresAt };
  }

  /**
   * 가입 요청 보내기
   */
  async requestToJoin(userId: string, clanId: string) {
    const clan = await this.prisma.clan.findUnique({ where: { id: clanId } });
    if (!clan) throw new NotFoundException("Clan not found");

    const existingMembership = await this.prisma.clanMember.findFirst({
      where: { userId, clan: { gameTitle: clan.gameTitle } },
    });
    if (existingMembership)
      throw new ConflictException("You are already in a clan for this game");

    // 중복 요청 확인
    const duplicate = await this.prisma.clanInvitation.findFirst({
      where: {
        clanId,
        inviterId: userId,
        type: ClanInvitationType.JOIN_REQUEST,
        status: ClanInvitationStatus.PENDING,
      },
    });
    if (duplicate) throw new ConflictException("Join request already sent");

    const request = await this.prisma.clanInvitation.create({
      data: {
        clanId,
        inviterId: userId,
        type: ClanInvitationType.JOIN_REQUEST,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    // 오너·운영진은 친구창의 "클랜 가입 요청"에서 바로 승인·거절한다
    // (getManagedJoinRequests). 알림(종)으로는 보내지 않는다.

    // 활동 로그 기록
    await this.logActivity(clanId, userId, ClanActivityType.JOIN_REQUEST);

    return request;
  }

  /**
   * 초대 코드로 가입
   */
  async joinByCode(userId: string, code: string) {
    // 초대 코드 유효성 사전 확인 (만료 처리는 트랜잭션 외부)
    const invitation = await this.prisma.clanInvitation.findUnique({
      where: { inviteCode: code },
      include: { clan: true },
    });

    if (!invitation) throw new NotFoundException("Invalid invite code");
    if (invitation.status !== ClanInvitationStatus.PENDING) {
      throw new BadRequestException("Invite code is no longer valid");
    }
    if (invitation.expiresAt && invitation.expiresAt < new Date()) {
      await this.prisma.clanInvitation.update({
        where: { id: invitation.id },
        data: { status: ClanInvitationStatus.EXPIRED },
      });
      throw new BadRequestException("Invite code has expired");
    }

    // 멤버십 중복 검사 + 정원 확인 + 초대 처리 + 멤버 추가를 원자적으로 실행
    const membership = await this.prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        // 이미 클랜이 있는지 확인
        const existingMembership = await tx.clanMember.findFirst({
          where: {
            userId,
            clan: { gameTitle: invitation.clan.gameTitle },
          },
        });
        if (existingMembership)
          throw new ConflictException(
            "You are already in a clan for this game",
          );

        // 클랜 정원 확인
        const memberCount = await tx.clanMember.count({
          where: { clanId: invitation.clanId },
        });
        if (memberCount >= invitation.clan.maxMembers) {
          throw new BadRequestException("Clan is full");
        }

        // 초대장 처리
        await tx.clanInvitation.update({
          where: { id: invitation.id },
          data: {
            status: ClanInvitationStatus.ACCEPTED,
            resolvedBy: userId,
            resolvedAt: new Date(),
          },
        });

        // 멤버 추가
        return tx.clanMember.create({
          data: {
            clanId: invitation.clanId,
            userId,
            role: ClanRole.MEMBER,
          },
          include: {
            user: { select: { id: true, username: true, avatar: true } },
            clan: true,
          },
        });
      },
    );

    await this.logActivity(
      invitation.clanId,
      userId,
      ClanActivityType.MEMBER_JOIN,
    );

    return membership;
  }

  /**
   * 초대 수락/거절 (초대 받은 사람이 처리)
   */
  async resolveInvitation(
    userId: string,
    invitationId: string,
    accept: boolean,
  ) {
    const invitation = await this.prisma.clanInvitation.findUnique({
      where: { id: invitationId },
      include: { clan: true },
    });

    if (!invitation) throw new NotFoundException("Invitation not found");
    if (invitation.inviteeId !== userId) {
      throw new ForbiddenException("This invitation is not for you");
    }
    if (invitation.status !== ClanInvitationStatus.PENDING) {
      throw new BadRequestException("Invitation already resolved");
    }

    if (accept) {
      // 멤버십 중복 검사 + 초대 처리 + 멤버 추가를 원자적으로 실행
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const existingMembership = await tx.clanMember.findFirst({
          where: {
            userId,
            clan: { gameTitle: invitation.clan.gameTitle },
          },
        });
        if (existingMembership) {
          throw new ConflictException(
            "You are already in a clan for this game",
          );
        }

        await tx.clanInvitation.update({
          where: { id: invitationId },
          data: {
            status: ClanInvitationStatus.ACCEPTED,
            resolvedBy: userId,
            resolvedAt: new Date(),
          },
        });

        await tx.clanMember.create({
          data: {
            clanId: invitation.clanId,
            userId,
            role: ClanRole.MEMBER,
          },
        });
      });

      await this.logActivity(
        invitation.clanId,
        userId,
        ClanActivityType.MEMBER_JOIN,
      );
    } else {
      await this.prisma.clanInvitation.update({
        where: { id: invitationId },
        data: {
          status: ClanInvitationStatus.REJECTED,
          resolvedBy: userId,
          resolvedAt: new Date(),
        },
      });
    }

    return { accepted: accept };
  }

  /**
   * 가입 요청 승인/거절 (OWNER/OFFICER가 처리)
   */
  async resolveJoinRequest(
    userId: string,
    clanId: string,
    invitationId: string,
    accept: boolean,
  ) {
    const clan = await this.prisma.clan.findUnique({
      where: { id: clanId },
      include: { members: { where: { userId } } },
    });

    if (!clan) throw new NotFoundException("Clan not found");

    const member = clan.members[0];
    const permissions = await this.getOfficerPermissions(clanId);

    if (!member || !this.canManageInvitations(member.role, permissions)) {
      throw new ForbiddenException(
        "Only owner or officers can resolve join requests",
      );
    }

    const request = await this.prisma.clanInvitation.findUnique({
      where: { id: invitationId },
    });

    if (!request || request.clanId !== clanId) {
      throw new NotFoundException("Join request not found");
    }
    if (request.type !== ClanInvitationType.JOIN_REQUEST) {
      throw new BadRequestException("Not a join request");
    }
    if (request.status !== ClanInvitationStatus.PENDING) {
      throw new BadRequestException("Request already resolved");
    }

    if (accept) {
      // 정원 확인 + 초대 처리 + 멤버 추가를 원자적으로 실행
      await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const existingMembership = await tx.clanMember.findFirst({
          where: {
            userId: request.inviterId,
            clan: { gameTitle: clan.gameTitle },
          },
        });
        if (existingMembership) {
          throw new ConflictException(
            "User is already in a clan for this game",
          );
        }

        const memberCount = await tx.clanMember.count({
          where: { clanId },
        });
        if (memberCount >= clan.maxMembers) {
          throw new BadRequestException("Clan is full");
        }

        await tx.clanInvitation.update({
          where: { id: invitationId },
          data: {
            status: ClanInvitationStatus.ACCEPTED,
            resolvedBy: userId,
            resolvedAt: new Date(),
          },
        });

        await tx.clanMember.create({
          data: {
            clanId,
            userId: request.inviterId,
            role: ClanRole.MEMBER,
          },
        });
      });

      await this.logActivity(
        clanId,
        request.inviterId,
        ClanActivityType.MEMBER_JOIN,
      );

      // 승인 결과는 따로 알리지 않는다. 내 클랜에 바로 나타난다
      // (친구·클랜 관련 "결과" 알림은 없앴다, 운영자 결정 2026-09-22).
    } else {
      await this.prisma.clanInvitation.update({
        where: { id: invitationId },
        data: {
          status: ClanInvitationStatus.REJECTED,
          resolvedBy: userId,
          resolvedAt: new Date(),
        },
      });
    }

    return { accepted: accept };
  }

  /**
   * 내가 받은 초대 목록 조회
   */
  async getPendingInvitations(userId: string) {
    return this.prisma.clanInvitation.findMany({
      where: {
        inviteeId: userId,
        type: ClanInvitationType.INVITE,
        status: ClanInvitationStatus.PENDING,
      },
      include: {
        clan: {
          select: {
            id: true,
            name: true,
            tag: true,
            logo: true,
            // 친구창이 [롤]/[배그] 를 구분해 보여준다 — 클랜은 게임별로 따로다.
            gameTitle: true,
          },
        },
        inviter: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  /**
   * 내가 오너·운영진으로 있는 클랜들에 들어온 가입 요청(친구창용).
   *
   * 클랜은 게임마다 하나씩 들 수 있어 여러 곳을 한 번에 모은다. 운영진 권한은
   * 클랜 설정(officerCanManageInvitations)을 따른다 — getPendingJoinRequests 와
   * 같은 기준이다. 승인·거절은 기존 resolveJoinRequest 를 쓴다.
   */
  async getManagedJoinRequests(userId: string) {
    const memberships = await this.prisma.clanMember.findMany({
      where: { userId, role: { in: [ClanRole.OWNER, ClanRole.OFFICER] } },
      select: { clanId: true, role: true },
    });

    const manageable: string[] = [];
    for (const membership of memberships) {
      const permissions = await this.getOfficerPermissions(membership.clanId);
      if (this.canManageInvitations(membership.role, permissions)) {
        manageable.push(membership.clanId);
      }
    }
    if (manageable.length === 0) return [];

    return this.prisma.clanInvitation.findMany({
      where: {
        clanId: { in: manageable },
        type: ClanInvitationType.JOIN_REQUEST,
        status: ClanInvitationStatus.PENDING,
      },
      include: {
        clan: {
          select: { id: true, name: true, tag: true, gameTitle: true },
        },
        inviter: {
          select: { id: true, username: true, avatar: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async getSentInvitations(userId: string, clanId: string) {
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }
    const permissions = await this.getOfficerPermissions(clanId);

    if (!this.canManageInvitations(membership.role, permissions)) {
      throw new ForbiddenException(
        "Only owner or officers can view sent invitations",
      );
    }

    return this.prisma.clanInvitation.findMany({
      where: {
        clanId,
        type: ClanInvitationType.INVITE,
        status: ClanInvitationStatus.PENDING,
        inviteeId: { not: null },
      },
      include: {
        invitee: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
        inviter: {
          select: {
            id: true,
            username: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async cancelInvitation(userId: string, clanId: string, invitationId: string) {
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }
    const permissions = await this.getOfficerPermissions(clanId);

    if (!this.canManageInvitations(membership.role, permissions)) {
      throw new ForbiddenException(
        "Only owner or officers can cancel invitations",
      );
    }

    const invitation = await this.prisma.clanInvitation.findUnique({
      where: { id: invitationId },
    });

    if (!invitation || invitation.clanId !== clanId) {
      throw new NotFoundException("Invitation not found");
    }
    if (invitation.type !== ClanInvitationType.INVITE) {
      throw new BadRequestException("Not an invitation");
    }
    if (invitation.status !== ClanInvitationStatus.PENDING) {
      throw new BadRequestException("Invitation already resolved");
    }
    if (!invitation.inviteeId) {
      throw new BadRequestException("Invite codes cannot be canceled here");
    }

    await this.prisma.clanInvitation.update({
      where: { id: invitationId },
      data: {
        status: ClanInvitationStatus.REJECTED,
        resolvedBy: userId,
        resolvedAt: new Date(),
      },
    });

    return { invitationId };
  }

  /**
   * 클랜에 대한 가입 요청 목록 조회 (OWNER/OFFICER 전용)
   */
  async getPendingJoinRequests(userId: string, clanId: string) {
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }
    const permissions = await this.getOfficerPermissions(clanId);

    if (!this.canManageInvitations(membership.role, permissions)) {
      throw new ForbiddenException(
        "Only owner or officers can view join requests",
      );
    }

    return this.prisma.clanInvitation.findMany({
      where: {
        clanId,
        type: ClanInvitationType.JOIN_REQUEST,
        status: ClanInvitationStatus.PENDING,
      },
      include: {
        inviter: {
          select: {
            id: true,
            username: true,
            avatar: true,
            riotAccounts: {
              where: { isPrimary: true },
              select: { tier: true, rank: true },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  // ========================================
  // Activity Log
  // ========================================

  /**
   * 클랜 활동 로그를 기록하는 내부 헬퍼
   */
  private async logActivity(
    clanId: string,
    actorId: string | null,
    action: ClanActivityType,
    targetId?: string,
    details?: Record<string, any>,
  ) {
    await this.prisma.clanActivityLog.create({
      data: {
        clanId,
        actorId: actorId ?? undefined,
        action,
        targetId,
        details: details as any,
      },
    });
    // 로그가 남는 모든 이벤트는 활동성 신호로도 반영
    await this.touchClanActivity(clanId);
  }

  /** 클랜 활동성(lastActiveAt) 갱신 — 활동순 정렬/탐색용 경량 신호. 실패는 무시. */
  private async touchClanActivity(clanId: string): Promise<void> {
    await this.prisma.clan
      .update({ where: { id: clanId }, data: { lastActiveAt: new Date() } })
      .catch(() => undefined);
  }

  async getActivityLogs(
    userId: string,
    clanId: string,
    cursor?: string,
    limit = 20,
  ) {
    // OWNER/OFFICER만 조회 가능
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
    });

    if (!membership) {
      throw new ForbiddenException("You are not a member of this clan");
    }

    if (
      membership.role !== ClanRole.OWNER &&
      membership.role !== ClanRole.OFFICER
    ) {
      throw new ForbiddenException(
        "Only owner or officers can view activity logs",
      );
    }

    const logs = await this.prisma.clanActivityLog.findMany({
      where: { clanId },
      orderBy: { createdAt: "desc" },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: {
        actor: {
          select: {
            id: true,
            username: true,
            avatar: true,
          },
        },
      },
    });

    const hasMore = logs.length > limit;
    if (hasMore) logs.pop();

    return {
      logs,
      nextCursor: hasMore ? logs[logs.length - 1]?.id : null,
    };
  }

  // ========================================
  // Utility
  // ========================================

  /**
   * 유저가 속한 모든 클랜 ID. 클랜은 게임마다 하나씩 가입할 수 있어(롤 1 + 배그 1) 한 유저가
   * 여러 클랜에 속할 수 있다. 게임을 따지지 않는 곳(소켓 방 입장 등)에서 쓴다.
   *
   * `getUserClan(userId)` 는 게임을 안 주면 롤로 조회해서, 소켓이 그걸 쓰던 동안
   * 배그 클랜 멤버는 채팅 방에 들어가지 못했다(2026-10-02 점검).
   */
  async getUserClanIds(userId: string): Promise<string[]> {
    const memberships = await this.prisma.clanMember.findMany({
      where: { userId },
      select: { clanId: true },
    });
    return memberships.map((membership) => membership.clanId);
  }

  /** 유저가 이 클랜의 멤버인가 — 게임과 무관하게 클랜 ID 로 확인한다 */
  async isClanMember(userId: string, clanId: string): Promise<boolean> {
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clanId },
      select: { id: true },
    });
    return membership !== null;
  }

  async getUserClan(userId: string, gameTitle: GameTitle = GameTitle.PUBG) {
    const membership = await this.prisma.clanMember.findFirst({
      where: { userId, clan: { gameTitle } },
      include: {
        clan: {
          include: {
            members: {
              select: {
                id: true,
                userId: true,
                role: true,
              },
            },
            owner: {
              select: {
                id: true,
                username: true,
                avatar: true,
              },
            },
          },
        },
      },
    });

    if (!membership) return null;

    // 클랜 정보와 현재 유저의 역할을 함께 반환
    return { ...membership.clan, myRole: membership.role };
  }
}
