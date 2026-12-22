import type { ReactNode } from "react";

/**
 * 방송 오버레이 전용 레이아웃.
 *
 * globals.css 가 `body { @apply bg-bg-primary }` 로 불투명 배경을 깔기 때문에,
 * 오버레이 컨테이너(BroadcastShell)만 transparent 로 둬도 캡처 프로그램에는
 * 페이지 전체가 불투명하게 잡힌다. 그래서 이 라우트에서만 배경을 걷어낸다.
 *
 * 클라이언트 스크립트로 body 스타일을 만지지 않고 CSS 로 처리하는 이유:
 * 스크립트 방식은 첫 페인트에 불투명 배경이 한 번 번쩍이고(FOUC), OBS 처럼
 * 소스를 껐다 켜는 환경에서 그 깜빡임이 송출에 그대로 노출된다.
 *
 * 불투명이 필요하면 오버레이 URL 에 `?bg=opaque` 를 붙인다. 그 경우
 * BroadcastShell 이 fixed inset-0 에 직접 배경을 칠하므로 여기 설정과 무관하다.
 *
 * **color-scheme 도 끈다.** 사이트 테마(next-themes)가 `<html style="color-scheme: dark">`
 * 를 붙이는데, 크롬 계열은 color-scheme 이 dark 인 문서의 바탕을 어둡게 칠할 수 있다.
 * 2026-12-22 실측: 오버레이를 iframe 으로 띄우면(점검 페이지·다른 프로그램의 웹 소스가
 * 페이지를 감싸는 경우) 배경이 투명 처리와 무관하게 통째로 불투명하게 나왔다 —
 * 2026-08 에 「배경이 검게 나온다」던 증상과 같은 모양이다. 오버레이에는 다크 모드로
 * 바뀔 기본 컨트롤(스크롤바·입력창)이 없으니 normal 로 고정해 이 경로를 막는다.
 * 인라인 style 보다 이기도록 !important.
 */
export default function BroadcastLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <style
        dangerouslySetInnerHTML={{
          __html: `html,body{background:transparent !important;}:root{color-scheme:normal !important;}`,
        }}
      />
      {children}
    </>
  );
}
