/**
 * PUBG 편성 점수 자동 산정.
 *
 * 롤은 라인마다 점수를 따로 내지만 배그에는 포지션이 없어 전체 점수 하나다.
 * 근거는 다섯 가지 — 공식 랭크, 배틀로얄 내전 평균 순위, 그리고 내전에서 낸
 * 개인 기록 셋(판당 킬·판당 딜량·평균 생존 시간).
 * 하나도 없으면 점수를 내지 않는다. "데이터 부족"과 "낮은 점수"는 다르다.
 *
 * ## 버전 3 (2026-12-25)
 *
 * 버전 2는 배틀로얄 내전만 봤다. 킬내기·벽킬내기만 하는 사람은 판이 수십 개 쌓여도
 * 등급이 나오지 않았다. 버전 3부터 세 모드의 **개인 기록**을 넣는다 — 킬내기의 승패는
 * 16팀 스크림 순위와 같은 눈금에 올릴 수 없지만, 한 판에서 내가 낸 킬·딜량은 모드가
 * 달라도 같은 뜻이다. 팀 킬(팀원 덕을 본다) 대신 개인 킬을 쓴다.
 */

/** 산식 버전. 바뀌면 저장된 점수를 다시 계산해야 한다. */
export const PUBG_BALANCE_VERSION = 3;

/** 이만큼 라운드를 치러야 내전 성적을 점수에 반영한다. */
export const MIN_ROUNDS_FOR_BALANCE = 6;

/**
 * 공식 랭크 티어 → 0~100 환산(그 티어의 가장 낮은 서브티어 기준).
 *
 * 버전 1은 서브티어를 버렸다. 등급이 5단계일 때는 그래도 됐지만 10단계에서는
 * "골드 5"와 "골드 1"이 같은 점수면 한 등급에 사람이 몰린다. 버전 2부터 서브티어로
 * 다음 티어까지의 간격을 나눠 올린다.
 */
const TIER_SCORE: Record<string, number> = {
  Bronze: 20,
  Silver: 35,
  Gold: 50,
  Platinum: 62,
  Diamond: 74,
  Master: 88,
  Grandmaster: 96,
};

export interface PubgBalanceInput {
  /** 공식 랭크 티어 이름 (예: "Diamond"). 배치 미완이면 null. */
  officialTier?: string | null;
  /** 내전 스크림 평균 최종 순위 (1이 우승). 표본이 없으면 null. */
  averageScrimRank?: number | null;
  /** 평균 참가 팀 수. 평균 순위를 비율로 바꾸는 데 쓴다. */
  averageTeamCount?: number | null;
  /** 배틀로얄 내전 라운드 수. 적으면 평균 순위를 반영하지 않는다. */
  roundsPlayed?: number;
  /** 개인 기록 — 판당 킬 (배틀로얄·킬내기·벽킬내기 모두). 표본이 없으면 null. */
  averagePlayerKills?: number | null;
  /** 개인 기록 — 판당 딜량 */
  averagePlayerDamage?: number | null;
  /** 개인 기록 — 평균 생존 시간(초) */
  averageSurvivedSec?: number | null;
  /** 개인 기록이 있는 판수. 적으면 개인 기록을 반영하지 않는다. */
  playerRounds?: number;
}

export interface PubgBalanceResult {
  /** 0~100. 근거가 하나도 없으면 null. */
  score: number | null;
  /** 어떤 근거가 쓰였는지. 화면에서 "무엇 때문에 이 점수인지"를 설명한다. */
  basis: (
    | "OFFICIAL_RANK"
    | "SCRIM_RANK"
    | "PLAYER_KILLS"
    | "PLAYER_DAMAGE"
    | "PLAYER_SURVIVAL"
  )[];
  version: number;
  /** 표본이 적어 내전 성적을 빼고 계산했는지 */
  lowSample: boolean;
}

