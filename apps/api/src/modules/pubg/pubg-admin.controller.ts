import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  IsBoolean,
  IsInt,
  Max,
  Min,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { UserRole } from "@nexus/database";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { Roles } from "../auth/decorators/roles.decorator";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { SetPubgTierDto } from "./dto";
import { PubgService } from "./pubg.service";
import { PubgCardService } from "./pubg-card.service";

/** 본인 신고 확인 — 승인하면 신고 점수가 등급이 된다. */
class ResolvePubgClaimDto {
  @IsBoolean()
  approve!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

/** 운영자 보정 — 묶음(교전·팀 기여·생존·결과)별 ±점수와 태도. 범위는 서비스에서 자른다 */
class SetPubgAdjustmentsDto {
  @IsObject()
  adjustments!: Record<string, number>;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

/** 6각형 능력치의 운영·소통 — 0~100 정수. null 이면 비운다 */
class SetPubgAbilitiesDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  ops?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  comms?: number | null;
}

/**
 * 운영자용 PUBG 편성 등급 조작.
 *
 * 자동 산정(`recomputeBalanceScore`)은 사람이 손으로 넣은 값을 덮지 않는다.
 * 자동이 명백히 틀렸을 때 사람이 개입하는 경로가 여기다 — 사유를 함께 남긴다.
 */
@Controller("admin/pubg")
@UseGuards(JwtAuthGuard, RolesGuard)
export class PubgAdminController {
  constructor(
    private readonly pubgService: PubgService,
    private readonly cardService: PubgCardService,
  ) {}

  /** 티어표(운영자용) — 편성 점수까지 실린다 */
  @Get("tier-table")
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  getTierTable() {
    return this.cardService.getCards({ staff: true });
  }

  @Patch("accounts/:id/tier")
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  setTier(
    @CurrentUser("sub") adminId: string,
    @Param("id") accountId: string,
    @Body() dto: SetPubgTierDto,
  ) {
    return this.pubgService.setTierByAdmin(
      adminId,
      accountId,
      dto.tier,
      dto.note,
      dto.band,
    );
  }

  /** 자동 산정과 2단계 이상 벌어져 확인을 기다리는 본인 신고 목록 */
  @Get("claims")
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  listClaims() {
    return this.pubgService.listPendingClaims();
  }

  @Patch("accounts/:id/claim")
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  resolveClaim(
    @CurrentUser("sub") adminId: string,
    @Param("id") accountId: string,
    @Body() dto: ResolvePubgClaimDto,
  ) {
    return this.pubgService.resolveClaimByAdmin(
      adminId,
      accountId,
      dto.approve,
      dto.note,
    );
  }

  /** 등급 평가 목록 — 세부 항목·감점·보정을 지금 기록으로 계산해 보여준다 */
  @Get("evaluations")
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  listEvaluations() {
    return this.pubgService.listEvaluations();
  }

  /** 운영자 보정 저장. 등급은 바꾸지 않는다 */
  @Patch("accounts/:id/adjustments")
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  setAdjustments(
    @CurrentUser("sub") adminId: string,
    @Param("id") accountId: string,
    @Body() dto: SetPubgAdjustmentsDto,
  ) {
    return this.pubgService.setBalanceAdjustments(
      adminId,
      accountId,
      dto.adjustments,
      dto.note,
    );
  }

  /** 6각형 능력치의 운영·소통 저장(0~100, 비우면 평가 없음). 등급·편성 점수는 바꾸지 않는다 */
  @Patch("accounts/:id/abilities")
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  setAbilities(
    @Param("id") accountId: string,
    @Body() dto: SetPubgAbilitiesDto,
  ) {
    return this.cardService.setAbilityRatings(accountId, dto);
  }

  /** 평가 결과를 등급에 적용 */
  @Post("accounts/:id/apply-evaluation")
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  applyEvaluation(
    @CurrentUser("sub") adminId: string,
    @Param("id") accountId: string,
  ) {
    return this.pubgService.applyEvaluation(adminId, accountId);
  }

  /** 세부 스탯이 비어 있는 이전 판을 PUBG 에서 다시 받아 채운다 */
  @Post("backfill-round-details")
  @Roles(UserRole.ADMIN)
  backfillRoundDetails() {
    return this.pubgService.backfillRoundDetails();
  }

  @Get("accounts/:id/tier-history")
  @Roles(UserRole.ADMIN, UserRole.MODERATOR)
  getTierHistory(@Param("id") accountId: string) {
    return this.pubgService.getTierHistory(accountId);
  }
}
