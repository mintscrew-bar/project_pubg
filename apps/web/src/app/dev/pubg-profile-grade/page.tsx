"use client";

import { buildPubgAbilities } from "@nexus/types";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import {
  PubgProfileGrade,
  pubgHistoryQueryKey,
} from "@/components/pubg/PubgProfileGrade";
import { SAMPLE_PUBG_HISTORY } from "../pubg-stats/sample";

/**
 * 프로필 왼쪽 카드의 「편성 등급」 칸 미리보기 — 실제 부품에 예시 값을 넣는다.
 * `?staff=1` 운영자가 볼 때(점수·능력치 숫자) · `?unrated=1` 운영·소통을 안 넣은 사람
 */
const USER_ID = "preview-user";

export default function PubgProfileGradePreviewPage() {
  const params = useSearchParams();
  const staff = params.get("staff") === "1";
  const unrated = params.get("unrated") === "1";
  const client = useQueryClient();
  // 서버 대신 예시 전적을 넣어 둔다
  client.setQueryData(pubgHistoryQueryKey(USER_ID), {
    ...SAMPLE_PUBG_HISTORY,
    abilities: buildPubgAbilities(
      {
        kills: 27,
        damage: 27,
        survival: 56,
        ops: unrated ? null : 60,
        comms: unrated ? null : 70,
        teamplay: 33,
      },
      staff,
    ),
  });
  return (
    <div className="mx-auto w-full max-w-[440px] p-3 sm:p-6">
      <div className="rounded-xl border border-bg-tertiary bg-bg-secondary px-4 pb-4 pt-1">
        <PubgProfileGrade
          userId={USER_ID}
          account={{
            playerName: "Psycopomp_M24",
            lastMatchShard: "STEAM",
            nexusTier: "8",
            nexusBand: "상",
            provisional: true,
            nexusScore: staff ? 37 : null,
          }}
        />
      </div>
    </div>
  );
}
