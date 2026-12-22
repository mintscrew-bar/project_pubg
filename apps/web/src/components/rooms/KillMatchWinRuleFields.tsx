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

/** 킬·치킨 점수 칸 — 문자열 그대로. 비우면 승부 방식 기본값 */
export type KillMatchScoreInputs = {
  kill: string;
  chicken: string;
  sanhok: string;
};

export const EMPTY_KILL_MATCH_SCORES: KillMatchScoreInputs = {
  kill: "",
  chicken: "",
  sanhok: "",
};

/** 저장된 방 값(null = 기본값) → 입력 칸 */
export function killMatchScoreInputsOf(room: {
  killMatchKillPoints?: number | null;
  killMatchChickenPoints?: number | null;
  killMatchSanhokChickenPoints?: number | null;
}): KillMatchScoreInputs {
  const text = (value?: number | null) =>
    value === null || value === undefined ? "" : String(value);
  return {
    kill: text(room.killMatchKillPoints),
    chicken: text(room.killMatchChickenPoints),
    sanhok: text(room.killMatchSanhokChickenPoints),
  };
}

/** 칸 하나가 저장 가능한지 — 비었거나 0~100 정수 */
function isValidScore(value: string): boolean {
  if (value.trim() === "") return true;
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

/** 입력 칸 → 서버로 보낼 값. 빈 칸은 null(기본값) */
export function killMatchScorePayload(scores: KillMatchScoreInputs) {
  const num = (value: string) => (value.trim() === "" ? null : Number(value));
  return {
    killMatchKillPoints: num(scores.kill),
    killMatchChickenPoints: num(scores.chicken),
    killMatchSanhokChickenPoints: num(scores.sanhok),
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
  const defaults = killMatchScoreDefaults(rule);
  // 칸이 비었으면 기본값을 보여 준다(설명 문구용)
  const shown = {
    kill: scores.kill.trim() === "" ? defaults.killPoints : Number(scores.kill),
    chicken:
      scores.chicken.trim() === ""
        ? defaults.chickenPoints
        : Number(scores.chicken),
    sanhok:
      scores.sanhok.trim() === ""
        ? defaults.sanhokChickenPoints
        : Number(scores.sanhok),
  };
  const scoresValid = isValidKillMatchScores(scores);
  const scoreFields = [
    { key: "kill", label: "킬", placeholder: defaults.killPoints },
    { key: "chicken", label: "치킨", placeholder: defaults.chickenPoints },
    {
      key: "sanhok",
      label: "사녹 치킨",
      placeholder: defaults.sanhokChickenPoints,
    },
  ] as const;
  return (
    <div className="space-y-3">
      <div>
        <span className="mb-2 block text-sm font-semibold text-text-primary">
          승부 방식
        </span>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {KILL_MATCH_WIN_RULES.map((value) => {
            const selected = rule === value;
            return (
              <button
                key={value}
                type="button"
                onClick={() => onRuleChange(value)}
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
          })}
        </div>
        <p className="mt-1 break-keep text-xs leading-5 text-text-tertiary">
          {KILL_MATCH_WIN_RULE_LABELS[rule].description}
        </p>
      </div>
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
                placeholder={String(field.placeholder)}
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
            비워 두면 기본값. 치킨은 사녹 말고 나머지 맵 점수입니다. 사망은{" "}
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
