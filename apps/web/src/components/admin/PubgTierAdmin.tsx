"use client";

// 운영자용 배그 등급 조작 — 본인 신고 확인 목록, 등급 직접 지정.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PUBG_TIERS, pubgTierFromScore, pubgTierLabel } from "@nexus/types";
import { adminApi } from "@/lib/api-client";
import { Button } from "@/components/ui";

/**
 * 확인을 기다리는 본인 신고 목록.
 *
 * 자동 산정과 2단계 이상 벌어진 신고만 여기 온다(그보다 작은 차이는 바로 반영된다).
 * 기다리는 신고가 없으면 아무것도 그리지 않는다 — 대시보드에 빈 상자를 남기지 않는다.
 */
export function PubgClaimsCard() {
  const queryClient = useQueryClient();
  const claimsQuery = useQuery({
    queryKey: ["admin", "pubg-claims"],
    queryFn: () => adminApi.getPubgClaims(),
  });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const claims = claimsQuery.data ?? [];
  if (claims.length === 0) return null;

  const resolve = async (accountId: string, approve: boolean) => {
    setBusyId(accountId);
    setError(null);
    try {
      await adminApi.resolvePubgClaim(accountId, approve);
      await queryClient.invalidateQueries({
        queryKey: ["admin", "pubg-claims"],
      });
    } catch (err: any) {
      setError(err?.response?.data?.message || "처리하지 못했습니다.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="rounded-xl border border-accent-warning/30 bg-accent-warning/5 p-3 sm:p-4">
      <h3 className="text-sm font-semibold text-text-primary">
        배그 등급 신고 확인{" "}
        <span className="text-accent-warning">{claims.length}</span>
      </h3>
      <p className="mt-1 break-keep text-xs text-text-tertiary">
        본인이 신고한 등급이 자동 산정과 2단계 이상 차이 나는 계정입니다.
        승인하면 신고한 등급이 반영되고, 반려하면 지금 등급이 유지됩니다.
      </p>
      {error && <p className="mt-2 text-xs text-accent-danger">{error}</p>}
      <div className="mt-3 space-y-1.5">
        {claims.map((claim) => (
          <div
            key={claim.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-bg-secondary px-3 py-2 text-xs"
          >
            <div className="min-w-0">
              <p className="truncate font-semibold text-text-primary">
                {claim.user.username}
                <span className="ml-2 font-normal text-text-tertiary">
                  {claim.playerName}
                </span>
              </p>
              <p className="mt-0.5 whitespace-nowrap text-text-secondary">
                지금 {pubgTierLabel(claim.nexusTier)}
                {claim.nexusScore != null ? ` (${claim.nexusScore}점)` : ""} →
                신고 {pubgTierLabel(pubgTierFromScore(claim.claimedScore))}
                {claim.claimedScore != null ? ` (${claim.claimedScore}점)` : ""}
                {claim.pubgTier ? ` · 공식 ${claim.pubgTier}` : ""}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={busyId === claim.id}
                onClick={() => resolve(claim.id, false)}
              >
                반려
              </Button>
              <Button
                size="sm"
                disabled={busyId === claim.id}
                onClick={() => resolve(claim.id, true)}
              >
                승인
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 등급 직접 지정 — 자동 산정이 눈에 띄게 틀렸을 때 운영자가 고친다.
 * 운영자가 정한 등급은 자동 산정이 다시 덮지 않는다.
 */
export function PubgTierSelect({
  accountId,
  tier,
}: {
  accountId: string;
  tier: string | null;
}) {
  const [value, setValue] = useState(tier ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );

  const change = async (next: string) => {
    if (!next) return;
    const previous = value;
    setValue(next);
    setState("saving");
    try {
      await adminApi.setPubgTier(accountId, next, "운영자 직접 지정");
      setState("saved");
    } catch {
      setValue(previous);
      setState("error");
    }
  };

  return (
    <span className="flex items-center gap-1.5">
      <select
        aria-label="배그 등급 지정"
        value={value}
        disabled={state === "saving"}
        onChange={(e) => change(e.target.value)}
        className="rounded border border-bg-tertiary bg-bg-secondary px-1.5 py-0.5 text-xs text-text-primary"
      >
        <option value="" disabled>
          등급 산정 전
        </option>
        {PUBG_TIERS.map((item) => (
          <option key={item} value={item}>
            {pubgTierLabel(item)}
          </option>
        ))}
      </select>
      {state === "saved" && <span className="text-accent-success">저장됨</span>}
      {state === "error" && <span className="text-accent-danger">실패</span>}
    </span>
  );
}
