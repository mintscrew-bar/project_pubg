import { Module, OnModuleInit, forwardRef } from "@nestjs/common";
import { RoomController } from "./room.controller";
import { RoomNudgeController } from "./room-nudge.controller";
import { RoomNudgeService } from "./room-nudge.service";
import { RoomInviteController } from "./room-invite.controller";
import { RoomInviteService } from "./room-invite.service";
import { RoomService } from "./room.service";
import { RoomGateway } from "./room.gateway";
import { SnakeDraftService } from "./snake-draft.service";
import { SnakeDraftGateway } from "./snake-draft.gateway";
import { AuthModule } from "../auth/auth.module";
import { AuctionModule } from "../auction/auction.module";
import { RoleSelectionModule } from "../role-selection/role-selection.module";
import { MatchModule } from "../match/match.module";
import { DiscordModule } from "../discord/discord.module";
import { DiscordBotService } from "../discord/discord-bot.service";
import { DiscordVoiceService } from "../discord/discord-voice.service";
import { StreamerModule } from "../streamer/streamer.module";
import { StatsModule } from "../stats/stats.module";
import { NotificationModule } from "../notification/notification.module";
import { ScrimModule } from "../scrim/scrim.module";

@Module({
  imports: [
    AuthModule,
    forwardRef(() => AuctionModule),
    forwardRef(() => RoleSelectionModule),
    forwardRef(() => MatchModule),
    DiscordModule,
    StreamerModule,
    StatsModule,
    // 친구 내전 초대는 알림 소켓으로 전달한다(RoomInviteService).
    NotificationModule,
    // 내전 중단을 스크림 화면에 알린다(ScrimGateway)
    ScrimModule,
  ],
  controllers: [RoomController, RoomNudgeController, RoomInviteController],
  providers: [
    RoomService,
    RoomNudgeService,
    RoomInviteService,
    RoomGateway,
    SnakeDraftService,
    SnakeDraftGateway,
    {
      provide: "DISCORD_BOT_SERVICE",
      useExisting: DiscordBotService,
    },
    {
      provide: "DISCORD_VOICE_SERVICE",
      useExisting: DiscordVoiceService,
    },
  ],
  exports: [RoomService, RoomGateway, SnakeDraftService, SnakeDraftGateway],
})
export class RoomModule implements OnModuleInit {
  constructor(
    private readonly roomService: RoomService,
    private readonly roomGateway: RoomGateway,
    private readonly discordBotService: DiscordBotService,
  ) {}

  onModuleInit() {
    // 디스코드 모집 공지의 "참가하기" 버튼이 방 참가를 실행할 수 있게 연결한다.
    // RoomModule이 DiscordModule을 임포트하므로 반대 방향 임포트는 순환이 된다.
    // 봇이 이미 쓰는 세터 주입 방식(setVoiceService)과 같은 형태로 배선한다.
    //
    // 참가는 RoomService 로 하되, 끝난 뒤 로비 소켓에도 알린다 — 예전엔 DB 참가만 되고
    // 로비에 있던 사람들 목록에는 새로고침 전까지 안 보였다(REST 참가와 같은 처리).
    this.discordBotService.setRoomJoiner({
      joinRoom: async (userId, dto) => {
        const room: any = await this.roomService.joinRoom(userId, dto);
        await this.roomGateway.finalizeAtomicRoomSwitch(
          userId,
          undefined,
          room?.switchedFromRoomIds ?? [],
        );
        this.roomGateway.announceExternalJoin(userId, room);
        return room;
      },
      createRoom: (hostId, dto) => this.roomService.createRoom(hostId, dto),
    });
  }
}
