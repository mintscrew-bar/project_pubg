import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { enabledGames } from "@nexus/types";
import {
  Download,
  Eye,
  Monitor,
  Radio,
  ShieldCheck,
  Swords,
} from "lucide-react";
import { absoluteUrl, DEFAULT_OG_IMAGES } from "@/lib/seo";

/**
 * 넥서스 데스크톱 앱 받기 (docs/features/2026-12-07-nexus-desktop-design.md 6절).
 * 설치 파일은 공개 저장소 GitHub Releases 의 최신 버전을 그대로 가리킨다.
 */
const INSTALLER_URL =
  "https://github.com/mintscrew-bar/project_nexus/releases/latest/download/Nexus_x64-setup.exe";

export const metadata: Metadata = {
  title: "DROP.ing 데스크톱 앱 받기",
  description:
    "내전 밴픽 중 상대가 어떤 챔피언을 하는 사람인지 바로 보고, 방송 화면에 실시간 밴픽을 띄우는 DROP.ing 데스크톱 앱(윈도우).",
  alternates: { canonical: absoluteUrl("/download") },
  openGraph: {
    images: DEFAULT_OG_IMAGES,
    title: "DROP.ing 데스크톱 앱",
    description:
      "내전 밴픽 정찰과 방송 실시간 밴픽, DROP.ing 사이트 전체를 앱 하나로.",
    url: absoluteUrl("/download"),
  },
};

const features = [
  {
    icon: Swords,
    title: "내전 밴픽 정찰",
    body: "밴픽 중 롤 클라이언트 옆에 상대·우리 팀이 많이 한 챔피언과 최근 내전 성적이 붙어요.",
  },
  {
    icon: Radio,
    title: "방송 실시간 밴픽",
    body: "방송 오버레이에 밴과 픽이 하나씩 채워지는 LCK 스타일 밴픽 화면을 띄워요.",
  },
  {
    icon: Monitor,
    title: "사이트 그대로",
    body: "방 참가, 경매, 대진표, 결과 보고까지 사이트에서 하던 일을 앱에서 전부 할 수 있어요.",
  },
];

export default function DownloadPage() {
  // 이 앱은 롤 밴픽용이다 — 롤을 꺼 둔 사이트에서는 받는 페이지를 열지 않는다.
  if (!enabledGames().some((game) => game.title === "LOL")) notFound();
  return (
    <main className="flex-grow">
      <section className="mx-auto max-w-4xl px-4 py-10 md:px-6 md:py-16">
        <p className="text-xs font-bold tracking-[0.3em] text-accent-primary">
          DROP.ing DESKTOP
        </p>
        <h1 className="mt-3 text-3xl font-black text-text-primary break-keep md:text-4xl">
          DROP.ing 데스크톱 앱
        </h1>
        <p className="mt-3 max-w-2xl text-base text-text-secondary break-keep">
          내전 밴픽 중에 상대가 어떤 챔피언을 하는 사람인지 바로 보고, 방송
          화면에는 실시간 밴픽을 띄워요. 윈도우 10·11 전용이에요.
        </p>

        <a
          href={INSTALLER_URL}
          className="mt-6 inline-flex min-h-12 items-center gap-2 whitespace-nowrap rounded-lg bg-accent-primary px-5 text-base font-bold text-white transition-colors hover:bg-accent-primary/90"
        >
          <Download className="h-5 w-5" aria-hidden />
          설치 파일 받기
        </a>

        <ul className="mt-10 grid gap-3 md:grid-cols-3">
          {features.map(({ icon: Icon, title, body }) => (
            <li
              key={title}
              className="rounded-xl border border-bg-tertiary bg-bg-secondary p-4 sm:p-5"
            >
              <Icon className="h-5 w-5 text-accent-primary" aria-hidden />
              <p className="mt-3 font-bold text-text-primary">{title}</p>
              <p className="mt-1 text-sm text-text-secondary break-keep">
                {body}
              </p>
            </li>
          ))}
        </ul>

        <div className="mt-10 space-y-3">
          <h2 className="text-lg font-bold text-text-primary">설치할 때</h2>
          <div className="rounded-xl border border-bg-tertiary bg-bg-secondary p-4 sm:p-5">
            <p className="flex items-center gap-2 font-semibold text-text-primary">
              <ShieldCheck
                className="h-4 w-4 text-accent-primary"
                aria-hidden
              />
              「Windows의 PC 보호」 창이 뜨면
            </p>
            <p className="mt-1 text-sm text-text-secondary break-keep">
              아직 새로 나온 앱이라 윈도우가 처음 보는 프로그램으로 경고를
              띄워요. 창의 <strong>추가 정보</strong>를 누른 뒤{" "}
              <strong>실행</strong>을 누르면 설치가 이어져요.
            </p>
          </div>
          <div className="rounded-xl border border-bg-tertiary bg-bg-secondary p-4 sm:p-5">
            <p className="flex items-center gap-2 font-semibold text-text-primary">
              <Eye className="h-4 w-4 text-accent-primary" aria-hidden />롤
              클라이언트는 읽기만 해요
            </p>
            <p className="mt-1 text-sm text-text-secondary break-keep">
              앱은 롤 클라이언트가 PC 안에서 알려 주는 밴픽·게임 진행 정보를
              읽기만 해요. 픽·밴·수락을 대신 누르는 등 클라이언트를 조작하지
              않고, 랭크 게임 밴픽에서 가려진 이름은 드러내지 않아요.
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}
