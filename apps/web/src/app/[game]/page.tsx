import type { Metadata } from "next";
import { GAMES, gameFromSlug, DEFAULT_GAME } from "@nexus/types";
import { DEFAULT_OG_IMAGES, gameCanonical } from "@/lib/seo";
import GameHomeClient from "./_components/GameHomeClient";
import { PubgLanding } from "./_components/PubgLanding";

/** 게임 홈 검색 문구. 랜딩이 있는 배그는 랜딩 내용에 맞춘다. */
const COPY = {
  LOL: {
    title: "롤 내전 홈",
    description:
      "리그 오브 레전드 내전 방 모집부터 경매·스네이크 드래프트 팀 편성, 대진표와 경기 기록까지 Nexus에서 이어집니다.",
  },
  PUBG: {
    title: "배그 내전 — 킬내기·배틀로얄 스크림",
    description:
      "배틀그라운드 4인 스쿼드 내전. 킬내기와 배틀로얄 중 하나를 고르면 스쿼드 편성, 경기 기록 자동 수집, 리더보드까지 Nexus에서 한 흐름으로 이어집니다.",
  },
} as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ game: string }>;
}): Promise<Metadata> {
  const { game: slug } = await params;
  const title = gameFromSlug(slug) ?? DEFAULT_GAME;
  const copy = COPY[title];
  const url = gameCanonical(GAMES[title].slug);

  return {
    title: copy.title,
    description: copy.description,
    alternates: { canonical: url },
    openGraph: {
      images: DEFAULT_OG_IMAGES,
      title: `${copy.title} | Nexus`,
      description: copy.description,
      url,
    },
  };
}

/**
 * 게임 홈. 서버 컴포넌트로 두고 랜딩만 여기서 렌더해 클라이언트 본문에 넘긴다.
 * 지금은 배그만 전용 랜딩이 있고, 롤은 기존처럼 로그인 안내를 보여준다.
 */
export default async function GameHomePage({
  params,
}: {
  params: Promise<{ game: string }>;
}) {
  const { game: slug } = await params;
  const title = gameFromSlug(slug);
  return <GameHomeClient landing={title === "PUBG" ? <PubgLanding /> : undefined} />;
}
