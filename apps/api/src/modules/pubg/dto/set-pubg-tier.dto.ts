import { PUBG_TIER_BANDS, PUBG_TIERS } from "@nexus/types";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

/**
 * 운영자 편성 등급 보정.
 *
 * 자동 산정이 사람 눈에 명백히 틀린 경우를 위한 경로다.
 * 사유를 남기게 해서 "누가 왜 올렸는지"가 기록에 남는다.
 */
export class SetPubgTierDto {
  /** 1티어가 가장 높고 "10"이 배린이다. 자동 산정과 같은 눈금을 쓴다. */
  @IsIn([...PUBG_TIERS])
  tier: string;

  /** 등급 안 구간(상·중·하). 안 보내면 편성 점수로 정한다 */
  @IsOptional()
  @IsIn([...PUBG_TIER_BANDS])
  band?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}
