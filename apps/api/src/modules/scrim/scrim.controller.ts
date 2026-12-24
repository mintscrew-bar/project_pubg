import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import {
  CreateScrimDto,
  ProvisionalDraftPatchDto,
  ProvisionalDraftTeamDto,
  ProvisionalResultDto,
  SubmitRoundResultDto,
} from "./dto";
import { PointRuleDto } from "./dto/create-scrim.dto";
import { ScrimService } from "./scrim.service";
import { ScrimGateway } from "./scrim.gateway";
import { ScrimCollectorService } from "./scrim-collector.service";
import { KillMatchDraftService } from "./kill-match-draft.service";

@Controller("rooms/:roomId/scrim")
@UseGuards(JwtAuthGuard)
export class ScrimController {
  constructor(
    private readonly scrimService: ScrimService,
    private readonly scrimGateway: ScrimGateway,
    private readonly collector: ScrimCollectorService,
    private readonly draft: KillMatchDraftService,
  ) {}

  /** 자동 수집을 쓸 수 있는 상태인지. 화면에서 버튼을 띄울지 판단한다. */
  @Get("collector")
  getCollectorState() {
    return { enabled: this.collector.isEnabled };
  }

  @Get()
  getScrim(@Param("roomId") roomId: string) {
    return this.scrimService.getScrimByRoom(roomId);
  }

  @Post()
  async createScrim(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Body() dto: CreateScrimDto,
  ) {
    const scrim = await this.scrimService.createScrim(userId, roomId, dto);
    this.scrimGateway.broadcastScrimUpdate(roomId, "scrim-created", scrim);
    return scrim;
  }

  /**
   * 팀장 준비 토글.
   *
   * 시간제 킬내기는 팀장이 전원 준비하면 그 순간 제한시간이 돈다.
   * 마지막 사람이 누르는 즉시 시작하므로 방장이 따로 시작을 누르지 않는다.
   */
  @Post("ready")
  async toggleReady(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
  ) {
    const result = await this.scrimService.toggleReady(userId, roomId);
    if (result.started) {
      const scrim = await this.scrimService.getScrimByRoom(roomId);
      this.scrimGateway.broadcastScrimUpdate(roomId, "scrim-started", scrim);
    } else {
      this.scrimGateway.broadcastScrimUpdate(roomId, "scrim-ready", result);
    }
    return result;
  }

  @Post("rounds/:roundNumber/start")
  async startRound(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Param("roundNumber", ParseIntPipe) roundNumber: number,
  ) {
    const round = await this.scrimService.startRound(
      userId,
      roomId,
      roundNumber,
    );
    this.scrimGateway.broadcastScrimUpdate(roomId, "round-started", round);
    return round;
  }

  /**
   * 라운드 결과를 인게임 기록에서 찾아 채운다.
   *
   * 못 찾으면 아무것도 쓰지 않고 이유를 돌려준다 — 애매한 매치를 주워
   * 리더보드에 올리면 사람이 그걸 찾아 고치는 게 더 오래 걸린다.
   */
  @Post("rounds/:roundNumber/collect")
  async collectRound(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Param("roundNumber", ParseIntPipe) roundNumber: number,
  ) {
    const result = await this.collector.collectRound(
      userId,
      roomId,
      roundNumber,
    );
    if (result.matched) {
      const scrim = await this.scrimService.getScrimByRoom(roomId);
      this.scrimGateway.broadcastScrimUpdate(roomId, "round-completed", scrim);
    }
    return result;
  }

  @Post("rounds/:roundNumber/result")
  async submitRoundResult(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Param("roundNumber", ParseIntPipe) roundNumber: number,
    @Body() dto: SubmitRoundResultDto,
  ) {
    const scrim = await this.scrimService.submitRoundResult(
      userId,
      roomId,
      roundNumber,
      dto,
    );
    this.scrimGateway.broadcastScrimUpdate(roomId, "round-completed", scrim);
    return scrim;
  }

  // ── 같이 적는 수기 판 ──────────────────────────────────────────────
  // `provisional/draft` 는 아래 `provisional/:roundNumber` 보다 먼저 선언해야 한다.
  // 뒤에 두면 DELETE provisional/draft 가 :roundNumber 로 잡혀 400 이 난다.

