"use client";

import type { NameTint, PubgPlayerCard } from "@nexus/types";
import { useRef } from "react";
import Image from "next/image";
import { Crown, UserMinus, UserPlus, Volume2, VolumeX } from "lucide-react";
import { getRoleLabel } from "@/lib/role-icon";
import { getRoleTier } from "@/lib/role-tier";
import { cn } from "@/lib/utils";
import {
  findCosmetic,
  useCosmeticCatalog,
} from "@/components/cosmetics/catalog";
import { CosmeticEffect } from "@/components/cosmetics/effects";
import { LiveBanner } from "@/components/cosmetics/live-banner";
import { AvatarDecoration } from "@/components/cosmetics/avatar-effects";
import { UserName } from "@/components/cosmetics/UserName";
import { PubgTierTag } from "@/components/pubg/PubgTierTag";
import { PositionIcon } from "./icons";

/**
 * 참가자 카드 크기. 방 정원에 맞춰 고른다 (`portraitCardSize`).
 * - lg: 40명 이하 — 세로 그림 카드. 방이 커도 카드 크기는 그대로 두고 참가자 칸을 아래로 스크롤한다
 * - xs: 그보다 큰 방 — 작은 아바타 한 줄짜리
 *
 * 예전엔 20명·40명 방을 작은 카드(md·sm)로 한 화면에 욱여넣었다 — 카드가 60~100px 로 좁아져 이름이 잘리고
 * 카드 장식 그림이 깨져 보였다. 가로 명패로 바꾸는 안도 "카드 장식을 파는 의미가 없다"로 접었다
 * (2026-12-16 사용자 결정: 카드 형태 그대로, 참가자 칸을 스크롤).
 */
export type PortraitCardSize = "lg" | "xs";

/** 정원으로 카드 크기를 고른다 */
export function portraitCardSize(maxParticipants: number): PortraitCardSize {
  return maxParticipants <= 40 ? "lg" : "xs";
}

/** 크기별 격자 열 수. 로비 왼쪽 칸 폭(대략 640~1150px)에 맞춘 값이다 */
export const PORTRAIT_GRID_COLS: Record<PortraitCardSize, string> = {
  lg: "grid-cols-4 xl:grid-cols-5",
  xs: "grid-cols-3 xl:grid-cols-5 2xl:grid-cols-6",
};

/**
 * 크기별 카드 높이 — 빈 자리 카드도 같은 높이를 쓴다.
 * 세로 카드는 아래쪽에 내전 기록 칸(판·KDA·평딜)을 두려고 210 → 250px 로 키웠다
 * (2026-12-26 사용자 결정: 사진·이름 크기는 그대로 두고 카드를 키운다).
 */
export const PORTRAIT_CARD_HEIGHT: Record<PortraitCardSize, string> = {
  lg: "h-[250px]",
  xs: "h-12",
};

/** 세로 카드의 원형 사진 지름(px) — 아바타 장식도 이 지름에 맞춰 그린다 */
const PORTRAIT_AVATAR_PX = 72;

/** 카드 맨 위에 적는 짧은 한글 티어 — 「다이아 4」. 폭이 좁아 긴 이름은 줄인다 */
const TIER_SHORT: Record<string, string> = {
  IRON: "아이언",
  BRONZE: "브론즈",
  SILVER: "실버",
  GOLD: "골드",
  PLATINUM: "플래티넘",
  EMERALD: "에메랄드",
  DIAMOND: "다이아",
  MASTER: "마스터",
  GRANDMASTER: "그마",
  CHALLENGER: "챌린저",
};
const RANK_NUMBER: Record<string, string> = {
  I: "1",
  II: "2",
  III: "3",
  IV: "4",
};
function shortTier(tier?: string | null, rank?: string | null) {
  if (!tier) return null;
  const key = tier.toUpperCase();
  if (key === "UNRANKED") return "언랭";
  const name = TIER_SHORT[key] ?? tier;
  // 마스터 이상은 단계가 없다
  const step = ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(key)
    ? ""
    : (RANK_NUMBER[(rank ?? "").toUpperCase()] ?? "");
  return step ? `${name} ${step}` : name;
}

/** 빈 자리 카드 — 몇 자리가 남았는지 칸 모양으로 보여준다 */
export function EmptyPortraitSlot({
  size,
  index,
}: {
  size: PortraitCardSize;
  index: number;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-center rounded-xl border border-dashed border-bg-elevated/70 text-text-tertiary",
        PORTRAIT_CARD_HEIGHT[size],
        size === "lg" ? "flex-col gap-1 text-xs" : "gap-1.5 text-xs",
      )}
    >
      <span className="tabular-nums">{index}</span>
      <span>빈 자리</span>
    </div>
  );
}

