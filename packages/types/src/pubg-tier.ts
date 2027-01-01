/**
 * PUBG 편성 등급 — 1티어(가장 높음)부터 9티어, 그 아래 「배린이」까지 10단계.
 *
 * 점수(0~100)에서 등급을 낸다. 위쪽 구간을 좁게 잡아 고수끼리도 구분이 되게 했다
 * (사용자 결정 2026-12-21). 예전에는 5단계(85/70/55/40)라 한 등급 안의 실력 차가 컸다.
 *
 * 저장 값은 문자열 "1"~"9"와 "10"(배린이)이다. 숫자로 두어야 등급 차이를 뺄셈으로 잰다.
 * 화면에는 반드시 `pubgTierLabel` 을 거쳐 적는다 — "10티어"가 아니라 "배린이"다.
 */

/** n티어가 되려면 넘어야 하는 점수. 앞에서부터 1티어, 2티어, … 9티어. */
export const PUBG_TIER_CUTOFFS = [92, 84, 76, 68, 60, 50, 40, 30, 20] as const;

/** 배린이 등급의 저장 값 (9티어 바로 아래) */
export const PUBG_NEWBIE_TIER = "10";

/** 고를 수 있는 모든 등급 — 높은 순 */
export const PUBG_TIERS = [
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  PUBG_NEWBIE_TIER,
] as const;

export type PubgTier = (typeof PUBG_TIERS)[number];

/**
 * 점수 → 등급. 점수가 없으면 등급도 없다.
 * "데이터 부족(산정 전)"과 "배린이"는 다르다 — 없는 점수를 최하 등급으로 떨어뜨리지 않는다.
 */
export function pubgTierFromScore(
  score: number | null | undefined,
): PubgTier | null {
  if (score === null || score === undefined) return null;
  const index = PUBG_TIER_CUTOFFS.findIndex((cutoff) => score >= cutoff);
  return index === -1 ? PUBG_NEWBIE_TIER : PUBG_TIERS[index];
}

/** 화면 표기 — "3티어", "배린이". 등급이 없으면 "등급 산정 전". */
export function pubgTierLabel(tier: string | null | undefined): string {
  if (!tier) return "등급 산정 전";
  if (tier === PUBG_NEWBIE_TIER) return "배린이";
  return `${tier}티어`;
}

