"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { DEFAULT_GAME_PREFIX } from "@/lib/game-links";

/**
 * 종합 홈(`/`).
 *
 * 랜딩은 `page.tsx` 에서 서버 컴포넌트로 렌더해 prop 으로 받으므로, 비로그인 사용자와
 * 검색봇에는 본문이 그대로 나간다.
 *
 * 로그인한 사람은 랜딩을 볼 이유가 없어 게임 홈(`/pubg`)으로 보낸다(사용자 결정 2027-01-01).
 * 로그인 쿠키는 `/api/auth` 경로에만 붙어 서버(프록시)에서는 로그인 여부를 알 수 없다.
 * 그래서 브라우저에서 옮긴다 — 로그인 확인이 끝나기 전에도 「로그인한 적 있음」 힌트가
 * 있으면 바로 옮겨 랜딩이 오래 비치지 않게 한다. 힌트가 낡았어도(세션 만료) 게임 홈은
 * 비로그인으로도 열리는 화면이라 문제가 없다.
 */
export default function HomeClient({ landing }: { landing: React.ReactNode }) {
  const router = useRouter();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

  useEffect(() => {
    let hinted = false;
    try {
      hinted = !!localStorage.getItem("nexus_session");
    } catch {
      // 저장소를 못 읽으면 로그인 확인 결과만 따른다
    }
    if (isAuthenticated || hinted) router.replace(DEFAULT_GAME_PREFIX);
  }, [isAuthenticated, router]);

  return <>{landing}</>;
}
