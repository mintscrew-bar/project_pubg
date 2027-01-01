import { Module } from "@nestjs/common";
import { CommunityController } from "./community.controller";
import { CommunityService } from "./community.service";
import { NotificationModule } from "../notification/notification.module";
import { RedisModule } from "../redis/redis.module";
import { UploadModule } from "../upload/upload.module";
import { BoardModule } from "../board/board.module";
import { DiscordModule } from "../discord/discord.module";
import { NoticeDiscordSyncService } from "./notice-discord-sync.service";

@Module({
  imports: [
    NotificationModule,
    RedisModule,
    UploadModule,
    BoardModule,
    DiscordModule,
  ],
  controllers: [CommunityController],
  providers: [CommunityService, NoticeDiscordSyncService],
  exports: [CommunityService],
})
export class CommunityModule {}
