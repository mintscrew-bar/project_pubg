"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, RefreshCw } from "lucide-react";
import {
  PUBG_EVAL_ADJUST_LABELS,
  PUBG_EVAL_ADJUST_LIMIT,
  PUBG_EVAL_GROUPS,
  PUBG_EVAL_GROUP_LABELS,
  PUBG_EVAL_ITEMS,
  PUBG_EVAL_NEWBIE_RULE,
  PUBG_EVAL_PENALTIES,
  PUBG_TIER_CHANGE_MARGIN,
  pubgTierLabel,
  type PubgEvalAdjustKey,
  type PubgEvalAdjustments,
  type PubgEvalItemKey,
} from "@nexus/types";
import { adminApi, type PubgEvaluationRow } from "@/lib/api-client";
import { Avatar, Button, LoadingSpinner } from "@/components/ui";
import type { AddToast } from "../shared";

/**
 * 배그 등급 평가(운영자).
 *
 * 대표 계정마다 내전 기록으로 낸 세부 평가를 보여준다. 줄을 펼치면 항목별 값과 점수,
 * 감점이 나오고, 묶음(교전·팀 기여·생존·결과)과 태도에 운영자 보정을 넣을 수 있다.
 * 여기서 보이는 점수는 계산만 한 값이다 — 「등급에 적용」을 눌러야 등급이 바뀐다.
 */
const SOURCE_LABELS: Record<PubgEvaluationRow["nexusTierSource"], string> = {
  NONE: "없음",
  SELF: "본인 신고",
  ADMIN: "운영자 지정",
  AUTO: "자동 산정",
};

/** 스트리머 평가 항목 — 스트리머 페이지 「평가」 탭과 같은 이름 */
const REVIEW_ITEMS = [
  ["manner", "매너"],
  ["shotcall", "콜"],
  ["carry", "캐리"],
  ["teamwork", "팀워크"],
  ["mental", "멘탈"],
] as const;

const ADJUST_KEYS: PubgEvalAdjustKey[] = [...PUBG_EVAL_GROUPS, "MANNER"];

/** 항목 값을 사람이 읽는 꼴로 */
function formatItemValue(key: PubgEvalItemKey, value: number) {
  switch (key) {
    case "headshotRate":
    case "damageShare":
      return `${Math.round(value * 100)}%`;
    case "killRank":
    case "placement":
    case "survivalOrder":
      return `상위 ${Math.max(1, Math.round((1 - value) * 100))}%`;
    case "survivedSec":
      return `${Math.floor(value / 60)}:${String(Math.round(value % 60)).padStart(2, "0")}`;
    case "damage":
    case "officialRank":
      return String(Math.round(value));
    default:
      return (Math.round(value * 100) / 100).toString();
  }
}

/** 죽은 순서는 「상위 %」가 어색해 따로 적는다 */
function itemText(key: PubgEvalItemKey, value: number) {
  if (key === "survivalOrder")
    return `팀원 ${Math.round(value * 100)}%보다 오래 생존`;
  return formatItemValue(key, value);
}

const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

