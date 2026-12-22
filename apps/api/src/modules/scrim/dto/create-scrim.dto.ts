import { Type } from "class-transformer";
import { KeepRaw } from "../../../common/keep-raw.decorator";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from "class-validator";

/** 포인트 규칙표. 대회마다 달라서 방마다 고칠 수 있게 받는다. */
export class PointRuleDto {
  @IsOptional()
  @IsNumber()
  @Min(-1000)
  @Max(1000)
  deathPoints?: number;
  /** 순위별 포인트. `[0]` 이 1위. 표에 없는 등수는 0점이다. */
  @IsArray()
  @ArrayMaxSize(100)
  @IsNumber({}, { each: true })
  @Min(0, { each: true })
  @Max(1000, { each: true })
  placementPoints: number[];

  @IsNumber()
  @Min(0)
  @Max(1000)
  killPoints: number;

  /** 맵별 치킨 점수(PUBG mapName → 점수) — 벽킬내기 「사녹 +10」. 값 범위는 서비스의 isValidPointRule 이 본다 */
  @IsOptional()
  @IsObject()
  chickenPointsByMap?: Record<string, number>;

  /** 사람별 사망 감점(유저 ID → 점수) — 벽킬내기 밸런스 −3/−2/−1 */
  @IsOptional()
  @IsObject()
  deathPointsByUser?: Record<string, number>;

  /** 개인 생존 10명 안에서 죽으면 감점 없음 */
  @KeepRaw()
  @IsOptional()
  @IsBoolean()
  top10SurvivorNoDeathPenalty?: boolean;
}

export class CreateScrimDto {
  /** 예정 라운드 수. 실제 진행 수는 라운드 기록으로 센다. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  totalRounds?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => PointRuleDto)
  pointRule?: PointRuleDto;
}
