/**
 * 게임별로 달라지는 값을 한 곳에 모은다.
 *
 * 롤 전용으로 만들어진 코드에 배그를 얹으면서, "5인 1팀"·"라인 5개" 같은 가정이
 * 여기저기 흩어져 있으면 게임을 하나 더 붙일 때마다 같은 곳을 다시 찾아야 한다.
 * 게임에 따라 갈리는 판단은 전부 이 표를 거치게 한다.
 */

/** 사이트가 지원하는 게임. Prisma의 `GameTitle` enum과 값이 일치해야 한다. */
export type GameTitle = "LOL" | "PUBG";

export const GAME_TITLES: readonly GameTitle[] = ["LOL", "PUBG"] as const;

/** 팀 편성 방식. Prisma의 `TeamMode` enum과 값이 일치해야 한다. */
export type GameTeamMode =
  | "AUCTION"
  | "SNAKE_DRAFT"
  | "AUTO_BALANCE"
  | "MANUAL_TEAM";

/** 경기가 끝난 뒤 승부를 가리는 방식 */
/**
 * 게임별로 갈리는 화면 구획. URL 두 번째 칸과 같다(`/pubg/ranking`).
 * 게임이 늘어도 화면 목록은 같아서, 다른 점은 "이 게임에서 여는가"뿐이다.
 */
export type GameSection =
  | "tournaments"
  | "matches"
  | "ranking"
  | "guide"
  | "profile";

export type GameResultShape =
  /** 팀 대 팀 승패 → 대진표 */
  | "BRACKET"
  /** 여러 팀이 한 매치에 들어가 순위·킬로 포인트 → 리더보드 */
  | "POINT_LEADERBOARD";

export interface GameDefinition {
  title: GameTitle;
  /** URL 프리픽스. `/lol/tournaments` 처럼 쓰인다. */
  slug: string;
  label: string;
  /** 헤더 스위처처럼 자리가 좁은 곳에 쓰는 짧은 이름 */
  shortLabel: string;
  /** 한 팀의 인원 */
  teamSize: number;
  /** 방 정원으로 고를 수 있는 값 */
  roomSizes: readonly number[];
  /** 포지션(라인) 개념이 있는지. 없으면 역할 선택 단계를 건너뛴다. */
  hasPositions: boolean;
  /** 이 게임에서 고를 수 있는 팀 편성 방식 */
  teamModes: readonly GameTeamMode[];
  resultShape: GameResultShape;
  /**
   * 팀 편성(경매·스네이크)을 시작하려면 정원이 다 차야 하는가.
   *
   * 배그는 결과 수집이 "전 팀이 4인 스쿼드"를 전제한다. 정원이 덜 찬 채로
   * 편성하면 팀이 실제 인원 기준으로 만들어져(`teamCountForRoster`) 스크림
   * 생성에서 막히는데, 그때는 편성이 이미 끝나 되돌릴 수도 없다.
   * 롤은 정원이 덜 차도 대진표를 만들 수 있어 테스트 로비를 허용한다.
   */
  requiresFullRoomForTeams: boolean;
  /** 사이트에 노출할지. 준비 중인 게임은 false로 두고 UI에서 "준비 중"으로 표시한다. */
  enabled: boolean;
  /**
   * 이 게임에서 아직 열지 않은 화면.
   *
   * 게임을 열되 화면은 순차로 여는 중간 상태가 필요하다. 여기 없는 화면을
   * 그대로 렌더하면 `/pubg/ranking` 이 롤 티어·KDA 표를 보여주고,
   * 검색엔진은 같은 내용을 두 URL 로 색인한다.
   */
  comingSoonSections: readonly GameSection[];
}

const LOL: GameDefinition = {
  title: "LOL",
  slug: "lol",
  label: "리그 오브 레전드",
  shortLabel: "롤",
  teamSize: 5,
  roomSizes: [10, 15, 20, 30, 40],
  hasPositions: true,
  teamModes: ["AUCTION", "SNAKE_DRAFT", "AUTO_BALANCE", "MANUAL_TEAM"],
  resultShape: "BRACKET",
  // 정원이 덜 차도 대진표는 만들어진다. 테스트 로비를 막을 이유가 없다.
  requiresFullRoomForTeams: false,
  // 2026-12-20 이 저장소(project_pubg)는 넥서스에서 갈라져 나온 배그 전용 서비스다.
  // 롤은 넥서스(project_nexus)에 남았다. 꺼진 게임의 화면(`/lol/...`)은 404 다.
  // 정의 자체와 롤 전용 코드는 다음 단계에서 지운다.
  enabled: false,
  comingSoonSections: [],
};

