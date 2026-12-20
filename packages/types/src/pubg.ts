/**
 * 배틀그라운드 전용 설정.
 *
 * 롤과 달리 "경기 모드"와 "팀 구성 방식"이 별개다.
 * 모드는 경기 규칙(시간제 킬내기 / 판수제 배틀로얄)이고,
 * 팀 구성은 참가자를 팀에 넣는 방법(경매·스네이크·수동)이다.
 */

import {
  DEFAULT_GAME,
  GAMES,
  type GameTeamMode,
  type GameTitle,
} from "./games";

/** 배그를 어느 플랫폼에서 하는가. Prisma `PubgPlatform` 과 값이 일치해야 한다. */
export type PubgPlatform = "STEAM" | "KAKAO";

export const PUBG_PLATFORMS: readonly PubgPlatform[] = [
  "STEAM",
  "KAKAO",
] as const;

/** 스팀 배그 = 스배, 카카오 배그 = 카배. 커뮤니티에서 쓰는 줄임말 그대로 쓴다. */
export const PUBG_PLATFORM_LABELS: Record<
  PubgPlatform,
  { short: string; long: string }
> = {
  STEAM: { short: "스배", long: "스팀 배그" },
  KAKAO: { short: "카배", long: "카카오 배그" },
};

/** 배그 경기 모드. Prisma `PubgGameMode` 와 값이 일치해야 한다. */
export type PubgGameMode = "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH";

/** 목록 순서가 곧 화면 노출 순서다. 킬내기가 가장 많이 열리는 형식이다. */
export const PUBG_GAME_MODES: readonly PubgGameMode[] = [
  "KILL_MATCH",
  "BATTLE_ROYALE",
  "FREE_MATCH",
] as const;

export interface PubgGameModeDefinition {
  mode: PubgGameMode;
  label: string;
  description: string;
  /** 이 모드에서 고를 수 있는 정원. 4인 스쿼드 기준이다. */
  roomSizes: readonly number[];
  /**
   * 결과를 가리는 방식.
   * - `BRACKET` 2팀 승패 → 기존 Match/MatchSeries 재사용
   * - `POINT_LEADERBOARD` 다팀 라운드 누적 → Scrim 계열
   * - `NONE` 결과를 남기지 않는다
   */
  resultShape: "BRACKET" | "POINT_LEADERBOARD" | "NONE";
  teamModes: readonly GameTeamMode[];
  /**
   * 지금 새 방을 열 수 있는 모드인지.
   *
   * 값을 지우지 않고 플래그로 막는다 — 이미 이 모드로 만들어진 방과 기록이
   * 값을 읽어야 하고, `PubgGameMode` enum 에서 빼면 그 행들이 깨진다.
   */
  selectable: boolean;
}

/**
 * 킬내기와 배틀로얄 모두 4인 스쿼드 단위다.
 * 배틀로얄은 4팀부터 — 2~3팀으로는 순위 점수가 의미를 잃는다.
 * 자유 매치는 방장이 알아서 굴리는 방이라 결과를 남기지 않는다.
 */
