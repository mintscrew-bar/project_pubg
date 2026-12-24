import type { Metadata } from "next";
import { absoluteUrl, DEFAULT_OG_IMAGES } from "@/lib/seo";

// 「방송」 — 스트리머 목록 + 방송 도구. 예전 /streamers 의 검색 노출을 이어받는다.
export const metadata: Metadata = {
  title: "방송",
  description:
    "DROP.ing과 함께하는 스트리머들의 방송을 확인하고, 지금 열려 있는 시참 내전에 참가해보세요. 스트리머는 방송 화면 조작·꾸미기·OBS 연결도 여기서 합니다.",
  alternates: { canonical: absoluteUrl("/streaming") },
  openGraph: {
    images: DEFAULT_OG_IMAGES,
    title: "DROP.ing 방송",
    description:
      "방송 중인 스트리머와 진행 중인 시참 내전을 한곳에서 확인하세요.",
    url: absoluteUrl("/streaming"),
  },
};

export default function StreamingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