const PUBG: GameDefinition = {
  title: "PUBG",
  slug: "pubg",
  label: "배틀그라운드",
  shortLabel: "배그",
  teamSize: 4,
  // 모드별 정원은 `pubg.ts` 의 모드 정의가 정한다. 여기는 배그 전체에서
  // 나올 수 있는 값의 합집합이다 — 킬내기 8~16, 배틀로얄 32~100.
  // 전부 4의 배수다. 인게임 스쿼드가 4인이라 나머지가 남으면 안 된다.
  roomSizes: [8, 12, 16, 32, 40, 48, 64, 80, 100],
  hasPositions: false,
  // 자동 밸런스는 라인별 점수가 아니라 NEXUS 편성 점수로 돈다(뱀 순서 분배).
  teamModes: ["AUCTION", "SNAKE_DRAFT", "AUTO_BALANCE", "MANUAL_TEAM"],
  resultShape: "POINT_LEADERBOARD",
  // 스크림이 전 팀 4인 스쿼드를 요구한다. 정원 미달로 편성하면 편성만 끝난
  // 채 스크림을 못 열어 방이 막다른 길에 들어간다.
  requiresFullRoomForTeams: true,
  // 계정 식별자 등록과 방 생성 틀을 사용할 수 있다. 외부 전적 검증은 별도 상태다.
  enabled: true,
  // 화면을 전부 열었다. 랭킹은 기록이 쌓이기 전까지 빈 상태로 보이는데,
  // "준비 중"이라고 막아두는 것보다 "첫 내전을 열어보세요"가 정직하다.
  comingSoonSections: [],
};

export const GAMES: Record<GameTitle, GameDefinition> = { LOL, PUBG };

/**
 * 기본 게임. 게임을 특정할 수 없는 경로에서 이 값으로 떨어진다.
 *
 * 이 서비스에서 켜진 게임은 배그 하나다. 기본값이 꺼진 롤이면 게임을 못 박지 않은
 * 링크(헤더 메뉴, 404 화면의 돌아가기, 옛 `/tournaments` 주소)가 전부 `/lol/...`
 * 로 가서 404 를 만난다.
 */
export const DEFAULT_GAME: GameTitle = "PUBG";

export function getGame(title: GameTitle): GameDefinition {
  return GAMES[title];
}

/**
 * URL 프리픽스(`pubg`)로 게임을 찾는다. 모르는 값이면 null.
 *
 * 꺼진 게임(`enabled: false`)도 null 이다 — 롤은 이 서비스에 없으므로, 옛 링크
 * (`/lol/...`, `?game=lol`)가 롤 화면·롤 테마·롤 게시판 요청을 고르지 않고
 * 모르는 게임과 똑같이 404·기본 게임으로 떨어져야 한다.
 */
export function gameFromSlug(slug: string | undefined | null): GameTitle | null {
  if (!slug) return null;
  const found = GAME_TITLES.find(
    (title) => GAMES[title].slug === slug && GAMES[title].enabled,
  );
  return found ?? null;
}

/**
 * 주소에 **명시된** 게임. 경로 첫 칸(`/pubg/tournaments`) → 게임 계정 관리
 * (`/settings/game-accounts/pubg`) → `?game=pubg` 순으로 본다. 어느 것도 없으면 null.
 *
 * 마지막으로 본 게임이나 기본 게임으로 **추정하지 않는다.** 테마처럼 "지금 이 화면이
 * 어느 게임인가"만 따라야 하는 곳에 쓰려는 것이다 — 추정까지 섞으면 배그를 마지막으로 본
 * 사람이 중립인 종합 홈에 와도 배그 테마가 된다.
 *
 * @param gameParam `?game=` 쿼리 값(`lol`·`pubg`)
 */
export function explicitGameFromLocation(
  pathname: string,
  gameParam?: string | null,
): GameTitle | null {
  const segments = pathname.split("/");
  return (
    gameFromSlug(segments[1]) ??
    (pathname.startsWith("/settings/game-accounts/")
      ? gameFromSlug(segments[3])
      : null) ??
    gameFromSlug(gameParam)
  );
}

/** 실제로 방을 만들 수 있는 게임만 */
export function enabledGames(): GameDefinition[] {
  return GAME_TITLES.map((title) => GAMES[title]).filter((game) => game.enabled);
}

/** 방 정원 → 팀 수 */
export function teamCountForRoomSize(
  maxParticipants: number,
  game: GameTitle = DEFAULT_GAME,
): number {
  return Math.floor(maxParticipants / GAMES[game].teamSize);
}

/** 이 게임에서 고를 수 있는 정원인지 */
export function isValidRoomSize(
  maxParticipants: number,
  game: GameTitle = DEFAULT_GAME,
): boolean {
  return GAMES[game].roomSizes.includes(maxParticipants);
}

/** 한 팀의 인원 */
export function teamSizeForGame(game: GameTitle = DEFAULT_GAME): number {
  return GAMES[game].teamSize;
}

/**
 * 실제 참가 인원 → 팀 수.
 *
 * 정원(`teamCountForRoomSize`)이 아니라 지금 방에 있는 사람 수로 나눈다.
 * 정원이 덜 찬 상태에서 경매·드래프트를 돌리는 테스트 로비를 위해 최소 2팀은 보장한다.
 */
export function teamCountForParticipants(
  participantCount: number,
  game: GameTitle = DEFAULT_GAME,
): number {
  return Math.max(2, Math.floor(participantCount / GAMES[game].teamSize));
}

/** 팀 편성(경매·스네이크)을 시작할 수 있는 최소 인원 = 2팀 */
export function minDraftParticipants(game: GameTitle = DEFAULT_GAME): number {
  return GAMES[game].teamSize * 2;
}

/** 이 게임에서 해당 화면을 열었는지 */
export function isSectionReady(
  game: GameTitle,
  section: GameSection,
): boolean {
  return !GAMES[game].comingSoonSections.includes(section);
}