/**
 * 로비 데스크톱 참가자 카드(2026-12-16 다시 짬) — 세로 그림 카드.
 *
 * 랜딩 첫 화면의 선수 카드처럼 그림이 카드를 꽉 채우고, 그 위에 가운데 정렬로
 * 원형 사진 · (음성 상태) 이름 · 티어 글자와 주/부 라인 그림 한 줄 · 준비 상태를 놓는다.
 * 예전엔 맨 아래를 진한 초록 준비 띠로 꽉 채워 "투박하다"는 지적을 받았다.
 *
 * - 바탕: 카드 장식(CARD_FRAME)이 있으면 그 그림·영상이 카드 전체에. 없으면 아무 무늬 없는 기본 바탕
 * - 테두리: 가는 안쪽 선. 준비하면 초록빛으로 켜진다. 카드 테두리 상품을 달았으면 그 틀이 대신한다
 * - 준비 완료: 초록 경고 테이프가 카드 아래쪽을 비스듬히 가로지르고, 「준비 완료 ///」가 그 안에서 흐른다
 *   (globals.css nx-ready-tape — 랜딩 카드의 「낙찰」 도장과 같은 띠)
 * - 준비 전: 그림과 사진을 흑백으로 눌러서, 멀리서 봐도 테이프가 붙은 컬러 카드 = 준비한 사람으로 읽힌다
 * 왼쪽 색 막대는 쓰지 않는다(CLAUDE.md 규칙). 기능(호버 프로필·친구 추가·강퇴·음성 상태)은 그대로다.
 */
