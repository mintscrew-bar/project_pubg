import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { Transform } from "class-transformer";
import {
  GameTitle,
  PubgGameMode,
  PubgPlatform,
  TeamMode,
} from "@nexus/database";
import { IsActiveGameTitle } from "../../../common/dto/active-game-title";

/** 방 목록 조회 쿼리 DTO */
export class ListRoomsQueryDto {
  @IsOptional()
  @IsActiveGameTitle()
  gameTitle?: GameTitle;

  @IsOptional()
  @IsIn(["WAITING", "IN_PROGRESS", "COMPLETED"])
  status?: "WAITING" | "IN_PROGRESS" | "COMPLETED";

  @IsOptional()
  @IsEnum(TeamMode)
  teamMode?: TeamMode;

  /** 스배/카배 필터. 배그 방 목록에서만 의미가 있다. */
  @IsOptional()
  @IsEnum(PubgPlatform)
  pubgPlatform?: PubgPlatform;

  /** 킬내기/배틀로얄/자유 매치 필터 */
  @IsOptional()
  @IsEnum(PubgGameMode)
  pubgGameMode?: PubgGameMode;

  @IsOptional()
  @IsBoolean({ message: "includePrivate는 boolean이어야 합니다." })
  includePrivate?: boolean = false;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;

  @IsOptional()
  @IsIn(["newest", "oldest", "mostPlayers", "leastPlayers"])
  sort?: "newest" | "oldest" | "mostPlayers" | "leastPlayers" = "newest";

  @IsOptional()
  @IsString()
  @MaxLength(64)
  cursor?: string;

  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt({ message: "limit는 정수여야 합니다." })
  @Min(10)
  @Max(50)
  limit?: number = 24;
}

/** 채팅 메시지 조회 쿼리 DTO */
export class ChatMessagesQueryDto {
  @IsOptional()
  @IsInt({ message: "limit는 정수여야 합니다." })
  @Min(1, { message: "limit는 1 이상이어야 합니다." })
  @Max(100, { message: "limit는 100 이하여야 합니다." })
  limit?: number = 50;

  @IsOptional()
  @IsInt({ message: "offset는 정수여야 합니다." })
  @Min(0, { message: "offset는 0 이상이어야 합니다." })
  offset?: number = 0;
}
