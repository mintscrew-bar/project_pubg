/**
 * 배틀로얄 스크림 — 여러 팀이 한 매치에 들어가 라운드를 반복하고 포인트를 누적한다.
 *
 * 롤의 `Match`/`MatchSeries` 는 `teamAId`/`teamBId` 2팀 고정이라 쓸 수 없다.
 * 대신 라운드마다 전 팀의 순위·킬을 기록하고 규칙표로 포인트를 환산한다.
 */

/**
 * 포인트 규칙.
 *
 * 대회마다 표가 달라서 "표준"을 코드에 못 박으면 매번 안 맞는다.
 * 프리셋을 하나 주고 방마다 고칠 수 있게 둔다.
 */
export interface PubgPointRule {
  /**
   * 순위별 포인트. `[0]` 이 1위다.
   * 배열보다 순위가 낮으면 0점 — 표에 없는 등수까지 억지로 채우지 않는다.
   */
  placementPoints: number[];
  /** 킬 1개당 포인트 */
  killPoints: number;
  /**
   * 사망 1명당 포인트. 킬내기는 음수다(−3).
   *
   * 배틀로얄에는 없는 개념이라 선택값이다. 배틀로얄은 어차피 한 팀 빼고 다 죽어서
   * 사망을 세면 순위 점수와 같은 말을 두 번 하는 셈이 된다.
   */
  deathPoints?: number;
  /**
   * 맵별 치킨(1위) 점수. PUBG `mapName`(예: 사녹 `Savage_Main`) → 점수.
   * 표에 있는 맵이면 `placementPoints[0]` 대신 이 값을 쓴다. 벽킬내기의 「사녹 +10, 나머지 +12」.
   */
  chickenPointsByMap?: Record<string, number>;
  /**
   * 사람별 사망 감점 (유저 ID → 점수, 음수). 없는 사람은 `deathPoints`.
   * 벽킬내기의 밸런스 규칙 — 잘하는 사람일수록 죽으면 더 깎인다(−3/−2/−1).
   */
  deathPointsByUser?: Record<string, number>;
  /**
   * 개인 생존 10명 안에 든 뒤 죽으면 감점 없음(「탑텐 다이 시 −0」).
   * 스쿼드 순위가 아니라 **개인**이 살아남은 인원 기준이다 — 죽은 순간 판에 살아 있던
   * 사람(본인 포함)이 10명 이하였으면 감점하지 않는다.
   */
  top10SurvivorNoDeathPenalty?: boolean;
  /**
   * 킬딜내기 — 딜 몇 당 1점인지(100이면 100딜당 1점). 없으면 딜은 점수에 안 들어간다.
   * 선수마다·판마다 따로 나눠 나머지를 버린 뒤 더한다(312딜 → 3점).
   * 팀 딜 합계를 나누지 않는다 — 결과 화면에서 백의 자리만 보고 검산할 수 있게.
   */
  damagePerPoint?: number;
}

/** 킬딜내기 환산 — 100딜당 1점 고정 (2027-01-01 사용자 결정) */
export const KILL_MATCH_DAMAGE_PER_POINT = 100;

/** 한 선수가 한 판에서 딜로 얻는 점수 — 나머지는 버린다. 딜 점수가 꺼진 규칙이면 0 */
export function damagePointsOf(damage: number, rule: PubgPointRule): number {
  const per = rule.damagePerPoint;
  if (!per || per <= 0 || !Number.isFinite(damage) || damage <= 0) return 0;
  return Math.floor(damage / per);
}

/**
 * 기본 프리셋. PUBG 대회에서 가장 흔한 형태를 그대로 옮겼다.
 * 1위 10점에서 시작해 8위까지 점수가 있고, 킬 1점.
 */
export const DEFAULT_PUBG_POINT_RULE: PubgPointRule = {
  placementPoints: [10, 6, 5, 4, 3, 2, 1, 1],
  killPoints: 1,
};