/** 공식 랭크 티어 문자열에서 점수를 뽑는다. 모르는 티어는 무시. */
function officialRankScore(tier?: string | null): number | null {
  if (!tier) return null;
  // "Diamond 3" 처럼 서브티어가 붙어 저장된다.
  const [base, sub] = tier.trim().split(/\s+/);
  const floor = TIER_SCORE[base];
  if (floor === undefined) return null;
  // 서브티어는 5(가장 낮음)~1(가장 높음). 마스터 이상은 서브티어가 없다.
  const subTier = Number(sub);
  if (!Number.isInteger(subTier) || subTier < 1 || subTier > 5) return floor;
  const order = Object.keys(TIER_SCORE);
  const next = TIER_SCORE[order[order.indexOf(base) + 1]] ?? 100;
  return Math.round(floor + ((next - floor) * (5 - subTier)) / 5);
}

/**
 * 평균 순위 → 점수.
 *
 * 순위는 팀 수에 따라 의미가 달라진다(4팀 중 2위와 16팀 중 2위는 다르다).
 * 상위 비율로 환산해 100점 만점으로 편다.
 */
function scrimRankScore(
  averageRank?: number | null,
  teamCount?: number | null,
): number | null {
  if (!averageRank || !teamCount || teamCount < 2) return null;
  const ratio = (teamCount - averageRank) / (teamCount - 1);
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

/**
 * 항목별 비중. 근거가 있는 항목끼리만 나눠 쓴다.
 * 개인 기록만 있는 사람은 킬 50% · 딜량 37.5% · 생존 12.5% 가 된다.
 */
export const PUBG_BALANCE_WEIGHTS = {
  OFFICIAL_RANK: 0.35,
  SCRIM_RANK: 0.25,
  PLAYER_KILLS: 0.2,
  PLAYER_DAMAGE: 0.15,
  PLAYER_SURVIVAL: 0.05,
} as const;

/**
 * 개인 기록의 기준선 — 이 값이면 100점이고 그 아래는 비례한다.
 *
 * 공식 랭크 눈금(마스터 88점)에 맞춘 값이다. 판당 4킬·딜량 500은 내전에서 가장 잘하는
 * 축에 드는 기록이다. 생존은 오래 숨기만 해도 늘어나서 비중이 가장 작다.
 * 표본이 쌓이면 실제 분포를 보고 다시 맞춘다.
 */
export const PUBG_BALANCE_ANCHORS = {
  killsPerGame: 4,
  damagePerGame: 500,
  survivedSec: 25 * 60,
} as const;

/** (값 ÷ 기준선)^곡선 → 0~100. 기준선을 넘어도 100에서 멈춘다. */
function anchoredScore(
  value: number | null | undefined,
  anchor: number,
  curve = 1,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value))
    return null;
  return Math.round(Math.max(0, Math.min(1, value / anchor)) ** curve * 100);
}

/**
 * 편성 점수 산정.
 *
 * 가중치는 근거가 있는 항목끼리만 나눈다. 없는 항목을 0으로 치면
 * 공식 랭크만 있는 사람이 조용히 낮게 깔린다.
 */
