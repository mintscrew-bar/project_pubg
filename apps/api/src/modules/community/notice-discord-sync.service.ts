import { Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import {
  Colors,
  EmbedBuilder,
  Message,
  PartialMessage,
  TextChannel,
} from "discord.js";
import { PostCategory, PostContentFormat } from "@nexus/database";
import { PrismaService } from "../prisma/prisma.service";
import { DiscordBotService } from "../discord/discord-bot.service";
import { UploadService } from "../upload/upload.service";
import {
  appendImages,
  discordTextToNotice,
  noticeToDiscordSections,
  trailingImageBlock,
} from "./notice-discord-format";

import {
  NOTICE_DELETED_EVENT,
  NOTICE_SAVED_EVENT,
} from "./notice-discord-events";

const NOTICE_BOARD_SLUG = "notice";
/** 공지 채널 조회 캐시 — 서버의 모든 메시지마다 DB 를 읽지 않게 */
const CHANNEL_CACHE_MS = 60_000;
/** 디스코드 첨부 그림 한 장 상한·장수 상한 */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS = 6;

/**
 * 사이트 공지 ↔ 디스코드 #공지 연동.
 *
 *  - 사이트 → 디스코드: 공지 게시판에 글을 쓰면 봇이 #공지 에 임베드로 올린다.
 *    고치면 그 메시지를 고치고, 지우면 지운다.
 *  - 디스코드 → 사이트: 사이트 운영자(ADMIN·MODERATOR) 계정과 이어진 사람이 #공지 에
 *    글을 쓰면 사이트 공지로 올린다. 메시지를 고치거나 지우면 사이트 글도 따라간다.
 *
 * 서로 되먹이지 않게: 봇이 올린 메시지는 디스코드 쪽에서 무시하고, 디스코드에서 온 글은
 * 저장 이벤트를 내지 않고 DB 에 바로 쓴다.
 *
 * 한계: 디스코드에서 쓴 공지를 사이트에서 고치거나 지워도, 봇은 남이 쓴 메시지를 고칠 수
 * 없다(지우기는 봇에게 「메시지 관리」 권한이 있을 때만 된다).
 *
 * 공지 채널은 `/drop setupserver` 가 서버 연동 줄(noticeChannelId)에 적어 둔다.
 */
@Injectable()
export class NoticeDiscordSyncService implements OnModuleInit {
  private readonly logger = new Logger(NoticeDiscordSyncService.name);
  private channelCache: { id: string | null; at: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly bot: DiscordBotService,
    private readonly configService: ConfigService,
    @Optional() private readonly uploadService?: UploadService,
  ) {}

  onModuleInit() {
    // 메시지 이벤트는 봇이 「메시지 내용」 인텐트를 켰을 때만 온다(discord-bot.service.ts).
    const client = this.bot.getClient();
    client.on("messageCreate", (m) => void this.safely(this.onCreate(m)));
    client.on(
      "messageUpdate",
      (_, m) => void this.safely(this.onUpdate(m as Message | PartialMessage)),
    );
    client.on("messageDelete", (m) => void this.safely(this.onDelete(m.id)));
  }

  private async safely(work: Promise<void>) {
    try {
      await work;
    } catch (err: any) {
      this.logger.warn(`공지 연동 실패: ${err?.message}`);
    }
  }

  private appUrl() {
    return (
      this.configService.get<string>("APP_URL") || "http://localhost:3000"
    ).replace(/\/$/, "");
  }

  /** 공지 연동 채널 id (없으면 null) */
  private async noticeChannelId(): Promise<string | null> {
    const now = Date.now();
    if (this.channelCache && now - this.channelCache.at < CHANNEL_CACHE_MS) {
      return this.channelCache.id;
    }
    const link = await this.prisma.discordGuildLink.findFirst({
      where: { noticeChannelId: { not: null }, status: "ACTIVE" },
      select: { noticeChannelId: true },
      orderBy: { updatedAt: "desc" },
    });
    this.channelCache = { id: link?.noticeChannelId ?? null, at: now };
    return this.channelCache.id;
  }

  private async fetchTextChannel(id: string): Promise<TextChannel | null> {
    const channel = await this.bot
      .getClient()
      .channels.fetch(id)
      .catch(() => null);
    return channel && channel.isTextBased() && "send" in channel
      ? (channel as TextChannel)
      : null;
  }

  // ── 사이트 → 디스코드 ────────────────────────────────

  @OnEvent(NOTICE_SAVED_EVENT)
  async handleSaved(payload: { postId: string }) {
    await this.safely(this.pushToDiscord(payload.postId));
  }

  @OnEvent(NOTICE_DELETED_EVENT)
  async handleDeleted(payload: { postId: string }) {
    await this.safely(this.removeFromDiscord(payload.postId));
  }

  private async pushToDiscord(postId: string) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      include: {
        board: { select: { slug: true } },
        author: { select: { username: true } },
      },
    });
    if (!post || post.isDeleted || post.board?.slug !== NOTICE_BOARD_SLUG) {
      return;
    }

    const postUrl = `${this.appUrl()}/community/${post.id}`;
    const sections = noticeToDiscordSections(
      post.content,
      this.appUrl(),
      postUrl,
      post.contentJson,
    );
    // 토막(글 + 그 아래 그림)마다 임베드 하나 — 그림이 글 사이사이 제자리에 온다.
    // 제목·링크는 첫 임베드에만 둔다. 같은 링크를 여러 임베드에 주면 디스코드가
    // 그림을 한 묶음으로 모아 버려서 자리가 다시 글 끝으로 몰린다.
    const embeds = sections.map((section, index) => {
      const embed = new EmbedBuilder().setColor(Colors.Orange);
      if (section.description) embed.setDescription(section.description);
      if (section.imageUrl) embed.setImage(section.imageUrl);
      if (index === 0) embed.setTitle(post.title.slice(0, 256)).setURL(postUrl);
      if (index === sections.length - 1) {
        embed
          .setFooter({ text: `DROP.ing 공지 · ${post.author.username}` })
          .setTimestamp(post.createdAt);
      }
      return embed;
    });

    // 이미 짝이 있으면 그 메시지를 고친다
    if (post.discordChannelId && post.discordMessageId) {
      const channel = await this.fetchTextChannel(post.discordChannelId);
      const message = await channel?.messages
        .fetch(post.discordMessageId)
        .catch(() => null);
      if (!message) return;
      if (message.author.id !== this.bot.getClient().user?.id) {
        // 디스코드에서 사람이 쓴 공지 — 봇은 남의 메시지를 고칠 수 없다
        this.logger.log(
          `공지 ${post.id}: 디스코드에서 쓴 글이라 디스코드 메시지는 고치지 않음`,
        );
        return;
      }
      await message.edit({ embeds });
      return;
    }

    const channelId = await this.noticeChannelId();
    if (!channelId) return;
    const channel = await this.fetchTextChannel(channelId);
    if (!channel) {
      this.logger.warn(`공지 채널 ${channelId} 을 찾지 못함`);
      return;
    }
    const message = await channel.send({ embeds });
    await this.prisma.post.update({
      where: { id: post.id },
      data: { discordChannelId: channel.id, discordMessageId: message.id },
    });
  }

  private async removeFromDiscord(postId: string) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      select: { discordChannelId: true, discordMessageId: true },
    });
    if (!post?.discordChannelId || !post.discordMessageId) return;
    const channel = await this.fetchTextChannel(post.discordChannelId);
    const message = await channel?.messages
      .fetch(post.discordMessageId)
      .catch(() => null);
    if (!message) return;
    // 사람이 쓴 메시지는 봇에게 「메시지 관리」 권한이 있어야 지워진다
    await message.delete().catch((err: any) => {
      this.logger.warn(
        `공지 ${postId}: 디스코드 메시지 삭제 실패 — ${err?.message}`,
      );
    });
  }

  // ── 디스코드 → 사이트 ────────────────────────────────

  /** 이 메시지를 사이트 공지로 옮길 사이트 운영자 계정 (아니면 null) */
  private async siteOperatorId(discordUserId: string): Promise<string | null> {
    const provider = await this.prisma.authProvider.findFirst({
      where: { provider: "DISCORD", providerId: discordUserId },
      select: { user: { select: { id: true, role: true, isBanned: true } } },
    });
    const user = provider?.user;
    if (!user || user.isBanned) return null;
    return user.role === "ADMIN" || user.role === "MODERATOR" ? user.id : null;
  }

  /** 첨부 그림을 우리 저장소로 옮긴다 — 디스코드 첨부 주소는 하루쯤 지나면 만료된다 */
  private async saveAttachments(message: Message): Promise<string[]> {
    if (!this.uploadService) return [];
    const urls: string[] = [];
    for (const attachment of message.attachments.values()) {
      if (urls.length >= MAX_ATTACHMENTS) break;
      if (!attachment.contentType?.startsWith("image/")) continue;
      if (attachment.size > MAX_ATTACHMENT_BYTES) continue;
      try {
        const res = await fetch(attachment.url);
        if (!res.ok) continue;
        const buffer = Buffer.from(await res.arrayBuffer());
        const url = await this.uploadService.uploadImage(
          { buffer } as Express.Multer.File,
          { directory: "community", maxWidth: 1600, maxHeight: 1600 },
        );
        urls.push(url);
      } catch (err: any) {
        this.logger.warn(`첨부 그림 저장 실패: ${err?.message}`);
      }
    }
    return urls;
  }

  private fallbackTitle(date: Date) {
    const kst = new Date(date.getTime() + 9 * 3600_000);
    return `공지 (${kst.getUTCMonth() + 1}/${kst.getUTCDate()})`;
  }

  private async onCreate(message: Message) {
    if (message.author.bot || message.system) return;
    if (message.channelId !== (await this.noticeChannelId())) return;

    const authorId = await this.siteOperatorId(message.author.id);
    if (!authorId) {
      // 사이트 운영자 계정과 이어지지 않은 사람의 글은 옮기지 않는다 — 표시만 남긴다
      await message.react("❌").catch(() => null);
      return;
    }
    const board = await this.prisma.board.findUnique({
      where: { slug: NOTICE_BOARD_SLUG },
      select: { id: true },
    });
    if (!board) return;

    const images = await this.saveAttachments(message);
    const parsed = discordTextToNotice(
      message.content,
      this.fallbackTitle(message.createdAt),
    );
    const content = appendImages(parsed.content, images);
    if (!content) return; // 글도 그림도 없는 메시지(스티커 등)

    await this.prisma.post.create({
      data: {
        title: parsed.title,
        content,
        contentFormat: PostContentFormat.MARKDOWN,
        boardId: board.id,
        category: PostCategory.NOTICE,
        authorId,
        discordChannelId: message.channelId,
        discordMessageId: message.id,
      },
    });
    await message.react("✅").catch(() => null);
  }

  private async onUpdate(incoming: Message | PartialMessage) {
    if (incoming.channelId !== (await this.noticeChannelId())) return;
    const message = incoming.partial ? await incoming.fetch() : incoming;
    if (message.author.bot) return;

    const post = await this.prisma.post.findFirst({
      where: { discordMessageId: message.id, isDeleted: false },
      select: { id: true, title: true, content: true },
    });
    if (!post) return;

    const parsed = discordTextToNotice(message.content, post.title);
    // 첨부 그림은 처음 올릴 때 저장해 둔 것을 그대로 지킨다(다시 받지 않는다)
    const images = trailingImageBlock(post.content);
    const content = images
      ? parsed.content
        ? `${parsed.content}\n\n${images}`
        : images
      : parsed.content;
    if (parsed.title === post.title && content === post.content) return;

    await this.prisma.post.update({
      where: { id: post.id },
      data: { title: parsed.title, content, isEdited: true },
    });
  }

  private async onDelete(messageId: string) {
    // 어느 채널 메시지든 짝인 글이 있으면 지운다(이미 지워진 글은 건너뛴다)
    const post = await this.prisma.post.findFirst({
      where: { discordMessageId: messageId, isDeleted: false },
      select: { id: true },
    });
    if (!post) return;
    await this.prisma.post.update({
      where: { id: post.id },
      data: { isDeleted: true, deletedAt: new Date() },
    });
  }
}