/** 순위 점수 없이 킬만 세는 규칙 */
export const KILL_ONLY_POINT_RULE: PubgPointRule = {
  placementPoints: [],
  killPoints: 1,
};

/**
 * 킬내기 표준 규칙.
 *
 * 두 팀이 같은 커스텀 매치에 들어가 대도시에 함께 낙하해 싸운다.
 * 치킨(1위)만 보너스가 있고 2위 이하는 순위 점수가 없다 —
 * 어차피 두 팀뿐이라 순위표를 길게 둘 이유가 없다.
 * 사녹은 맵이 좁아 치킨을 +5로 낮춰 잡는 관례가 있다(별도 프리셋).
 */
export const KILL_MATCH_POINT_RULE: PubgPointRule = {
  placementPoints: [8],
  killPoints: 1,
  deathPoints: -3,
};

/** PUBG 매치 `mapName` 중 사녹 */
export const PUBG_SANHOK_MAP = "Savage_Main";

/**
 * 벽킬내기(협동 킬내기) 규칙.
 *
 * 상대 팀 없이 모든 스쿼드가 한편이 되어 점수를 합산하고, 제한시간 안에 목표에 닿으면 성공.
 * 킬 +1, 사망 −1(사람별로 −2·−3 조정), 치킨 사녹 +10·나머지 +12,
 * 개인 생존 10명 안에서 죽으면 감점 없음(2026-12-22 사용자 규칙).
 */
export const COOP_KILL_MATCH_POINT_RULE: PubgPointRule = {
  placementPoints: [12],
  killPoints: 1,
  deathPoints: -1,
  chickenPointsByMap: { [PUBG_SANHOK_MAP]: 10 },
  top10SurvivorNoDeathPenalty: true,
};

/** 탑텐 감점 면제 기준 — 죽은 순간 살아 있던 사람 수(본인 포함) */
export const TOP10_SURVIVOR_COUNT = 10;

/**
 * 한 판에서 한 팀이 얻는 포인트 — 사람별 감점·맵별 치킨·탑텐 면제까지 따지는 판.
 *
 * `calculateScrimPoints` 는 팀 사망 수에 한 값을 곱하지만, 벽킬내기는 누가 죽었는지와
 * 언제 죽었는지가 점수를 바꾼다. 그래서 팀원 기록과 판 전체 생존 시간이 필요하다.
 *
 * @param everyoneSurvivedSec 그 판 **모든** 참가자의 생존 시간(초) — 탑텐 판정에 쓴다
 * @returns 점수와 감점된 사망 수(화면의 D 칸·기록용)
 */
export function calculateDetailedMatchPoints(input: {
  placement: number;
  kills: number;
  mapName: string;
  players: {
    userId?: string | null;
    died: boolean;
    survivedSec: number;
    /** 이 판 딜량 — 킬딜내기 점수에 쓴다. 없으면 0 */
    damage?: number;
  }[];
  everyoneSurvivedSec: number[];
  rule: PubgPointRule;
}): { points: number; penalizedDeaths: number } {
  const { rule } = input;
  const chicken =
    input.placement === 1 &&
    rule.chickenPointsByMap?.[input.mapName] !== undefined
      ? rule.chickenPointsByMap[input.mapName]
      : input.placement >= 1
        ? (rule.placementPoints[input.placement - 1] ?? 0)
        : 0;
  let deathPoints = 0;
  let penalizedDeaths = 0;
  // 킬딜내기 — 선수별로 나머지를 버린 딜 점수를 더한다
  let damagePoints = 0;
  for (const player of input.players) {
    damagePoints += damagePointsOf(player.damage ?? 0, rule);
    if (!player.died) continue;
    if (rule.top10SurvivorNoDeathPenalty) {
      // 죽은 순간(생존 시간 = t) 살아 있던 사람 = 생존 시간이 t 이상인 사람(본인 포함)
      const aliveAtDeath = input.everyoneSurvivedSec.filter(
        (sec) => sec >= player.survivedSec,
      ).length;
      if (aliveAtDeath <= TOP10_SURVIVOR_COUNT) continue;
    }
    penalizedDeaths += 1;
    deathPoints +=
      (player.userId ? rule.deathPointsByUser?.[player.userId] : undefined) ??
      rule.deathPoints ??
      0;
  }
  return {
    points:
      chicken + input.kills * rule.killPoints + deathPoints + damagePoints,
    penalizedDeaths,
  };
}

