import { Injectable, BadRequestException, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { PrismaService } from "../prisma/prisma.service";
import { teamVoiceChannelLimit } from "./voice-channel-limit";
import {
  Client,
  ChannelType,
  Guild,
  PermissionFlagsBits,
  RESTEvents,
  VoiceChannel,
  Role as DiscordRole,
} from "discord.js";

/** Discord 스노우플레이크는 17~20자리 숫자다. 봇·테스트 계정의 가짜 ID를 걸러낸다. */
function isDiscordSnowflake(value?: string | null): boolean {
  return typeof value === "string" && /^\d{17,20}$/.test(value);
}

@Injectable()
export class DiscordVoiceService {
  private client!: Client;
  private readonly logger = new Logger(DiscordVoiceService.name);
  /**
   * 오래된 채널 정리(cron)에서 방과 방 사이에 두는 간격.
   * 인원 이동에는 더 이상 쓰지 않는다 — 이동 속도는 discord.js 가 조절한다.
   */
  private readonly moveDelayMs: number;
  private readonly staleChannelHours: number;

  /**
   * 방별 디스코드 음성 작업 줄.
   *
   * 팀 이동을 백그라운드로 돌리면 그 사이 방장이 내전을 중단해 대기실 복귀가
   * 겹칠 수 있다. 둘이 섞이면 대기실로 간 사람이 다시 팀 채널로 끌려간다.
   * 같은 방의 이동은 들어온 순서대로 하나씩 끝내고, 다른 방끼리는 기다리지 않는다.
   * 값은 그 방의 마지막 작업이 끝나는 시점(성공·실패 무관)이다.
   */
  private readonly roomVoiceQueues = new Map<string, Promise<void>>();

  /** 레이트 리밋 로그 리스너를 붙인 REST 객체. 같은 클라이언트에 두 번 붙이지 않는다. */
  private rateLimitLoggedRest: unknown = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    this.moveDelayMs = this.readPositiveInt("DISCORD_VOICE_MOVE_DELAY_MS", 300);
    this.staleChannelHours = this.readPositiveInt(
      "DISCORD_STALE_CHANNEL_HOURS",
      6,
    );
  }

  setClient(client: Client) {
    this.client = client;
    this.watchRateLimits(client);
  }

  /**
   * discord.js 가 레이트 리밋 때문에 요청을 붙잡아 둘 때 경고를 남긴다.
   *
   * discord.js 는 응답 헤더(남은 횟수·초기화 시각)를 보고 한도에 닿기 전에
   * 스스로 기다리고, 예상 못 한 429 도 기다렸다가 다시 보낸다. 그래서 이동이
   * 실패하지는 않지만 조용히 느려질 수 있다. 그 대기를 로그로 드러낸다.
   */
  private watchRateLimits(client: Client) {
    const rest = (client as { rest?: Client["rest"] }).rest;
    if (!rest?.on || this.rateLimitLoggedRest === rest) return;
    this.rateLimitLoggedRest = rest;
    rest.on(RESTEvents.RateLimited, (info) => {
      this.logger.warn(
        `[DiscordRateLimit] ${info.method.toUpperCase()} ${info.route} — ${info.timeToReset}ms 대기 (global=${info.global})`,
      );
    });
  }

  /**
   * 같은 방의 음성 작업을 앞선 작업 뒤에 이어 붙인다.
   *
   * 앞선 작업이 실패해도 다음 작업은 돈다. 반환값은 이번 작업의 결과 그대로다.
   */
  private runInRoomQueue<T>(
    roomId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const previous = this.roomVoiceQueues.get(roomId) ?? Promise.resolve();
    const result = previous.then(task);
    // 줄에는 끝났다는 사실만 남긴다(실패도 삼킨다). 실패는 result 쪽에서 받는다.
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.roomVoiceQueues.set(roomId, settled);
    // 마지막 작업이 끝나면 지워 Map 이 방 수만큼 쌓이지 않게 한다.
    void settled.then(() => {
      if (this.roomVoiceQueues.get(roomId) === settled) {
        this.roomVoiceQueues.delete(roomId);
      }
    });
    return result;
  }

  private readPositiveInt(key: string, fallback: number): number {
    const value = Number(this.configService.get(key));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  private isDiscordReady(): boolean {
    return Boolean(this.client?.isReady?.());
  }

  private async delay(ms = this.moveDelayMs): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private shouldSkipBotUsername(username: string): boolean {
    return /^testbot_\d+$/.test(username);
  }

  private async deleteGuildChannel(
    guild: Guild,
    channelId: string,
    deletedChannelIds: Set<string>,
    failures: string[],
  ) {
    try {
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (channel) {
        await channel.delete();
      }
      deletedChannelIds.add(channelId);
    } catch (error: any) {
      const message = error?.message ?? String(error);
      failures.push(`${channelId}: ${message}`);
      this.logger.warn(
        `Failed to delete Discord channel ${channelId}: ${message}`,
      );
    }
  }

  /**
   * 방에 묶인 디스코드 길드 ID를 해석한다.
   * 멀티 길드 지원: Room.discordGuildId 가 있으면 그 길드를, 없으면 기존 홈 서버
   * (env DISCORD_GUILD_ID)로 폴백한다. 둘 다 없으면 null.
   */
  private async resolveRoomGuildId(roomId: string): Promise<string | null> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { discordGuildId: true },
    });
    return (
      room?.discordGuildId ||
      this.configService.get<string>("DISCORD_GUILD_ID") ||
      null
    );
  }

  /**
   * 길드에서 내전 모집 공지를 보낼 만한 텍스트 채널을 찾는다.
   * 시스템 채널 → 봇이 실제로 쓸 수 있는 첫 텍스트 채널 순.
   *
   * 관리자가 /drop setannounce로 지정하지 않은 길드를 위한 폴백이다.
   * 지정을 유도하되, 지정 전에도 공지가 아예 사라지지는 않게 한다.
   */
  private async resolveDefaultAnnounceChannel(
    guildId: string,
  ): Promise<string | null> {
    try {
      const guild = await this.client.guilds.fetch(guildId);
      const me = guild.members.me ?? (await guild.members.fetchMe());

      const canPost = (channel: {
        type: ChannelType;
        permissionsFor: (
          m: typeof me,
        ) => { has: (p: bigint) => boolean } | null;
      }) =>
        channel.type === ChannelType.GuildText &&
        Boolean(
          channel
            .permissionsFor(me)
            ?.has(
              PermissionFlagsBits.ViewChannel |
                PermissionFlagsBits.SendMessages,
            ),
        );

      const systemChannel = guild.systemChannel;
      if (systemChannel && canPost(systemChannel)) return systemChannel.id;

      const channels = await guild.channels.fetch();
      for (const channel of channels.values()) {
        if (channel && canPost(channel as never)) return channel.id;
      }
      return null;
    } catch (error) {
      this.logger.warn(
        `[RoomNotify] 길드 ${guildId} 기본 공지 채널 탐색 실패: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * 내전 모집 공지를 보낼 대상을 정한다.
   *
   * 우선순위:
   *  1. 길드가 지정한 공지 채널(DiscordGuildLink.announceChannelId)
   *  2. 홈 길드에 한해 중앙 공지 채널(DISCORD_NOTIFICATION_CHANNEL_ID) — 하위 호환
   *  3. 길드의 시스템 채널 / 봇이 쓸 수 있는 첫 텍스트 채널
   *
   * 방 대기실 채널로의 폴백은 의도적으로 제거했다. 그 채널은 방을 만든 직후
   * 생성되는 음성 채널이라, 공지를 보내도 보는 사람이 없어 모집이 성립하지 않았다.
   * 보낼 곳이 없으면 차라리 경고를 남기고 건너뛴다.
   */
  async getRoomNotificationTarget(
    roomId: string,
  ): Promise<{ guildId: string; channelId: string } | null> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { discordGuildId: true },
    });
    if (!room) return null;

    const homeGuildId =
      this.configService.get<string>("DISCORD_GUILD_ID") || null;
    const guildId = room.discordGuildId || homeGuildId || null;
    if (!guildId) {
      this.logger.warn(
        `[RoomNotify] room ${roomId}: guildId 없음(room.discordGuildId·DISCORD_GUILD_ID 모두 미설정) → 알림 스킵`,
      );
      return null;
    }

    // 1. 길드 관리자가 지정한 공지 채널
    const link = await this.prisma.discordGuildLink.findUnique({
      where: { guildId },
      select: { announceChannelId: true },
    });
    if (link?.announceChannelId) {
      return { guildId, channelId: link.announceChannelId };
    }

    // 2. 홈 길드 하위 호환 — 기존 운영 설정을 깨지 않는다
    if (guildId === homeGuildId) {
      const centralChannelId = this.configService.get<string>(
        "DISCORD_NOTIFICATION_CHANNEL_ID",
      );
      if (centralChannelId) {
        return { guildId, channelId: centralChannelId };
      }
    }

    // 3. 미지정 길드 폴백
    const fallbackChannelId = await this.resolveDefaultAnnounceChannel(guildId);
    if (fallbackChannelId) {
      this.logger.log(
        `[RoomNotify] 길드 ${guildId}: 공지 채널 미지정 → 기본 채널로 발송 (/drop setannounce 권장)`,
      );
      return { guildId, channelId: fallbackChannelId };
    }

    this.logger.warn(
      `[RoomNotify] 길드 ${guildId}: 보낼 수 있는 텍스트 채널을 찾지 못함 → 알림 스킵`,
    );
    return null;
  }

  /**
   * 모집 공지를 보낼 길드 전체를 정한다.
   *
   * 원 서버 1곳 + (조건을 만족하면) 연동된 다른 서버들.
   * 서버 하나로는 5v5 정원 10명을 채우기 어렵다는 실측에서 나온 기능이다.
   *
   * 타 서버에는 관리자가 공지 채널을 **명시적으로 지정한 경우에만** 보낸다.
   * 자기 서버 내전도 아닌 글을 임의 채널에 떨구지 않기 위한 안전장치다.
   * (원 서버는 기존대로 시스템 채널 폴백을 쓴다)
   */
  async getRoomAnnounceTargets(roomId: string): Promise<
    Array<{
      guildId: string;
      channelId: string;
      isOrigin: boolean;
      guildName: string | null;
    }>
  > {
    const origin = await this.getRoomNotificationTarget(roomId);
    const targets: Array<{
      guildId: string;
      channelId: string;
      isOrigin: boolean;
      guildName: string | null;
    }> = [];

    if (origin) {
      targets.push({ ...origin, isOrigin: true, guildName: null });
    }

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { crossGuildAnnounce: true, isPrivate: true },
    });

    // 비공개 방은 호스트 설정과 무관하게 밖으로 내보내지 않는다.
    if (!room || room.isPrivate || !room.crossGuildAnnounce) {
      return targets;
    }

    const others = await this.prisma.discordGuildLink.findMany({
      where: {
        status: "ACTIVE",
        acceptsCrossGuildRooms: true,
        announceChannelId: { not: null },
        ...(origin ? { guildId: { not: origin.guildId } } : {}),
      },
      select: { guildId: true, guildName: true, announceChannelId: true },
    });

    for (const link of others) {
      targets.push({
        guildId: link.guildId,
        channelId: link.announceChannelId!,
        isOrigin: false,
        guildName: link.guildName,
      });
    }

    return targets;
  }

  /**
   * 채널 ID로부터 소속 길드 ID를 해석한다. RoomDiscordChannel → Room.discordGuildId
   * 순으로 찾고, 없으면 홈 서버(env)로 폴백한다.
   */
  private async resolveChannelGuildId(
    channelId: string,
  ): Promise<string | null> {
    const link = await this.prisma.roomDiscordChannel.findUnique({
      where: { channelId },
      select: { room: { select: { discordGuildId: true } } },
    });
    return (
      link?.room?.discordGuildId ||
      this.configService.get<string>("DISCORD_GUILD_ID") ||
      null
    );
  }

  // ========================================
  // Channel Creation
  // ========================================

  /**
   * 한 방에 만들 팀(스쿼드) 음성채널 상한.
   *
   * 100명 배틀로얄은 25스쿼드라 25개가 필요하고, 스쿼드끼리 통화가 갈려야
   * 경기가 된다. 카테고리 하나에 27개(카테고리+대기실+25)면 디스코드 한도
   * (카테고리당 50, 서버당 500) 안에 들어가고, 방이 끝나면 통째로 지워진다.
   *
   * 상한은 실수 방어용이다 — 정원표에 없는 값이 들어와도 서버 채널이
   * 무한정 늘어나지 않게 막는다.
   */
  private static readonly MAX_TEAM_VOICE_CHANNELS = 30;

  /**
   * 채널을 연달아 만들 때 사이에 두는 간격.
   *
   * 25개를 한 번에 몰아치면 디스코드 레이트에 걸려 discord.js 가 큐에
   * 쌓아두고 기다린다. 조금씩 띄우는 편이 전체적으로 더 빠르고 실패도 적다.
   */
  private static readonly CHANNEL_CREATE_DELAY_MS = 350;

  async createRoomChannels(
    roomId: string,
    roomName: string,
    numTeams: number,
    /**
     * 채널 정원을 정하는 값.
     *
     * 넘기지 않으면 롤 기준(팀 5인)으로 둔다. 배그는 팀 인원이 모드마다 달라
     * (배틀로얄 4인 스쿼드, 킬내기 3~8인) 고정값을 쓰면 8대8 깐부킬내기에서
     * 8명이 5인 채널에 못 들어간다.
     */
    shape?: {
      teamSize?: number;
      maxParticipants?: number;
      /**
       * 한 팀이 인게임에서 갈라지는 스쿼드 수.
       *
       * 깐부킬내기 8대8은 한 팀이 4인 스쿼드 둘로 들어가므로 채널도 팀당
       * 두 개가 필요하다. 팀당 하나(8인)로 만들면 인게임 파티와 어긋난다.
       */
      squadsPerTeam?: number;
    },
  ): Promise<{
    categoryId: string;
    teamChannels: Array<{ teamName: string; channelId: string }>;
    lobbyChannelId?: string;
  }> {
    const guildId = await this.resolveRoomGuildId(roomId);
    if (!guildId) {
      throw new BadRequestException("Discord guild not configured");
    }

    try {
      const guild = await this.client.guilds.fetch(guildId);

      // Create category with retry
      let category;
      let retryCount = 0;
      const MAX_RETRIES = 3;

      while (retryCount < MAX_RETRIES) {
        try {
          category = await guild.channels.create({
            name: `『 ${roomName} 』`,
            type: ChannelType.GuildCategory,
            permissionOverwrites: [
              {
                id: guild.id,
                allow: [
                  PermissionFlagsBits.ViewChannel,
                  PermissionFlagsBits.Connect,
                ],
              },
            ],
          });
          break; // 성공 시 루프 탈출
        } catch (createError: any) {
          retryCount++;
          this.logger.warn(
            `Failed to create category (attempt ${retryCount}/${MAX_RETRIES}): ${createError.message}`,
          );

          if (retryCount >= MAX_RETRIES) {
            throw new BadRequestException(
              `Failed to create Discord category after ${MAX_RETRIES} attempts. Please try again later.`,
            );
          }

          // 재시도 전 대기 (레이트 리밋 회피)
          await new Promise((resolve) =>
            setTimeout(resolve, 1000 * retryCount),
          );
        }
      }

      if (!category) {
        throw new BadRequestException("Failed to create Discord category");
      }

      // Create lobby channel first (생성 순서로 맨 위 고정)
      // 대기실은 인원 제한을 두지 않는다(userLimit 0 = 제한 없음).
      // 예전에는 선수 정원(maxParticipants)만큼 막았는데, 정원은 선수만 센다.
      // 방장이 운영자(관전) 형태로 참가하면 20명 방에 21명이 모여야 하는데
      // 대기실이 20명에서 막혀 한 명이 못 들어왔다. 관전자도 같은 문제다.
      // 팀 채널은 그대로 스쿼드 크기로 제한한다.
      const lobbyChannel = await guild.channels.create({
        name: "── 대기실 ──",
        type: ChannelType.GuildVoice,
        parent: category.id,
        userLimit: 0,
      });

      await this.prisma.roomDiscordChannel.create({
        data: {
          roomId,
          channelId: lobbyChannel.id,
          channelType: "VOICE",
          teamName: "Lobby",
        },
      });

      // Create team voice channels
      // displayName: Discord 채널 표시명, dbTeamName: snake-draft의 team.name과 매칟용 (Team 1, Team 2...)
      const teamChannels: Array<{ teamName: string; channelId: string }> = [];

      // 한 팀이 인게임 스쿼드 여러 개로 갈라지면 채널도 그만큼 필요하다.
      const squadsPerTeam = Math.max(1, shape?.squadsPerTeam ?? 1);
      const teamSize = Math.max(1, shape?.teamSize ?? 5);
      // 채널 정원은 스쿼드 하나 크기 + 인터뷰용 여유 자리 (voice-channel-limit.ts).
      const squadLimit = teamVoiceChannelLimit(teamSize, squadsPerTeam);

      // 채널이 너무 많으면 팀 채널을 만들지 않는다. 대기실은 그대로 둔다.
      const totalTeamChannels = numTeams * squadsPerTeam;
      const createTeamChannels =
        totalTeamChannels <= DiscordVoiceService.MAX_TEAM_VOICE_CHANNELS;
      if (!createTeamChannels && numTeams > 0) {
        this.logger.log(
          `[DiscordVoice] 채널 ${totalTeamChannels}개는 만들지 않습니다 (상한 ${DiscordVoiceService.MAX_TEAM_VOICE_CHANNELS}). 대기실만 생성합니다.`,
        );
      }

      for (let i = 0; createTeamChannels && i < numTeams; i++) {
        for (let squad = 0; squad < squadsPerTeam; squad++) {
          // 스쿼드가 하나면 예전처럼 "1팀", 갈라지면 "1팀 A" / "1팀 B".
          const suffix =
            squadsPerTeam > 1 ? ` ${String.fromCharCode(65 + squad)}` : "";
          const displayName = `┊ ${i + 1}팀${suffix}`;
          const dbTeamName = `Team ${i + 1}${suffix}`;

          const channel = await guild.channels.create({
            name: displayName,
            type: ChannelType.GuildVoice,
            parent: category.id,
            userLimit: squadLimit,
          });

          teamChannels.push({ teamName: dbTeamName, channelId: channel.id });

          await this.prisma.roomDiscordChannel.create({
            data: {
              roomId,
              channelId: channel.id,
              channelType: "VOICE",
              teamName: dbTeamName, // 생성 순서와 함께 팀 매칭 키로 쓴다
            },
          });

          // 마지막 채널 뒤에는 기다리지 않는다.
          const isLast = i === numTeams - 1 && squad === squadsPerTeam - 1;
          if (!isLast) {
            await this.delay(DiscordVoiceService.CHANNEL_CREATE_DELAY_MS);
          }
        }
      }

      this.logger.log(
        `Successfully created Discord channels for room ${roomId}: category + lobby + ${numTeams} team channels`,
      );

      return {
        categoryId: category.id,
        teamChannels,
        lobbyChannelId: lobbyChannel.id,
      };
    } catch (error: any) {
      // 생성 중 실패 시 이미 생성된 채널들 정리
      this.logger.error(
        `Error creating Discord channels for room ${roomId}:`,
        error,
      );

      // 부분적으로 생성된 채널들 정리 시도
      try {
        const existingChannels = await this.prisma.roomDiscordChannel.findMany({
          where: { roomId },
        });

        for (const ch of existingChannels) {
          try {
            const guild = await this.client.guilds.fetch(guildId);
            const channel = await guild.channels
              .fetch(ch.channelId)
              .catch(() => null);
            if (channel) await channel.delete();
          } catch {
            // 무시
          }
        }

        await this.prisma.roomDiscordChannel.deleteMany({ where: { roomId } });
      } catch (cleanupError) {
        this.logger.error(
          `Failed to cleanup channels after error:`,
          cleanupError,
        );
      }

      // 에러를 다시 던져서 상위에서 처리하도록
      throw error;
    }
  }

  // ========================================
  // Member Movement
  // ========================================

  /**
   * 한 사람을 음성 채널로 옮긴다.
   *
   * @param knownGuildId 호출하는 쪽이 이미 찾은 서버 ID. 팀·방 단위로 한 번만
   *   찾아 넘기면 사람마다 같은 DB 조회를 반복하지 않는다. 없으면 채널로 찾는다.
   */
  async moveUserToTeamChannel(
    discordUserId: string,
    teamChannelId: string,
    knownGuildId?: string | null,
  ): Promise<boolean> {
    const guildId =
      knownGuildId ?? (await this.resolveChannelGuildId(teamChannelId));
    if (!guildId) {
      this.logger.warn("Discord guild not configured, skipping voice move");
      return false;
    }

    if (!this.isDiscordReady()) {
      this.logger.warn("Discord bot is not ready, skipping voice move");
      return false;
    }

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const member = await guild.members.fetch(discordUserId);

      // Check if user is in a voice channel
      if (!member.voice.channel) {
        this.logger.debug(`User ${discordUserId} is not in a voice channel`);
        return false;
      }

      // Move to target channel
      await member.voice.setChannel(teamChannelId);
      this.logger.log(
        `Moved user ${discordUserId} to channel ${teamChannelId}`,
      );
      return true;
    } catch (error) {
      this.logger.error(`Failed to move user ${discordUserId}:`, error);
      return false;
    }
  }

  /**
   * 팀원을 음성 채널로 옮긴다.
   *
   * `channelIds` 를 여럿 주면 인원을 순서대로 나눠 담는다 —
   * 깐부킬내기 8대8은 한 팀이 인게임에서 4인 스쿼드 둘로 갈라져 들어가므로
   * 음성도 스쿼드마다 따로 모여야 한다.
   */
  async moveTeamToChannel(
    teamId: string,
    channelId: string | string[],
  ): Promise<{ success: number; failed: number }> {
    // Get team members with Discord IDs
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      include: {
        members: {
          include: {
            user: {
              include: {
                authProviders: {
                  where: { provider: "DISCORD" },
                },
              },
            },
          },
        },
      },
    });

    if (!team) {
      throw new BadRequestException("Team not found");
    }

    const channelIds = Array.isArray(channelId) ? channelId : [channelId];
    // 스쿼드마다 몇 명씩 들어가는지. 7명을 2개로 나누면 4 + 3 이다.
    const perChannel = Math.ceil(team.members.length / channelIds.length);

    let success = 0;
    let failed = 0;

    // 팀의 채널은 모두 같은 방·같은 서버에 있다. 서버 ID는 한 번만 찾는다.
    const guildId = await this.resolveChannelGuildId(channelIds[0]);

    // 한 명씩 차례로 옮기되 사이에 일부러 쉬지 않는다.
    // 예전에는 사람마다 300ms씩 쉬어 5대5에서 약 4초, 100명 배그에서 약 50초가
    // 걸렸다. 같은 서버의 이동 요청은 discord.js 가 한 줄로 세워 보내고,
    // 디스코드가 알려 주는 남은 횟수가 0이 되면 스스로 기다린다(429 도 재시도).
    for (const [index, member] of team.members.entries()) {
      // 봇 계정은 건너뛰기 (Discord 계정 없음)
      if (this.shouldSkipBotUsername(member.user.username)) {
        this.logger.debug(
          `Skipping bot ${member.user.username} for voice channel move`,
        );
        continue;
      }

      const discordProvider = member.user.authProviders.find(
        (p: (typeof member.user.authProviders)[number]) =>
          p.provider === "DISCORD",
      );

      if (!discordProvider) {
        failed++;
        continue;
      }

      const target =
        channelIds[
          Math.min(channelIds.length - 1, Math.floor(index / perChannel))
        ];
      const moved = await this.moveUserToTeamChannel(
        discordProvider.providerId,
        target,
        guildId,
      );

      if (moved) {
        success++;
      } else {
        failed++;
      }
    }

    return { success, failed };
  }

  // ========================================
  // Channel Cleanup
  // ========================================

  /**
   * @param keepLobby true = 팀 채널만 삭제, 대기실+카테고리 유지 (토너먼트 완료 시)
   *                  false(기본) = 전체 삭제 (방 종료 시)
   */
  async deleteRoomChannels(
    roomId: string,
    keepLobby = false,
    snapshot?: {
      discordCategoryId?: string | null;
      discordChannels?: { channelId: string; teamName?: string | null }[];
    },
  ): Promise<void> {
    if (!this.isDiscordReady()) {
      throw new Error("Discord client is not ready");
    }

    const guildId = await this.resolveRoomGuildId(roomId);
    if (!guildId) {
      return;
    }

    const room = snapshot
      ? {
          discordCategoryId: snapshot.discordCategoryId ?? null,
          discordChannels: snapshot.discordChannels ?? [],
        }
      : await this.prisma.room.findUnique({
          where: { id: roomId },
          include: {
            discordChannels: true,
          },
        });

    if (!room || !room.discordCategoryId) {
      return;
    }

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const channelRecords = new Map<
        string,
        { channelId: string; teamName?: string | null }
      >();

      const channelsToDelete = keepLobby
        ? room.discordChannels.filter(
            (ch: (typeof room.discordChannels)[number]) =>
              ch.teamName !== "Lobby",
          )
        : room.discordChannels;

      for (const channel of channelsToDelete) {
        channelRecords.set(channel.channelId, channel);
      }

      if (!keepLobby) {
        const guildChannels = await guild.channels.fetch();
        for (const channel of guildChannels.values()) {
          const maybeChild = channel as {
            id?: string;
            parentId?: string | null;
          } | null;
          if (
            maybeChild?.id &&
            maybeChild.parentId === room.discordCategoryId &&
            !channelRecords.has(maybeChild.id)
          ) {
            channelRecords.set(maybeChild.id, {
              channelId: maybeChild.id,
              teamName: null,
            });
          }
        }
      }

      const deletedChannelIds = new Set<string>();
      const failures: string[] = [];

      // Delete child channels first (Discord does NOT auto-delete them with category)
      for (const ch of channelRecords.values()) {
        await this.deleteGuildChannel(
          guild,
          ch.channelId,
          deletedChannelIds,
          failures,
        );
      }

      let categoryDeleted = false;
      if (!keepLobby) {
        // Delete the category itself
        await this.deleteGuildChannel(
          guild,
          room.discordCategoryId,
          deletedChannelIds,
          failures,
        );
        categoryDeleted = deletedChannelIds.has(room.discordCategoryId);
      }

      // Clean up DB records for deleted channels
      if (deletedChannelIds.size > 0) {
        await this.prisma.roomDiscordChannel.deleteMany({
          where: {
            roomId,
            channelId: { in: [...deletedChannelIds] },
            ...(keepLobby ? { teamName: { not: "Lobby" } } : {}),
          },
        });
      }

      if (!keepLobby && categoryDeleted) {
        // Clear discordCategoryId in DB
        await this.prisma.room
          .update({
            where: { id: roomId },
            data: { discordCategoryId: null },
          })
          .catch(() => {}); // Room may already be deleted
      }

      if (failures.length > 0) {
        throw new Error(
          `Failed to delete ${failures.length} Discord channel(s): ${failures.join("; ")}`,
        );
      }

      this.logger.log(
        `Deleted Discord channels for room ${roomId} (keepLobby=${keepLobby})`,
      );
    } catch (error) {
      this.logger.error(`Failed to delete channels for room ${roomId}:`, error);
      throw error;
    }
  }

  // ========================================
  // Channel Update (방 설정 변경 시 팀 채널 동기화)
  // ========================================

  async updateRoomChannels(
    roomId: string,
    newNumTeams: number,
    shape?: {
      teamSize?: number;
      /**
       * 한 팀이 인게임에서 갈라지는 스쿼드 수.
       *
       * 생성(`createRoomChannels`)과 같은 값이어야 한다. 여기서만 1로 보면
       * 깐부킬내기(팀당 채널 2개)에서 채널 수를 팀 수로 착각해
       * 멀쩡한 팀 채널을 지운다.
       */
      squadsPerTeam?: number;
    },
  ): Promise<void> {
    const guildId = await this.resolveRoomGuildId(roomId);
    if (!guildId) return;

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: { discordChannels: true },
    });

    if (!room || !room.discordCategoryId) return;

    const guild = await this.client.guilds.fetch(guildId);
    const category = await guild.channels
      .fetch(room.discordCategoryId)
      .catch(() => null);
    if (!category) return;

    // Get current team channels (excluding Lobby), sorted by team number
    const existingTeamChannels = room.discordChannels
      .filter(
        (ch: (typeof room.discordChannels)[number]) => ch.teamName !== "Lobby",
      )
      .sort(
        (
          a: (typeof room.discordChannels)[number],
          b: (typeof room.discordChannels)[number],
        ) => {
          // 생성 시각 기준 정렬 (팀명이 팀장명으로 바뀌어도 순서 유지)
          return (
            (a.createdAt?.getTime?.() ?? 0) - (b.createdAt?.getTime?.() ?? 0)
          );
        },
      );
    // 채널은 팀당 스쿼드 수만큼 있다. 채널 개수를 그대로 팀 수로 쓰면
    // 깐부킬내기(팀당 2채널)에서 2팀짜리 방을 4팀으로 착각한다.
    const squadsPerTeam = Math.max(1, shape?.squadsPerTeam ?? 1);
    const teamSize = Math.max(1, shape?.teamSize ?? 5);
    // 채널 정원은 생성 때와 같은 기준을 쓴다 (스쿼드 크기 + 인터뷰용 여유 자리).
    const squadLimit = teamVoiceChannelLimit(teamSize, squadsPerTeam);

    /**
     * 지금 있는 채널이 팀당 몇 개로 만들어졌는가.
     *
     * 넘어온 `squadsPerTeam` 은 **바뀐 뒤** 값이라 기존 채널을 세는 데 쓰면
     * 안 된다. 킬내기 정원을 8→16 으로 올리면 팀당 스쿼드가 1→2 로 바뀌는데,
     * 새 값으로 기존 채널을 세면 2팀을 1팀으로 읽고 엉뚱한 채널을 만든다.
     * 이름 접미사(" A" · " B")가 만들어질 때의 배치를 그대로 담고 있다.
     */
    const existingSquadsPerTeam = existingTeamChannels.reduce(
      (max: number, ch: (typeof existingTeamChannels)[number]) => {
        const suffix = /\s([A-Z])$/.exec(ch.teamName ?? "");
        if (!suffix) return max;
        return Math.max(max, suffix[1].charCodeAt(0) - 64);
      },
      1,
    );

    /**
     * 배치 자체가 바뀌면 갈아엎는다.
     *
     * 팀당 채널 수가 달라지면 기존 채널을 새 배치에 하나씩 대응시킬 방법이
     * 없다 — 남겨두면 "1팀 A · 1팀 B" 두 개가 서로 다른 팀 것이 되거나,
     * 접미사 없는 채널과 있는 채널이 섞인다. 정원 변경은 방이 WAITING 일
     * 때만 되고 그때 팀 채널은 대개 비어 있으므로 지웠다 다시 만드는 편이
     * 안전하다(대기실은 건드리지 않는다).
     */
    const layoutChanged =
      existingTeamChannels.length > 0 &&
      existingSquadsPerTeam !== squadsPerTeam;
    if (layoutChanged) {
      this.logger.log(
        `[DiscordVoice] 팀당 채널 수가 ${existingSquadsPerTeam}→${squadsPerTeam} 로 바뀌어 팀 채널을 다시 만듭니다 (room ${roomId}).`,
      );
      for (const ch of existingTeamChannels) {
        try {
          const channel = await guild.channels
            .fetch(ch.channelId)
            .catch(() => null);
          if (channel) await channel.delete();
        } catch {
          // Already deleted
        }
        await this.prisma.roomDiscordChannel.delete({ where: { id: ch.id } });
      }
    }

    const currentNumTeams = layoutChanged
      ? 0
      : Math.floor(existingTeamChannels.length / squadsPerTeam);

    if (newNumTeams > currentNumTeams) {
      // 생성 때와 같은 상한을 건다. 정원표에 없는 값이 들어와도 서버 채널이
      // 무한정 늘어나지 않아야 한다.
      if (
        newNumTeams * squadsPerTeam >
        DiscordVoiceService.MAX_TEAM_VOICE_CHANNELS
      ) {
        this.logger.log(
          `[DiscordVoice] 채널 ${newNumTeams * squadsPerTeam}개는 만들지 않습니다 (상한 ${DiscordVoiceService.MAX_TEAM_VOICE_CHANNELS}).`,
        );
        return;
      }

      // Add missing team channels
      for (let i = currentNumTeams; i < newNumTeams; i++) {
        for (let squad = 0; squad < squadsPerTeam; squad++) {
          // 이름 규칙도 생성 때와 같다 — "1팀" 또는 "1팀 A" / "1팀 B".
          const suffix =
            squadsPerTeam > 1 ? ` ${String.fromCharCode(65 + squad)}` : "";
          const displayName = `┊ ${i + 1}팀${suffix}`;
          const dbTeamName = `Team ${i + 1}${suffix}`;

          const channel = await guild.channels.create({
            name: displayName,
            type: ChannelType.GuildVoice,
            parent: room.discordCategoryId,
            userLimit: squadLimit,
          });

          await this.prisma.roomDiscordChannel.create({
            data: {
              roomId,
              channelId: channel.id,
              channelType: "VOICE",
              teamName: dbTeamName,
            },
          });

          this.logger.log(
            `Added team channel "${displayName}" for room ${roomId}`,
          );

          const isLast = i === newNumTeams - 1 && squad === squadsPerTeam - 1;
          if (!isLast) {
            await this.delay(DiscordVoiceService.CHANNEL_CREATE_DELAY_MS);
          }
        }
      }
    } else if (newNumTeams < currentNumTeams) {
      // Remove extra team channels (from the end)
      // 스쿼드 단위로 잘라야 팀 하나가 반만 남는 일이 없다.
      const toRemove = existingTeamChannels.slice(newNumTeams * squadsPerTeam);

      for (const ch of toRemove) {
        try {
          const channel = await guild.channels
            .fetch(ch.channelId)
            .catch(() => null);
          if (channel) await channel.delete();
        } catch {
          // Already deleted
        }

        await this.prisma.roomDiscordChannel.delete({
          where: { id: ch.id },
        });

        this.logger.log(
          `Removed team channel "${ch.teamName}" for room ${roomId}`,
        );
      }
    }
  }

  /**
   * 팀 확정 후 Discord 음성채널 이름을 팀장명 기준으로 일괄 갱신
   * teams: [{ id, name, captainId }] — auction.service에서 생성된 순서대로 전달
   */
  async renameTeamChannels(
    roomId: string,
    teams: Array<{ id: string; name: string }>,
  ): Promise<void> {
    const guildId = await this.resolveRoomGuildId(roomId);
    if (!guildId) return;

    // DB에서 팀 채널 목록 조회 (Lobby 제외, 생성순 정렬)
    const discordChannels = await this.prisma.roomDiscordChannel.findMany({
      where: { roomId, teamName: { not: "Lobby" } },
      orderBy: { createdAt: "asc" },
    });

    if (!discordChannels.length) return;

    try {
      const guild = await this.client.guilds.fetch(guildId);

      // 한 팀이 스쿼드 여러 개로 갈라지면 채널도 그만큼이다.
      // 채널은 팀 순서 → 스쿼드 순서로 만들어져 있다(1팀 A, 1팀 B, 2팀 A …).
      const squadsPerTeam =
        teams.length > 0
          ? Math.max(1, Math.floor(discordChannels.length / teams.length))
          : 1;

      for (let i = 0; i < discordChannels.length; i++) {
        const team = teams[Math.floor(i / squadsPerTeam)];
        if (!team) break;
        const ch = discordChannels[i];
        const suffix =
          squadsPerTeam > 1
            ? ` ${String.fromCharCode(65 + (i % squadsPerTeam))}`
            : "";
        const newDisplayName = `┊ ${team.name}${suffix}`;

        // Discord 채널명 변경
        const channel = await guild.channels
          .fetch(ch.channelId)
          .catch(() => null);
        if (channel) {
          await channel.setName(newDisplayName);
        }

        // DB teamName 동기화. 스쿼드가 갈리면 접미사까지 포함해야 채널이 겹치지 않는다.
        await this.prisma.roomDiscordChannel.update({
          where: { id: ch.id },
          data: { teamName: `${team.name}${suffix}` },
        });
      }

      this.logger.log(`Renamed Discord team channels for room ${roomId}`);
    } catch (error: any) {
      this.logger.warn(
        `Failed to rename team channels for room ${roomId}: ${error.message}`,
      );
    }
  }

  /**
   * 방 이름 변경 시 Discord 카테고리 이름 동기화
   */
  async updateCategoryName(roomId: string, newRoomName: string): Promise<void> {
    const guildId = await this.resolveRoomGuildId(roomId);
    if (!guildId) return;

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { discordCategoryId: true },
    });

    if (!room?.discordCategoryId) return;

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const category = await guild.channels
        .fetch(room.discordCategoryId)
        .catch(() => null);
      if (category) {
        await category.setName(`『 ${newRoomName} 』`);
        this.logger.log(
          `Updated Discord category name for room ${roomId}: "${newRoomName}"`,
        );
      }
    } catch (error: any) {
      this.logger.warn(
        `Failed to update category name for room ${roomId}: ${error.message}`,
      );
    }
  }

  // ========================================
  // Utility Methods
  // ========================================

  async sendChannelMessage(channelId: string, message: string): Promise<void> {
    const guildId = await this.resolveChannelGuildId(channelId);
    if (!guildId) {
      return;
    }

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const channel = await guild.channels.fetch(channelId);

      if (channel?.isTextBased()) {
        await channel.send(message);
      }
    } catch (error) {
      console.error(`Failed to send message to channel ${channelId}:`, error);
    }
  }

  async getUsersInVoiceChannel(channelId: string): Promise<string[]> {
    const guildId = await this.resolveChannelGuildId(channelId);
    if (!guildId) {
      return [];
    }

    if (!this.isDiscordReady()) {
      this.logger.warn("Discord bot is not ready, returning empty voice list");
      return [];
    }

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const channel = (await guild.channels.fetch(channelId)) as VoiceChannel;

      if (!channel || channel.type !== ChannelType.GuildVoice) {
        return [];
      }

      return Array.from(channel.members.keys());
    } catch (error) {
      console.error(`Failed to get users in channel ${channelId}:`, error);
      return [];
    }
  }

  /**
   * 음성채널 접속자 조회 — 실패와 "아무도 없음"을 구분한다.
   *
   * 조회에 실패했는데 빈 배열을 돌려주면 전원이 미참가로 보인다. 내전 시작
   * 검증이 그걸 그대로 믿으면 봇 권한 문제 하나로 방이 영영 시작되지 않는다.
   * 확인이 불가능하면 null 을 돌려주고, 호출하는 쪽이 검증을 건너뛴다.
   */
  private async tryGetUsersInVoiceChannel(
    channelId: string,
  ): Promise<string[] | null> {
    const guildId = await this.resolveChannelGuildId(channelId);
    if (!guildId || !this.isDiscordReady()) return null;

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const channel = (await guild.channels.fetch(channelId)) as VoiceChannel;
      if (!channel || channel.type !== ChannelType.GuildVoice) return null;
      return Array.from(channel.members.keys());
    } catch (error) {
      this.logger.warn(
        `[validateVoicePresence] 음성채널 ${channelId} 조회 실패 — 검증을 건너뜁니다: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  async getDiscordUserIdByNexusUserId(
    nexusUserId: string,
  ): Promise<string | null> {
    const authProvider = await this.prisma.authProvider.findFirst({
      where: {
        userId: nexusUserId,
        provider: "DISCORD",
      },
    });

    return authProvider?.providerId || null;
  }

  /**
   * Discord providerId → Nexus userId 역방향 매핑
   * @param discordId Discord 계정의 providerId
   * @returns Nexus 유저 ID 또는 null (미연동 시)
   */
  async getNexusUserIdByDiscordId(discordId: string): Promise<string | null> {
    const authProvider = await this.prisma.authProvider.findUnique({
      where: {
        provider_providerId: {
          provider: "DISCORD",
          providerId: discordId,
        },
      },
      select: { userId: true },
    });

    return authProvider?.userId || null;
  }

  /**
   * 방의 Lobby 채널 음성 검증
   * - 방의 Discord Lobby 채널에 있는 유저들의 Discord ID를 조회
   * - 방 참가자 중 Discord 연동 유저와 비교하여 음성채널 미참가자 목록 반환
   * @param roomId 검증할 방 ID
   * @returns missingUsernames: 음성채널 미참가 유저의 Nexus username 목록
   */
  async validateVoicePresence(
    roomId: string,
    /**
     * true 면 준비 여부와 상관없이 선수 전원을 본다. 시작 검증은 준비한 사람만
     * 보지만, 로비 "대기실 호출"은 아직 준비 안 한 사람도 미리 불러야 한다.
     */
    options: { includeNotReady?: boolean } = {},
  ): Promise<{ valid: boolean; missingUsernames: string[] }> {
    const guildId = await this.resolveRoomGuildId(roomId);
    if (!guildId) {
      // Discord 미설정 시 검증 스킵 (항상 통과)
      return { valid: true, missingUsernames: [] };
    }

    if (!this.isDiscordReady()) {
      this.logger.warn(
        "[validateVoicePresence] Discord bot is not ready, skipping voice validation",
      );
      return { valid: true, missingUsernames: [] };
    }

    // Lobby 채널 ID 조회
    const lobbyChannel = await this.prisma.roomDiscordChannel.findFirst({
      where: { roomId, teamName: "Lobby" },
      select: { channelId: true },
    });

    if (!lobbyChannel) {
      // 방에 Discord 채널 자체가 없으면 검증 스킵
      this.logger.debug(
        `[validateVoicePresence] 방 ${roomId}에 Lobby 채널 없음 → 검증 스킵`,
      );
      return { valid: true, missingUsernames: [] };
    }

    // Lobby 채널에 현재 접속 중인 Discord 유저 ID 목록.
    // 조회 자체가 안 되면(봇 권한·연결 문제) 검증을 건너뛴다 — 확인하지 못한 것을
    // 근거로 내전을 막으면 방장은 손쓸 방법이 없다.
    const voiceUserIds = await this.tryGetUsersInVoiceChannel(
      lobbyChannel.channelId,
    );
    if (voiceUserIds === null) {
      return { valid: true, missingUsernames: [] };
    }
    const voiceUserIdSet = new Set(voiceUserIds);

    // 방 참가자 중 Discord 연동 유저 목록 조회
    const participants = await this.prisma.roomParticipant.findMany({
      where: options.includeNotReady
        ? { roomId, role: "PLAYER" }
        : { roomId, isReady: true },
      include: {
        user: {
          select: {
            username: true,
            authProviders: {
              where: { provider: "DISCORD" },
              select: { providerId: true },
            },
          },
        },
      },
    });

    const missingUsernames: string[] = [];

    for (const participant of participants) {
      const username = participant.user.username;

      // 봇 계정은 검증 스킵
      if (this.shouldSkipBotUsername(username)) continue;

      const discordProvider = participant.user.authProviders[0];

      // Discord 미연동 유저는 검증 스킵
      if (!discordProvider) continue;

      // 음성채널 미참가 유저 기록
      if (!voiceUserIdSet.has(discordProvider.providerId)) {
        missingUsernames.push(username);
      }
    }

    return {
      valid: missingUsernames.length === 0,
      missingUsernames,
    };
  }

  // ========================================
  // Team Assignment Flow
  // ========================================

  /**
   * 팀 음성 채널 이동을 기다리지 않고 걸어 둔다.
   *
   * 경매·드래프트·편성 확정은 이 이동이 끝나야 완료 알림을 보내고 다음 단계로
   * 넘어갔다. 그래서 디스코드가 느린 만큼 사이트 화면도 멈춰 보였다.
   * 이동은 방별 줄에서 뒤로 돌고, 실패는 경고 로그로만 남긴다
   * (예전에도 호출하는 쪽이 실패를 경고로 삼키고 넘어갔다).
   */
  queueTeamAssignment(roomId: string): void {
    this.handleTeamAssignment(roomId).catch((error: unknown) => {
      this.logger.warn(
        `Discord team assignment failed for room ${roomId}: ${(error as Error)?.message ?? String(error)}`,
      );
    });
  }

  /**
   * 팀마다 자기 음성 채널로 옮긴다. 같은 방의 다른 음성 작업 뒤에 이어 돈다.
   */
  handleTeamAssignment(roomId: string): Promise<void> {
    return this.runInRoomQueue(roomId, () => this.assignTeamsToVoice(roomId));
  }

  private async assignTeamsToVoice(roomId: string): Promise<void> {
    const startedAt = Date.now();
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        teams: {
          include: {
            members: {
              include: {
                user: {
                  include: {
                    authProviders: {
                      where: { provider: "DISCORD" },
                    },
                  },
                },
              },
            },
          },
        },
        discordChannels: true,
      },
    });

    if (!room) {
      throw new BadRequestException("Room not found");
    }

    // Move each team to their channel. Name matching is preferred, but channel
    // creation order is a fallback when a prior rename failed or was skipped.
    const orderedTeams = [...room.teams].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const orderedTeamChannels = room.discordChannels
      .filter((channel) => channel.teamName !== "Lobby")
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    let success = 0;
    let failed = 0;

    // 한 팀이 스쿼드 여러 개로 갈라지면 채널도 그만큼 잡아야 한다.
    // 채널은 팀 순서 → 스쿼드 순서로 만들어져 있다(1팀 A, 1팀 B, 2팀 A …).
    const squadsPerTeam =
      orderedTeams.length > 0
        ? Math.max(
            1,
            Math.floor(orderedTeamChannels.length / orderedTeams.length),
          )
        : 1;

    for (const [index, team] of orderedTeams.entries()) {
      const slotStart = index * squadsPerTeam;
      const teamChannels = orderedTeamChannels.slice(
        slotStart,
        slotStart + squadsPerTeam,
      );

      if (teamChannels.length === 0) {
        this.logger.warn(`No Discord channel found for team ${team.name}`);
        failed += team.members.length;
        continue;
      }

      try {
        const result = await this.moveTeamToChannel(
          team.id,
          teamChannels.map((ch) => ch.channelId),
        );
        success += result.success;
        failed += result.failed;
      } catch (error) {
        failed += team.members.length;
        this.logger.warn(
          `Failed to move team ${team.name} for room ${roomId}:`,
          error,
        );
      }
    }

    // 걸린 시간을 남겨 둔다. "느리다"는 제보를 운영 로그로 바로 확인하기 위해서다.
    this.logger.log(
      `Discord team assignment finished for room ${roomId}: ${success} success, ${failed} failed (${Date.now() - startedAt}ms)`,
    );
  }

  // ========================================
  // Lobby Management (빈 대기실 스캔 및 할당)
  // ========================================

  /**
   * 빈 내전 대기실을 스캔하여 할당
   * @param maxParticipants 최대 인원수 (팀 수 계산용)
   * @returns 할당된 대기실 채널 ID 또는 null
   */
  async findAndAssignLobbyChannel(
    maxParticipants: number,
  ): Promise<string | null> {
    // 전역 "내전 대기실"은 홈 서버 전용 개념(방 컨텍스트 없음)이라 홈 길드(env) 고정.
    const guildId = this.configService.get("DISCORD_GUILD_ID");
    const lobbyChannelName =
      this.configService.get("DISCORD_LOBBY_CHANNEL_NAME") || "게임 대기실";

    if (!guildId) {
      this.logger.warn(
        "Discord guild not configured, skipping lobby assignment",
      );
      return null;
    }

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const channels = await guild.channels.fetch();

      // 대기실 채널 찾기 (이름으로 검색)
      const lobbyChannels = Array.from(channels.values())
        .filter((ch): ch is VoiceChannel => ch !== null)
        .filter(
          (ch): ch is VoiceChannel =>
            ch.type === ChannelType.GuildVoice &&
            ch.name.includes(lobbyChannelName),
        );

      // 빈 채널 찾기 (인원이 0명인 채널)
      for (const channel of lobbyChannels) {
        const memberCount = channel.members.size;
        const userLimit = channel.userLimit || 0;

        // 빈 채널이거나, 인원 제한이 있고 여유가 있는 채널
        if (
          memberCount === 0 ||
          (userLimit > 0 && memberCount + maxParticipants <= userLimit)
        ) {
          this.logger.log(
            `Assigned lobby channel: ${channel.name} (${channel.id})`,
          );
          return channel.id;
        }
      }

      // 빈 채널이 없으면 첫 번째 대기실 반환 (또는 null)
      if (lobbyChannels.length > 0) {
        this.logger.warn(
          `No empty lobby found, using first available: ${lobbyChannels[0].name}`,
        );
        return lobbyChannels[0].id;
      }

      this.logger.warn(
        `No lobby channel found with name containing "${lobbyChannelName}"`,
      );
      return null;
    } catch (error) {
      this.logger.error(`Failed to find lobby channel:`, error);
      return null;
    }
  }

  // ========================================
  // Role Management (팀장 역할 부여)
  // ========================================

  /**
   * 팀장에게 디스코드 역할 부여
   * @param roomId 방 ID
   * @param discordUserId 디스코드 유저 ID
   * @returns 성공 여부
   */
  async assignCaptainRole(
    roomId: string,
    discordUserId: string,
  ): Promise<boolean> {
    const guildId = await this.resolveRoomGuildId(roomId);
    const captainRoleName =
      this.configService.get("DISCORD_CAPTAIN_ROLE_NAME") || "팀장";

    if (!guildId) {
      this.logger.warn(
        "Discord guild not configured, skipping role assignment",
      );
      return false;
    }

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const member = await guild.members.fetch(discordUserId);

      // 역할 찾기
      const roles = await guild.roles.fetch();
      const captainRole = roles.find(
        (role: DiscordRole) =>
          role.name === captainRoleName || role.name.includes(captainRoleName),
      );

      if (!captainRole) {
        this.logger.warn(
          `Captain role "${captainRoleName}" not found in guild`,
        );
        return false;
      }

      // 역할 부여 (이미 있으면 무시)
      if (!member.roles.cache.has(captainRole.id)) {
        await member.roles.add(captainRole);
        this.logger.log(`Assigned captain role to ${member.user.tag}`);
      }

      return true;
    } catch (error) {
      this.logger.error(
        `Failed to assign captain role to ${discordUserId}:`,
        error,
      );
      return false;
    }
  }

  /**
   * 팀장 역할 제거
   * @param roomId 방 ID
   * @param discordUserId 디스코드 유저 ID
   */
  async removeCaptainRole(
    roomId: string,
    discordUserId: string,
  ): Promise<void> {
    // 봇·로드테스트 계정은 providerId 가 실제 snowflake 가 아니라 문자열이다.
    // 그대로 넘기면 Discord 가 50035(Invalid Form Body)를 던져 에러 로그만 쌓인다.
    if (!isDiscordSnowflake(discordUserId)) return;

    const guildId = await this.resolveRoomGuildId(roomId);
    const captainRoleName =
      this.configService.get("DISCORD_CAPTAIN_ROLE_NAME") || "팀장";

    if (!guildId) return;

    try {
      const guild = await this.client.guilds.fetch(guildId);
      const member = await guild.members.fetch(discordUserId);

      const roles = await guild.roles.fetch();
      const captainRole = roles.find(
        (role: DiscordRole) =>
          role.name === captainRoleName || role.name.includes(captainRoleName),
      );

      if (captainRole && member.roles.cache.has(captainRole.id)) {
        await member.roles.remove(captainRole);
        this.logger.log(`Removed captain role from ${member.user.tag}`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to remove captain role from ${discordUserId}:`,
        error,
      );
    }
  }

  // ========================================
  // Move All to Lobby (토너먼트 완료 시)
  // ========================================

  /**
   * 룸의 모든 참가자를 방 내부 대기실(🏠 내전 대기실)로 이동
   * @param roomId 룸 ID
   */
  moveAllToLobby(roomId: string): Promise<{ success: number; failed: number }> {
    // 팀 이동이 아직 도는 중이면 그게 끝난 뒤에 돈다.
    // 섞이면 대기실로 간 사람이 남은 팀 이동에 다시 끌려간다.
    return this.runInRoomQueue(roomId, () =>
      this.moveParticipantsToLobby(roomId),
    );
  }

  private async moveParticipantsToLobby(
    roomId: string,
  ): Promise<{ success: number; failed: number }> {
    const startedAt = Date.now();
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        participants: {
          include: {
            user: {
              include: {
                authProviders: {
                  where: { provider: "DISCORD" },
                },
              },
            },
          },
        },
        discordChannels: {
          where: { teamName: "Lobby" },
        },
      },
    });

    if (!room) {
      throw new BadRequestException("Room not found");
    }

    const targetLobbyId = room.discordChannels[0]?.channelId;

    if (!targetLobbyId) {
      this.logger.warn(`No lobby channel found for room ${roomId}`);
      return { success: 0, failed: room.participants.length };
    }

    let success = 0;
    let failed = 0;

    // 서버 ID는 대기실 채널로 한 번만 찾는다.
    const guildId = await this.resolveChannelGuildId(targetLobbyId);

    // 모든 참가자를 대기실로 이동. 팀 이동과 마찬가지로 사이에 쉬지 않는다
    // (속도 조절은 discord.js 가 한다).
    for (const participant of room.participants) {
      // 봇 계정은 건너뛰기 (Discord 계정 없음)
      if (this.shouldSkipBotUsername(participant.user.username)) {
        this.logger.debug(
          `Skipping bot ${participant.user.username} for lobby move`,
        );
        continue;
      }

      const discordProvider = participant.user.authProviders.find(
        (p: (typeof participant.user.authProviders)[number]) =>
          p.provider === "DISCORD",
      );

      if (!discordProvider) {
        failed++;
        continue;
      }

      try {
        const moved = await this.moveUserToTeamChannel(
          discordProvider.providerId,
          targetLobbyId,
          guildId,
        );

        if (moved) {
          success++;
        } else {
          failed++;
        }
      } catch (error) {
        this.logger.error(
          `Failed to move user ${participant.userId} to lobby:`,
          error,
        );
        failed++;
      }
    }

    this.logger.log(
      `Moved ${success} users to lobby, ${failed} failed for room ${roomId} (${Date.now() - startedAt}ms)`,
    );
    return { success, failed };
  }

  /**
   * 서버 장애 등으로 삭제되지 않은 빈 임시 내전 음성 채널을 매일 새벽 정리한다.
   * 활성 상태 방은 건드리지 않고, 오래된 WAITING/COMPLETED 방의 빈 채널만 대상으로 한다.
   */
  @Cron("0 4 * * *")
  async cleanupStaleEmptyRoomChannels(): Promise<void> {
    // TODO(multi-guild): 현재는 홈 길드만 청소. 멀티 길드 도입 시 바인딩된 모든
    // 길드를 순회하도록 확장 필요.
    const guildId = this.configService.get("DISCORD_GUILD_ID");
    if (!guildId || !this.isDiscordReady()) return;

    const staleBefore = new Date(
      Date.now() - this.staleChannelHours * 60 * 60 * 1000,
    );

    const rooms = await this.prisma.room.findMany({
      where: {
        discordCategoryId: { not: null },
        updatedAt: { lt: staleBefore },
        status: { in: ["WAITING", "COMPLETED"] },
      },
      select: {
        id: true,
        name: true,
        discordCategoryId: true,
        discordChannels: {
          select: { channelId: true, teamName: true },
        },
      },
    });

    if (rooms.length === 0) return;

    const guild = await this.client.guilds.fetch(guildId);
    let cleanedRooms = 0;

    for (const room of rooms) {
      try {
        const channels = await Promise.all(
          room.discordChannels.map(async (record) => ({
            record,
            channel: await guild.channels
              .fetch(record.channelId)
              .catch(() => null),
          })),
        );

        const hasActiveVoiceMember = channels.some(({ channel }) => {
          return (
            channel?.type === ChannelType.GuildVoice && channel.members.size > 0
          );
        });

        if (hasActiveVoiceMember) continue;

        await this.deleteRoomChannels(room.id, false, {
          discordCategoryId: room.discordCategoryId,
          discordChannels: room.discordChannels,
        });
        cleanedRooms++;
      } catch (error) {
        this.logger.warn(
          `Failed to cleanup stale Discord channels for room ${room.id} (${room.name}):`,
          error,
        );
      }

      await this.delay();
    }

    if (cleanedRooms > 0) {
      this.logger.log(
        `Cleaned up stale empty Discord channels for ${cleanedRooms}/${rooms.length} rooms`,
      );
    }
  }
}
