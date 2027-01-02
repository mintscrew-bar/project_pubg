import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import {
  ChannelType,
  Colors,
  EmbedBuilder,
  type Message,
  type TextChannel,
} from "discord.js";
import { pubgTierBand } from "@nexus/types";
import { PrismaService } from "../prisma/prisma.service";
import { TEST_BOT_USER_WHERE } from "../common/test-bot.util";
import { isProvisionalTier } from "../pubg/pubg-card.service";
import { DiscordBotService } from "./discord-bot.service";
import { OFFICIAL_TIER_CHANNEL_NAME } from "./official-guild-setup";
import {
  buildTierBoardSections,
  tierBoardKeyOfTitle,
  type TierBoardEntry,
  type TierBoardSection,
} from "./tier-board";

/**
 * 공식 디스코드 서버의 #티어표 를 사이트 티어표와 맞춘다 (사용자 결정 2027-01-02).
 *
 * 등급이 바뀌는 길이 여럿(운영자 조정·자동 산정·본인 신고 승인)이라 길마다 알림을 심지 않고,
 * 1분마다 지금 티어표를 읽어 지난번과 달라졌을 때만 디스코드 글을 고친다. 달라진 게 없으면
 * 디스코드에는 아무 요청도 보내지 않는다.
 *
 * 글은 티어마다 하나. 이미 있는 글은 새로 올리지 않고 고치므로 알림이 울리지 않는다.
 * 글의 구성(어느 티어에 사람이 있는지)이 바뀌면 순서를 지키려고 지우고 다시 올린다.
 * 채널이 없으면 조용히 건너뛴다 — `/drop setupserver` 가 채널을 만든다.
 */
@Injectable()
export class DiscordTierBoardService {
  private readonly logger = new Logger(DiscordTierBoardService.name);
  /** 마지막으로 디스코드에 맞춰 둔 내용. 재시작하면 비어서 한 번 대조한다 */
  private lastSignature: string | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly bot: DiscordBotService,
  ) {}

  @Cron("20 * * * * *")
  async handleTick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.sync();
    } catch (err: any) {
      this.logger.warn(`티어표 맞추기 실패: ${err?.message ?? err}`);
    } finally {
      this.running = false;
    }
  }

  /** 사이트 티어표와 같은 기준 — 대표 배그 계정이 있는 모두(테스트 봇 제외) */
  private async loadEntries(): Promise<TierBoardEntry[]> {
    const users = await this.prisma.user.findMany({
      where: { pubgAccounts: { some: {} }, NOT: TEST_BOT_USER_WHERE },
      select: {
        username: true,
        pubgAccounts: {
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          take: 1,
          select: {
            playerName: true,
            nexusTier: true,
            nexusScore: true,
            nexusTierBand: true,
            nexusTierSource: true,
            balanceSampleSize: true,
          },
        },
      },
    });
    return users.map((user) => {
      const account = user.pubgAccounts[0] ?? null;
      const tier = account?.nexusTier ?? null;
      return {
        name: account?.playerName || user.username,
        tier,
        band: pubgTierBand(tier, account?.nexusScore, account?.nexusTierBand),
        provisional: isProvisionalTier(account),
      };
    });
  }

  private async findChannel(): Promise<TextChannel | null> {
    const guildId =
      this.configService.get<string>("ADMIN_ALERT_DISCORD_GUILD_ID") ||
      this.configService.get<string>("DISCORD_GUILD_ID");
    const client = this.bot.getClient();
    if (!guildId || !client.isReady()) return null;
    const guild = await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return null;
    const channels = await guild.channels.fetch();
    const found = channels.find(
      (channel) =>
        channel?.type === ChannelType.GuildText &&
        channel.name === OFFICIAL_TIER_CHANNEL_NAME,
    );
    return (found as TextChannel | undefined) ?? null;
  }

  private toEmbed(section: TierBoardSection) {
    return new EmbedBuilder()
      .setColor(Colors.Orange)
      .setTitle(section.title)
      .setDescription(section.body);
  }

  async sync() {
    const appUrl =
      this.configService.get<string>("APP_URL") || "https://labs-nexus.com";
    const sections = buildTierBoardSections(
      await this.loadEntries(),
      `${appUrl.replace(/\/$/, "")}/pubg/ranking`,
    );
    const signature = JSON.stringify(sections);
    if (signature === this.lastSignature) return;

    const channel = await this.findChannel();
    if (!channel) return; // 채널이 생기면 다음 분에 다시 본다

    // 봇이 올린 티어표 글을 오래된 순으로
    const me = this.bot.getClient().user?.id;
    const recent = await channel.messages.fetch({ limit: 50 });
    const posted: { key: string; message: Message }[] = [];
    for (const message of [...recent.values()].sort(
      (a, b) => a.createdTimestamp - b.createdTimestamp,
    )) {
      if (message.author.id !== me) continue;
      const key = tierBoardKeyOfTitle(message.embeds[0]?.title);
      if (key) posted.push({ key, message });
    }

    const sameLayout =
      posted.length === sections.length &&
      posted.every((item, index) => item.key === sections[index].key);

    if (sameLayout) {
      // 구성이 같으면 달라진 글만 고친다
      for (const [index, section] of sections.entries()) {
        const embed = posted[index].message.embeds[0];
        if (
          embed?.title === section.title &&
          embed?.description === section.body
        )
          continue;
        await posted[index].message.edit({ embeds: [this.toEmbed(section)] });
      }
    } else {
      // 티어 글이 새로 생기거나 없어졌으면 순서를 지키려고 지우고 다시 올린다
      for (const item of posted) {
        await item.message.delete().catch(() => undefined);
      }
      for (const section of sections) {
        await channel.send({ embeds: [this.toEmbed(section)] });
      }
    }
    this.lastSignature = signature;
  }
}
