import { IsInt, Max, Min } from "class-validator";
import { KILL_MATCH_EXTEND_MINUTES } from "@nexus/types";

/** 진행 중인 킬내기 연장 — 몇 분 늘릴지 */
export class ExtendKillMatchDto {
  @IsInt()
  @Min(KILL_MATCH_EXTEND_MINUTES.min)
  @Max(KILL_MATCH_EXTEND_MINUTES.max)
  minutes: number;
}
