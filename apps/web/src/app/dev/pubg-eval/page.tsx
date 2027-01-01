"use client";

import { UsersTab } from "@/components/admin/users/UsersTab";

/**
 * 운영자 「유저 관리」 탭 미리보기(배그 등급 칸·「등급」 탭 포함).
 * 목록은 서버에서 읽으므로 운영자로 로그인하지 않으면 비어 보인다.
 */
export default function PubgEvalPreviewPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <UsersTab addToast={() => undefined} isAdmin />
    </div>
  );
}