const MODE_DEFINITIONS: Record<PubgGameMode, PubgGameModeDefinition> = {
  BATTLE_ROYALE: {
    mode: "BATTLE_ROYALE",
    label: "배틀로얄 내전",
    description:
      "여러 팀이 한 매치에 들어가 라운드를 반복하고 순위·킬 포인트를 누적합니다.",
    // 8팀(32명)부터 인게임 정원 한계인 25팀(100명)까지.
    // 4팀(16명)으로는 순위 점수가 몇 판만에 굳어 리더보드가 의미를 잃는다.
    roomSizes: [32, 40, 48, 64, 80, 100],
    resultShape: "POINT_LEADERBOARD",
    teamModes: ["AUCTION", "SNAKE_DRAFT", "AUTO_BALANCE", "MANUAL_TEAM"],
    selectable: true,
  },
  KILL_MATCH: {
    mode: "KILL_MATCH",
    label: "킬내기",
    description:
      "스쿼드(듀오·3인도 가능)로 제한시간 동안 플레이합니다. 시간 안에 시작한 경기의 킬 +1 · 사망 −3 · 치킨 +8을 누적합니다.",
    // 4인 스쿼드 2~4팀.
    roomSizes: [8, 12, 16],
    resultShape: "POINT_LEADERBOARD",
    teamModes: ["AUCTION", "SNAKE_DRAFT", "AUTO_BALANCE", "MANUAL_TEAM"],
    selectable: true,
  },
  /**
   * 자유 매치는 지금 열 수 없다(`selectable: false`).
   *
   * 결과를 남기지 않는 방이라 팀 확정 뒤 갈 곳이 없다 — 대진표로 보내면
   * 대진표는 2~8팀만 만들 수 있어 12팀(48명)부터 시작 자체가 막히고,
   * 스크림으로 보내면 "전적에 안 남긴다"는 정의가 무너진다.
   * 진행 방식을 정하기 전까지는 목록에서 뺀다.
   */
  FREE_MATCH: {
    mode: "FREE_MATCH",
    label: "자유 매치",
    description:
      "팀만 나누고 진행은 방에서 알아서 합니다. 전적에 남기지 않습니다.",
    roomSizes: [8, 16, 32, 48, 64, 80, 100],
    resultShape: "NONE",
    teamModes: ["MANUAL_TEAM"],
    selectable: false,
  },
};

/**
 * 기본 모드.
 *
 * 기본 모드는 8명부터 시작할 수 있는 시간제 킬내기다.
 */
export const DEFAULT_PUBG_GAME_MODE: PubgGameMode = "KILL_MATCH";

/**
 * 킬내기 진행시간(분) 범위와 기본값.
 *
 * 전에는 생성 화면(30~240 선택지)·설정 창(10~360)·서버 DTO·안내 문구가 각자
 * 숫자를 들고 있어 화면마다 고를 수 있는 값이 달랐다. 전부 여기서 읽는다.
 */
export const KILL_MATCH_DURATION_MINUTES = {
  min: 10,
  max: 360,
  default: 60,
} as const;

/**
 * 킬내기 목표 점수 범위.
 *
 * 실제 방송 킬내기는 "정해진 시간 동안 누가 더 많이"보다 "목표 점수를 누가
 * 먼저 채우나"가 기본이다(에펨코리아 킬내기 설명글 기준). 목표를 정하면 먼저
 * 넘긴 팀이 그 판이 끝난 시각에 이기고, 진행시간은 아무도 못 채웠을 때의 상한이 된다.
 * 비워 두면(null) 예전처럼 시간이 끝났을 때 총점으로 가른다.
 */
export const KILL_MATCH_TARGET_SCORE = { min: 5, max: 500 } as const;

/** 생성 화면 목표 점수 선택지. 0 은 "목표 없음(시간제)". */
export const KILL_MATCH_TARGET_PRESETS: readonly number[] = [
  0, 20, 30, 40, 50, 70, 100,
];

/** 생성 화면에서 고르기 쉽게 내놓는 진행시간 선택지. 범위 끝(10·360)을 포함한다. */
export const KILL_MATCH_DURATION_PRESETS: readonly number[] = [
  10, 20, 30, 45, 60, 90, 120, 180, 240, 300, 360,
];

/**
 * 진행 중인 킬내기 연장 폭(분). 한 번에 이만큼까지 늘릴 수 있고,
 * 늘린 뒤 전체 진행시간은 KILL_MATCH_DURATION_MINUTES.max 를 넘을 수 없다.
 */
export const KILL_MATCH_EXTEND_MINUTES = { min: 5, max: 60 } as const;

/** 연장 버튼 선택지 */
export const KILL_MATCH_EXTEND_PRESETS: readonly number[] = [10, 20, 30];

/** 배틀로얄 총 경기 수 범위와 기본값. */
export const BATTLE_ROYALE_ROUNDS = { min: 1, max: 20, default: 3 } as const;

