import {
  Body,
  Controller,
  NotFoundException,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { Public } from "../auth/decorators/public.decorator";
import { Throttle } from "@nestjs/throttler";
import {
  LookupPubgPlayerDto,
  RegisterPubgAccountDto,
  SearchPubgPlayersQueryDto,
  UpdatePubgScoreDto,
} from "./dto";
import { PubgService } from "./pubg.service";
import { PubgHistoryService } from "./pubg-history.service";
import { PubgRankingService } from "./pubg-ranking.service";
import { PubgSearchService } from "./pubg-search.service";

@Controller("pubg")
@UseGuards(JwtAuthGuard)
export class PubgController {
  constructor(
    private readonly pubgService: PubgService,
    private readonly historyService: PubgHistoryService,
    private readonly rankingService: PubgRankingService,
    private readonly searchService: PubgSearchService,
  ) {}

  @Get("accounts")
  getAccounts(@CurrentUser("sub") userId: string) {
    return this.pubgService.getAccounts(userId);
  }

  /**
   * 등록 전 닉네임 확인. 계정 존재 여부·플레이 플랫폼·중복 등록 여부를 돌려준다.
   * 조회가 PUBG 전역 예산(10 req/분)을 쓰므로 등록과 분리해 한 번만 부르게 한다.
   */
  @Post("accounts/lookup")
  @HttpCode(HttpStatus.OK)
  lookupPlayer(@Body() dto: LookupPubgPlayerDto) {
    return this.pubgService.lookupPlayer(dto.playerName);
  }

  @Post("accounts")
  @HttpCode(HttpStatus.CREATED)
  registerAccount(
    @CurrentUser("sub") userId: string,
    @Body() dto: RegisterPubgAccountDto,
  ) {
    return this.pubgService.registerAccount(userId, dto);
  }

  @Delete("accounts/:id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteAccount(
    @CurrentUser("sub") userId: string,
    @Param("id") accountId: string,
  ) {
    await this.pubgService.deleteAccount(userId, accountId);
  }

  @Patch("accounts/:id/primary")
  setPrimary(
    @CurrentUser("sub") userId: string,
    @Param("id") accountId: string,
  ) {
    return this.pubgService.setPrimary(userId, accountId);
  }

  /**
   * 배그 랭킹.
   *
   * 로그인 없이도 봐야 하는 공개 화면이라 인증을 걸지 않는다.
   * (컨트롤러 전체에 걸린 가드를 이 경로에서만 푼다.)
   */
  @Public()
  @Get("ranking")
  getRanking(
    @Query("page") page?: string,
    @Query("limit") limit?: string,
    @Query("q") q?: string,
  ) {
    const parsedPage = Math.max(1, Number(page) || 1);
    const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 50));
    // 닉네임 검색어 — 롤 랭킹과 같은 30자 상한. 배열로 들어오면(?q=a&q=b) 무시한다.
    const search = typeof q === "string" ? q.trim().slice(0, 30) : undefined;
    return this.rankingService.getRanking(
      parsedPage,
      parsedLimit,
      search || undefined,
    );
  }

  /**
   * 배그 내전 기록 검색 — 닉네임 또는 PUBG 닉네임으로 NEXUS 유저를 찾는다.
   * PUBG API 를 부르지 않는다(앱 전체 10 req/분 예산을 쓰지 않는다). 로그인한 사용자만.
   */
  @Get("search")
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  searchPlayers(@Query() query: SearchPubgPlayersQueryDto) {
    return this.searchService.searchPlayers(query.q, query.limit);
  }

  /**
   * 배그 전적 — 스크림 참가 이력과 킬내기 결과를 시간순으로 섞어 돌려준다.
   * 남의 전적은 그 사람이 공개했을 때만(`showMatchHistory`).
   */
  @Get("history/:userId")
  async getUserHistory(
    @CurrentUser("sub") requesterId: string,
    @Param("userId") userId: string,
  ) {
    await this.historyService.assertHistoryVisible(requesterId, userId);
    // 공식 시즌 통계(평균 딜량·KDA·생존 시간)를 같이 싣는다. 호버 프로필·프로필·
    // 전적이 모두 이 응답을 쓰므로 여기 한 곳에 붙이면 세 화면에 다 나간다.
    const [history, season] = await Promise.all([
      this.historyService.getUserHistory(userId),
      this.pubgService.getSeasonStatsSnapshot(userId),
    ]);
    return { ...history, season };
  }

  /** 공식 PUBG 랭크 스냅샷 갱신. NEXUS 편성 등급과 다른 값이다. */
  @Post("accounts/:id/rank-sync")
  syncRank(@CurrentUser("sub") userId: string, @Param("id") accountId: string) {
    return this.pubgService.refreshRankSnapshot(userId, accountId);
  }

  /**
   * 편성 점수 자동 산정.
   *
   * 본인이 넣은 점수나 운영자 보정은 덮지 않는다 —
   * 사람이 판단한 값을 기계가 조용히 지우면 왜 바뀌었는지 아무도 모른다.
   */
  @Post("accounts/:id/recompute-balance")
  async recomputeBalance(
    @CurrentUser("sub") userId: string,
    @Param("id") accountId: string,
  ) {
    // 본인 계정인지 먼저 확인한다(getAccounts 와 같은 소유 검사).
    const accounts = await this.pubgService.getAccounts(userId);
    if (!accounts.some((account) => account.id === accountId)) {
      throw new NotFoundException("PUBG 계정을 찾을 수 없습니다.");
    }
    // 본인이 직접 누른 것이므로 본인 신고 값은 자동 값으로 되돌린다(운영자 보정은 그대로).
    return this.pubgService.recomputeBalanceScore(accountId, {
      overrideSelf: true,
    });
  }

  /**
   * 편성 등급 변경 이력.
   *
   * 본인 계정만 본다. 마지막 상태만 남기면 왜 이 등급이 됐는지 되짚을 수 없다.
   */
  @Get("accounts/:id/tier-history")
  async getTierHistory(
    @CurrentUser("sub") userId: string,
    @Param("id") accountId: string,
  ) {
    const accounts = await this.pubgService.getAccounts(userId);
    if (!accounts.some((account) => account.id === accountId)) {
      throw new NotFoundException("PUBG 계정을 찾을 수 없습니다.");
    }
    return this.pubgService.getTierHistory(accountId);
  }

  @Patch("accounts/:id/score")
  updateScore(
    @CurrentUser("sub") userId: string,
    @Param("id") accountId: string,
    @Body() dto: UpdatePubgScoreDto,
  ) {
    return this.pubgService.updateScore(userId, accountId, dto);
  }
}