/**
 * 수기로 같이 적는 판(작성 중) — 팀원 한 명의 줄.
 * 사망은 숫자가 아니라 죽었는지 여부만 받는다(스쿼드에서 한 사람은 한 번만 죽는다).
 */
export interface KillMatchDraftPlayer {
  kills: number;
  died: boolean;
  /** 이 판 딜량 — 킬딜내기 방에서만 적는다. 안 적었으면 없다(0으로 본다) */
  damage?: number;
  /** 이 줄을 마지막으로 고친 사람 닉네임 */
  by?: string | null;
}

/**
 * 팀이 같이 적는 수기 판 — 올리기 전까지는 점수에 들어가지 않는다.
 * 누가 한 칸을 고치면 같은 방 사람 화면에 바로 반영된다.
 */
export interface KillMatchDraft {
  teamId: string;
  /** 치킨이면 1, 아니면 null. 수기는 순위를 받지 않는다 */
  placement: number | null;
  /** 유저 ID → 그 사람 줄. 아직 아무도 안 건드린 사람은 없다(0킬·생존으로 본다) */
  players: Record<string, KillMatchDraftPlayer>;
  /** 이미 올린 수기 판을 고치는 중이면 그 라운드 번호 */
  editingRound: number | null;
  /** 마지막으로 고친 사람 닉네임 */
  updatedBy: string | null;
}

/** 수기로 적는 딜량 한 칸의 상한 */
export const KILL_MATCH_DRAFT_DAMAGE_MAX = 9999;

/** 수기 입력 화면이 처음 받아 가는 상태 */
export interface KillMatchDraftState {
  /** 팀 ID → 작성 중인 판. 팀원은 자기 팀만, 방장은 모든 팀 */
  drafts: Record<string, KillMatchDraft>;
  /** 라운드 번호 → 올린 수기 판을 누가 올렸고 고쳤는지 */
  uploads: Record<string, { by: string | null; edited: boolean }>;
}

/**
 * 수기 판의 어림 점수 — 화면 미리보기와 서버 저장이 같은 식을 쓴다.
 *
 * 누가 죽었는지 알기 때문에 사람별 감점은 그대로 반영한다. 다만 맵(사녹 치킨)과
 * 탑텐 면제는 PUBG 기록이 와야 알 수 있어 기본 치킨 점수·감점 그대로 계산한다.
 * 킬딜내기 방은 적어 넣은 딜을 PUBG 기록과 같은 식(선수별 버림)으로 더한다.
 */
export function calculateProvisionalPoints(
  placement: number,
  players: {
    userId?: string | null;
    kills: number;
    died: boolean;
    damage?: number;
  }[],
  rule: PubgPointRule,
): {
  kills: number;
  deaths: number;
  deathPoints: number;
  /** 적어 넣은 딜 합계 */
  damage: number;
  /** 딜로 얻은 점수(킬딜내기가 꺼진 방은 0) */
  damagePoints: number;
  points: number;
} {
  const placementPoint =
    placement >= 1 ? (rule.placementPoints[placement - 1] ?? 0) : 0;
  let kills = 0;
  let deaths = 0;
  let deathPoints = 0;
  let damage = 0;
  let damagePoints = 0;
  for (const player of players) {
    kills += player.kills;
    damage += player.damage ?? 0;
    damagePoints += damagePointsOf(player.damage ?? 0, rule);
    if (!player.died) continue;
    deaths += 1;
    deathPoints +=
      (player.userId ? rule.deathPointsByUser?.[player.userId] : undefined) ??
      rule.deathPoints ??
      0;
  }
  return {
    kills,
    deaths,
    deathPoints,
    damage,
    damagePoints,
    points:
      placementPoint + kills * rule.killPoints + deathPoints + damagePoints,
  };
}