export function PubgEvalTab({
  addToast,
  isAdmin,
}: {
  addToast: AddToast;
  isAdmin: boolean;
}) {
  const query = useQuery({
    queryKey: ["admin-pubg-evaluations"],
    queryFn: () => adminApi.getPubgEvaluations(),
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);
  useEffect(() => {
    if (query.isError) addToast("등급 평가 목록 로드 실패", "error");
  }, [query.isError, addToast]);

  const rows = query.data ?? [];
  const evaluated = rows.filter((row) => row.evaluation.score !== null);

  const handleBackfill = async () => {
    setFilling(true);
    try {
      const result = await adminApi.backfillPubgRoundDetails();
      addToast(
        `${result.checked}판 확인 · ${result.filled}판 채움 · ${result.missing}판 실패`,
        result.missing > 0 ? "error" : "success",
      );
      await query.refetch();
    } catch {
      addToast("세부 기록 채우기 실패", "error");
    } finally {
      setFilling(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="break-keep text-sm text-text-secondary">
          대표 계정 {rows.length}개 중 {evaluated.length}개 평가됨. 점수는
          계산만 한 값이고, 「등급에 적용」을 눌러야 등급이 바뀝니다.
        </p>
        <div className="flex gap-2">
          {isAdmin && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleBackfill}
              disabled={filling}
            >
              {filling ? "채우는 중…" : "이전 판 세부 기록 채우기"}
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            <RefreshCw className="mr-1.5 h-4 w-4" />
            다시 계산
          </Button>
        </div>
      </div>

      {query.isLoading ? (
        <div className="flex justify-center py-12">
          <LoadingSpinner />
        </div>
      ) : rows.length === 0 ? (
        <p className="rounded-xl bg-bg-secondary/60 px-4 py-10 text-center text-sm text-text-tertiary">
          등록된 배그 계정이 없습니다.
        </p>
      ) : (
        <div className="space-y-1.5">
          <div
            className={`${COLS} px-3 pb-1 text-[11px] text-text-tertiary sm:px-4`}
          >
            <span>계정</span>
            <span className="text-right">판</span>
            {PUBG_EVAL_GROUPS.map((group) => (
              <span key={group} className="hidden text-right md:block">
                {PUBG_EVAL_GROUP_LABELS[group]}
              </span>
            ))}
            <span className="hidden text-right md:block">감점</span>
            <span className="text-right">평가</span>
            <span className="text-right">지금 등급</span>
            <span />
          </div>
          {rows.map((row) => (
            <EvalRow
              key={row.id}
              row={row}
              open={openId === row.id}
              onToggle={() =>
                setOpenId((current) => (current === row.id ? null : row.id))
              }
              addToast={addToast}
              onChanged={() => void query.refetch()}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** 목록 칸 너비 — 머리줄과 각 줄이 같은 칸을 쓴다. 폰에서는 묶음 점수를 접는다 */
const COLS =
  "grid items-center gap-x-2 md:gap-x-3 grid-cols-[1fr_1.5rem_4rem_4.25rem_1rem] md:grid-cols-[1.6fr_2.5rem_3rem_3rem_3rem_3rem_3rem_5.5rem_6.5rem_1rem]";

function EvalRow({
  row,
  open,
  onToggle,
  addToast,
  onChanged,
}: {
  row: PubgEvaluationRow;
  open: boolean;
  onToggle: () => void;
  addToast: AddToast;
  onChanged: () => void;
}) {
  const { evaluation } = row;
  const differs =
    evaluation.score !== null && row.evaluatedTier !== row.nexusTier;
  return (
    <div className="overflow-hidden rounded-lg bg-bg-secondary/60">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={`${COLS} w-full px-3 py-2.5 text-left tabular-nums sm:px-4`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          {/* 폰에서는 이름 칸이 좁아 프로필 사진을 뺀다 */}
          <span className="hidden shrink-0 sm:block">
            <Avatar src={row.user.avatar} alt={row.user.username} size="sm" />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-bold text-text-primary">
              {row.user.username}
            </span>
            <span className="block truncate text-[11px] text-text-tertiary">
              {row.playerName}
              {row.pubgTier && ` · 공식 ${row.pubgTier}`}
            </span>
          </span>
        </span>
        <span className="text-right text-sm text-text-secondary">
          {evaluation.games}
        </span>
        {PUBG_EVAL_GROUPS.map((group) => (
          <span
            key={group}
            className="hidden text-right text-sm text-text-secondary md:block"
          >
            {evaluation.groups[group] ?? "–"}
            {!!evaluation.adjustments[group] && (
              <span className="ml-0.5 text-[10px] text-accent-info">*</span>
            )}
          </span>
        ))}
        <span className="hidden text-right text-sm text-text-secondary md:block">
          {evaluation.penalty.total > 0 ? `−${evaluation.penalty.total}` : "–"}
        </span>
        <span className="text-right">
          <span className="block whitespace-nowrap text-sm font-black text-text-primary">
            {evaluation.score === null ? "–" : pubgTierLabel(row.evaluatedTier)}
          </span>
          <span className="block whitespace-nowrap text-[11px] text-text-tertiary">
            {evaluation.score === null
              ? "기록 부족"
              : `${evaluation.score.toFixed(1)}점${evaluation.provisional ? " · 임시" : ""}`}
          </span>
        </span>
        <span className="text-right">
          <span
            className={`block whitespace-nowrap text-sm font-bold ${
              differs ? "text-accent-primary" : "text-text-secondary"
            }`}
          >
            {pubgTierLabel(row.nexusTier)}
          </span>
          <span className="block whitespace-nowrap text-[11px] text-text-tertiary">
            {SOURCE_LABELS[row.nexusTierSource]}
          </span>
        </span>
        <ChevronDown
          className={`h-4 w-4 text-text-tertiary transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <EvalDetail row={row} addToast={addToast} onChanged={onChanged} />
      )}
    </div>
  );
}

function EvalDetail({
  row,
  addToast,
  onChanged,
}: {
  row: PubgEvaluationRow;
  addToast: AddToast;
  onChanged: () => void;
}) {
  const { evaluation } = row;
  const [draft, setDraft] = useState<Record<PubgEvalAdjustKey, string>>(() => {
    const out = {} as Record<PubgEvalAdjustKey, string>;
    for (const key of ADJUST_KEYS)
      out[key] = String(evaluation.adjustments[key] ?? 0);
    return out;
  });
  const [note, setNote] = useState(row.balanceAdjustNote ?? "");
  const [busy, setBusy] = useState<"save" | "apply" | "ability" | null>(null);
  // 6각형 능력치의 운영·소통 — 비워 두면 프로필에 「평가 없음」
  const [ops, setOps] = useState(
    row.opsRating != null ? String(row.opsRating) : "",
  );
  const [comms, setComms] = useState(
    row.commsRating != null ? String(row.commsRating) : "",
  );

  const handleSaveAbility = async () => {
    const parse = (text: string) => {
      if (text.trim() === "") return null;
      const value = Number(text);
      return Number.isInteger(value) && value >= 0 && value <= 100
        ? value
        : undefined;
    };
    const opsValue = parse(ops);
    const commsValue = parse(comms);
    if (opsValue === undefined || commsValue === undefined) {
      addToast("운영·소통은 0~100 사이 정수로 넣어 주세요", "error");
      return;
    }
    setBusy("ability");
    try {
      await adminApi.setPubgAbilities(row.id, {
        ops: opsValue,
        comms: commsValue,
      });
      addToast("능력치를 저장했습니다", "success");
      onChanged();
    } catch {
      addToast("능력치 저장 실패", "error");
    } finally {
      setBusy(null);
    }
  };

  const parsed: PubgEvalAdjustments = {};
  for (const key of ADJUST_KEYS) {
    const value = Number(draft[key]);
    if (Number.isFinite(value) && value !== 0) parsed[key] = Math.round(value);
  }
  const hasAdjust = Object.keys(parsed).length > 0;

  const handleSave = async () => {
    if (hasAdjust && !note.trim()) {
      addToast("보정 사유를 적어 주세요", "error");
      return;
    }
    setBusy("save");
    try {
      await adminApi.setPubgAdjustments(row.id, parsed, note);
      addToast("보정을 저장했습니다", "success");
      onChanged();
    } catch {
      addToast("보정 저장 실패", "error");
    } finally {
      setBusy(null);
    }
  };

  const handleApply = async () => {
    setBusy("apply");
    try {
      await adminApi.applyPubgEvaluation(row.id);
      addToast("등급에 적용했습니다", "success");
      onChanged();
    } catch {
      addToast("등급 적용 실패", "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3 border-t border-bg-tertiary/70 bg-bg-primary/50 p-2 sm:space-y-4 sm:p-4">
      {evaluation.score === null ? (
        <p className="break-keep text-sm text-text-tertiary">
          평가할 기록이 없습니다. 공식 랭크가 있거나, PUBG 에서 자동으로 받은
          판이 6판 이상이어야 합니다.
        </p>
      ) : (
        <>
          {evaluation.newbie && (
            <p className="break-keep rounded-lg bg-accent-danger/10 px-3 py-2 text-xs text-accent-danger">
              배린이 판정 — 판당 킬 {PUBG_EVAL_NEWBIE_RULE.killsBelow} 미만이고
              판당 딜량 {PUBG_EVAL_NEWBIE_RULE.damageBelow} 미만이라, 다른
              항목과 상관없이 배린이로 봅니다.
            </p>
          )}
          {/* 묶음마다 세부 항목 — 실제 값과 0~100 점수 */}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {PUBG_EVAL_GROUPS.map((group) => (
              <div key={group} className="rounded-lg bg-bg-secondary/70 p-3">
                <div className="flex items-baseline justify-between">
                  <p className="text-sm font-bold text-text-primary">
                    {PUBG_EVAL_GROUP_LABELS[group]}
                  </p>
                  <p className="whitespace-nowrap text-lg font-black tabular-nums text-text-primary">
                    {evaluation.groups[group] ?? "–"}
                    {!!evaluation.adjustments[group] && (
                      <span className="ml-1 text-[11px] font-normal text-accent-info">
                        기록 {evaluation.autoGroups[group]}{" "}
                        {signed(evaluation.adjustments[group]!)}
                      </span>
                    )}
                  </p>
                </div>
                <div className="mt-2 space-y-2">
                  {PUBG_EVAL_ITEMS.filter((item) => item.group === group).map(
                    (item) => {
                      const value = evaluation.items[item.key];
                      return (
                        <div key={item.key}>
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="whitespace-nowrap text-text-secondary">
                              {item.label}
                            </span>
                            <span className="whitespace-nowrap tabular-nums text-text-tertiary">
                              {value
                                ? itemText(item.key, value.value)
                                : "기록 없음"}
                              {value && (
                                <span className="ml-1.5 font-bold text-text-primary">
                                  {value.score}
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-tertiary">
                            <div
                              className="h-full rounded-full bg-accent-primary/80"
                              style={{ width: `${value?.score ?? 0}%` }}
                            />
                          </div>
                        </div>
                      );
                    },
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-bg-secondary/70 px-3 py-2 text-xs">
            <span className="font-bold text-text-primary">감점</span>
            {PUBG_EVAL_PENALTIES.map((rule) => {
              const item = evaluation.penalty.items[rule.key];
              return (
                <span
                  key={rule.key}
                  className={`whitespace-nowrap ${
                    item.count > 0 ? "text-accent-danger" : "text-text-tertiary"
                  }`}
                >
                  {rule.label} {item.count}회
                  {item.points > 0 && ` (−${item.points})`}
                </span>
              );
            })}
            <span className="ml-auto whitespace-nowrap font-bold text-text-primary">
              합계{" "}
              {evaluation.penalty.total > 0
                ? `−${evaluation.penalty.total}`
                : "0"}
            </span>
          </div>
        </>
      )}

      {/* 점수로는 다른 등급인데 변화 제한 때문에 덜 움직이는 경우를 알려 준다 */}
      {row.scoreTier && row.scoreTier !== row.evaluatedTier && (
        <p className="break-keep rounded-lg bg-bg-secondary/70 px-3 py-2 text-xs text-text-secondary">
          점수로는 {pubgTierLabel(row.scoreTier)}이지만, 등급이 확확 바뀌지 않게
          기준을 {PUBG_TIER_CHANGE_MARGIN}점 넘게 지나야 바뀌고 한 번에 한
          단계만 움직여서 이번에는 {pubgTierLabel(row.evaluatedTier)}입니다.
        </p>
      )}

      {/* 스트리머 평가 — 점수에는 들어가지 않는다. 보정을 넣을 때 참고한다 */}
      {row.reviewSummary && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-bg-secondary/70 px-3 py-2 text-xs">
          <span className="whitespace-nowrap font-bold text-text-primary">
            스트리머 평가 {row.reviewSummary.average.toFixed(1)}
            <span className="ml-1 font-normal text-text-tertiary">
              ({row.reviewSummary.count}개 · 점수에 반영 안 됨)
            </span>
          </span>
          {REVIEW_ITEMS.map(([key, label]) => (
            <span key={key} className="whitespace-nowrap text-text-secondary">
              {label}{" "}
              <span className="font-bold text-text-primary">
                {row.reviewSummary!.items[key].toFixed(1)}
              </span>
            </span>
          ))}
        </div>
      )}

      {/* 6각형 능력치 — 기록으로 알 수 없는 운영·소통을 운영자가 넣는다 */}
      <div className="rounded-lg bg-bg-secondary/70 p-3">
        <p className="text-sm font-bold text-text-primary">
          능력치 (운영·소통)
        </p>
        <p className="mt-0.5 break-keep text-xs text-text-tertiary">
          프로필의 6각형 능력치에 나옵니다(0~100). 비워 두면 「평가
          없음」입니다. 편성 점수와 등급에는 들어가지 않습니다.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          {(
            [
              ["운영", ops, setOps],
              ["소통", comms, setComms],
            ] as const
          ).map(([label, value, setValue]) => (
            <label key={label} className="block w-24">
              <span className="block whitespace-nowrap text-xs text-text-secondary">
                {label}
              </span>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder="-"
                className="mt-1 w-full rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm tabular-nums text-text-primary"
              />
            </label>
          ))}
          <Button
            variant="secondary"
            size="sm"
            className="ml-auto"
            onClick={handleSaveAbility}
            disabled={busy !== null}
          >
            {busy === "ability" ? "저장 중…" : "능력치 저장"}
          </Button>
        </div>
      </div>

      {/* 운영자 보정 — 숫자로 안 보이는 부분을 묶음마다 더하거나 뺀다 */}
      <div className="rounded-lg bg-bg-secondary/70 p-3">
        <p className="text-sm font-bold text-text-primary">운영자 보정</p>
        <p className="mt-0.5 break-keep text-xs text-text-tertiary">
          묶음 점수에 더하거나 뺍니다(±{PUBG_EVAL_ADJUST_LIMIT}). 태도는 최종
          점수에 바로 반영됩니다. 자동 재계산이 지우지 않습니다.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {ADJUST_KEYS.map((key) => (
            <label key={key} className="block">
              <span className="block whitespace-nowrap text-xs text-text-secondary">
                {PUBG_EVAL_ADJUST_LABELS[key]}
              </span>
              <input
                type="number"
                inputMode="numeric"
                min={-PUBG_EVAL_ADJUST_LIMIT}
                max={PUBG_EVAL_ADJUST_LIMIT}
                value={draft[key]}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    [key]: event.target.value,
                  }))
                }
                className="mt-1 w-full rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm tabular-nums text-text-primary"
              />
            </label>
          ))}
        </div>
        <label className="mt-2 block">
          <span className="block text-xs text-text-secondary">사유</span>
          <input
            type="text"
            maxLength={200}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="예: 오더 담당, 팀킬·이탈 반복"
            className="mt-1 w-full rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm text-text-primary"
          />
        </label>
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleSave}
            disabled={busy !== null}
          >
            {busy === "save" ? "저장 중…" : "보정 저장"}
          </Button>
          <Button
            size="sm"
            onClick={handleApply}
            disabled={busy !== null || evaluation.score === null}
          >
            {busy === "apply"
              ? "적용 중…"
              : `등급에 적용 (${pubgTierLabel(row.evaluatedTier)})`}
          </Button>
        </div>
      </div>
    </div>
  );
}
