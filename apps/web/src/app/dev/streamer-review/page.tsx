"use client";

import { StreamerReviewsTab } from "@/app/streamers/[id]/_StreamerReviewsTab";

/**
 * 스트리머 페이지 「평가」 탭 미리보기 — 실제 컴포넌트를 띄운다.
 * 목록은 서버에서 읽으므로 실제 스트리머 ID 가 아니면 불러오지 못한다.
 */
export default function StreamerReviewPreviewPage() {
  return (
    <div className="mx-auto max-w-5xl py-4 sm:px-4 sm:py-6">
      <div className="overflow-hidden border-bg-tertiary bg-bg-secondary sm:rounded-xl sm:border">
        <StreamerReviewsTab streamerId="preview" isOwner={false} />
      </div>
    </div>
  );
}
