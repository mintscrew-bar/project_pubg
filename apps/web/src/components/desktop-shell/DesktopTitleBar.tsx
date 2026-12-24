"use client";

import { useState } from "react";
import { Minus, RotateCw, Square, Users, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useDesktopBridge } from "@/hooks/useDesktopBridge";
import { useFriendStore } from "@/stores/friend-store";
import { useAuthStore } from "@/stores/auth-store";
import { MedalChip } from "@/components/cosmetics/MedalChip";
import { lcuStatusLabel } from "./lcu-status-label";
import { updateNoticeVersion } from "./update-notice";

const TONE_DOT: Record<"ok" | "wait" | "live", string> = {
  ok: "bg-accent-success shadow-[0_0_0_3px_rgba(0,200,83,0.18)]",
  wait: "bg-text-muted",
  live: "bg-accent-danger shadow-[0_0_0_3px_rgba(255,23,68,0.2)]",
};

/**
 * 앱 틀 제목 표시줄 — 기본 제목 표시줄을 끈 대신 넥서스식으로 그린다.
 * 빈 곳을 끌면 창이 움직이고, 두 번 누르면 최대화. 오른쪽에 친구창·창 버튼.
 */
export function DesktopTitleBar() {
  const { bridge, status, error } = useDesktopBridge();
  const label = lcuStatusLabel(status, error);
  const socialOpen = useFriendStore((s) => s.isOpen && !s.routeHidden);
  const toggleSocial = useFriendStore((s) => s.togglePanel);
  // 로그아웃이면 친구창이 없다 — 버튼도 숨긴다
  const loggedIn = useAuthStore((s) => s.isAuthenticated);
  // 본체가 받아 둔 새 버전 — 밴픽·게임 중이 아니면 「다시 시작」 버튼
  const updateVersion = updateNoticeVersion(status, !!bridge?.installUpdate);
  const [restarting, setRestarting] = useState(false);

  // 고정 크기 앱(0.1.5+)은 롤 클라이언트처럼 최대화가 없다 — 크기는 설정에서 세 가지 중에 고른다
  const fixedSize = !!bridge?.windowSize;
  // 버튼이 아닌 빈 곳을 눌렀을 때만 창을 끈다
  const isDragArea = (target: EventTarget) =>
    !(target as HTMLElement).closest("button, a");

  return (
    <div
      data-desktop-titlebar
      className="fixed inset-x-0 top-0 z-[60] flex h-10 select-none items-center bg-bg-primary pl-3.5"
      onMouseDown={(e) => {
        if (e.button === 0 && isDragArea(e.target))
          void bridge?.windowStartDrag();
      }}
      onDoubleClick={(e) => {
        if (!fixedSize && isDragArea(e.target))
          void bridge?.windowToggleMaximize();
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icon.png" alt="" className="h-[22px] w-[22px] rounded-md" />
      <span className="ml-2.5 text-[13px] font-black tracking-[0.08em] text-text-primary">
        DROP.ing
      </span>
      <span
        title={error ?? undefined}
        data-lcu-label={label.text}
        className="ml-5 inline-flex items-center gap-2 whitespace-nowrap rounded-full bg-bg-tertiary px-3 py-1 text-xs font-semibold text-text-secondary"
      >
        <span className={cn("h-2 w-2 rounded-full", TONE_DOT[label.tone])} />
        {label.text}
      </span>
      {updateVersion && (
        <button
          type="button"
          data-update-notice
          disabled={restarting}
          onClick={() => {
            setRestarting(true);
            // 설치되면 앱이 다시 켜진다 — 거절되면(그 사이 밴픽 시작 등) 버튼을 되살린다
            bridge?.installUpdate?.().catch(() => setRestarting(false));
          }}
          className="ml-2.5 inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-accent-primary/15 px-3 py-1 text-xs font-semibold text-accent-primary transition-colors hover:bg-accent-primary/25 disabled:opacity-60"
        >
          <RotateCw
            className={cn("h-3.5 w-3.5", restarting && "animate-spin")}
          />
          {restarting
            ? "다시 시작하는 중…"
            : `새 버전 준비됨 (v${updateVersion}) · 다시 시작`}
        </button>
      )}

      <div className="ml-auto flex h-10 items-stretch">
        {/* 메달(출석·상점) — 웹 헤더처럼 친구 버튼 왼쪽. 누르면 출석·내역·상점 가기 창 */}
        {loggedIn && <MedalChip compact />}
        {loggedIn && (
          <button
            type="button"
            aria-label="친구창"
            aria-pressed={socialOpen}
            onClick={toggleSocial}
            className={cn(
              "grid w-11 place-items-center transition-colors hover:bg-bg-tertiary",
              socialOpen ? "text-accent-primary" : "text-text-secondary",
            )}
          >
            <Users className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          aria-label="최소화"
          onClick={() => void bridge?.windowMinimize()}
          className="grid w-[46px] place-items-center text-text-secondary transition-colors hover:bg-bg-tertiary"
        >
          <Minus className="h-4 w-4" />
        </button>
        {!fixedSize && (
          <button
            type="button"
            aria-label="최대화"
            onClick={() => void bridge?.windowToggleMaximize()}
            className="grid w-[46px] place-items-center text-text-secondary transition-colors hover:bg-bg-tertiary"
          >
            <Square className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          aria-label="닫기"
          onClick={() => void bridge?.windowClose()}
          className="grid w-[46px] place-items-center text-text-secondary transition-colors hover:bg-[#c42b1c] hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