/** 이 규칙이 팀원 기록까지 봐야 하는지 — 아니면 예전 `calculateScrimPoints` 로 충분하다 */
export function needsDetailedPoints(rule: PubgPointRule): boolean {
  return (
    !!rule.top10SurvivorNoDeathPenalty ||
    !!rule.chickenPointsByMap ||
    !!rule.deathPointsByUser ||
    // 딜 점수는 선수별 딜량이 있어야 셈할 수 있다
    !!rule.damagePerPoint
  );
}

export interface PubgPointRulePreset {
  key: string;
  label: string;
  description: string;
  rule: PubgPointRule;
}

export const PUBG_POINT_RULE_PRESETS: readonly PubgPointRulePreset[] = [
  {
    key: "standard",
    label: "표준 (1위 10점 · 킬 1점)",
    description: "대회에서 가장 흔한 표. 8위까지 순위 점수가 있습니다.",
    rule: DEFAULT_PUBG_POINT_RULE,
  },
  {
    key: "placement-heavy",
    label: "순위 중심 (1위 15점 · 킬 1점)",
    description: "생존을 더 크게 쳐주는 표입니다.",
    rule: {
      placementPoints: [15, 12, 10, 8, 6, 4, 2, 1],
      killPoints: 1,
    },
  },
  {
    key: "kill-only",
    label: "킬만 (순위 점수 없음)",
    description: "순위를 무시하고 킬 수만 누적합니다.",
    rule: KILL_ONLY_POINT_RULE,
  },
  {
    key: "kill-match",
    label: "킬내기 (킬 +1 · 사망 −3 · 치킨 +8)",
    description:
      "두 팀이 같은 판에 들어가 싸우는 킬내기 표준 규칙입니다. 사망이 감점이라 합계가 음수가 될 수 있습니다.",
    rule: KILL_MATCH_POINT_RULE,
  },
  {
    key: "kill-match-sanhok",
    label: "킬내기 · 사녹 (치킨 +5)",
    description:
      "사녹은 맵이 좁아 치킨 보너스를 낮춰 잡습니다. 나머지는 표준과 같습니다.",
    rule: { placementPoints: [5], killPoints: 1, deathPoints: -3 },
  },
] as const;

/**
 * 라운드 한 판에서 한 팀이 얻는 포인트.
 *
 * 킬내기는 사망이 감점이라 합계가 음수가 될 수 있다. 0으로 자르지 않는다 —
 * 자르면 "많이 죽어도 손해가 없다"가 돼서 규칙이 무의미해진다.
 */
export function calculateScrimPoints(
  placement: number,
  kills: number,
  rule: PubgPointRule,
  deaths = 0,
): number {
  // 순위는 1부터다. 표에 없는 등수는 0점.
  const placementPoint =
    placement >= 1 ? (rule.placementPoints[placement - 1] ?? 0) : 0;
  return (
    placementPoint + kills * rule.killPoints + deaths * (rule.deathPoints ?? 0)
  );
}

/** 규칙표가 쓸 만한 모양인지. 사용자가 직접 고칠 수 있어 서버에서 한 번 더 본다. */
/** 이 모드에 어울리는 기본 포인트 규칙 */
/** 방 만들 때 고르는 킬내기 점수 — 비워 두면(null) 승부 방식 기본값 */
export interface KillMatchScoreSettings {
  killPoints?: number | null;
  /** 사녹 말고 나머지 맵 치킨 점수 */
  chickenPoints?: number | null;
  sanhokChickenPoints?: number | null;
  /** 벽킬내기 탑텐 면제 — false 일 때만 끈다(비어 있으면 켜짐) */
  top10Exempt?: boolean | null;
  /** 킬딜내기 — true 일 때만 딜 100당 1점을 더한다 */
  damagePoints?: boolean | null;
}