/** 진행시간을 "1시간 30분"처럼 읽기 쉽게 바꾼다. */
export function formatKillMatchDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}분`;
  return rest === 0 ? `${hours}시간` : `${hours}시간 ${rest}분`;
}

export function getPubgGameMode(mode: PubgGameMode): PubgGameModeDefinition {
  return MODE_DEFINITIONS[mode];
}

/** 지금 새 방을 열 수 있는 모드만. 화면·봇의 선택지는 전부 이걸 쓴다. */
export function pubgGameModes(): PubgGameModeDefinition[] {
  return PUBG_GAME_MODES.map((mode) => MODE_DEFINITIONS[mode]).filter(
    (definition) => definition.selectable,
  );
}

/** 옛 방과 기록까지 포함한 전체 목록 */
export function allPubgGameModes(): PubgGameModeDefinition[] {
  return PUBG_GAME_MODES.map((mode) => MODE_DEFINITIONS[mode]);
}

/** 새 방을 이 모드로 열 수 있는지 */
export function isSelectablePubgGameMode(mode: PubgGameMode): boolean {
  return MODE_DEFINITIONS[mode].selectable;
}

/**
 * 킬내기 팀 인원 선택지 — 듀오(2) · 3인 · 스쿼드(4).
 *
 * 실제 킬내기는 모인 인원에 맞춰 2대2·3대3·4대4로 연다. 4인 고정이면
 * 6명이 모였을 때 방을 열 방법이 없었다. 인게임에서 3인·2인 팀은
 * 스쿼드 큐를 자동 매칭 없이 돌거나 듀오 큐를 돈다.
 * 배틀로얄 내전은 커스텀 매치 스쿼드 단위라 4인 그대로다.
 */
export const KILL_MATCH_SQUAD_SIZES = [2, 3, 4] as const;
export type KillMatchSquadSize = (typeof KILL_MATCH_SQUAD_SIZES)[number];
export const DEFAULT_KILL_MATCH_SQUAD_SIZE: KillMatchSquadSize = 4;
/** 킬내기 팀 수 범위. 5팀부터는 배틀로얄 내전이 맞는 형식이다. */
export const KILL_MATCH_TEAM_COUNTS = [2, 3, 4] as const;
export const KILL_MATCH_SQUAD_SIZE_LABELS: Record<KillMatchSquadSize, string> =
  { 2: "듀오 (2명)", 3: "3인", 4: "스쿼드 (4명)" };

/** 저장된 값을 팀 인원으로 정규화한다. 비었거나 범위 밖이면 4인. */
export function normalizeKillMatchSquadSize(
  value?: number | null,
): KillMatchSquadSize {
  return (KILL_MATCH_SQUAD_SIZES as readonly number[]).includes(value ?? 0)
    ? (value as KillMatchSquadSize)
    : DEFAULT_KILL_MATCH_SQUAD_SIZE;
}

/** 이 팀 인원으로 고를 수 있는 킬내기 정원 (2~4팀) */
export function killMatchRoomSizes(squadSize?: number | null): number[] {
  const size = normalizeKillMatchSquadSize(squadSize);
  return KILL_MATCH_TEAM_COUNTS.map((teams) => teams * size);
}

/** 이 모드(와 팀 인원)에서 고를 수 있는 정원 목록 */
export function pubgRoomSizes(
  mode: PubgGameMode,
  squadSize?: number | null,
): readonly number[] {
  return mode === "KILL_MATCH"
    ? killMatchRoomSizes(squadSize)
    : MODE_DEFINITIONS[mode].roomSizes;
}

/** 이 모드에서 고를 수 있는 정원인지. 킬내기는 팀 인원에 따라 정원표가 달라진다. */
export function isValidPubgRoomSize(
  maxParticipants: number,
  mode: PubgGameMode,
  squadSize?: number | null,
): boolean {
  return pubgRoomSizes(mode, squadSize).includes(maxParticipants);
}

/**
 * 방 제목 앞에 붙는 플랫폼 태그.
 *
 * DB 에는 사용자가 적은 원본 이름만 저장한다. 표시할 때 붙이는 이유는,
 * 저장해 두면 방장이 제목을 고칠 때마다 접두사가 겹쳐 붙거나 사라지기 때문이다.
 */
export function pubgRoomTitle(
  name: string,
  platform: PubgPlatform | null | undefined,
): string {
  if (!platform) return name;
  return `[${PUBG_PLATFORM_LABELS[platform].short}] ${name}`;
}

/**
 * 이미 접두사가 붙어 저장된 옛 제목에서 원본을 꺼낸다.
 * (접두사를 저장하던 시절의 방과 마이그레이션에 쓴다.)
 */
export function stripPubgTitlePrefix(title: string): string {
  const shorts = PUBG_PLATFORMS.map((p) => PUBG_PLATFORM_LABELS[p].short);
  const pattern = new RegExp(`^\\[(?:${shorts.join("|")})\\]\\s*`);
  return title.replace(pattern, "");
}

/** 팀 인원·팀 수를 정하는 데 필요한 방 정보 */
export interface RoomTeamShape {
  /** 없으면 기본 게임으로 본다 — 게임 축이 생기기 전 데이터가 남아 있다. */
  gameTitle?: GameTitle | null;
  pubgGameMode?: PubgGameMode | null;
  /**
   * 킬내기 팀 인원(2·3·4). 없으면 4인 스쿼드.
   *
   * 일부러 필수 키다(값은 비어도 된다). 선택 키로 두면 방을 `select` 로 읽으면서
   * 이 칸을 빠뜨려도 타입이 통과해, 3인 방이 조용히 4인으로 계산된다.
   */
  pubgSquadSize: number | null | undefined;
  maxParticipants?: number | null;
}

/**
 * 이 방의 한 팀 인원.
 *
 * 배그는 4인 스쿼드가 기본이고, 킬내기만 방장이 2·3·4명 중에 고른다.
 */
export function teamSizeForRoom(room: RoomTeamShape): number {
  // 킬내기만 팀 인원을 고를 수 있다(듀오·3인·스쿼드).
  if (room.gameTitle === "PUBG" && room.pubgGameMode === "KILL_MATCH")
    return normalizeKillMatchSquadSize(room.pubgSquadSize);
  return GAMES[room.gameTitle ?? DEFAULT_GAME].teamSize;
}

/**
 * 정원 기준 팀 수.
 *
 * 방 설정·수동 팀 슬롯·디스코드 음성채널처럼 "이 방은 몇 팀짜리인가"를
 * 묻는 자리에서 쓴다.
 */
export function teamCountForRoom(room: RoomTeamShape): number {
  return Math.floor((room.maxParticipants ?? 0) / teamSizeForRoom(room));
}

/**
 * 실제 참가 인원 기준 팀 수.
 *
 * 경매·스네이크는 정원이 덜 찬 상태에서도 돌릴 수 있어야 해서 지금 있는
 * 사람 수로 나눈다. 정원으로 나누면 빈 팀이 생긴다.
 * 배그는 참가 인원에 따라 4인 스쿼드를 구성한다.
 */
export function teamCountForRoster(
  room: RoomTeamShape,
  participantCount: number,
): number {
  return Math.max(2, Math.floor(participantCount / teamSizeForRoom(room)));
}

/**
 * 한 팀이 인게임 스쿼드 하나에 안 들어가는 구성인가.
 *
 * 팀 인원이 4인 스쿼드와 같아진 지금은 항상 false 다. 팀 인원이 4를 넘던
 * 시절에는 한 팀이 두 스쿼드로 갈라져 들어가서, 결과 수집이 로스터 두 개를
 * 같은 Nexus 팀에 붙여야 했다. 팀 인원을 다시 늘리면 그 판단이 살아난다.
 */
export function isSplitSquadTeam(room: RoomTeamShape): boolean {
  return squadCountForRoom(room) > 1;
}

/**
 * 한 팀이 인게임에서 몇 개 스쿼드로 갈라지는가.
 *
 * 현재 배그 팀은 4명이라 스쿼드와 팀이 일치한다.
 */
export function squadCountForRoom(room: RoomTeamShape): number {
  if (room.gameTitle !== "PUBG") return 1;
  return Math.max(1, Math.ceil(teamSizeForRoom(room) / GAMES.PUBG.teamSize));
}

/**
 * 스쿼드 하나에 들어갈 인원.
 *
 * 음성채널 정원도 같은 인원을 사용한다.
 */
export function squadSizeForRoom(room: RoomTeamShape): number {
  return Math.ceil(teamSizeForRoom(room) / squadCountForRoom(room));
}