export function PortraitParticipantCard({
  p,
  size,
  isCurrentUserHost,
  isSelf,
  isFriend,
  isSent,
  addingFriend,
  setHoveredPlayer,
  scheduleHoverClose,
  cancelHoverClose,
  handleAddFriend,
  setKickTarget,
  frameCode,
  avatarFrameCode,
  nameStyleCode,
  nameTint,
  pubgCard,
  roster = false,
  slim = false,
}: {
  p: any;
  size: PortraitCardSize;
  isCurrentUserHost: boolean;
  isSelf: boolean;
  isFriend: boolean;
  isSent: boolean;
  addingFriend: string | null;
  setHoveredPlayer: (
    value: { id: string; rect: DOMRect; participant: any } | null,
  ) => void;
  scheduleHoverClose: () => void;
  cancelHoverClose: () => void;
  handleAddFriend: (userId: string) => void;
  setKickTarget: (value: { id: string; username: string } | null) => void;
  /** 장착한 카드 테두리 상품 코드 (components/cosmetics/catalog.ts). 없으면 테두리 없음 */
  frameCode?: string | null;
  /** 장착한 아바타 장식 상품 코드 — 원형 사진 둘레에 그린다 */
  avatarFrameCode?: string | null;
  /** 장착한 닉네임 글꼴 상품 코드 (NAME_STYLE) */
  nameStyleCode?: string | null;
  /** 닉네임 글꼴에 고른 색(색상 회전 도) */
  nameTint?: NameTint | null;
  /** 배그 등급 카드(상중하·내전 기록) — 로비 목록이 참가자들 것을 한 번에 읽어 넘긴다 */
  pubgCard?: PubgPlayerCard | null;
  /**
   * 팀 명단 화면용 — 준비 표시(테이프·「대기 중」)를 빼고 그만큼 카드를 낮춘다.
   * 팀이 확정된 뒤에는 사람별 준비가 없다(팀장 준비는 팀 칸 머리에 따로 나온다).
   */
  roster?: boolean;
  /**
   * 수동 편성 팀 칸용 낮은 카드 — 내전 기록 칸을 빼고 사진을 줄여 높이를 168px 로 낮춘다.
   * 팀 4개를 한 화면에 넣으려고 만들었다(기록은 호버 프로필과 대기석 카드에서 본다).
   */
  slim?: boolean;
}) {
  // 관리자가 추가한 상품의 그림 정의가 들어오면 다시 그린다
  useCosmeticCatalog();
  const frame = findCosmetic(frameCode);
  const avatarFx = findCosmetic(avatarFrameCode)?.avatarEffect;
  const cardRef = useRef<HTMLDivElement>(null);
  const riot = p.riotAccount;
  const pubg = p.pubgAccount;
  // 배그 계정의 접속 플랫폼 — 스팀·카카오 서버가 달라 같은 방에 섞이면 안 돼서 카드에 보인다
  // 드래프트처럼 플랫폼 값을 싣지 않는 화면에서는 줄 자체를 비운다
  const pubgPlatform =
    !pubg || pubg.lastMatchShard === undefined
      ? null
      : pubg.lastMatchShard === "STEAM"
        ? "스팀"
        : pubg.lastMatchShard === "KAKAO"
          ? "카카오"
          : "플랫폼 미확인";
  const mainRole = riot?.mainRole || null;
  const subRole = riot?.subRole || null;
  const displayTier = getRoleTier(riot, mainRole);
  const displayName = riot
    ? riot.gameName
    : pubg
      ? pubg.playerName
      : p.username;
  const avatarSrc = p.avatar || "/images/placeholders/non-avatar-256.png";

  const handleMouseEnter = () => {
    cancelHoverClose();
    if (cardRef.current) {
      setHoveredPlayer({
        id: p.userId ?? p.id,
        rect: cardRef.current.getBoundingClientRect(),
        participant: p,
      });
    }
  };

  // 친구 추가·강퇴 — 카드 위에 마우스를 올렸을 때만 진하게 보인다
  const actionButtons = (
    <>
      {!isSelf && !isFriend && !isSent && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleAddFriend(p.userId);
          }}
          disabled={addingFriend === p.userId}
          className="rounded-md bg-black/55 p-1 text-white/80 opacity-0 backdrop-blur transition-opacity hover:text-white group-hover:opacity-100 disabled:opacity-30"
          title="친구 추가"
          aria-label={`${p.username} 친구 추가`}
        >
          <UserPlus className="h-3.5 w-3.5" />
        </button>
      )}
      {isCurrentUserHost && !isSelf && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setKickTarget({ id: p.id, username: p.username });
          }}
          className="rounded-md bg-black/55 p-1 text-red-300 opacity-0 backdrop-blur transition-opacity hover:text-red-200 group-hover:opacity-100"
          title="강퇴"
          aria-label={`${p.username} 강퇴`}
        >
          <UserMinus className="h-3.5 w-3.5" />
        </button>
      )}
    </>
  );

  // 음성 대기실 참가 여부 — 방에 Discord 채널이 있을 때만 값이 온다
  const voiceBadge =
    p.inVoice === undefined ? null : p.inVoice ? (
      <span title="음성채널 참가 중">
        <Volume2 className="h-3.5 w-3.5 text-green-400" />
      </span>
    ) : (
      <span title="음성채널 미참가">
        <VolumeX className="h-3.5 w-3.5 text-text-tertiary" />
      </span>
    );

  /* ─── xs: 큰 방 — 작은 아바타 한 줄. 준비 여부는 바탕색과 체크로 ─── */
  if (size === "xs") {
    return (
      <div
        ref={cardRef}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={scheduleHoverClose}
        className={cn(
          "group relative flex min-w-0 items-center gap-2 rounded-lg px-2",
          PORTRAIT_CARD_HEIGHT.xs,
          p.isReady ? "bg-accent-success/[0.12]" : "bg-bg-tertiary/60",
          isSelf && "ring-1 ring-inset ring-accent-primary/60",
        )}
      >
        <div className="relative h-8 w-8 flex-shrink-0 overflow-hidden rounded-md bg-bg-elevated">
          <Image
            src={avatarSrc}
            alt=""
            fill
            unoptimized
            className={cn("object-cover", !p.isReady && "opacity-50 grayscale")}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1">
            {p.isHost && (
              <Crown className="h-3 w-3 flex-shrink-0 text-accent-gold" />
            )}
            <span className="truncate text-xs font-bold text-text-primary">
              <UserName styleCode={nameStyleCode ?? null} tint={nameTint}>
                {displayName}
              </UserName>
            </span>
          </div>
          <span
            className={cn(
              "text-[10px] font-black",
              p.isReady ? "text-accent-success" : "text-text-tertiary",
            )}
          >
            {p.isReady ? "준비 완료" : "대기 중"}
          </span>
        </div>
        {voiceBadge}
        <div className="flex items-center gap-0.5">{actionButtons}</div>
      </div>
    );
  }

  /* ─── lg: 세로 그림 카드, 가운데 정렬 ─── */
  const avatarPx = slim ? 52 : PORTRAIT_AVATAR_PX;
  const decorated = Boolean(frame?.effect || frame?.cardVideo);
  const tierKey: string | undefined = displayTier?.tier || riot?.tier;
  const tierLabel = shortTier(tierKey, displayTier?.rank || riot?.rank);
  const card = (
    <div
      ref={cardRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={scheduleHoverClose}
      className={cn(
        "group relative isolate flex min-w-0 flex-col items-center overflow-hidden rounded-xl",
        p.isReady ? "bg-bg-tertiary" : "bg-bg-tertiary/55",
        slim ? "h-[208px]" : roster ? "h-[206px]" : PORTRAIT_CARD_HEIGHT.lg,
        // 가는 안쪽 선 — 내 카드는 강조색, 준비한 카드는 초록빛
        "ring-1 ring-inset",
        isSelf
          ? "ring-accent-primary/70"
          : p.isReady && !frame && !roster
            ? "ring-[rgb(94_240_150/0.34)]"
            : "ring-white/[0.09]",
      )}
    >
      {/* 카드 장식 — 카드 전체가 무대(예전엔 준비 띠 위까지만) */}
      {decorated && (
        <div
          className={cn(
            "absolute inset-0 -z-10",
            !p.isReady && "opacity-60 grayscale",
          )}
        >
          {frame?.cardVideo && <LiveBanner code={frame.cardVideo} />}
          {frame?.effect && <CosmeticEffect code={frame.effect} px={3} />}
        </div>
      )}
      {/* 카드 장식 위에서도 글자가 읽히게 — 아래로 갈수록 어둡게. 장식이 없는 카드는 바탕을 그대로 둔다
          (사진을 흐려 깔던 색 바탕은 "이상한 그라데이션"이라는 지적으로 뺐다) */}
      {decorated && (
        <div
          aria-hidden
          className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,rgba(8,8,12,.12)_0%,rgba(8,8,12,.04)_34%,rgba(8,8,12,.42)_62%,rgba(8,8,12,.86)_100%)]"
        />
      )}

      {/* 왼쪽 위: 배그 편성 등급 태그 — 팀을 짤 때 가장 먼저 보는 값 */}
      {pubg && (
        <PubgTierTag
          tier={pubg.nexusTier}
          band={pubgCard?.band ?? null}
          className="absolute left-2 top-2 z-10"
        />
      )}

      {/* 오른쪽 위: 친구 추가·강퇴(마우스를 올렸을 때만) */}
      <div className="absolute right-2 top-2 z-20 flex gap-1">
        {actionButtons}
      </div>

      {/* 원형 사진 — 준비 전에는 흑백으로 눌러 둔다 */}
      <div className={slim ? "mt-6" : "mt-7"}>
        <AvatarDecoration code={avatarFx} size={avatarPx}>
          <div
            className="relative overflow-hidden rounded-full bg-bg-elevated ring-1 ring-white/15"
            style={{ width: avatarPx, height: avatarPx }}
          >
            <Image
              src={avatarSrc}
              alt=""
              fill
              unoptimized
              sizes={`${avatarPx * 2}px`}
              className={cn(
                "object-cover transition-[filter,opacity]",
                !p.isReady && "opacity-60 grayscale",
              )}
            />
          </div>
        </AvatarDecoration>
      </div>

      {/* 이름 — 왼쪽에 음성 대기실 표시와 방장 왕관 */}
      <div
        className={cn(
          "flex min-w-0 max-w-full items-center justify-center gap-1 px-2 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]",
          slim ? "mt-2" : "mt-3",
        )}
      >
        {voiceBadge && <span className="flex-shrink-0">{voiceBadge}</span>}
        {p.isHost && (
          <Crown
            className="h-3.5 w-3.5 flex-shrink-0 text-accent-gold"
            aria-label="방장"
          />
        )}
        <span
          className={cn(
            "truncate text-[16px] font-black leading-tight tracking-[-0.02em]",
            p.isReady ? "text-white" : "text-white/70",
          )}
        >
          {/* 장착한 닉네임 글꼴 — 로비 목록이 모아 읽은 코드를 받는다 */}
          <UserName styleCode={nameStyleCode ?? null} tint={nameTint}>
            {displayName}
          </UserName>
        </span>
        {isSelf && (
          <span className="flex-shrink-0 text-[10px] font-bold text-accent-primary">
            나
          </span>
        )}
      </div>

      {/* 이름 아래 한 줄 — 티어(글자만, 휘장 그림 없이) · 주/부 라인 그림(이름 글자 없이) */}
      {(tierLabel || mainRole || subRole || pubgPlatform) && (
        <div className="mt-1.5 flex min-w-0 max-w-full items-center justify-center gap-1.5 px-2 text-[11.5px] text-white/80 drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]">
          {tierLabel && (
            <span
              className="truncate font-bold"
              title={displayTier ? "주 포지션 티어" : "솔로랭크 티어"}
            >
              {tierLabel}
            </span>
          )}
          {pubgPlatform && (
            <span className="truncate font-bold" title="배그 접속 플랫폼">
              {pubgPlatform}
            </span>
          )}
          {mainRole && (
            <span
              className="flex-none"
              title={`주 라인 ${getRoleLabel(mainRole) ?? ""}`}
            >
              <PositionIcon position={mainRole} className="!h-3.5 !w-3.5" />
            </span>
          )}
          {subRole && subRole !== mainRole && (
            <span
              className="flex-none"
              title={`부 라인 ${getRoleLabel(subRole) ?? ""}`}
            >
              <PositionIcon
                position={subRole}
                className="!h-3.5 !w-3.5"
                opacity={0.55}
              />
            </span>
          )}
        </div>
      )}

      {/* 준비 상태 — 준비하면 초록 경고 테이프가 카드 아래쪽을 비스듬히 가로지른다. 띠 안에서
          「준비 완료 ///」가 이어져 옆으로 흐르고, 준비하는 순간 도장 찍히듯 튀어나온다(globals.css nx-ready-tape).
          같은 글자 묶음을 두 번 이어 붙여 끊김 없이 흐르게 한다 */}
      {roster ? (
        // 팀 명단 — 준비 표시 없이 내전 기록 칸만 아래로 붙인다
        <div className="mt-auto" />
      ) : p.isReady ? (
        <span
          role="status"
          aria-label="준비 완료"
          className="nx-ready-tape"
          // 배그 카드는 아래에 내전 기록 칸이 있어, 띠를 그 위로 올려 숫자를 가리지 않게 한다
          style={pubg ? { bottom: 56 } : undefined}
        >
          <span className="nx-ready-tape__run" aria-hidden>
            {[0, 1].map((half) => (
              <span key={half}>
                {[0, 1, 2].map((i) => (
                  <span key={i}>
                    준비 완료<i>{"///"}</i>
                  </span>
                ))}
              </span>
            ))}
          </span>
        </span>
      ) : (
        <div
          className={cn(
            "mt-auto flex h-5 items-center justify-center",
            slim ? "mb-1" : pubg ? "mb-2" : "mb-3",
          )}
        >
          <span className="text-[11px] font-bold text-white/40">대기 중</span>
        </div>
      )}

      {/* 배그 내전 기록 — 판·KDA·평딜. 티어표 카드와 같은 세 칸. 기록이 없으면 줄표 */}
      {pubg && (
        <div
          className={cn(
            "relative z-[4] mb-1.5 grid grid-cols-3 rounded-lg bg-black/45 py-1.5 text-center",
            // 얇은 카드는 4팀 한 줄일 때 폭이 100px 남짓이라 옆 여백을 줄인다
            slim ? "mx-1 w-[calc(100%-8px)]" : "mx-1.5 w-[calc(100%-12px)]",
            p.isReady ? "mt-auto" : "opacity-70",
          )}
        >
          {[
            {
              label: "판",
              value: pubgCard?.games ? String(pubgCard.games) : "–",
            },
            {
              label: "KDA",
              value: pubgCard?.kda != null ? pubgCard.kda.toFixed(2) : "–",
            },
            {
              label: "평딜",
              value:
                pubgCard?.averageDamage != null
                  ? String(pubgCard.averageDamage)
                  : "–",
            },
          ].map((cell) => (
            <div key={cell.label} className="min-w-0">
              <p
                className={cn(
                  "font-black tabular-nums leading-tight text-white",
                  // 얇은 카드에서는 숫자 세 개가 붙어 보이지 않게 한 단계 작게
                  slim ? "text-[11px] tracking-tight" : "text-[13px]",
                )}
              >
                {cell.value}
              </p>
              <p className="text-[10px] leading-tight text-white/45">
                {cell.label}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  // 장착한 테두리가 있으면 3px 바깥 틀로 감싼다 — 둘레 전체를 두르는 모양만 쓴다.
  // 틀 안에는 움직이는 층(layerClassName)을 카드 뒤에 깔아서, 카드가 덮지 않은
  // 테두리 띠에서만 빛이 돌거나 스쳐 지나가게 한다.
  if (!frame) return card;
  return (
    <div
      className={cn(
        "relative isolate overflow-hidden rounded-none p-[3px]",
        frame.className,
      )}
    >
      {frame.layerClassName && (
        <span
          aria-hidden
          className={cn(
            // cfx-layer — 꾸미기 효과 설정이 이 층의 움직임을 멈추거나 숨긴다
            "cfx-layer pointer-events-none absolute -z-10",
            frame.layerClassName,
          )}
        />
      )}
      {/* 카드 바탕이 반투명이라 틀 색이 비치지 않게 불투명한 바탕을 한 겹 깐다 */}
      <div className="rounded-xl bg-bg-secondary">{card}</div>
    </div>
  );
}