/** 킬내기 점수 기본값 — 겨루기는 치킨 +8(사녹 +5), 벽킬내기는 +12(사녹 +10) */
export function killMatchScoreDefaults(winRule?: KillMatchWinRule | null) {
  return winRule === "COOP"
    ? { killPoints: 1, chickenPoints: 12, sanhokChickenPoints: 10 }
    : { killPoints: 1, chickenPoints: 8, sanhokChickenPoints: 5 };
}

/** 킬·치킨 점수 하나의 허용 범위 (방 설정 검증용) */
export const KILL_MATCH_SCORE_MAX = 100;

/**
 * 방에 적힌 킬·치킨 점수로 킬내기 점수표를 만든다.
 *
 * 사망 감점은 승부 방식 기본(겨루기 −3, 벽킬내기는 사람별)을 그대로 쓴다.
 * 사녹 치킨이 나머지 맵과 다르면 맵별 치킨표를 붙인다 — 그러면 판 기록을 맵까지
 * 보고 계산하므로(needsDetailedPoints) 시작한 뒤 점수표를 바꿀 수 없다.
 */
export function killMatchPointRule(
  winRule: KillMatchWinRule | null | undefined,
  settings: KillMatchScoreSettings = {},
): PubgPointRule {
  const defaults = killMatchScoreDefaults(winRule);
  const kill = settings.killPoints ?? defaults.killPoints;
  const chicken = settings.chickenPoints ?? defaults.chickenPoints;
  const sanhok = settings.sanhokChickenPoints ?? defaults.sanhokChickenPoints;
  const base =
    winRule === "COOP" ? COOP_KILL_MATCH_POINT_RULE : KILL_MATCH_POINT_RULE;
  const rule: PubgPointRule = {
    ...base,
    placementPoints: [chicken],
    killPoints: kill,
  };
  delete rule.chickenPointsByMap;
  if (sanhok !== chicken)
    rule.chickenPointsByMap = { [PUBG_SANHOK_MAP]: sanhok };
  // 탑텐 면제는 벽킬내기 기본 규칙에 들어 있다. 방장이 껐을 때만 뺀다.
  if (settings.top10Exempt === false) delete rule.top10SurvivorNoDeathPenalty;
  // 킬딜내기를 켠 방만 딜 점수를 붙인다
  if (settings.damagePoints) rule.damagePerPoint = KILL_MATCH_DAMAGE_PER_POINT;
  return rule;
}

export function defaultPointRuleForMode(
  mode: "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH",
  winRule?: KillMatchWinRule,
): PubgPointRule {
  if (mode === "KILL_MATCH" && winRule === "COOP")
    return COOP_KILL_MATCH_POINT_RULE;
  return mode === "KILL_MATCH"
    ? KILL_MATCH_POINT_RULE
    : DEFAULT_PUBG_POINT_RULE;
}

/** 이 모드에서 먼저 보여줄 프리셋 키 */
export function defaultPresetKeyForMode(
  mode: "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH",
): string {
  return mode === "KILL_MATCH" ? "kill-match" : "standard";
}

