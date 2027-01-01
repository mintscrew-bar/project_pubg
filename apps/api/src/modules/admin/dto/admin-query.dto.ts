import { AdminAction, GameTitle, MatchStatus, UserRole } from "@nexus/database";
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";
import { IsActiveGameTitle } from "../../../common/dto/active-game-title";

// 공통 관리자 목록 페이지네이션
/**
 * 게임 필터.
 *
 * 롤·배그는 방도 클랜도 완전히 다른 집단이라 섞어 보면 운영 판단이 틀린다.
 * 비우면 전체를 본다 — 관리자는 "둘 다" 를 봐야 할 때가 있다.
 */
export class AdminGameQueryDto {
  @IsOptional()
  @IsActiveGameTitle({ message: "gameTitle은 PUBG여야 합니다." })
  gameTitle?: GameTitle;
}

export class AdminPageQueryDto extends AdminGameQueryDto {
  @IsOptional()
  @IsInt({ message: "page는 정수여야 합니다." })
  @Min(1, { message: "page는 1 이상이어야 합니다." })
  page: number = 1;

  @IsOptional()
  @IsInt({ message: "limit는 정수여야 합니다." })
  @Min(1, { message: "limit는 1 이상이어야 합니다." })
  @Max(100, { message: "limit는 100 이하여야 합니다." })
  limit: number = 20;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(["users", "bots", "all"], {
    message: "kind는 users, bots, all 중 하나여야 합니다.",
  })
  kind?: "users" | "bots" | "all";

  @IsOptional()
  @IsEnum(UserRole, { message: "유효한 권한 값을 선택해주세요." })
  role?: UserRole;

  /** 배그 대표 계정의 편성 등급으로 추리기 — "1"~"10"(10=배린이), "none"=등급 산정 전 */
  @IsOptional()
  @IsIn(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "none"], {
    message: "pubgTier가 유효하지 않습니다.",
  })
  pubgTier?: string;

  @IsOptional()
  @IsIn(
    [
      "normal",
      "banned",
      "restricted",
      "reported",
      "streamer",
      "no-riot",
      "hidden-riot",
    ],
    { message: "statusFilter가 유효하지 않습니다." },
  )
  statusFilter?:
    | "normal"
    | "banned"
    | "restricted"
    | "reported"
    | "streamer"
    | "no-riot"
    | "hidden-riot";

  @IsOptional()
  @IsIn(["online", "offline", "away"], {
    message: "presence가 유효하지 않습니다.",
  })
  presence?: "online" | "offline" | "away";
}

// 신고 목록 조회
export class AdminReportsQueryDto extends AdminPageQueryDto {
  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  category?: string;
}

// 채팅 로그 조회
export class AdminChatLogsQueryDto {
  @IsOptional()
  @IsInt({ message: "page는 정수여야 합니다." })
  @Min(1, { message: "page는 1 이상이어야 합니다." })
  page: number = 1;

  @IsOptional()
  @IsInt({ message: "limit는 정수여야 합니다." })
  @Min(1, { message: "limit는 1 이상이어야 합니다." })
  @Max(100, { message: "limit는 100 이하여야 합니다." })
  limit: number = 50;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  roomName?: string;

  @IsOptional()
  @IsString()
  userId?: string;

  @IsOptional()
  @IsString()
  search?: string;
}

// 방 목록 조회
export class AdminRoomsQueryDto extends AdminGameQueryDto {
  @IsOptional()
  @IsInt({ message: "page는 정수여야 합니다." })
  @Min(1, { message: "page는 1 이상이어야 합니다." })
  page: number = 1;

  @IsOptional()
  @IsInt({ message: "limit는 정수여야 합니다." })
  @Min(1, { message: "limit는 1 이상이어야 합니다." })
  @Max(100, { message: "limit는 100 이하여야 합니다." })
  limit: number = 20;

  @IsOptional()
  @IsString()
  status?: string;
}

// 이의 제기 목록 조회
export class AdminAppealsQueryDto extends AdminRoomsQueryDto {}

// 실제 진행된 내전(내부 토너먼트) 매치 목록 조회.
// 외부 랭크 인제스트 매치는 제외하고 isInternal=true인 내전만 다룬다.
export class AdminInternalMatchesQueryDto {
  @IsOptional()
  @IsInt({ message: "page는 정수여야 합니다." })
  @Min(1, { message: "page는 1 이상이어야 합니다." })
  page: number = 1;

  @IsOptional()
  @IsInt({ message: "limit는 정수여야 합니다." })
  @Min(1, { message: "limit는 1 이상이어야 합니다." })
  @Max(100, { message: "limit는 100 이하여야 합니다." })
  limit: number = 20;

  @IsOptional()
  @IsEnum(MatchStatus, { message: "유효한 매치 상태를 선택해주세요." })
  status?: MatchStatus;

