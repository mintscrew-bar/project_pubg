"use client";

import { useSearchParams } from "next/navigation";
import { lastGameOrDefault } from "@/lib/last-game";
import { useIsClient } from "@/hooks/useIsClient";

export type ClanGameTitle = "LOL" | "PUBG";

/** Resolve the selected clan game on routes that are not game-prefixed. */
export function clanGameFromLocation(): ClanGameTitle {
  if (typeof window === "undefined") return "PUBG";

  const pathGame = window.location.pathname.split("/")[1]?.toLowerCase();
  const queryGame = new URLSearchParams(window.location.search)
    .get("game")
    ?.toLowerCase();
  const selectedGame = queryGame || pathGame;

  // 롤은 이 서비스에 없다 — `?game=lol` 이어도 배그 클랜을 본다
  if (selectedGame === "pubg") return "PUBG";
  return lastGameOrDefault();
}

/**
 * 클랜 화면이 볼 게임.
 *
 * 클랜은 게임별로 완전히 갈린다(롤 클랜 ≠ 배그 클랜). 그런데 `/clans` 는
 * 게임 프리픽스가 없는 경로라 쿼리가 없으면 알 수가 없다. 전에는 그 자리에서
 * `"LOL"` 로 못박아 두어, 배그만 하는 사람이 헤더의 "클랜" 을 눌러도 늘 롤
 * 클랜 목록이 떴다 — 헤더는 `/clans` 를 "게임과 무관한 화면" 으로 분류해
 * 프리픽스를 안 붙이고, 화면은 그걸 롤로 해석했다.
 *
 * 쿼리가 있으면 그걸 따르고, 없으면 **마지막으로 보던 게임**을 쓴다.
 *
 * **첫 렌더는 기본 게임으로 시작한다.** `localStorage` 는 서버에 없어서,
 * 처음부터 읽은 값을 쓰면 SSR 결과와 어긋나 하이드레이션이 깨진다.
 */
export function useClanGame(): ClanGameTitle {
  const searchParams = useSearchParams();
  const param = searchParams.get("game")?.toLowerCase();

  // 하이드레이션이 끝난 뒤에만 저장소를 읽는다(효과에서 setState 하지 않고 그릴 때 읽기)
  const isClient = useIsClient();
  // 켜진 게임이 배그 하나라 기억된 값도 배그뿐이다. 서버 렌더와 첫 렌더가 같은
  // 값이어야 하이드레이션이 어긋나지 않으므로 isClient 분기는 그대로 둔다.
  const remembered: ClanGameTitle = isClient ? lastGameOrDefault() : "PUBG";

  // `?game=lol` 은 따르지 않는다 (롤은 이 서비스에 없다)
  if (param === "pubg") return "PUBG";
  return remembered;
}
