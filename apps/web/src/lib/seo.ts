// 배그 전용 서비스 DROP.ing — 넥서스(롤)에서 갈라져 나왔다(2026-12-14).
export const SITE_NAME = "DROP.ing";
export const SITE_TITLE = "DROP.ing - 배그 내전 · 스크림 운영 플랫폼";
export const SITE_DESCRIPTION =
  "배그 내전 모집부터 스쿼드 편성, 경매와 자동 밸런스, 킬내기·배틀로얄 점수 집계, 디스코드 연동, 내전 기록까지 한곳에서 운영하는 배틀그라운드 내전 플랫폼입니다.";

export function getSiteUrl(): URL {
  const rawUrl =
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.NEXTAUTH_URL ||
    process.env.APP_URL ||
    // 환경변수가 없을 때의 기본값. 넥서스(labs-nexus.com)로 두면 링크 미리보기
    // 그림·대표 주소가 전부 넥서스 도메인을 가리켜 옛 넥서스 배너가 떴다.
    "https://pubg.labs-nexus.com";

  return new URL(rawUrl);
}

export function absoluteUrl(path = "/"): string {
  return new URL(path, getSiteUrl()).toString();
}

/**
 * 링크 미리보기(카톡·디스코드 등) 기본 이미지.
 *
 * Next 는 페이지가 `openGraph` 를 따로 정의하면 루트 레이아웃의 openGraph 를
 * 통째로 갈아끼운다(깊은 병합이 아니다). 그래서 페이지마다 images 를 직접
 * 넣지 않으면 og:image 가 아예 빠진다 — 메인 포함 15개 페이지가 그랬다.
 * 원본 1.6MB PNG 는 카톡 미리보기 용량 제한에 걸릴 수 있어 1200x630 JPEG(약 120KB)로 둔다.
 */
export const DEFAULT_OG_IMAGES = [
  {
    url: absoluteUrl("/images/og-droping.jpg"),
    width: 1200,
    height: 630,
    alt: `${SITE_NAME} - 배그 내전 운영 플랫폼`,
  },
];

/**
 * 게임별 화면의 정규 URL.
 *
 * 라우트가 `/lol/*` `/pubg/*` 로 갈린 뒤에도 canonical 이 옛 경로(`/matches`)를
 * 가리키고 있었다. canonical 이 308 로 튕기는 URL 을 가리키면 색인이 엉킨다.
 */
export function gameCanonical(gameSlug: string, path = ""): string {
  return absoluteUrl(`/${gameSlug}${path}`);
}