export function isValidPointRule(rule: unknown): rule is PubgPointRule {
  if (!rule || typeof rule !== "object") return false;
  const candidate = rule as PubgPointRule;
  if (!Array.isArray(candidate.placementPoints)) return false;
  if (candidate.placementPoints.length > 100) return false;
  if (
    !candidate.placementPoints.every(
      (value) => Number.isFinite(value) && value >= 0 && value <= 1000,
    )
  ) {
    return false;
  }
  if (
    !Number.isFinite(candidate.killPoints) ||
    candidate.killPoints < 0 ||
    candidate.killPoints > 1000
  ) {
    return false;
  }
  // 사망 점수는 감점이라 음수를 허용한다. 없으면 0으로 본다.
  const score = (value: unknown) =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= -1000 &&
    value <= 1000;
  if (candidate.deathPoints !== undefined && !score(candidate.deathPoints))
    return false;
  // 맵별 치킨·사람별 감점 표 — 크기와 값 범위만 본다
  const table = (value: unknown) =>
    value === undefined ||
    (!!value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length <= 200 &&
      Object.values(value).every(score));
  if (!table(candidate.chickenPointsByMap)) return false;
  if (!table(candidate.deathPointsByUser)) return false;
  if (
    candidate.top10SurvivorNoDeathPenalty !== undefined &&
    typeof candidate.top10SurvivorNoDeathPenalty !== "boolean"
  )
    return false;
  // 딜 환산 단위 — 1 이상의 수만. 0이면 나눌 수 없다
  if (
    candidate.damagePerPoint !== undefined &&
    (typeof candidate.damagePerPoint !== "number" ||
      !Number.isFinite(candidate.damagePerPoint) ||
      candidate.damagePerPoint < 1 ||
      candidate.damagePerPoint > 100000)
  )
    return false;
  return true;
}

export interface ScrimLeaderboardRow {
  totalPlacementPoints?: number;
  lastPlacement?: number;
  lastDamage?: number;
  teamId: string | null;
  teamName: string;
  /** 라운드별 포인트 (라운드 번호 순). 결과가 없는 라운드는 null. */
  roundPoints: (number | null)[];
  totalPoints: number;
  totalKills: number;
  /** 총 사망 수. 사망 감점이 없는 규칙에서는 표시만 하고 점수에 안 들어간다. */
  totalDeaths: number;
  /** 라운드 순위의 합. 동점일 때 순위가 높았던 팀을 위로 올린다. */
  placementSum: number;
  /** 가장 좋았던 순위 (1이 우승). 결과가 없으면 null. */
  bestPlacement: number | null;
  /** 1위를 한 라운드 수 */
  wins: number;
  /**
   * 목표 점수에 닿은 시각(ISO). 목표가 없거나 아직 못 닿았으면 null/없음.
   * 목표 선착 규칙에서는 이 값이 있는 팀이 점수와 상관없이 위로 간다.
   */
  targetReachedAt?: string | null;
  /**
   * 킬내기(시간제) — 지금 점수에 처음 닿은 시각(ISO, PUBG 기록 기준).
   * 총점이 같으면 이 시각이 이른 팀이 이긴다(사용자 결정 2026-12-21 — 판정 시비는
   * 팀 이름순 같은 임의 기준이 아니라 플레이 시간으로 가린다). 기록이 없으면 null.
   */
  scoreReachedAt?: string | null;
}

/**
 * 누적 리더보드 정렬.
 *
 * 총점 → 총킬 → 최고 순위 순으로 가른다. 총점만 보면 동점이 자주 나오고,
 * 그때 "누가 더 잘했나"는 킬과 우승 경험으로 판단하는 게 통례다.
 */
