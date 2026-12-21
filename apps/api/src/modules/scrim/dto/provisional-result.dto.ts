import { IsInt, IsOptional, IsString, Max, Min } from "class-validator";

/**
 * 킬내기 수기 결과 — 판이 끝나자마자 팀이 직접 적는 순위·킬·사망.
 *
 * PUBG 공개 API 는 판이 끝나고 10~15분 뒤에야 기록을 내준다. 그동안 점수가
 * 멈춰 있지 않게 임시로 먼저 올리고, 진짜 기록이 들어오면 그 값으로 바꾼다.
 */
export class ProvisionalResultDto {
  /** 대신 적을 팀. 방장만 다른 팀을 고를 수 있다. 비우면 내 팀 */
  @IsOptional()
  @IsString()
  teamId?: string;

  /** 순위 (1이 치킨) */
  @IsInt()
  @Min(1)
  @Max(100)
  placement!: number;

  @IsInt()
  @Min(0)
  @Max(100)
  kills!: number;

  /** 죽은 팀원 수 (스쿼드 0~4) */
  @IsInt()
  @Min(0)
  @Max(4)
  deaths!: number;
}
