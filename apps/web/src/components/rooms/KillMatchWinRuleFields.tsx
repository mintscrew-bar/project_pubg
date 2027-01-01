"use client";

/**
 * 킬내기 승부 방식 + 목표 점수 입력 (2026-12-21 사용자 결정).
 *
 * 방 만들기와 방 설정이 같이 쓴다. 진행시간 칸은 각 폼에 그대로 두고,
 * 「목표 선착만」을 고르면 폼 쪽에서 진행시간 칸을 숨긴다.
 *
 * 목표 점수는 문자열로 받는다 — 숫자로 받으면 칸을 비우는 순간 0이 되어
 * 그대로 저장까지 흘러간다. 빈 칸은 허용하고 저장할 때 막는다.
 */

import {
  KILL_MATCH_TARGET_MAX,
  KILL_MATCH_TARGET_MIN,
  KILL_MATCH_WIN_RULES,
  KILL_MATCH_WIN_RULE_LABELS,
  KILL_MATCH_SCORE_MAX,
  killMatchScoreDefaults,
  KILL_MATCH_DAMAGE_PER_POINT,
  killMatchUsesTarget,
  type KillMatchWinRule,
} from "@nexus/types";
import { cn } from "@/lib/utils";

/** 목표 점수 입력이 저장 가능한 값인지 */
export function isValidKillMatchTarget(value: string): boolean {
  const n = Number(value);
  return (
    value.trim() !== "" &&
    Number.isInteger(n) &&
    n >= KILL_MATCH_TARGET_MIN &&
    n <= KILL_MATCH_TARGET_MAX
  );
}

/**
 * 킬·치킨 점수 칸 — 문자열 그대로(칸을 비우는 순간 0이 되지 않게).
 * 방장이 만들 때 승부 방식 기본값이 숫자로 채워져 있고, 고쳐 쓰면 그 값이 저장된다.
 */
export type KillMatchScoreInputs = {
  kill: string;
  chicken: string;
  sanhok: string;
  /** 벽킬내기 탑텐 면제 — 개인 생존 10명 안에서 죽으면 사망 감점 없음 */
  top10Exempt: boolean;
  /** 킬딜내기 — 딜 100당 1점(선수별·판별 버림)을 점수에 더한다 */
  damagePoints: boolean;
};

/** 승부 방식 기본 점수를 칸에 넣을 글자로 */
export function killMatchDefaultScoreInputs(
  rule: KillMatchWinRule,
): KillMatchScoreInputs {
  const d = killMatchScoreDefaults(rule);
  return {
    kill: String(d.killPoints),
    chicken: String(d.chickenPoints),
    sanhok: String(d.sanhokChickenPoints),
    top10Exempt: true,
    damagePoints: false,
  };
}

/** 목표 점수 기본값 — 벽킬내기는 모두 합산이라 크게(130), 겨루기는 20 */
export function killMatchDefaultTarget(rule: KillMatchWinRule): string {
  return rule === "COOP" ? "130" : "20";
}

/**
 * 승부 방식을 바꿀 때 — 손대지 않은 칸(이전 방식 기본값 그대로)만 새 방식 기본값으로.
 * 방장이 고쳐 쓴 값은 지킨다. 정원 4명을 골라 벽킬내기로 자동 전환될 때도 쓴다.
 */
export function swapKillMatchDefaults(
  before: KillMatchWinRule,
  after: KillMatchWinRule,
  scores: KillMatchScoreInputs,
  target: string,
): { scores: KillMatchScoreInputs; target: string } {
  const from = killMatchDefaultScoreInputs(before);
  const to = killMatchDefaultScoreInputs(after);
  const next = { ...scores };
  for (const key of ["kill", "chicken", "sanhok"] as const) {
    if (scores[key] === from[key]) next[key] = to[key];
  }
  return {
    scores: next,
    target:
      target === killMatchDefaultTarget(before)
        ? killMatchDefaultTarget(after)
        : target,
  };
}

/** 저장된 방 값 → 입력 칸. 비어 있던(null) 칸은 그 방 승부 방식의 기본값으로 채운다 */
export function killMatchScoreInputsOf(room: {
  killMatchWinRule?: KillMatchWinRule;
  killMatchKillPoints?: number | null;
  killMatchChickenPoints?: number | null;
  killMatchSanhokChickenPoints?: number | null;
  killMatchTop10Exempt?: boolean;
  killMatchDamagePoints?: boolean;
}): KillMatchScoreInputs {
  const d = killMatchDefaultScoreInputs(
    room.killMatchWinRule ?? "TARGET_OR_TIME",
  );
  const text = (value: number | null | undefined, fallback: string) =>
    value === null || value === undefined ? fallback : String(value);
  return {
    kill: text(room.killMatchKillPoints, d.kill),
    chicken: text(room.killMatchChickenPoints, d.chicken),
    sanhok: text(room.killMatchSanhokChickenPoints, d.sanhok),
    top10Exempt: room.killMatchTop10Exempt ?? true,
    damagePoints: room.killMatchDamagePoints ?? false,
  };
}