export function sortScrimLeaderboard(
  rows: ScrimLeaderboardRow[],
): ScrimLeaderboardRow[] {
  return [...rows].sort((a, b) => {
    // 목표 선착: 목표에 닿은 팀이 먼저, 그 안에서는 먼저 닿은 순.
    // 먼저 닿은 팀이 이긴 뒤에도 다른 팀의 진행 중이던 판이 끝나 점수가 더
    // 높아질 수 있는데, 그래도 순위는 먼저 닿은 팀이 위다.
    const aReach = a.targetReachedAt ? Date.parse(a.targetReachedAt) : null;
    const bReach = b.targetReachedAt ? Date.parse(b.targetReachedAt) : null;
    if (aReach !== null || bReach !== null) {
      if (aReach === null) return 1;
      if (bReach === null) return -1;
      if (aReach !== bReach) return aReach - bReach;
    }
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    // 킬내기 동점 — 그 점수에 먼저 닿은 팀(플레이 시간 기준)이 위
    if (a.scoreReachedAt !== undefined || b.scoreReachedAt !== undefined) {
      const aAt = a.scoreReachedAt ? Date.parse(a.scoreReachedAt) : Infinity;
      const bAt = b.scoreReachedAt ? Date.parse(b.scoreReachedAt) : Infinity;
      if (aAt !== bAt) return aAt - bAt;
    }
    // SUPER v5.0.5: 누적 순위 점수 → 마지막 판 점수 → 마지막 순위 → 마지막 데미지.
    if (
      a.totalPlacementPoints !== undefined &&
      b.totalPlacementPoints !== undefined
    ) {
      return (
        b.totalPlacementPoints - a.totalPlacementPoints ||
        (b.roundPoints.filter((p) => p !== null).at(-1) ?? 0) -
          (a.roundPoints.filter((p) => p !== null).at(-1) ?? 0) ||
        (a.lastPlacement ?? 100) - (b.lastPlacement ?? 100) ||
        (b.lastDamage ?? 0) - (a.lastDamage ?? 0)
      );
    }
    if (b.totalKills !== a.totalKills) return b.totalKills - a.totalKills;
    const aBest = a.bestPlacement ?? Number.MAX_SAFE_INTEGER;
    const bBest = b.bestPlacement ?? Number.MAX_SAFE_INTEGER;
    if (aBest !== bBest) return aBest - bBest;
    return a.teamName.localeCompare(b.teamName, "ko");
  });
}

/* ───────────── 킬내기 승부 방식 (2026-12-21 사용자 결정) ───────────── */

/**
 * 킬내기를 어떻게 끝낼지. 방장이 방을 만들 때 고른다.
 *
 * 커뮤니티 킬내기는 「목표 점수를 먼저 채운 팀이 이긴다」가 주류이고,
 * 시간을 거는 쪽은 늘어지지 않게 막는 장치다. 셋 다 고를 수 있게 둔다.
 * - TARGET_OR_TIME: 목표 선착. 시간이 끝날 때까지 아무도 못 채우면 그때 점수로
 * - TIME: 제한시간이 끝났을 때 점수가 높은 팀
 * - TARGET: 목표 선착만. 수집을 끝없이 돌릴 수는 없어 6시간 상한을 둔다
 */
export type KillMatchWinRule = "TARGET_OR_TIME" | "TIME" | "TARGET" | "COOP";

export const KILL_MATCH_WIN_RULES: readonly KillMatchWinRule[] = [
  "TARGET_OR_TIME",
  "TIME",
  "TARGET",
  "COOP",
] as const;

export const KILL_MATCH_WIN_RULE_LABELS: Record<
  KillMatchWinRule,
  { label: string; description: string }
> = {
  TARGET_OR_TIME: {
    label: "목표 선착 + 시간 제한",
    description:
      "목표 점수를 먼저 채운 팀이 이깁니다. 시간이 끝날 때까지 아무도 못 채우면 그때 점수가 높은 팀이 이깁니다.",
  },
  TIME: {
    label: "시간제",
    description: "제한시간이 끝났을 때 점수가 높은 팀이 이깁니다.",
  },
  TARGET: {
    label: "목표 선착",
    description:
      "목표 점수를 먼저 채운 팀이 이깁니다. 시간 제한은 없습니다(최대 6시간).",
  },
  COOP: {
    label: "벽킬내기 (협동)",
    description:
      "상대 팀 없이 모두 한편입니다. 모든 스쿼드 점수를 합쳐 제한시간 안에 목표를 채우면 성공, 못 채우면 실패(벌칙)입니다.",
  },
};

