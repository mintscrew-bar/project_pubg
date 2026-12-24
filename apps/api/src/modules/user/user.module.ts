import { Module } from "@nestjs/common";
import { UserController } from "./user.controller";
import { UserService } from "./user.service";
import { UserSettingsService } from "./user-settings.service";
import { UploadModule } from "../upload/upload.module";
import { DiscordModule } from "../discord/discord.module";
import { ReputationModule } from "../reputation/reputation.module";
import { StreamerModule } from "../streamer/streamer.module";

@Module({
  // StreamerModule — 숲 채널을 등록하자마자 인증 처리하는 데 쓴다(UserModule 을 되가져오지 않아 순환 없음)
  imports: [UploadModule, DiscordModule, ReputationModule, StreamerModule],
  controllers: [UserController],
  providers: [UserService, UserSettingsService],
  exports: [UserService, UserSettingsService],
})
export class UserModule {}
