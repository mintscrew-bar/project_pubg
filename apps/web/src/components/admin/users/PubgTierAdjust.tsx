"use client";

import { useRef, useState } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import {
  PUBG_EVAL_ADJUST_LABELS,
  PUBG_EVAL_ADJUST_LIMIT,
  PUBG_EVAL_GROUPS,
  PUBG_EVAL_GROUP_LABELS,
  PUBG_EVAL_ITEMS,
  PUBG_EVAL_NEWBIE_RULE,
  PUBG_EVAL_PENALTIES,
  PUBG_NEWBIE_TIER,
  PUBG_TIERS,
  PUBG_TIER_BANDS,
  PUBG_TIER_CHANGE_MARGIN,
  pubgTierBandLabel,
  pubgTierLabel,
  type PubgEvalAdjustKey,
  type PubgEvalAdjustments,
  type PubgEvalItemKey,
} from "@nexus/types";
import { adminApi, type PubgEvaluationRow } from "@/lib/api-client";
import { Button } from "@/components/ui";
import { PubgAbilityHexagon } from "@/components/pubg/PubgAbilityHexagon";
import type { AddToast } from "../shared";

/**
 * 배그 등급 조정(운영자) — 유저 관리의 유저 상세 「등급」 탭에 들어간다.
 *
 * 왼쪽에 기록(항목별 값·점수·감점), 오른쪽에 조정(등급·상·중·하, 능력치, 보정)이 나온다.
 * 여기서 보이는 평가 점수는 계산만 한 값이다 — 등급은 「등급에 적용」을 누르거나
 * 운영자가 직접 골라 저장해야 바뀐다.
 *
 * 전에는 「배그 등급 평가」 탭이 따로 있었는데, 사람을 찾는 일이 유저 관리와 겹쳐
 * 합쳤다(사용자 결정 2027-01-01).
 */
/** 기록 한 줄의 칸 — 항목 · 기록 · 막대 · 점수. 폰에서는 막대가 아래 줄로 내려간다 */
const ITEM_COLS =
  "grid items-center gap-x-3 gap-y-1 grid-cols-[minmax(0,1fr)_auto_1.75rem] sm:grid-cols-[7rem_9.5rem_minmax(0,1fr)_1.75rem]";

/** 폰 캐러셀의 칸 이름 — 화면에 놓인 순서 */
const SLIDES = ["기록", "등급", "능력치", "운영자 보정"] as const;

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

/** 목록 위 도구 — 기록을 다시 읽어 평가를 새로 계산한다 */
export function PubgEvalTools({
  addToast,
  isAdmin,
  busy,
  onRefresh,
}: {
  addToast: AddToast;
  isAdmin: boolean;
  busy: boolean;
  onRefresh: () => Promise<unknown>;
}) {
  const [filling, setFilling] = useState(false);
  const handleBackfill = async () => {
    setFilling(true);
    try {
      const result = await adminApi.backfillPubgRoundDetails();
      addToast(
        `${result.checked}판 확인 · ${result.filled}판 채움 · ${result.missing}판 실패`,
        result.missing > 0 ? "error" : "success",
      );
      await onRefresh();
    } catch {
      addToast("세부 기록 채우기 실패", "error");
    } finally {
      setFilling(false);
    }
  };
  return (
    <div className="flex flex-wrap gap-2">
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
        onClick={() => void onRefresh()}
        disabled={busy}
      >
        <RefreshCw className="mr-1.5 h-4 w-4" />
        등급 다시 계산
      </Button>
    </div>
  );
}

/** 평가와 지금 등급이 다른 계정인지 */
export function pubgTierDiffers(row: PubgEvaluationRow) {
  return row.evaluation.score !== null && row.evaluatedTier !== row.nexusTier;
}

/** 유저 목록의 「배그 등급」 칸 — 배그 닉, 지금 등급(상·중·하), 평가와 다르면 그 등급 */
export function PubgTierCell({
  row,
  onOpen,
}: {
  row: PubgEvaluationRow | undefined;
  onOpen: () => void;
}) {
  if (!row) return <span className="text-xs text-text-muted">계정 없음</span>;
  const differs = pubgTierDiffers(row);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group block text-left"
      aria-label={`${row.user.username} 등급 조정`}
    >
      <span
        className={`block whitespace-nowrap text-sm font-bold group-hover:underline ${
          differs ? "text-accent-primary" : "text-text-primary"
        }`}
      >
        {pubgTierBandLabel(row.nexusTier, row.nexusBand)}
      </span>
      <span className="block whitespace-nowrap text-[11px] text-text-muted">
        {differs ? (
          <span className="inline-flex items-center gap-0.5 text-accent-primary">
            평가
            <ArrowRight className="h-3 w-3" aria-hidden />
            {pubgTierLabel(row.evaluatedTier)}
          </span>
        ) : (
          row.playerName
        )}
      </span>
    </button>
  );
}