/**
 * 벽킬내기 안내 — 게임 안에서 지키는 규칙이라 자동 판정하지 않고 화면에 띄운다.
 * (2026-12-22 사용자 규칙)
 */
export const COOP_KILL_MATCH_NOTES: readonly string[] = [
  "핫플레이스에만 내려서 시작 (에란겔 밀베·학교, 사녹 부트캠프 등)",
  "1판당 블루칩 1회 사용 가능",
  "대도시룰 없음",
  "부계정 가능 — 쓸 계정을 시작 전 대표 계정으로 등록",
] as const;

/** 협동(벽킬내기)인지 — 팀끼리 겨루지 않고 점수를 합친다 */
export function killMatchIsCoop(rule: KillMatchWinRule | null | undefined) {
  return rule === "COOP";
}

/**
 * 벽킬내기 — 모든 팀 점수를 합쳐 목표에 처음 닿은 시각.
 *
 * 팀마다 따로 보는 `findTargetReach` 와 같은 방식(판이 끝난 시각 순으로 쌓기)이되
 * 전원을 한 팀으로 본다. 못 닿았으면 null.
 */
export function findCoopTargetReach(
  results: {
    teamId: string | null;
    points: number;
    finishedAt: Date | string | null;
  }[],
  targetPoints: number,
): number | null {
  const reach = findTargetReach(
    results.map((result) => ({ ...result, teamId: result.teamId && "ALL" })),
    targetPoints,
  );
  return reach.get("ALL") ?? null;
}

export const KILL_MATCH_TARGET_MIN = 1;
/**
 * 목표 점수에는 규칙상 상한이 없다(사용자 결정 2027-01-02).
 * 이 값은 DB 정수 칸(int4)에 담을 수 있는 가장 큰 수일 뿐이다 — 넘으면 저장이 깨지므로 그것만 막는다.
 */
export const KILL_MATCH_TARGET_MAX = 2_147_483_647;
/** 「목표 선착만」의 수집 상한 — 시간 제한이 없어도 기록을 끝없이 받지는 않는다 */
export const KILL_MATCH_TARGET_ONLY_CAP_MINUTES = 360;

export function killMatchUsesTarget(rule: KillMatchWinRule): boolean {
  return rule !== "TIME";
}
export function killMatchUsesTime(rule: KillMatchWinRule): boolean {
  return rule !== "TARGET";
}

/**
 * 팀마다 목표 점수에 처음 닿은 시각.
 *
 * 한 팀의 판들은 시간 순으로 이어지므로, 그 팀이 판을 끝낸 시각(finishedAt) 순으로
 * 점수를 쌓다가 목표 이상이 되는 판의 끝난 시각을 도달 시각으로 본다.
 * 점수(사망 감점·치킨 보너스)는 판이 끝나야 정해져서 판 중간 시각은 쓰지 않는다.
 * finishedAt 이 없는 결과(직접 입력)는 판정에 넣지 않는다.
 */
export function findTargetReach(
  results: {
    teamId: string | null;
    points: number;
    finishedAt: Date | string | null;
  }[],
  targetPoints: number,
): Map<string, number> {
  const byTeam = new Map<string, { points: number; at: number }[]>();
  for (const result of results) {
    if (!result.teamId || !result.finishedAt) continue;
    const at = new Date(result.finishedAt).getTime();
    if (!Number.isFinite(at)) continue;
    const list = byTeam.get(result.teamId) ?? [];
    list.push({ points: result.points, at });
    byTeam.set(result.teamId, list);
  }
  const reached = new Map<string, number>();
  for (const [teamId, list] of byTeam) {
    let total = 0;
    for (const item of list.sort((a, b) => a.at - b.at)) {
      total += item.points;
      if (total >= targetPoints) {
        reached.set(teamId, item.at);
        break;
      }
    }
  }
  return reached;
}
