import { notFound } from "next/navigation";
import { GAMES, enabledGames, gameFromSlug } from "@nexus/types";

/**
 * 이 세그먼트가 받을 수 있는 게임 슬러그를 못박는다.
 *
 * layout 의 `notFound()` 만으로는 부족했다 — layout 과 page 는 병렬로 렌더돼서
 * `/foobar/matches` 가 롤 전적 페이지를 그대로 200 으로 내보내고 있었다.
 * (`/zzz-not-real` 도 마찬가지로 200) 아무 URL 이나 실제 페이지가 되면
 * 검색엔진이 무한한 중복 문서를 색인한다.
 *
 * `dynamicParams = false` 와 함께 쓰면 목록에 없는 슬러그는 Next 가 세그먼트
 * 단계에서 404 로 끊는다. 아래 `notFound()` 는 이중 방어로 남겨 둔다.
 */
export function generateStaticParams() {
  // 꺼진 게임(롤 — 이 서비스는 배그 전용이다)은 목록에서 빼서 `/lol/...` 를 404 로 끊는다.
  return enabledGames().map((game) => ({ game: game.slug }));
}

export const dynamicParams = false;

/**
 * 게임별 화면의 공통 진입점.
 *
 * `/lol/...` `/pubg/...` 처럼 경로 첫 칸이 게임이다. 링크에 게임이 담겨야
 * 공유했을 때 받는 사람도 같은 화면을 보고, 검색엔진도 두 게임을 별개 페이지로
 * 색인한다. 클랜·커뮤니티처럼 게임과 무관한 화면은 이 아래에 두지 않는다.
 */
export default async function GameLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ game: string }>;
}) {
  const { game: slug } = await params;
  const title = gameFromSlug(slug);

  // 모르는 게임 이름은 존재하지 않는 페이지다. 여기서 걸러야 `/foobar/...` 가
  // 롤 화면을 그대로 보여주는 일이 없다.
  if (!title) notFound();

  const game = GAMES[title];

  // 꺼진 게임. 롤은 이 서비스에 없다 — "준비 중" 안내는 다시 열 게임에만 맞는
  // 문구라, 꺼진 게임은 모르는 게임과 똑같이 없는 페이지로 둔다.
  // (generateStaticParams 에서 이미 빠지므로 여기는 이중 방어다.)
  if (!game.enabled) notFound();

  return <>{children}</>;
}