export function calculateAutoBalanceScore(
  input: PubgBalanceInput,
): PubgBalanceResult {
  const W = PUBG_BALANCE_WEIGHTS;
  const enoughRounds = (input.roundsPlayed ?? 0) >= MIN_ROUNDS_FOR_BALANCE;

  const parts: {
    weight: number;
    value: number;
    basis: PubgBalanceResult["basis"][number];
  }[] = [];

  const official = officialRankScore(input.officialTier);
  if (official !== null) {
    parts.push({
      weight: W.OFFICIAL_RANK,
      value: official,
      basis: "OFFICIAL_RANK",
    });
  }

  if (enoughRounds) {
    const rank = scrimRankScore(input.averageScrimRank, input.averageTeamCount);
    if (rank !== null) {
      parts.push({ weight: W.SCRIM_RANK, value: rank, basis: "SCRIM_RANK" });
    }
  }

  // 개인 기록은 세 모드의 판을 합쳐 센다. 몇 판만으로는 한 판의 운이 그대로 등급이 된다.
  const enoughPlayerRounds =
    (input.playerRounds ?? 0) >= MIN_ROUNDS_FOR_BALANCE;
  if (enoughPlayerRounds) {
    const A = PUBG_BALANCE_ANCHORS;
    const personal = [
      ["PLAYER_KILLS", input.averagePlayerKills, A.killsPerGame],
      ["PLAYER_DAMAGE", input.averagePlayerDamage, A.damagePerGame],
      ["PLAYER_SURVIVAL", input.averageSurvivedSec, A.survivedSec],
    ] as const;
    for (const [basis, value, anchor] of personal) {
      const score = anchoredScore(value, anchor);
      if (score !== null) parts.push({ weight: W[basis], value: score, basis });
    }
  }

  if (parts.length === 0) {
    return {
      score: null,
      basis: [],
      version: PUBG_BALANCE_VERSION,
      lowSample: !enoughRounds && !enoughPlayerRounds,
    };
  }

  const totalWeight = parts.reduce((sum, part) => sum + part.weight, 0);
  const score = Math.round(
    parts.reduce((sum, part) => sum + part.value * part.weight, 0) /
      totalWeight,
  );

  return {
    score: Math.max(0, Math.min(100, score)),
    basis: parts.map((part) => part.basis),
    version: PUBG_BALANCE_VERSION,
    lowSample: !enoughRounds && !enoughPlayerRounds,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 세부 평가 (버전 4)
//
// 버전 3은 킬·딜량·생존 세 값뿐이라 하루 컨디션과 역할 차이(오더·지원·저격)가 그대로
// 등급이 됐다. 버전 4는 네 묶음(교전·팀 기여·생존·결과)의 세부 항목으로 나눠 보고,
// 기록에 남는 문제 행동(팀킬·자기장 사망·자살)을 감점하고, 숫자로 안 보이는 부분은
// 운영자가 묶음마다 보정한다.
// ─────────────────────────────────────────────────────────────────────────────

/** 한 사람이 한 판에서 낸 기록 — 세부 평가의 재료. 모르는 값은 null */
export interface PubgEvalGame {
  kills: number;
  assists: number;
  knocks: number;
  damage: number;
  died: boolean;
  survivedSec: number;
  headshotKills: number | null;
  revives: number | null;
  /** 그 판 전체 참가자 중 킬 순위(1이 가장 높다) */
  killPlace: number | null;
  /** 그 판 전체 참가자 수 */
  participants: number | null;
  /** 내 팀 딜량 합 */
  teamDamage: number | null;
  /** 팀에서 살아남은 순서 0(가장 먼저 죽음)~1(끝까지 남음) */
  survivalOrder: number | null;
  /** 내 팀의 인게임 순위와 그 판의 팀 수 */
  teamPlacement: number | null;
  teamCount: number | null;
  /** 팀원을 죽인 횟수 */
  teamKills: number | null;
  /** PUBG 사망 유형 — `byplayer`·`byzone`·`suicide`·`logout`·`alive` */
  deathType: string | null;
}

/** 한 판이 평균을 끌어올리지 못하게 두는 판당 상한 */
export const PUBG_EVAL_GAME_CAPS = {
  kills: 8,
  damage: 1000,
  knocks: 8,
} as const;

/** 최근 이만큼의 판만 본다 */
export const PUBG_EVAL_RECENT_GAMES = 50;
/** 이만큼 쌓여야 기록을 그대로 믿는다. 그 전에는 「임시」다 */
export const PUBG_EVAL_FULL_CONFIDENCE_GAMES = 30;
/**
 * 판수가 적을 때 높은 점수를 당겨 두는 기준점(8티어 한가운데).
 * 30판이 안 된 기록은 8티어 쪽으로 보수적으로 잡는다(사용자 결정 2026-12-26).
 */
export const PUBG_EVAL_PRIOR_SCORE = 35;

/** 묶음 비중 */
export const PUBG_EVAL_GROUP_WEIGHTS = {
  COMBAT: 0.4,
  TEAMPLAY: 0.2,
  SURVIVAL: 0.15,
  RESULT: 0.25,
} as const;

/**
 * 공식 랭크가 없을 때의 결과 묶음 비중.
 * 그때 결과에는 팀 순위만 남는데, 팀 순위는 같은 팀이면 모두 같아 개인 차이를 뭉갠다.
 * 교전 기록이 약한 사람이 팀 순위 덕에 한 등급 올라가서 10%에서 5%로 내렸다
 * (사용자 결정 2026-12-26).
 */
export const PUBG_EVAL_RESULT_WEIGHT_WITHOUT_RANK = 0.05;

export type PubgEvalGroup = keyof typeof PUBG_EVAL_GROUP_WEIGHTS;

export const PUBG_EVAL_GROUPS = [
  "COMBAT",
  "TEAMPLAY",
  "SURVIVAL",
  "RESULT",
] as const satisfies readonly PubgEvalGroup[];

export const PUBG_EVAL_GROUP_LABELS: Record<PubgEvalGroup, string> = {
  COMBAT: "교전",
  TEAMPLAY: "팀 기여",
  SURVIVAL: "생존",
  RESULT: "결과",
};

/**
 * 세부 항목 — 묶음, 이름, 묶음 안 비중, 100점 기준선, 곡선.
 *
 * 점수 = (값 ÷ 기준선)^곡선 × 100. 곡선이 1이면 비례하고, 2면 위쪽만 점수가 크게 난다.
 * 「상위 몇 %」로 재는 항목(킬 순위·평균 순위·죽은 순서)은 중간만 해도 0.5가 나와서
 * 곡선을 줘 중간 값이 점수를 떠받치지 않게 했다.
 *
 * 기준선은 운영자가 정한 기준 인원에 맞춘 값이다(사용자 결정 2026-12-26):
 * 12월 25일 벽킬내기에서 가장 잘한 두 사람이 7티어, 나머지는 그 아래가 되게 잡았다.
 * 8명·하루치 기록으로 맞춘 눈금이라 표본이 쌓이면 다시 본다.
 */
export const PUBG_EVAL_ITEMS = [
  {
    key: "kills",
    group: "COMBAT",
    label: "판당 킬",
    weight: 0.3,
    anchor: 6.5,
    curve: 1,
  },
  {
    key: "damage",
    group: "COMBAT",
    label: "판당 딜량",
    weight: 0.3,
    anchor: 750,
    curve: 1,
  },
  {
    key: "knocks",
    group: "COMBAT",
    label: "판당 기절",
    weight: 0.15,
    anchor: 6.5,
    curve: 1,
  },
  {
    key: "headshotRate",
    group: "COMBAT",
    label: "헤드샷 비율",
    weight: 0.1,
    anchor: 0.4,
    curve: 1,
  },
  {
    key: "killRank",
    group: "COMBAT",
    label: "킬 순위",
    weight: 0.15,
    anchor: 1,
    curve: 2,
  },
  {
    key: "damageShare",
    group: "TEAMPLAY",
    label: "팀 딜량 비중",
    weight: 0.5,
    anchor: 0.5,
    curve: 1,
  },
  {
    key: "assists",
    group: "TEAMPLAY",
    label: "판당 어시스트",
    weight: 0.25,
    anchor: 2.2,
    curve: 1,
  },
  {
    key: "revives",
    group: "TEAMPLAY",
    label: "판당 부활",
    weight: 0.25,
    anchor: 1.6,
    curve: 1,
  },
  {
    key: "survivedSec",
    group: "SURVIVAL",
    label: "평균 생존 시간",
    weight: 0.55,
    anchor: 1800,
    curve: 1,
  },
  {
    key: "survivalOrder",
    group: "SURVIVAL",
    label: "팀에서 죽은 순서",
    weight: 0.45,
    anchor: 1,
    curve: 1.5,
  },
  {
    key: "officialRank",
    group: "RESULT",
    label: "공식 랭크",
    weight: 0.6,
    anchor: 100,
    curve: 1,
  },
  {
    key: "placement",
    group: "RESULT",
    label: "평균 순위",
    weight: 0.4,
    anchor: 1,
    curve: 2,
  },
] as const;

export type PubgEvalItemKey = (typeof PUBG_EVAL_ITEMS)[number]["key"];

/**
 * 감점 항목 — 기록에 남는 문제 행동. 「판당 횟수 × 배수」만큼 최종 점수에서 뺀다.
 *
 * 실수로도 나오는 신호라 합계에 상한을 건다. 14판에 팀킬 1번이면 3.6점이다. 태도 전반은 이것으로 못 잡는다 — 그건 운영자 보정이 맡는다.
 */
export const PUBG_EVAL_PENALTIES = [
  { key: "teamKills", label: "팀킬", perGame: 50 },
  { key: "zoneDeaths", label: "자기장 사망", perGame: 15 },
  { key: "suicides", label: "자살", perGame: 30 },
] as const;

export type PubgEvalPenaltyKey = (typeof PUBG_EVAL_PENALTIES)[number]["key"];

/** 감점 합계 상한 */
export const PUBG_EVAL_PENALTY_CAP = 15;

/**
 * 배린이 판정 — 판당 킬과 판당 딜량이 둘 다 이 값에 못 미치면, 다른 항목이 어떻든
 * 배린이로 본다. 교전에 거의 관여하지 못한 기록은 등급을 매길 재료가 못 된다(산정 불가에
 * 가까운 판정). 오래 살았거나 팀이 잘해서 점수가 올라가는 것을 막는다.
 */
export const PUBG_EVAL_NEWBIE_RULE = {
  killsBelow: 0.5,
  damageBelow: 80,
} as const;
/** 배린이로 판정된 사람의 점수 상한 — 9티어 기준(20점) 바로 아래 */
export const PUBG_EVAL_NEWBIE_MAX_SCORE = 19.9;

/** 운영자 보정 한 칸의 범위(±) */
export const PUBG_EVAL_ADJUST_LIMIT = 30;

/**
 * 운영자 보정. 묶음마다 자동 점수에 더하거나 빼고, `MANNER`(태도)는 최종 점수에 바로
 * 더하거나 뺀다. 자동 재계산이 지우지 않는다.
 */
export type PubgEvalAdjustKey = PubgEvalGroup | "MANNER";
export type PubgEvalAdjustments = Partial<Record<PubgEvalAdjustKey, number>>;

export const PUBG_EVAL_ADJUST_LABELS: Record<PubgEvalAdjustKey, string> = {
  ...PUBG_EVAL_GROUP_LABELS,
  MANNER: "태도",
};

export interface PubgDetailedBalanceResult {
  /** 감점·보정·판수 보정까지 한 최종 점수(소수 첫째 자리). 근거가 없으면 null */
  score: number | null;
  /** 운영자 보정과 감점을 빼고 기록만으로 낸 점수(판수 보정 전) */
  autoScore: number | null;
  /** 평가에 쓴 판수 */
  games: number;
  /** 판수가 모자라 기준점 쪽으로 당겨 둔 임시 점수인지 */
  provisional: boolean;
  /** 교전 기록이 거의 없어 배린이로 판정했는지 */
  newbie: boolean;
  /** 묶음 점수 — 운영자 보정을 더한 값 */
  groups: Record<PubgEvalGroup, number | null>;
  /** 묶음 점수 — 기록만으로 낸 값 */
  autoGroups: Record<PubgEvalGroup, number | null>;
  /** 세부 항목별 실제 값과 0~100 점수. 재료가 없으면 null */
  items: Record<PubgEvalItemKey, { value: number; score: number } | null>;
  /** 감점 — 항목별 횟수와 뺀 점수, 그리고 합계(상한 적용) */
  penalty: {
    total: number;
    items: Record<PubgEvalPenaltyKey, { count: number; points: number }>;
  };
  /** 적용한 운영자 보정(범위를 넘는 값은 잘라 낸 뒤) */
  adjustments: PubgEvalAdjustments;
  version: number;
}

export const PUBG_DETAILED_BALANCE_VERSION = 4;

/** null 을 뺀 평균. 하나도 없으면 null */
function meanOf(values: (number | null)[]): number | null {
  const known = values.filter(
    (v): v is number => v !== null && Number.isFinite(v),
  );
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

/** 운영자 보정 값을 정수·범위 안으로 다듬는다. 0은 없는 것과 같아 뺀다 */
export function normalizePubgEvalAdjustments(
  input: PubgEvalAdjustments | null | undefined,
): PubgEvalAdjustments {
  const out: PubgEvalAdjustments = {};
  for (const key of [...PUBG_EVAL_GROUPS, "MANNER"] as PubgEvalAdjustKey[]) {
    const value = Number(input?.[key]);
    if (!Number.isFinite(value)) continue;
    const rounded = clamp(
      Math.round(value),
      -PUBG_EVAL_ADJUST_LIMIT,
      PUBG_EVAL_ADJUST_LIMIT,
    );
    if (rounded !== 0) out[key] = rounded;
  }
  return out;
}

/**
 * 세부 평가 점수.
 *
 * 판 기록(최근순)을 받아 항목 → 묶음 → 전체로 합친다. 재료가 없는 항목·묶음은 빼고
 * 남은 것끼리 비중을 나눈다 — 없는 값을 0점으로 치면 조용히 깎인다.
 *
 * 순서: 묶음 점수(+운영자 보정) → 비중 합 → 판수 보정 → 감점 → 태도 보정.
 */
export function calculateDetailedBalanceScore(input: {
  officialTier?: string | null;
  /** 최근 판이 앞에 오게 */
  games: PubgEvalGame[];
  adjustments?: PubgEvalAdjustments | null;
}): PubgDetailedBalanceResult {
  const games = input.games.slice(0, PUBG_EVAL_RECENT_GAMES);
  const n = games.length;
  const enough = n >= MIN_ROUNDS_FOR_BALANCE;
  const C = PUBG_EVAL_GAME_CAPS;
  const adjustments = normalizePubgEvalAdjustments(input.adjustments);

  const detailed = games.filter((g) => g.headshotKills !== null);
  const detailedKills = detailed.reduce((sum, g) => sum + g.kills, 0);
  const official = officialRankScore(input.officialTier);
  const values: Record<PubgEvalItemKey, number | null> = {
    kills: enough ? meanOf(games.map((g) => Math.min(C.kills, g.kills))) : null,
    damage: enough
      ? meanOf(games.map((g) => Math.min(C.damage, g.damage)))
      : null,
    knocks: enough
      ? meanOf(games.map((g) => Math.min(C.knocks, g.knocks)))
      : null,
    // 킬이 몇 개 없으면 비율이 뜻이 없다
    headshotRate:
      enough && detailedKills >= 10
        ? detailed.reduce((sum, g) => sum + (g.headshotKills ?? 0), 0) /
          detailedKills
        : null,
    // 참가자 중 상위 몇 %인지 — 1이면 그 판 킬 1등. 킬이 있는 판만 본다:
    // 0킬 참가자가 워낙 많아 0킬도 중간 순위가 나오기 때문이다.
    killRank: enough
      ? meanOf(
          games.map((g) =>
            g.kills > 0 && g.killPlace && g.participants && g.participants > 1
              ? 1 - (g.killPlace - 1) / (g.participants - 1)
              : null,
          ),
        )
      : null,
    // 팀 딜량이 거의 없는 판은 비중이 뜻이 없어 뺀다
    damageShare: enough
      ? meanOf(
          games.map((g) =>
            g.teamDamage && g.teamDamage >= 100
              ? g.damage / g.teamDamage
              : null,
          ),
        )
      : null,
    assists: enough ? meanOf(games.map((g) => g.assists)) : null,
    revives: enough ? meanOf(games.map((g) => g.revives)) : null,
    survivedSec: enough ? meanOf(games.map((g) => g.survivedSec)) : null,
    survivalOrder: enough ? meanOf(games.map((g) => g.survivalOrder)) : null,
    officialRank: official,
    placement: enough
      ? meanOf(
          games.map((g) =>
            g.teamPlacement && g.teamCount && g.teamCount > 1
              ? (g.teamCount - g.teamPlacement) / (g.teamCount - 1)
              : null,
          ),
        )
      : null,
  };

  const items = {} as PubgDetailedBalanceResult["items"];
  const autoGroups = {} as PubgDetailedBalanceResult["autoGroups"];
  const groups = {} as PubgDetailedBalanceResult["groups"];
  for (const group of PUBG_EVAL_GROUPS) {
    let weight = 0;
    let total = 0;
    for (const item of PUBG_EVAL_ITEMS) {
      if (item.group !== group) continue;
      const value = values[item.key];
      const score = anchoredScore(value, item.anchor, item.curve);
      items[item.key] =
        value === null || score === null ? null : { value, score };
      if (score === null) continue;
      weight += item.weight;
      total += score * item.weight;
    }
    const auto = weight > 0 ? round1(total / weight) : null;
    autoGroups[group] = auto;
    // 기록이 없는 묶음은 보정할 바탕이 없다
    groups[group] =
      auto === null ? null : clamp(auto + (adjustments[group] ?? 0), 0, 100);
  }

  const groupWeight = (group: PubgEvalGroup) =>
    group === "RESULT" && official === null
      ? PUBG_EVAL_RESULT_WEIGHT_WITHOUT_RANK
      : PUBG_EVAL_GROUP_WEIGHTS[group];
  const combine = (scores: Record<PubgEvalGroup, number | null>) => {
    let weight = 0;
    let total = 0;
    for (const group of PUBG_EVAL_GROUPS) {
      const score = scores[group];
      if (score === null) continue;
      weight += groupWeight(group);
      total += score * groupWeight(group);
    }
    return weight > 0 ? round1(total / weight) : null;
  };
  const autoScore = combine(autoGroups);
  const adjusted = combine(groups);

  // 판수 보정 — 판이 적은데 점수가 높으면 기준점 쪽으로 당긴다. 몇 판 잘한 사람이
  // 최상위로 튀는 것을 막는 장치라, 낮은 점수는 올려 주지 않는다.
  // 공식 랭크만 있는 사람은 당기지 않는다(공식 랭크는 이미 많은 판의 결과다).
  const confidence = enough
    ? Math.min(1, n / PUBG_EVAL_FULL_CONFIDENCE_GAMES)
    : 1;
  const shrunk =
    adjusted === null
      ? null
      : adjusted > PUBG_EVAL_PRIOR_SCORE
        ? PUBG_EVAL_PRIOR_SCORE +
          (adjusted - PUBG_EVAL_PRIOR_SCORE) * confidence
        : adjusted;

  // 감점 — 유형을 아는 판만 센다
  const counts: Record<PubgEvalPenaltyKey, number> = {
    teamKills: games.reduce((sum, g) => sum + (g.teamKills ?? 0), 0),
    zoneDeaths: games.filter((g) => g.deathType === "byzone").length,
    suicides: games.filter((g) => g.deathType === "suicide").length,
  };
  const penaltyItems = {} as PubgDetailedBalanceResult["penalty"]["items"];
  let penaltyTotal = 0;
  for (const rule of PUBG_EVAL_PENALTIES) {
    const points = enough && n > 0 ? (counts[rule.key] / n) * rule.perGame : 0;
    penaltyItems[rule.key] = {
      count: counts[rule.key],
      points: Math.round(points * 10) / 10,
    };
    penaltyTotal += points;
  }
  penaltyTotal = Math.min(PUBG_EVAL_PENALTY_CAP, round1(penaltyTotal));

  // 배린이 판정 — 교전에 거의 관여하지 못했으면 다른 항목과 상관없이 배린이
  const N = PUBG_EVAL_NEWBIE_RULE;
  const newbie =
    values.kills !== null &&
    values.damage !== null &&
    values.kills < N.killsBelow &&
    values.damage < N.damageBelow;

  const combined =
    shrunk === null
      ? null
      : clamp(shrunk - penaltyTotal + (adjustments.MANNER ?? 0), 0, 100);
  const score =
    combined === null
      ? null
      : round1(
          newbie ? Math.min(combined, PUBG_EVAL_NEWBIE_MAX_SCORE) : combined,
        );

  return {
    score,
    autoScore,
    games: n,
    provisional: enough && confidence < 1,
    newbie,
    groups,
    autoGroups,
    items,
    penalty: { total: penaltyTotal, items: penaltyItems },
    adjustments,
    version: PUBG_DETAILED_BALANCE_VERSION,
  };
}
