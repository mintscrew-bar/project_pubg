"use client";

import { Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { ExternalLink, Loader2 } from "lucide-react";
import BroadcastControlPanel from "@/components/streaming/BroadcastControlPanel";
import BroadcastSettingsEditor from "@/components/streaming/BroadcastSettingsEditor";
import { BroadcastTokenSection } from "@/app/settings/_components/BroadcastTokenSection";
import { StreamerSettingsSection } from "@/app/settings/_components/StreamerSettingsSection";
import { openBroadcastControlWindow } from "@/lib/open-broadcast-control";
import { useAuthStore } from "@/stores/auth-store";
import Link from "next/link";
import { userApi } from "@/lib/api-client";
import { MY_STREAMER_PROFILES_KEY } from "@/lib/streamer-profiles-query";
import { StreamersClient } from "@/app/streamers/_StreamersClient";

// 「방송」 = 스트리머 목록(보는 쪽) + 방송 도구(하는 쪽). 예전 웹 메뉴 「스트리머」·설정 「방송」 탭을
// 여기로 합쳤다(2026-12-10). 이름은 앱 왼쪽 메뉴처럼 두 글자 「방송」.
// streamerOnly — 방송 채널을 등록한(연동한) 사용자에게만 보이는 탭.
// memberOnly  — 로그인한 사용자 누구에게나 보이는 탭.
// 「연결」은 채널을 등록하는 곳이라 누구에게나 보인다.
// 「꾸미기」는 스트리머 킬내기 때문에 연다(2026-12-21) — 참가자마다 자기 방송 주소로
// 자기 팀 기준 HUD 를 띄우고, HUD 자리·크기를 맞춰야 한다.
// 「조작」은 방 단위로 장면을 바꾸는 도구라 그대로 스트리머(방송 진행자)만.
const TABS = [
  {
    key: "streamers",
    label: "스트리머",
    streamerOnly: false,
    memberOnly: false,
  },
  { key: "control", label: "조작", streamerOnly: true, memberOnly: false },
  { key: "appearance", label: "꾸미기", streamerOnly: false, memberOnly: true },
  { key: "connection", label: "연결", streamerOnly: false, memberOnly: false },
] as const;

function StreamingWorkspace() {
  const params = useSearchParams();
  const router = useRouter();
  const { isAuthenticated, isLoading } = useAuthStore();
  const urlTab = TABS.find((item) => item.key === params.get("tab"));
  // 내 방송 채널 목록 — 「조작」·「꾸미기」 탭을 보여 줄지 정한다.
  // 기준은 채널 등록(활성)만 본다. 소유권 인증(verifiedAt)은 묻지 않는다 —
  // 방송 토큰·오버레이는 인증 없이도 쓸 수 있고, 등록 직후 바로 써 볼 수 있어야 해서(2026-12-11 사용자 결정).
  const { data: myProfiles, isLoading: profilesLoading } = useQuery({
    queryKey: MY_STREAMER_PROFILES_KEY,
    queryFn: () => userApi.getStreamerProfiles(),
    enabled: isAuthenticated,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const isStreamer =
    isAuthenticated &&
    (myProfiles ?? []).some((profile) => profile.isActive !== false);
  const allowed = (item: (typeof TABS)[number]) =>
    item.streamerOnly ? isStreamer : item.memberOnly ? isAuthenticated : true;
  const visibleTabs = TABS.filter(allowed);
  // 스트리머 전용 탭을 주소로 열었을 때만 채널 목록을 기다린다(그 전엔 탭을 정할 수 없다)
  const deciding =
    (!!urlTab?.streamerOnly &&
      (isLoading || (isAuthenticated && profilesLoading))) ||
    (!!urlTab?.memberOnly && isLoading);
  // 처음 열 탭은 누구나 「스트리머」 목록. 연동 안 된 사용자가 「조작」·「꾸미기」 주소로
  // 들어오면 「스트리머」로 돌린다.
  const tab = urlTab && allowed(urlTab) ? urlTab.key : "streamers";
  const preview =
    process.env.NODE_ENV !== "production" && params.get("preview") === "1";
  const selectTab = (key: string) => {
    const next = new URLSearchParams(params.toString());
    next.set("tab", key);
    router.push(`/streaming?${next}`, { scroll: false });
  };

  return (
    <div className="mx-auto w-full max-w-[1680px] px-4 py-6 md:px-8">
      <header className="mb-5 flex flex-wrap items-center gap-4 border-b border-bg-tertiary pb-4">
        <h1 className="mr-4 text-2xl font-bold text-text-primary">방송</h1>
        <div role="tablist" aria-label="방송 작업" className="flex gap-1">
          {visibleTabs.map((item) => (
            <button
              key={item.key}
              id={`broadcast-tab-${item.key}`}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              aria-controls="broadcast-workspace"
              onClick={() => selectTab(item.key)}
              className={`rounded-lg px-5 py-2.5 text-sm font-semibold transition-colors ${tab === item.key ? "bg-accent-primary/15 text-accent-primary" : "text-text-tertiary hover:bg-bg-secondary hover:text-text-primary"}`}
            >
              {item.label}
            </button>
          ))}
        </div>
        {/* 별도 조작 창은 방송 도구라서 연동한 사용자에게만 */}
        {isStreamer && tab !== "streamers" && (
          <button
            type="button"
            onClick={() =>
              openBroadcastControlWindow(
                preview ? "/broadcast-control?preview=1" : "/broadcast-control",
              )
            }
            className="ml-auto inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-text-tertiary hover:bg-bg-secondary hover:text-text-primary"
          >
            별도 창으로 열기
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
        )}
      </header>
      <div
        id="broadcast-workspace"
        role="tabpanel"
        aria-labelledby={`broadcast-tab-${tab}`}
      >
        {deciding ? <Loading /> : tab === "streamers" && <StreamersClient />}
        {/* 조작·꾸미기는 탭을 오가도 고치던 내용이 남도록 숨김으로 두되,
            연동 안 된 사용자에게는 아예 그리지 않는다(쓸모없는 요청도 막는다) */}
        {isStreamer && (
          <div hidden={deciding || tab !== "control"}>
            <BroadcastControlPanel embedded />
          </div>
        )}
        {isAuthenticated && (
          <div hidden={deciding || tab !== "appearance"}>
            <BroadcastSettingsEditor embedded />
          </div>
        )}
        {tab === "connection" &&
          (isLoading ? (
            <Loading />
          ) : !isAuthenticated ? (
            <div className="py-20 text-center text-sm text-text-secondary">
              <p>로그인하면 방송 채널과 OBS 연결을 설정할 수 있습니다.</p>
              <Link
                href="/auth/login"
                className="mt-4 inline-block text-accent-primary"
              >
                로그인
              </Link>
            </div>
          ) : (
            <div className="mx-auto max-w-5xl space-y-4">
              <div className="mb-5">
                <h2 className="text-lg font-semibold text-text-primary">
                  채널·OBS 연결
                </h2>
                <p className="mt-2 text-sm text-text-secondary">
                  방송 채널을 등록하고 방송 주소를 OBS 브라우저 소스에
                  연결하세요.
                </p>
                <p className="mt-1.5 text-sm text-text-tertiary">
                  킬내기는 참가자 누구나 자기 방송 주소를 띄우면 됩니다 — 내가
                  들어간 방을 따라가고, 내 팀 기준 순위판(HUD)이 나옵니다.
                  자리·크기는 「꾸미기」에서 맞추세요.
                </p>
              </div>
              <StreamerSettingsSection />
              <BroadcastTokenSection />
            </div>
          ))}
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div className="flex justify-center py-20">
      <Loader2 className="h-6 w-6 animate-spin text-accent-primary" />
    </div>
  );
}

export default function StreamingPage() {
  return (
    <Suspense fallback={<Loading />}>
      <StreamingWorkspace />
    </Suspense>
  );
}
