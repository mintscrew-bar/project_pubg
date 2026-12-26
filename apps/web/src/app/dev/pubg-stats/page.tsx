"use client";

import { PubgMatchHistory } from "@/components/pubg/PubgMatchHistory";
import { SAMPLE_PUBG_HISTORY } from "./sample";

/**
 * 배그 전적 화면 미리보기 — 실제 컴포넌트에 예시 값을 넣어 본다.
 * 숫자는 모두 예시다. 판 목록은 서버에서 읽으므로 로그인 없이는 불러오지 못한다.
 */
export default function PubgStatsPreviewPage() {
  return (
    <div className="mx-auto max-w-6xl py-4 sm:px-4 sm:py-6">
      <PubgMatchHistory history={SAMPLE_PUBG_HISTORY} />
    </div>
  );
}
