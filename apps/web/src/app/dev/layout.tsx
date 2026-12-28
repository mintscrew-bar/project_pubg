import { notFound } from "next/navigation";

// 개발용 미리보기 페이지(/dev/*)는 운영 빌드에서 열리지 않게 막는다.
// 가짜 데이터만 보여 주지만 내부 시안과 화면 구조가 그대로 드러나므로,
// 운영에서는 이 폴더 아래 모든 경로를 404 로 돌린다. 개발 서버에서는 그대로 열린다.
export default function DevPreviewLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  return children;
}
