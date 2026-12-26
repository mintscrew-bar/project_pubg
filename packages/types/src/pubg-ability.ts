/**
 * 프로필 6각형 능력치 (사용자 결정 2026-12-26).
 *
 * - 평균 킬·평균 딜·생존·팀 기여: 등급 평가가 내전 기록에서 낸 점수(0~100)를 그대로 쓴다
 * - 운영·소통: 기록으로는 알 수 없어 운영자(관리자·부운영자)가 0~100 으로 넣는다
 *
 * 편성 점수와 같은 규칙으로, 숫자는 운영자에게만 보인다. 일반 사용자에게는 도형의
 * 모양(`ratio`)만 나간다 — 바깥 끝을 그 사람의 가장 높은 항목에 맞춰 잡으므로
 * 모양에서 실제 점수를 되짚을 수 없다.
 */
export const PUBG_ABILITIES = [
  { key: "kills", label: "평균 킬" },
  { key: "damage", label: "평균 딜" },
  { key: "survival", label: "생존" },
  { key: "ops", label: "운영" },
  { key: "comms", label: "소통" },
  { key: "teamplay", label: "팀 기여" },
] as const;

export type PubgAbilityKey = (typeof PUBG_ABILITIES)[number]["key"];

export interface PubgAbility {
  key: PubgAbilityKey;
  label: string;
  /** 도형에서의 길이(0~1). 값이 없으면 null — 화면에 「평가 없음」 */
  ratio: number | null;
  /** 0~100 점수 — 운영자에게만 실린다 */
  value?: number | null;
}

/** 운영자가 넣는 값의 범위 */
export const PUBG_ABILITY_RATING_MAX = 100;

/** 운영·소통 입력 값을 정수 0~100 으로 다듬는다. 비었거나 숫자가 아니면 null */
export function normalizePubgAbilityRating(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(PUBG_ABILITY_RATING_MAX, Math.round(number)));
}

/**
 * 여섯 항목의 점수 → 화면에 그릴 능력치.
 * 값이 하나도 없으면(기록도 평가도 없는 사람) null — 6각형을 그리지 않는다.
 */
export function buildPubgAbilities(
  values: Record<PubgAbilityKey, number | null | undefined>,
  staff: boolean,
): PubgAbility[] | null {
  const known = PUBG_ABILITIES.map(({ key }) => values[key]).filter(
    (value): value is number => typeof value === "number",
  );
  if (known.length === 0) return null;
  // 바깥 끝 — 가장 높은 항목보다 한 칸 넉넉히(최소 40, 최대 100).
  // 100 고정이면 낮은 등급은 모양이 가운데 작게 몰려 성향이 안 보인다
  const scaleMax = Math.min(
    100,
    Math.max(40, Math.ceil((Math.max(...known) + 8) / 10) * 10),
  );
  return PUBG_ABILITIES.map(({ key, label }) => {
    const value = values[key];
    const has = typeof value === "number";
    return {
      key,
      label,
      ratio: has
        ? Math.round(Math.min(1, Math.max(0, value / scaleMax)) * 100) / 100
        : null,
      ...(staff ? { value: has ? Math.round(value) : null } : {}),
    };
  });
}