/** 두 등급이 몇 단계 떨어져 있는지. 어느 한쪽이라도 없으면 null. */
export function pubgTierGap(
  a: string | null | undefined,
  b: string | null | undefined,
): number | null {
  const x = Number(a);
  const y = Number(b);
  if (!a || !b || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return Math.abs(x - y);
}

/**
 * 본인 신고 등급이 자동 산정 등급과 이만큼 이상 벌어지면 운영자 확인을 거친다.
 * 한 단계 차이는 자기 평가의 오차로 보고 그대로 받는다.
 */
export const PUBG_CLAIM_REVIEW_GAP = 2;

/**
 * 등급이 확확 바뀌지 않게 하는 장치 (사용자 결정 2026-12-26).
 *
 * 점수는 내전 한두 판으로도 1~2점씩 움직인다. 경계에 걸린 사람이 재계산할 때마다
 * 7티어 ↔ 8티어를 오가면 등급을 믿을 수 없다. 그래서
 *  1. 경계를 `PUBG_TIER_CHANGE_MARGIN` 점 넘게 지나야 등급이 바뀌고(버티는 구간),
 *  2. 한 번 재계산에 한 단계만 움직인다.
 * 등급이 처음 정해질 때는 점수 그대로 낸다.
 */
export const PUBG_TIER_CHANGE_MARGIN = 2;

/** 그 등급이 되려면 넘어야 하는 점수. 배린이는 바닥이라 0 */
function tierFloor(tier: number): number {
  return tier >= 1 && tier <= PUBG_TIER_CUTOFFS.length
    ? PUBG_TIER_CUTOFFS[tier - 1]
    : 0;
}

export function stabilizePubgTier(input: {
  previousTier: string | null | undefined;
  score: number | null | undefined;
}): PubgTier | null {
  const raw = pubgTierFromScore(input.score);
  const previous = Number(input.previousTier);
  if (raw === null || input.score === null || input.score === undefined)
    return raw;
  // 처음 정해지는 등급은 점수 그대로
  if (!input.previousTier || !Number.isInteger(previous) || previous < 1)
    return raw;
  const target = Number(raw);
  if (target === previous) return raw;

  const lowest = Number(PUBG_NEWBIE_TIER);
  if (target < previous) {
    // 올라가는 쪽 — 한 단계 위 등급의 기준을 여유 있게 넘어야 한다
    const next = previous - 1;
    return input.score >= tierFloor(next) + PUBG_TIER_CHANGE_MARGIN
      ? (String(next) as PubgTier)
      : (String(previous) as PubgTier);
  }
  // 내려가는 쪽 — 지금 등급의 기준보다 여유 있게 낮아야 한다
  const next = Math.min(lowest, previous + 1);
  return input.score < tierFloor(previous) - PUBG_TIER_CHANGE_MARGIN
    ? (String(next) as PubgTier)
    : (String(previous) as PubgTier);
}

/**
 * 등급 안의 구간 — 상·중·하 (사용자 결정 2026-12-26).
 *
 * 편성 점수는 운영자(관리자·부운영자)만 본다. 대신 같은 등급 안에서 어디쯤인지를
 * 세 구간으로 알려 준다. 그 등급의 점수 폭을 셋으로 똑같이 나눈다
 * (7티어 40~50점이면 하 40~43.3 · 중 43.3~46.6 · 상 46.6~50).
 */
export const PUBG_TIER_BANDS = ["상", "중", "하"] as const;
export type PubgTierBand = (typeof PUBG_TIER_BANDS)[number];

/**
 * 등급과 점수 → 구간.
 * - 등급이 없으면(산정 전) 구간도 없다
 * - 배린이는 나누지 않는다 — 배린이 판정은 점수를 한 값에 묶어서 구간이 의미가 없다
 * - 점수가 없는 등급(운영자가 등급만 정한 경우)은 가운데로 둔다
 * - 등급이 확확 바뀌지 않게 버티는 동안에는 점수가 그 등급의 폭을 벗어날 수 있다.
 *   그때는 가까운 끝(상 또는 하)으로 붙인다
 * - 운영자가 구간을 직접 골랐으면(`chosen`) 점수와 상관없이 그 구간이다
 */
export function pubgTierBand(
  tier: string | null | undefined,
  score: number | null | undefined,
  chosen?: string | null,
): PubgTierBand | null {
  const index = PUBG_TIERS.indexOf(tier as PubgTier);
  if (index === -1 || tier === PUBG_NEWBIE_TIER) return null;
  if (isPubgTierBand(chosen)) return chosen;
  if (score === null || score === undefined) return "중";
  const floor = PUBG_TIER_CUTOFFS[index];
  const ceil = index === 0 ? 100 : PUBG_TIER_CUTOFFS[index - 1];
  const position = (score - floor) / (ceil - floor);
  return position >= 2 / 3 ? "상" : position >= 1 / 3 ? "중" : "하";
}

/** 저장 값이 구간(상·중·하)인지 */
export function isPubgTierBand(value: unknown): value is PubgTierBand {
  return PUBG_TIER_BANDS.includes(value as PubgTierBand);
}

/** 화면 표기 — "7티어 상", "배린이", "등급 산정 전" */
export function pubgTierBandLabel(
  tier: string | null | undefined,
  band: PubgTierBand | null | undefined,
): string {
  const label = pubgTierLabel(tier);
  return band ? `${label} ${band}` : label;
}

/** 편성 점수를 볼 수 있는 역할 — 관리자와 부운영자 */
export function canSeePubgScore(role: string | null | undefined): boolean {
  return role === "ADMIN" || role === "MODERATOR";
}

/**
 * 사람 한 명의 등급 카드 — 티어표·대기실 카드가 같이 쓴다.
 * 편성 점수(`score`)는 운영자가 볼 때만 실려 온다.
 */
export interface PubgPlayerCard {
  userId: string;
  username: string;
  avatar: string | null;
  /** 대표 배그 닉네임 */
  playerName: string | null;
  /** 편성 등급 "1"~"10". 없으면 산정 전 */
  tier: string | null;
  band: PubgTierBand | null;
  /** 판수가 모자라 보수적으로 잡은 등급 */
  provisional: boolean;
  streamer: boolean;
  /** 내전 판수·KDA((킬+어시스트)÷데스)·평균 딜량. 기록이 없으면 0·null */
  games: number;
  kda: number | null;
  averageDamage: number | null;
  score?: number | null;
}
