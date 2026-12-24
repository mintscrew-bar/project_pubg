// 종합 홈(`/`) 랜딩 — 머리말·본문·푸터를 묶는다. 본문은 landing/LandingSections 가 서버에서 그린다.
//
// 넥서스 새 랜딩(2026-12-16)을 DROP.ing(배그 전용)으로 옮겼다. 옛 랜딩(롤·배그 게임 고르기
// 카드, 자동 밸런스·기능 데모)은 지웠다 — 이 서비스는 배그 하나라 고를 게임이 없다.
import Link from "next/link";
import { Logo } from "@/components/Logo";
import { LandingBodyScroll } from "./LandingBodyScroll";
import { UserMenu } from "@/components/UserMenu";
import { BgmToggle } from "@/components/bgm/BgmToggle";
import { LandingMobileNav } from "./LandingMobileNav";
import { LandingSections } from "./landing/LandingSections";
import { GUIDE_BASE } from "@/lib/guide-links";
import { SITE_NAME } from "@/lib/seo";

const footerLinks = [
  { href: "/about", label: "서비스 소개" },
  { href: `${GUIDE_BASE}/guide`, label: "가이드 · 자료" },
  { href: "/community", label: "커뮤니티" },
  { href: "/contact", label: "문의" },
  { href: "/privacy", label: "개인정보처리방침" },
  { href: "/terms", label: "이용약관" },
];

/**
 * 종합 홈 헤더 메뉴.
 *
 * 게임을 고르지 않는 경로만 남긴다 — 내전으로 들어가는 입구는 첫 화면의
 * 「내전 방 만들기 / 열린 내전 둘러보기」 버튼이다. 가이드는 게임 헤더에서 본다.
 */
const landingNavLinks = [
  { href: "/about", label: "서비스 소개" },
  { href: "/community", label: "커뮤니티" },
  { href: "/clans", label: "클랜" },
];

function LandingFooter() {
  return (
    <footer className="border-t border-white/[0.07] bg-[#0b0c10] px-5 py-10 sm:px-6">
      <div className="mx-auto flex max-w-[1480px] flex-col gap-7 text-sm text-white/60">
        <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
          <div>
            <Logo size="sm" />
            <p className="mt-3 max-w-md text-xs leading-5 text-white/60">
              배그 내전의 로비, 스쿼드 편성, 경기 결과를 연결하는 운영
              플랫폼입니다
            </p>
          </div>
          <nav className="flex flex-wrap gap-x-5 gap-y-2">
            {footerLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="transition-colors hover:text-white/70"
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
        {/* 넥서스는 라이엇 고지를 달았다. 이 서비스는 배그 전용이라 크래프톤 상표 고지로 바꾼다. */}
        <p className="border-t border-white/[0.06] pt-6 text-[11px] leading-5 text-white/60">
          {SITE_NAME} isn&apos;t endorsed by KRAFTON, Inc. and doesn&apos;t
          reflect the views or opinions of KRAFTON or anyone officially involved
          in producing or managing PUBG: BATTLEGROUNDS. PUBG: BATTLEGROUNDS and
          KRAFTON are trademarks or registered trademarks of KRAFTON, Inc.
        </p>
      </div>
    </footer>
  );
}

function LandingHeader() {
  return (
    <header className="fixed inset-x-0 top-0 z-40 border-b border-bg-tertiary bg-bg-secondary px-3 py-2 md:px-4 md:py-3">
      <div className="mx-auto flex w-full items-center gap-2">
        <LandingMobileNav links={landingNavLinks} />
        <Link
          href="/"
          className="flex flex-shrink-0 items-center"
          aria-label={`${SITE_NAME} 홈`}
        >
          <Logo className="h-8 w-auto" />
        </Link>

        <nav
          aria-label="랜딩 페이지 주요 메뉴"
          className="hidden min-w-0 flex-1 md:block"
        >
          <div className="flex items-center justify-center gap-1">
            {landingNavLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="rounded-lg px-3 py-2 text-sm font-medium text-text-secondary transition-colors duration-150 hover:bg-bg-tertiary hover:text-text-primary"
              >
                {link.label}
              </Link>
            ))}
          </div>
        </nav>

        <div className="ml-auto flex items-center gap-2">
          {/*
            앱 헤더와 같은 `UserMenu` 를 쓴다. `/` 에서는 AppShell 이 앱 헤더를
            감싸지 않아서, 여기에 "로그인"만 박아 두면 세션이 멀쩡해도
            로그아웃된 것처럼 보인다.
            넥서스 랜딩의 데스크톱 앱 롤 클라이언트 상태 표시는 뺐다(롤 전용).
          */}
          {/* 랜딩에서도 배경음악이 나오므로 끄는 버튼을 같이 둔다 */}
          <BgmToggle />
          <UserMenu />
        </div>
      </div>
    </header>
  );
}

export default function LandingContent() {
  return (
    // 바탕색은 본문(landing.module.css 의 돌빛)과 맞춘다 — 머리말 아래 틈이 다른 색으로 비치지 않게
    <main className="min-h-screen overflow-x-clip break-keep bg-[#e9e8e4] pt-12 md:pt-16">
      <LandingBodyScroll />
      <LandingHeader />
      <LandingSections />
      <LandingFooter />
    </main>
  );
}
