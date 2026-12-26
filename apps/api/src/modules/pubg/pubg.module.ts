import { Module } from "@nestjs/common";
import { DiscordModule } from "../discord/discord.module";
import { DiscordBotService } from "../discord/discord-bot.service";
import { PubgController } from "./pubg.controller";
import { PubgAdminController } from "./pubg-admin.controller";
import { PubgService } from "./pubg.service";
import { PubgApiService } from "./pubg-api.service";
import { PubgRateLimiterService } from "./pubg-rate-limiter.service";
import { PubgHistoryService } from "./pubg-history.service";
import { PubgRankingService } from "./pubg-ranking.service";
import { PubgSearchService } from "./pubg-search.service";

import { PubgEvalService } from "./pubg-eval.service";
import { PubgCardService } from "./pubg-card.service";
@Module({
  imports: [DiscordModule],
  controllers: [PubgController, PubgAdminController],
  providers: [
    PubgService,
    PubgApiService,
    PubgRateLimiterService,
    PubgHistoryService,
    PubgRankingService,
    PubgSearchService,
    PubgEvalService,
    PubgCardService,
    // 봇이 꺼져 있어도 결과 보고는 되어야 해서 선택 의존으로 넣는다.
    { provide: "DISCORD_BOT_SERVICE", useExisting: DiscordBotService },
  ],
  // 결과 수집(Phase 5)과 로비가 계정·매치 조회를 함께 쓴다.
  exports: [
    PubgService,
    PubgApiService,
    PubgHistoryService,
    PubgRankingService,
  ],
})
export class PubgModule {}
