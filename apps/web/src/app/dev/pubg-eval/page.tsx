"use client";

import { PubgEvalTab } from "@/components/admin/game/PubgEvalTab";

/**
 * 운영자 「배그 등급 평가」 탭 미리보기.
 * 목록은 서버에서 읽으므로 운영자로 로그인하지 않으면 비어 보인다.
 */
export default function PubgEvalPreviewPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <PubgEvalTab addToast={() => undefined} isAdmin />
    </div>
  );
}
