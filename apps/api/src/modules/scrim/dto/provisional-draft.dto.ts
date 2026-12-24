import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from "class-validator";
import { KeepRaw } from "../../../common/keep-raw.decorator";

/**
 * 같이 적는 수기 판의 한 칸 고치기 — 순위 하나 또는 팀원 한 줄.
 *
 * 한 번에 한 칸만 보낸다. 표 전체를 보내면 두 사람이 동시에 다른 줄을 고칠 때
 * 늦게 도착한 쪽이 남의 줄을 옛 값으로 덮어쓴다.
 */
export class ProvisionalDraftPatchDto {
  /** 대신 적을 팀. 방장만 다른 팀을 고를 수 있다. 비우면 내 팀 */
  @IsOptional()
  @IsString()
  teamId?: string;

  /** 팀 순위 (1이 치킨) */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  placement?: number;

  /** 순위 칸을 비운다 */
  @KeepRaw()
  @IsOptional()
  @IsBoolean()
  clearPlacement?: boolean;

  /** 고칠 팀원 줄 — 그 팀 팀원이어야 한다 */
  @IsOptional()
  @IsString()
  playerUserId?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(99)
  kills?: number;

  @KeepRaw()
  @IsOptional()
  @IsBoolean()
  died?: boolean;
}

/** 올리기·비우기 — 어느 팀 판인지만 받는다 */
export class ProvisionalDraftTeamDto {
  @IsOptional()
  @IsString()
  teamId?: string;
}