  /** 작성 중인 판과 올린 사람 표시 — 화면이 처음 열릴 때 */
  @Get("provisional/draft")
  getProvisionalDraft(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
  ) {
    return this.draft.getState(userId, roomId);
  }

  /** 한 칸 고치기 — 같은 방 사람 화면에 바로 보인다 */
  @Patch("provisional/draft")
  async patchProvisionalDraft(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Body() dto: ProvisionalDraftPatchDto,
  ) {
    const draft = await this.draft.patch(userId, roomId, dto);
    this.scrimGateway.broadcastScrimUpdate(roomId, "provisional-draft", {
      draft,
    });
    return draft;
  }

  /** 작성 중인 판 비우기 */
  @Delete("provisional/draft")
  async clearProvisionalDraft(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Query("teamId") teamId?: string,
  ) {
    const draft = await this.draft.clear(userId, roomId, teamId || undefined);
    this.scrimGateway.broadcastScrimUpdate(roomId, "provisional-draft", {
      draft,
    });
    return draft;
  }

  /** 올리기 — 작성 중인 판을 점수에 올린다(고치는 중이면 그 판을 고쳐 쓴다) */
  @Post("provisional/draft/submit")
  async submitProvisionalDraft(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Body() dto: ProvisionalDraftTeamDto,
  ) {
    const done = await this.draft.submit(userId, roomId, dto.teamId);
    const scrim = await this.scrimService.getScrimByRoom(roomId);
    this.scrimGateway.broadcastScrimUpdate(roomId, "provisional-draft", {
      draft: done.draft,
      uploaded: { roundNumber: done.roundNumber, ...done.upload },
    });
    this.scrimGateway.broadcastScrimUpdate(roomId, "round-completed", scrim);
    return scrim;
  }

  /** 올린 수기 판 다시 열기 — 올렸던 값이 작성 중인 판에 채워진다 */
  @Post("provisional/:roundNumber/edit")
  async editProvisional(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Param("roundNumber", ParseIntPipe) roundNumber: number,
  ) {
    const draft = await this.draft.startEdit(userId, roomId, roundNumber);
    this.scrimGateway.broadcastScrimUpdate(roomId, "provisional-draft", {
      draft,
    });
    return draft;
  }

  /** 킬내기 수기 결과 — 판이 끝나자마자 팀원(또는 방장)이 적는다 */
  @Post("provisional")
  async addProvisionalResult(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Body() dto: ProvisionalResultDto,
  ) {
    const scrim = await this.scrimService.addProvisionalResult(
      userId,
      roomId,
      dto,
    );
    this.scrimGateway.broadcastScrimUpdate(roomId, "round-completed", scrim);
    return scrim;
  }

  @Delete("provisional/:roundNumber")
  async removeProvisionalResult(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Param("roundNumber", ParseIntPipe) roundNumber: number,
  ) {
    const scrim = await this.scrimService.removeProvisionalResult(
      userId,
      roomId,
      roundNumber,
    );
    this.scrimGateway.broadcastScrimUpdate(roomId, "scrim-updated", scrim);
    return scrim;
  }

  /** 팀장 「마지막 판 끝남」 — 킬내기 제한시간 뒤 */
  @Post("finished")
  async markTeamFinished(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
  ) {
    const scrim = await this.scrimService.markTeamFinished(userId, roomId);
    this.scrimGateway.broadcastScrimUpdate(roomId, "scrim-updated", scrim);
    return scrim;
  }

  @Patch("point-rule")
  async updatePointRule(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
    @Body() rule: PointRuleDto,
  ) {
    const scrim = await this.scrimService.updatePointRule(userId, roomId, rule);
    this.scrimGateway.broadcastScrimUpdate(roomId, "scrim-updated", scrim);
    return scrim;
  }

  @Post("complete")
  async completeScrim(
    @CurrentUser("sub") userId: string,
    @Param("roomId") roomId: string,
  ) {
    const scrim = await this.scrimService.completeScrim(userId, roomId);
    this.scrimGateway.broadcastScrimUpdate(roomId, "scrim-completed", scrim);
    return scrim;
  }
}