  // "collected" = Riot 전적 수집 완료, "pending" = 미수집
  @IsOptional()
  @IsIn(["collected", "pending"], {
    message: "collected는 collected, pending 중 하나여야 합니다.",
  })
  collected?: "collected" | "pending";

  // 방 이름 / 호스트 닉네임 부분 검색
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

// 특정 유저(단일/다중) 개인 메시지·공지 발송
export class SendUserMessageDto {
  @IsArray({ message: "userIds는 배열이어야 합니다." })
  @ArrayNotEmpty({ message: "대상 유저를 1명 이상 선택해주세요." })
  @ArrayMaxSize(200, { message: "한 번에 최대 200명까지 발송할 수 있습니다." })
  @IsString({ each: true })
  userIds!: string[];

  @IsIn(["dm", "notification"], {
    message: "mode는 dm 또는 notification이어야 합니다.",
  })
  mode!: "dm" | "notification";

  // 공지(알림) 모드에서만 제목이 필요하다.
  @ValidateIf((o) => o.mode === "notification")
  @IsString()
  @MinLength(1, { message: "공지 제목을 입력해주세요." })
  @MaxLength(100, { message: "제목은 100자 이하여야 합니다." })
  title?: string;

  @IsString()
  @MinLength(1, { message: "내용을 입력해주세요." })
  @MaxLength(2000, { message: "내용은 2000자 이하여야 합니다." })
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  link?: string;
}

export class AdminRecomputeStatsQueryDto {
  @IsOptional()
  @IsString()
  userId?: string;

  @IsOptional()
  @IsString()
  puuid?: string;
}

// 배그 스크림 목록 조회.
// 롤 내전(`Match`)과 달리 라운드·포인트 구조라 별도 모델(`Scrim`)이다.
export class AdminScrimsQueryDto {
  @IsOptional()
  @IsInt({ message: "page는 정수여야 합니다." })
  @Min(1, { message: "page는 1 이상이어야 합니다." })
  page: number = 1;

  @IsOptional()
  @IsInt({ message: "limit는 정수여야 합니다." })
  @Min(1, { message: "limit는 1 이상이어야 합니다." })
  @Max(100, { message: "limit는 100 이하여야 합니다." })
  limit: number = 20;

  @IsOptional()
  @IsIn(["PENDING", "IN_PROGRESS", "COMPLETED", "CANCELLED"], {
    message: "유효한 스크림 상태를 선택해주세요.",
  })
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;
}

/** 방 깔때기 조회 — 게임과 기간(일) */
export class AdminRoomFunnelQueryDto extends AdminGameQueryDto {
  @IsOptional()
  @IsInt({ message: "days는 정수여야 합니다." })
  @Min(1, { message: "days는 1 이상이어야 합니다." })
  @Max(90, { message: "days는 90 이하여야 합니다." })
  days: number = 30;
}

/** 일별 지표 시계열 — 범위와 기간(일) */
export class AdminStatsSeriesQueryDto {
  @IsOptional()
  // 롤은 이 서비스에 없다 — 범위로 고를 수 없다 (타입은 다음 단계에서 좁힌다)
  @IsIn(["ALL", "PUBG"], {
    message: "scope는 ALL, PUBG 중 하나여야 합니다.",
  })
  scope: "ALL" | "LOL" | "PUBG" = "ALL";

  @IsOptional()
  @IsInt({ message: "days는 정수여야 합니다." })
  @Min(1, { message: "days는 1 이상이어야 합니다." })
  @Max(365, { message: "days는 365 이하여야 합니다." })
  days: number = 30;
}

/** 관리 기록(감사 로그) 조회 */
export class AdminAuditLogsQueryDto {
  @IsOptional()
  @IsInt({ message: "page는 정수여야 합니다." })
  @Min(1, { message: "page는 1 이상이어야 합니다." })
  page: number = 1;

  @IsOptional()
  @IsInt({ message: "limit는 정수여야 합니다." })
  @Min(1, { message: "limit는 1 이상이어야 합니다." })
  @Max(100, { message: "limit는 100 이하여야 합니다." })
  limit: number = 50;

  @IsOptional()
  @IsEnum(AdminAction, { message: "유효한 관리 작업을 선택해주세요." })
  action?: AdminAction;

  @IsOptional()
  @IsString()
  adminId?: string;

  @IsOptional()
  @IsString()
  targetType?: string;

  /** 이 시각 이후 (ISO) */
  @IsOptional()
  @IsDateString({}, { message: "from은 ISO 날짜여야 합니다." })
  from?: string;

  /** 이 시각 이전 (ISO) */
  @IsOptional()
  @IsDateString({}, { message: "to는 ISO 날짜여야 합니다." })
  to?: string;
}