/** 칸 하나가 저장 가능한지 — 0~100 정수 (빈 칸은 안 된다) */
function isValidScore(value: string): boolean {
  if (value.trim() === "") return false;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= KILL_MATCH_SCORE_MAX;
}

export function isValidKillMatchScores(scores: KillMatchScoreInputs): boolean {
  return (
    isValidScore(scores.kill) &&
    isValidScore(scores.chicken) &&
    isValidScore(scores.sanhok)
  );
}

/** 입력 칸 → 서버로 보낼 값 */
export function killMatchScorePayload(scores: KillMatchScoreInputs) {
  return {
    killMatchKillPoints: Number(scores.kill),
    killMatchChickenPoints: Number(scores.chicken),
    killMatchSanhokChickenPoints: Number(scores.sanhok),
    killMatchTop10Exempt: scores.top10Exempt,
    killMatchDamagePoints: scores.damagePoints,
  };
}

export function KillMatchWinRuleFields({
  rule,
  onRuleChange,
  target,
  onTargetChange,
  scores,
  onScoresChange,
}: {
  rule: KillMatchWinRule;
  onRuleChange: (rule: KillMatchWinRule) => void;
  target: string;
  onTargetChange: (value: string) => void;
  /** 킬·치킨 점수 — 킬내기·벽킬내기 모두 방에서 정한다 */
  scores: KillMatchScoreInputs;
  onScoresChange: (scores: KillMatchScoreInputs) => void;
}) {
  const targetValid = isValidKillMatchTarget(target);
  const shown = scores;
  const scoresValid = isValidKillMatchScores(scores);
  const scoreFields = [
    { key: "kill", label: "킬" },
    { key: "chicken", label: "치킨" },
    { key: "sanhok", label: "사녹 치킨" },
  ] as const;

  const changeRule = (next: KillMatchWinRule) => {
    if (next === rule) return;
    const swapped = swapKillMatchDefaults(rule, next, scores, target);
    onScoresChange(swapped.scores);
    onTargetChange(swapped.target);
    onRuleChange(next);
  };
  return (
    <div className="space-y-3">
      {/* 벽킬내기는 경기 모드로 따로 고른다 — 여기서는 겨루는 방식만 고른다 */}
      {rule !== "COOP" && (
        <div>
          <span className="mb-2 block text-sm font-semibold text-text-primary">
            승부 방식
          </span>
          <div className="grid grid-cols-3 gap-2">
            {KILL_MATCH_WIN_RULES.filter((value) => value !== "COOP").map(
              (value) => {
                const selected = rule === value;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => changeRule(value)}
                    aria-pressed={selected}
                    className={cn(
                      "rounded-lg border-2 px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                      selected
                        ? "border-accent-primary bg-accent-primary/10"
                        : "border-bg-tertiary bg-bg-tertiary/50 hover:border-bg-elevated",
                    )}
                  >
                    <span className="block break-keep text-sm font-semibold text-text-primary">
                      {KILL_MATCH_WIN_RULE_LABELS[value].label}
                    </span>
                  </button>
                );
              },
            )}
          </div>
          <p className="mt-1 break-keep text-xs leading-5 text-text-tertiary">
            {KILL_MATCH_WIN_RULE_LABELS[rule].description}
          </p>
        </div>
      )}
      <div>
        <span className="mb-2 block text-sm font-semibold text-text-primary">
          점수
        </span>
        <div className="grid grid-cols-3 gap-2">
          {scoreFields.map((field) => (
            <label key={field.key} className="block min-w-0">
              <span className="mb-1 block whitespace-nowrap text-xs text-text-secondary">
                {field.label}
              </span>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={KILL_MATCH_SCORE_MAX}
                aria-label={`${field.label} 점수`}
                value={scores[field.key]}
                onChange={(event) =>
                  onScoresChange({ ...scores, [field.key]: event.target.value })
                }
                className="input w-full text-center tabular-nums"
              />
            </label>
          ))}
        </div>
        {scoresValid ? (
          <p className="mt-1 break-keep text-xs leading-5 text-text-tertiary">
            치킨은 사녹 말고 나머지 맵 점수입니다. 사망은{" "}
            {rule === "COOP"
              ? "시작 화면에서 사람마다 정합니다."
              : "−3점입니다."}
          </p>
        ) : (
          <p className="mt-1 text-xs leading-5 text-accent-danger">
            점수는 0~{KILL_MATCH_SCORE_MAX} 사이의 정수로 입력해주세요.
          </p>
        )}
      </div>
      {/* 킬딜내기 — 킬내기·벽킬내기 모두에서 켤 수 있다. 환산은 100딜당 1점 고정 */}
      <div>
        <span className="mb-2 block text-sm font-semibold text-text-primary">
          킬딜내기
        </span>
        <div className="grid grid-cols-2 gap-2">
          {[
            { value: true, label: "켜기" },
            { value: false, label: "끄기" },
          ].map((option) => {
            const selected = scores.damagePoints === option.value;
            return (
              <button
                key={option.label}
                type="button"
                onClick={() =>
                  onScoresChange({ ...scores, damagePoints: option.value })
                }
                aria-pressed={selected}
                className={cn(
                  "rounded-lg border-2 px-3 py-2.5 text-center text-sm font-semibold text-text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                  selected
                    ? "border-accent-primary bg-accent-primary/10"
                    : "border-bg-tertiary bg-bg-tertiary/50 hover:border-bg-elevated",
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <p className="mt-1 break-keep text-xs leading-5 text-text-tertiary">
          {scores.damagePoints
            ? `딜 ${KILL_MATCH_DAMAGE_PER_POINT}당 1점을 더합니다. 사람마다 판마다 셈하고 나머지는 버립니다(312딜 → 3점). 수기로 적은 판은 PUBG 기록이 들어온 뒤에 딜 점수가 붙습니다.`
            : "딜은 점수에 들어가지 않습니다."}
        </p>
      </div>
      {/* 탑텐 면제 — 벽킬내기에만 있는 규칙이라 그 모드에서만 고른다 */}
      {rule === "COOP" && (
        <div>
          <span className="mb-2 block text-sm font-semibold text-text-primary">
            탑텐 면제
          </span>
          <div className="grid grid-cols-2 gap-2">
            {[
              { value: true, label: "켜기" },
              { value: false, label: "끄기" },
            ].map((option) => {
              const selected = scores.top10Exempt === option.value;
              return (
                <button
                  key={option.label}
                  type="button"
                  onClick={() =>
                    onScoresChange({ ...scores, top10Exempt: option.value })
                  }
                  aria-pressed={selected}
                  className={cn(
                    "rounded-lg border-2 px-3 py-2.5 text-center text-sm font-semibold text-text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                    selected
                      ? "border-accent-primary bg-accent-primary/10"
                      : "border-bg-tertiary bg-bg-tertiary/50 hover:border-bg-elevated",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <p className="mt-1 break-keep text-xs leading-5 text-text-tertiary">
            {scores.top10Exempt
              ? "살아 있는 사람이 10명 이하일 때 죽으면 사망 감점이 없습니다."
              : "언제 죽어도 사망 감점을 받습니다."}
          </p>
        </div>
      )}
      {killMatchUsesTarget(rule) && (
        <label className="block">
          <span className="mb-2 block text-sm font-semibold text-text-primary">
            목표 점수
          </span>
          <input
            type="number"
            inputMode="numeric"
            className="input w-full"
            min={KILL_MATCH_TARGET_MIN}
            max={KILL_MATCH_TARGET_MAX}
            value={target}
            aria-invalid={!targetValid}
            onChange={(event) => onTargetChange(event.target.value)}
          />
          {targetValid ? (
            <span className="mt-1 block break-keep text-xs leading-5 text-text-tertiary">
              {rule === "COOP"
                ? `판이 끝날 때마다 모든 스쿼드 점수(킬 +${shown.kill} · 치킨 +${shown.chicken}, 사녹 +${shown.sanhok} · 사망 감점)를 합쳐, 제한시간 안에 이 점수를 넘기면 성공입니다.`
                : `판이 끝날 때마다 누적 점수(킬 +${shown.kill} · 사망 −3 · 치킨 +${shown.chicken}, 사녹 +${shown.sanhok})를 보고, 먼저 이 점수를 넘긴 팀이 이깁니다.`}
            </span>
          ) : (
            <span className="mt-1 block text-xs leading-5 text-accent-danger">
              목표 점수는 {KILL_MATCH_TARGET_MIN}~{KILL_MATCH_TARGET_MAX} 사이의
              정수로 입력해주세요.
            </span>
          )}
        </label>
      )}
    </div>
  );
}