export function PubgTierAdjust({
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
  const [busy, setBusy] = useState<
    "save" | "apply" | "ability" | "tier" | null
  >(null);
  // 등급 직접 고르기 — 저장을 눌러야 바뀐다
  const [tierPick, setTierPick] = useState(row.nexusTier ?? "");
  const [bandPick, setBandPick] = useState<string>(row.nexusBand ?? "중");
  // 배린이는 상·중·하를 나누지 않는다
  const bandless = tierPick === PUBG_NEWBIE_TIER;
  const tierChanged =
    !!tierPick &&
    (tierPick !== row.nexusTier ||
      (!bandless && bandPick !== (row.nexusBand ?? "")));
  const pickLabel = pubgTierBandLabel(
    tierPick,
    bandless ? null : (bandPick as (typeof PUBG_TIER_BANDS)[number]),
  );
  const [tierNote, setTierNote] = useState("");

  const handleSetTier = async () => {
    if (!tierPick) {
      addToast("등급을 골라 주세요", "error");
      return;
    }
    setBusy("tier");
    try {
      await adminApi.setPubgTier(
        row.id,
        tierPick,
        tierNote.trim() || "운영자 직접 지정",
        bandless ? null : bandPick,
      );
      addToast(
        `${row.user.username} 님을 ${pickLabel}(으)로 바꿨습니다`,
        "success",
      );
      setTierNote("");
      onChanged();
    } catch {
      addToast("등급 저장 실패", "error");
    } finally {
      setBusy(null);
    }
  };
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

  // 폰 캐러셀 — 지금 보이는 칸
  const trackRef = useRef<HTMLDivElement>(null);
  const [slide, setSlide] = useState(0);
  const handleScroll = () => {
    const track = trackRef.current;
    if (!track || track.clientWidth === 0) return;
    // 칸 사이 간격(12px)까지 한 장의 폭으로 본다
    setSlide(Math.round(track.scrollLeft / (track.clientWidth + 12)));
  };
  const goSlide = (index: number) => {
    const track = trackRef.current;
    if (!track) return;
    track.scrollTo({
      left: index * (track.clientWidth + 12),
      behavior: "smooth",
    });
  };

  return (
    <div>
      {/* 폰 — 칸을 옆으로 넘긴다. 위 단추로 바로 가고, 넘기면 단추가 따라온다 */}
      <div className="mb-2 grid grid-cols-4 gap-1 lg:hidden" role="tablist">
        {SLIDES.map((label, index) => (
          <button
            key={label}
            type="button"
            role="tab"
            aria-selected={slide === index}
            onClick={() => goSlide(index)}
            className={`whitespace-nowrap py-2 text-xs font-bold transition-colors ${
              slide === index
                ? "bg-accent-primary text-white"
                : "bg-bg-secondary text-text-secondary"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        ref={trackRef}
        onScroll={handleScroll}
        className="flex snap-x snap-mandatory items-start gap-3 overflow-x-auto [scrollbar-width:none] lg:grid lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-4 lg:overflow-visible [&::-webkit-scrollbar]:hidden"
      >
        {/* 왼쪽 — 기록 */}
        <div className="space-y-3 w-full shrink-0 snap-start lg:w-auto">
          {evaluation.score === null ? (
            <p className="break-keep text-sm text-text-tertiary">
              평가할 기록이 없습니다. 공식 랭크가 있거나, PUBG 에서 자동으로
              받은 판이 6판 이상이어야 합니다.
            </p>
          ) : (
            <>
              {evaluation.newbie && (
                <p className="break-keep rounded-lg bg-accent-danger/10 px-3 py-2 text-xs text-accent-danger">
                  배린이 판정 — 판당 킬 {PUBG_EVAL_NEWBIE_RULE.killsBelow}{" "}
                  미만이고 판당 딜량 {PUBG_EVAL_NEWBIE_RULE.damageBelow}{" "}
                  미만이라, 다른 항목과 상관없이 배린이로 봅니다.
                </p>
              )}
              {/*
              묶음마다 세부 항목 — 한 줄에 「항목 · 기록 · 막대 · 점수」.
              전에는 묶음 카드를 두 칸으로 놓고 가는 막대 위에 작은 글자를 얹어서 읽기
              어려웠다. 한 칸으로 쌓고 막대를 굵게, 점수를 막대 끝 같은 자리에 둔다.
            */}
              <div className="bg-bg-secondary/70 p-3">
                <div
                  className={`${ITEM_COLS} pb-1 text-[11px] text-text-tertiary`}
                >
                  <span>항목</span>
                  <span className="text-right">기록</span>
                  <span className="hidden sm:block">점수 (0~100)</span>
                  <span />
                </div>
                {PUBG_EVAL_GROUPS.map((group) => (
                  <div
                    key={group}
                    className="mt-2 border-t border-bg-tertiary/70 pt-2 first:mt-0"
                  >
                    <div className="flex items-baseline justify-between pb-1.5">
                      <p className="text-sm font-black text-text-primary">
                        {PUBG_EVAL_GROUP_LABELS[group]}
                      </p>
                      <p className="whitespace-nowrap text-base font-black tabular-nums text-accent-primary">
                        {!!evaluation.adjustments[group] && (
                          <span className="mr-1.5 text-[11px] font-normal text-accent-info">
                            기록 {evaluation.autoGroups[group]}{" "}
                            {signed(evaluation.adjustments[group]!)}
                          </span>
                        )}
                        {evaluation.groups[group] ?? "–"}
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      {PUBG_EVAL_ITEMS.filter(
                        (item) => item.group === group,
                      ).map((item) => {
                        const value = evaluation.items[item.key];
                        return (
                          <div
                            key={item.key}
                            className={`${ITEM_COLS} text-sm`}
                          >
                            <span className="whitespace-nowrap text-text-secondary">
                              {item.label}
                            </span>
                            <span className="whitespace-nowrap text-right text-xs tabular-nums text-text-tertiary">
                              {value
                                ? itemText(item.key, value.value)
                                : "기록 없음"}
                            </span>
                            {/* 폰에서는 막대를 아래 줄 전체 폭으로 내린다 */}
                            <span className="order-last col-span-full block h-2.5 bg-bg-tertiary sm:order-none sm:col-span-1">
                              <span
                                className="block h-full bg-accent-primary"
                                style={{ width: `${value?.score ?? 0}%` }}
                              />
                            </span>
                            <span className="text-right font-bold tabular-nums text-text-primary">
                              {value ? value.score : "–"}
                            </span>
                          </div>
                        );
                      })}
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
                        item.count > 0
                          ? "text-accent-danger"
                          : "text-text-tertiary"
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
              점수로는 {pubgTierLabel(row.scoreTier)}이지만, 등급이 확확 바뀌지
              않게 기준을 {PUBG_TIER_CHANGE_MARGIN}점 넘게 지나야 바뀌고 한 번에
              한 단계만 움직여서 이번에는 {pubgTierLabel(row.evaluatedTier)}
              입니다.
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
                <span
                  key={key}
                  className="whitespace-nowrap text-text-secondary"
                >
                  {label}{" "}
                  <span className="font-bold text-text-primary">
                    {row.reviewSummary!.items[key].toFixed(1)}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* 오른쪽 — 조정: 등급 · 보정 · 능력치 */}
        <div className="contents lg:block lg:space-y-3">
          {/* 등급 — 평가대로 적용하거나 운영자가 직접 고른다 */}
          <div className="bg-bg-secondary/70 p-3 w-full shrink-0 snap-start lg:w-auto">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-bold text-text-primary">등급</p>
              <p className="whitespace-nowrap text-xs text-text-tertiary">
                지금{" "}
                <span className="font-bold text-text-primary">
                  {pubgTierBandLabel(row.nexusTier, row.nexusBand)}
                </span>{" "}
                · {SOURCE_LABELS[row.nexusTierSource]}
              </p>
            </div>
            <div className="mt-2.5 grid grid-cols-5 gap-1">
              {PUBG_TIERS.map((tier) => {
                const picked = tierPick === tier;
                return (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => setTierPick(tier)}
                    aria-pressed={picked}
                    className={`relative whitespace-nowrap py-2 text-xs font-bold transition-colors ${
                      picked
                        ? "bg-accent-primary text-white"
                        : "bg-bg-primary text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    {pubgTierLabel(tier)}
                    {/* 기록으로 낸 평가 등급에는 작은 표시를 붙인다 */}
                    {evaluation.score !== null &&
                      row.evaluatedTier === tier && (
                        <span
                          className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${picked ? "bg-white" : "bg-accent-info"}`}
                          aria-label="평가 등급"
                        />
                      )}
                  </button>
                );
              })}
            </div>
            {/* 등급 안 상·중·하 — 배린이는 나누지 않는다 */}
            <div className="mt-1 grid grid-cols-3 gap-1">
              {PUBG_TIER_BANDS.map((band) => {
                const picked = !bandless && bandPick === band;
                return (
                  <button
                    key={band}
                    type="button"
                    onClick={() => setBandPick(band)}
                    disabled={bandless || !tierPick}
                    aria-pressed={picked}
                    className={`py-2 text-xs font-bold transition-colors disabled:opacity-40 ${
                      picked
                        ? "bg-accent-primary text-white"
                        : "bg-bg-primary text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    {band}
                  </button>
                );
              })}
            </div>
            {evaluation.score !== null && (
              <p className="mt-1.5 flex items-center gap-1 text-[11px] text-text-tertiary">
                <span className="h-1.5 w-1.5 rounded-full bg-accent-info" />
                평가 {pubgTierLabel(row.evaluatedTier)} ·{" "}
                {evaluation.score.toFixed(1)}점
              </p>
            )}
            <input
              type="text"
              maxLength={200}
              value={tierNote}
              onChange={(event) => setTierNote(event.target.value)}
              placeholder="사유 (선택)"
              aria-label="등급 변경 사유"
              className="mt-2.5 w-full border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm text-text-primary"
            />
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleApply}
                disabled={busy !== null || evaluation.score === null}
              >
                {busy === "apply"
                  ? "적용 중…"
                  : `등급에 적용 (${pubgTierLabel(row.evaluatedTier)})`}
              </Button>
              <Button
                size="sm"
                onClick={handleSetTier}
                disabled={busy !== null || !tierChanged}
              >
                {busy === "tier"
                  ? "저장 중…"
                  : tierChanged
                    ? `${pickLabel} 저장`
                    : "등급 저장"}
              </Button>
            </div>
            <p className="mt-2 break-keep text-[11px] text-text-tertiary">
              직접 고른 등급과 상·중·하는 「운영자 지정」이 되어 자동 산정이
              덮지 않습니다.
            </p>
          </div>

          {/* 6각형 능력치 — 기록으로 알 수 없는 운영·소통을 운영자가 넣는다 */}
          <div className="bg-bg-secondary/70 p-3 w-full shrink-0 snap-start lg:w-auto">
            <p className="text-sm font-bold text-text-primary">능력치</p>
            <p className="mt-0.5 break-keep text-xs text-text-tertiary">
              프로필의 6각형 능력치에 나옵니다(0~100). 비워 두면 「평가
              없음」입니다. 편성 점수와 등급에는 들어가지 않습니다.
            </p>
            {/* 프로필에 나가는 것과 같은 그림 + 항목별 숫자 */}
            {row.abilities && (
              <div className="mt-2 grid grid-cols-[minmax(0,1fr)_7.5rem] items-center gap-2">
                <PubgAbilityHexagon abilities={row.abilities} />
                <dl className="space-y-1 text-xs">
                  {row.abilities.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-baseline justify-between gap-2"
                    >
                      <dt className="whitespace-nowrap text-text-secondary">
                        {item.label}
                      </dt>
                      <dd className="whitespace-nowrap font-bold tabular-nums text-text-primary">
                        {item.value ?? "–"}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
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
          <div className="bg-bg-secondary/70 p-3 w-full shrink-0 snap-start lg:w-auto">
            <p className="text-sm font-bold text-text-primary">운영자 보정</p>
            <p className="mt-0.5 break-keep text-xs text-text-tertiary">
              묶음 점수에 더하거나 뺍니다(±{PUBG_EVAL_ADJUST_LIMIT}). 태도는
              최종 점수에 바로 반영됩니다. 자동 재계산이 지우지 않습니다.
            </p>
            <div className="mt-3 grid grid-cols-3 gap-2 lg:grid-cols-5">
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
                    className="mt-1 w-full rounded-lg border border-bg-tertiary bg-bg-primary px-2 py-2 text-sm tabular-nums text-text-primary"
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
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
