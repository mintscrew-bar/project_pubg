import type { Metadata } from "next";
import "@/styles/pretendard.css";
import "./globals.css";
import { Providers } from "./providers";
import { AppShell } from "@/components/layout/AppShell";
import { SignupAttributionCapture } from "@/components/analytics/SignupAttributionCapture";
import { ThirdPartyScripts } from "@/components/analytics/ThirdPartyScripts";
import { ADSENSE_CLIENT } from "@/lib/adsense";
import {
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_TITLE,
  absoluteUrl,
  getSiteUrl,
} from "@/lib/seo";
import { jsonLdHtml } from "@/lib/json-ld";

const websiteJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: SITE_NAME,
  alternateName: ["DROPing", "배그 내전 DROP.ing"],
  url: absoluteUrl("/"),
  description: SITE_DESCRIPTION,
  inLanguage: "ko-KR",
  keywords: [
    "DROP.ing",
    "DROPing",
    "배그 내전",
    "배틀그라운드 내전",
    "PUBG 내전",
    "배그 스크림",
    "배그 킬내기",
    "배그 경매 내전",
    "배그 스쿼드 밸런스",
    "내전 모집",
    "스크림 모집",
    "내전 기록",
    "디스코드 내전",
    "클랜",
    "랭킹",
  ],
};

export const metadata: Metadata = {
  metadataBase: getSiteUrl(),
  applicationName: SITE_NAME,
  title: {
    default: SITE_TITLE,
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  keywords: [
    "DROP.ing",
    "DROPing",
    "배그 내전",
    "배틀그라운드 내전",
    "PUBG 내전",
    "배그 스크림",
    "배그 킬내기",
    "배그 경매 내전",
    "배그 스쿼드 밸런스",
    "내전 모집",
    "스크림 모집",
    "디스코드 내전",
    "클랜",
    "랭킹",
  ],
  authors: [{ name: SITE_NAME }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  openGraph: {
    type: "website",
    locale: "ko_KR",
    url: "/",
    siteName: SITE_NAME,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [
      {
        url: absoluteUrl("/images/og-droping.jpg"),
        width: 1200,
        height: 630,
        alt: `${SITE_NAME} - 배그 내전 운영 플랫폼`,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [absoluteUrl("/images/og-droping.jpg")],
  },
  icons: {
    icon: "/icon.png",
    apple: "/icon.png",
  },
  manifest: "/manifest.webmanifest",
  other: {
    "naver-site-verification": "799f4d82676fc5d3b1292100b8bfa7edefb7d593",
    "google-adsense-account": ADSENSE_CLIENT,
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ko" suppressHydrationWarning>
      {/*
        body 는 기본적으로 스크롤한다. 로비·경매 같은 대시보드 화면에서만
        AppShell 이 `h-dvh overflow-hidden` 을 덧붙여 뷰포트에 고정한다.
        전에는 여기서 전 화면을 고정해 두고 랜딩만 예외로 풀었는데, 그 탓에
        모든 페이지의 스크롤이 셸 안쪽 한 군데에 묶여 있었다.
      */}
      <body className="font-sans min-h-dvh flex flex-col">
        {/*
          JSON-LD 를 수동 `<head>` 에 넣지 않는다. App Router 는 head 를 직접
          관리하고, 서드파티 스크립트가 그 안으로 끼어들면 하이드레이션 때
          자리가 밀려 트리가 어긋난다. 본문에 두어도 크롤러는 똑같이 읽는다.
        */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdHtml(websiteJsonLd) }}
        />
        <SignupAttributionCapture />
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
        <ThirdPartyScripts />
      </body>
    </html>
  );
}
