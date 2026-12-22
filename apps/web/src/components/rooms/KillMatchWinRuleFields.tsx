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

export function KillMatchWinRuleFields({
  rule,
  onRuleChange,
  target,
  onTargetChange,
}: {
  rule: KillMatchWinRule;
  onRuleChange: (rule: KillMatchWinRule) => void;
  target: string;
  onTargetChange: (value: string) => void;
}) {
  const targetValid = isValidKillMatchTarget(target);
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
                ? "판이 끝날 때마다 모든 스쿼드 점수(킬 +1 · 사망 −1 · 치킨 사녹 +10, 나머지 +12)를 합쳐, 제한시간 안에 이 점수를 넘기면 성공입니다."
                : "판이 끝날 때마다 누적 점수(킬 +1 · 사망 −3 · 치킨 +8)를 보고, 먼저 이 점수를 넘긴 팀이 이깁니다."}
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
