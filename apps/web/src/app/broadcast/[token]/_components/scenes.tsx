"use client";

import { useEffect, useRef, useState } from "react";
import { commendationTagLabel } from "@/lib/commendation";
import { ResultSequence } from "./ResultSequence";
import { BackgroundMotion } from "./BackgroundMotion";
import type { ReactNode } from "react";
import { getChampionIconUrl } from "@/app/[game]/tournaments/[id]/lobby/_components/icons";
import { getTierIcon } from "@/lib/tier-icon";
import { getRoleIcon, normalizeRole } from "@/lib/role-icon";
import {
  isEnglishLabel,
  playerDisplayName,
  sideColor,
  resolveLook,
  teamDisplayName,
  useBroadcastLook,
} from "./look";
import { useResetOn } from "@/hooks/useResetOn";
import {
  BracketBoard,
  BracketHeader,
  focusOf,
  layoutBracket,
} from "./BracketBoard";

/**
 * Nexus Broadcast HUD scenes.
 * 공통 언어: 검정 기반, 얇은 라인, 큰 숫자, 팀 컬러 포인트.
 */

// DROP.ing 기본 강조색 — 배그 노랑 (look.tsx 와 같은 값)
const DEFAULT_ACCENT = "#F2A900";

const broadcastBgCss = `
@keyframes nexus-particle-rise {
  0% { transform: translate(0, 0); opacity: 0; }
  10% { opacity: 1; }
  90% { opacity: 1; }
  100% { transform: translate(var(--drift, 0px), -1120px); opacity: 0; }
}
@keyframes nexus-live-bg-pan {
  0% { transform: translate3d(-3%, -2%, 0) scale(1.04); }
  50% { transform: translate3d(3%, 2%, 0) scale(1.08); }
  100% { transform: translate3d(-3%, -2%, 0) scale(1.04); }
}
@keyframes nexus-live-scan {
  0% { transform: translateX(-22%); opacity: 0.18; }
  50% { opacity: 0.34; }
  100% { transform: translateX(22%); opacity: 0.18; }
}
@keyframes nexus-roster-in-left {
  from { opacity: 0; transform: translate3d(-44px, 0, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}
@keyframes nexus-roster-in-right {
  from { opacity: 0; transform: translate3d(44px, 0, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}
@keyframes nexus-result-rise {
  from { opacity: 0; transform: translate3d(0, 24px, 0) scale(0.98); }
  to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
}
/* 다른 경기 속보 — 오른쪽에서 들어왔다가 같은 쪽으로 빠진다 */
@keyframes nexus-side-result-in {
  from { opacity: 0; transform: translate3d(120%, 0, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}
@keyframes nexus-side-result-out {
  from { opacity: 1; transform: translate3d(0, 0, 0); }
  to { opacity: 0; transform: translate3d(120%, 0, 0); }
}
`;

/**
 * 티어별 강조색. globals.css의 --color-tier-* 와 동일한 값을 hex로 둔다.
 * (오버레이는 인라인 색상 위주로 그려지므로 tailwind 클래스 대신 hex를 쓴다)
 */
const TIER_COLORS: Record<string, string> = {
  challenger: "#f4c430",
  grandmaster: "#ff4500",
  master: "#9b30ff",
  diamond: "#b9f2ff",
  emerald: "#50c878",
  platinum: "#40e0d0",
  gold: "#ffd700",
  silver: "#c0c0c0",
  bronze: "#cd7f32",
  iron: "#8b8b8b",
};

/** 랭크(I~IV)가 의미 없는 상위 티어 — 표기에서 제외한다. */
const APEX_TIERS = new Set(["master", "grandmaster", "challenger"]);

/** 미연동·언랭 표기용 무채색 — 실제 티어 색과 확실히 구분된다. */
const NO_TIER_COLOR = "#7b7b83";

interface TierBadge {
  text: string;
  color: string;
  /** 언랭/미연동은 대응하는 엠블럼이 없어 null */
  icon: string | null;
  /** 실제 티어가 아님 — 카드 좌측 보더에는 색을 입히지 않는다 */
  dim: boolean;
}

/**
 * 티어/랭크/LP를 오버레이 표기 문자열과 색상으로 변환.
 * 참가자마다 항상 한 줄을 반환해 카드 높이를 균일하게 유지한다.
 * - tier === null  → 라이엇 계정 미연동
 * - tier === "UNRANKED" → 연동했으나 배치 전/언랭
 */
function tierBadge(
  tier?: string | null,
  rank?: string | null,
  lp?: number | null,
): TierBadge {
  const key = (tier ?? "").toLowerCase();
  if (!key) {
    return { text: "미연동", color: NO_TIER_COLOR, icon: null, dim: true };
  }

  const matched = Object.keys(TIER_COLORS).find((t) => key.includes(t));
  if (!matched) {
    // "UNRANKED" 및 예상 못 한 값 전부 여기로 떨어진다
    return { text: "UNRANKED", color: NO_TIER_COLOR, icon: null, dim: true };
  }

  // 티어명은 축약 없이 전체로 표기한다 (GOLD, PLATINUM ...)
  const parts = [matched.toUpperCase()];
  if (rank && !APEX_TIERS.has(matched)) parts.push(rank);
  if (typeof lp === "number") parts.push(`${lp}LP`);

  return {
    text: parts.join(" "),
    color: TIER_COLORS[matched],
    icon: getTierIcon(matched),
    dim: false,
  };
}

const STATUS_LABELS: Record<string, string> = {
  WAITING: "대기 중",
  AUCTION: "경매 중",
  DRAFTING: "드래프트 중",
  DRAFT: "드래프트 중",
  ROLE_SELECTION: "역할 선택",
  ROLE_SELECT: "역할 선택",
  IN_PROGRESS: "경기 중",
  COMPLETED: "종료",
};

export function statusLabel(status?: string): string {
  if (!status) return "진행 중";
  return STATUS_LABELS[status] ?? status;
}

/** 강조색 — 방송인 설정 → 클랜 강조색 → 넥서스 보라 (look.tsx resolveLook) */
export function accentOf(snapshot: any): string {
  return (
    resolveLook(snapshot?.settings, snapshot?.theme).accent || DEFAULT_ACCENT
  );
}

/** 선수 이름 — 방송인 설정에 따라 닉네임 / Riot ID / 둘 다 (look.tsx playerDisplayName) */
function PlayerName({
  player,
  fallback = "",
}: {
  player: any;
  fallback?: string;
}) {
  const { settings } = useBroadcastLook();
  return <>{playerDisplayName(player, settings.nameDisplay) || fallback}</>;
}

/** 팀 이름 — 방송인 설정에 따라 팀 이름 또는 팀장 이름 (look.tsx teamDisplayName) */
function TeamName({ team, fallback = "" }: { team: any; fallback?: string }) {
  const { settings } = useBroadcastLook();
  return (
    <>
      {team ? teamDisplayName(team, settings.teamLabel) || fallback : fallback}
    </>
  );
}

export function HudLabel({
  children,
  color,
}: {
  children: string;
  color?: string;
}) {
  // "영어 머리글 끄기" — LIVE AUCTION·STARTING LINEUP 같은 장식용 영어 줄을 숨긴다
  const { settings } = useBroadcastLook();
  if (!settings.show.englishLabels && isEnglishLabel(children)) return null;
  return (
    <p
      className="text-sm font-black uppercase tracking-[0.42em]"
      style={{ color: color ?? "rgba(255,255,255,0.42)" }}
    >
      {children}
    </p>
  );
}

function HudRule({ color }: { color: string }) {
  return (
    <div className="my-7 h-px w-full bg-white/10">
      <div className="h-px w-44" style={{ background: color }} />
    </div>
  );
}

/**
 * 장면 배경 — 방송인이 고른 종류·세기대로 그린다(경기 중 점수판은 StageFrame 을 쓰지 않아 항상 투명).
 * 세기(0~100)는 효과 레이어의 불투명도에 곱한다. 50 이 예전 기본 모습이다.
 */
export function StageBackground({ accent }: { accent: string }) {
  const { settings } = useBroadcastLook();
  const { type, intensity } = settings.background;
  const k = intensity / 50; // 1 = 예전 기본 세기
  const fx = (value: number) => Math.min(1, value * k);

  // 애니메이션 정의를 배경이 직접 들고 다닌다 — 경매판처럼 StageFrame 밖에서 써도 돌게
  if (type === "transparent") return <style>{broadcastBgCss}</style>;

  if (type === "studio" || type === "technical" || type === "image") {
    return (
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
        style={{
          background:
            type === "studio"
              ? "linear-gradient(125deg, #171a20, #0b0d12 60%)"
              : type === "technical"
                ? "linear-gradient(115deg, #101a23 0%, #101a23 27%, #0a1017 27%, #0a1017 74%, #17202a 74%)"
                : "#070810",
        }}
      >
        <style>{broadcastBgCss}</style>
        {type === "image" && settings.background.imageUrl && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={settings.background.imageUrl}
              alt=""
              className="absolute inset-0 h-full w-full"
              style={{ objectFit: settings.background.imageFit ?? "cover" }}
            />
            <div
              className="absolute inset-0 bg-black"
              style={{ opacity: (settings.background.imageDim ?? 40) / 100 }}
            />
          </>
        )}
        {type === "studio" && (
          <div className="absolute inset-0" style={{ opacity: fx(1) }}>
            <BackgroundMotion type="studio" />
            <div className="absolute inset-[4%] border border-white/[0.07]" />
            {[
              "top-[4%] left-[4%] border-l border-t",
              "top-[4%] right-[4%] border-r border-t",
              "bottom-[4%] left-[4%] border-l border-b",
              "bottom-[4%] right-[4%] border-r border-b",
            ].map((position) => (
              <div
                key={position}
                className={`absolute h-[5%] w-[3%] border-white/35 ${position}`}
              />
            ))}
          </div>
        )}
        {type === "technical" && (
          <div className="absolute inset-0" style={{ opacity: fx(1) }}>
            <BackgroundMotion type="technical" />
            <div
              className="absolute inset-0 opacity-[0.06]"
              style={{
                backgroundImage:
                  "repeating-linear-gradient(0deg, transparent 0px, transparent 47px, #a6bed5 48px)",
              }}
            />
            <div className="absolute -top-[20%] left-[23%] h-[140%] w-px rotate-[25deg] bg-white/15" />
            <div className="absolute -top-[20%] right-[23%] h-[140%] w-px rotate-[25deg] bg-white/15" />
          </div>
        )}
      </div>
    );
  }

  const base =
    type === "solid" || type === "grain" || type === "particles"
      ? "#070810"
      : "linear-gradient(135deg, #061018 0%, #070812 45%, #120816 100%)";

  return (
    <div
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      style={{ background: base }}
    >
      <style>{broadcastBgCss}</style>
      {(type === "aurora" || type === "gradient") && (
        <div
          className="absolute -inset-[12%]"
          style={{
            animation:
              type === "aurora"
                ? "nexus-live-bg-pan 16s ease-in-out infinite"
                : undefined,
            opacity: fx(1),
            background: `radial-gradient(circle at 18% 20%, rgba(0,177,255,0.18), transparent 28%), radial-gradient(circle at 76% 28%, rgba(245,158,11,0.14), transparent 24%), radial-gradient(circle at 54% 82%, ${accent}2e, transparent 32%)`,
          }}
        />
      )}
      {type === "aurora" && (
        <>
          <div
            className="absolute inset-0"
            style={{
              opacity: fx(0.08),
              backgroundImage:
                "linear-gradient(rgba(255,255,255,0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.12) 1px, transparent 1px)",
              backgroundSize: "56px 56px",
            }}
          />
          <div
            className="absolute -inset-y-20 left-0 w-full"
            style={{
              animation: "nexus-live-scan 9s ease-in-out infinite",
              opacity: fx(1),
              background:
                "linear-gradient(100deg, transparent 0%, rgba(0,177,255,0.08) 36%, rgba(255,255,255,0.07) 50%, rgba(245,158,11,0.06) 64%, transparent 100%)",
            }}
          />
        </>
      )}
      {type === "grain" && (
        <div className="pubg-grain-film" style={{ opacity: fx(1) }} />
      )}
      {type === "particles" && (
        <StageParticles accent={accent} opacity={fx(0.9)} />
      )}
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,transparent_0%,rgba(0,0,0,0.42)_72%,rgba(0,0,0,0.72)_100%)]" />
    </div>
  );
}

/** 떠다니는 입자 — 위치·속도는 고정 표로 둬서 다시 그려도 튀지 않는다 */
const PARTICLES = Array.from({ length: 36 }, (_, i) => ({
  left: (i * 37) % 100,
  size: 2 + ((i * 7) % 4),
  duration: 14 + ((i * 11) % 16),
  delay: -((i * 13) % 20),
  drift: ((i % 5) - 2) * 18,
}));

function StageParticles({
  accent,
  opacity,
}: {
  accent: string;
  opacity: number;
}) {
  return (
    <div className="absolute inset-0" style={{ opacity }}>
      {PARTICLES.map((p, i) => (
        <span
          key={i}
          className="absolute bottom-[-12px] rounded-full"
          style={{
            left: `${p.left}%`,
            width: p.size,
            height: p.size,
            background: i % 3 === 0 ? accent : "rgba(255,255,255,0.7)",
            boxShadow: `0 0 ${p.size * 3}px ${i % 3 === 0 ? accent : "rgba(255,255,255,0.5)"}`,
            animation: `nexus-particle-rise ${p.duration}s linear ${p.delay}s infinite`,
            ["--drift" as any]: `${p.drift}px`,
          }}
        />
      ))}
    </div>
  );
}

export function StageFrame({
  children,
  accent,
  showTopRule = true,
}: {
  children: ReactNode;
  accent: string;
  showTopRule?: boolean;
}) {
  return (
    <div className="relative h-full w-full overflow-hidden text-white">
      <style>{broadcastBgCss}</style>
      <StageBackground accent={accent} />
      {showTopRule && (
        <div
          className="absolute left-24 right-24 top-24 z-10 h-px"
          style={{
            background: `linear-gradient(90deg, transparent, ${accent}aa, transparent)`,
          }}
        />
      )}
      <div className="absolute bottom-28 left-24 right-24 z-10 h-px bg-white/8" />
      <div className="relative z-10 h-full w-full">{children}</div>
    </div>
  );
}

export function IdleScene({ snapshot }: { snapshot: any }) {
  const accent = accentOf(snapshot);
  const theme = snapshot?.theme;
  const { settings, logo, mark } = useBroadcastLook();
  const title = theme?.clanName || snapshot?.streamer?.name || "DROP.ing";

  return (
    <StageFrame accent={accent}>
      <div className="flex h-full w-full items-center px-28">
        <div className="w-full max-w-[1320px]">
          <div className="mb-8 flex items-center gap-5">
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logo}
                alt=""
                className="h-16 w-16 rounded-sm object-cover"
              />
            ) : (
              <div
                className="flex h-16 w-16 items-center justify-center border-y text-2xl font-black"
                style={{ borderColor: accent }}
              >
                {mark}
              </div>
            )}
            <div>
              <HudLabel color={accent}>DROP.ing LIVE</HudLabel>
              <p className="mt-2 text-2xl font-black text-white/72">{title}</p>
            </div>
          </div>
          <HudRule color={accent} />
          <h1 className="text-[86px] font-black leading-[0.96] tracking-normal text-white">
            {settings.pauseText.title ?? "곧 방송을 시작합니다"}
          </h1>
          {(settings.pauseText.subtitle ??
            (settings.show.englishLabels ? "Standby" : null)) && (
            <p
              className={`mt-8 text-2xl font-black text-white/36 ${
                settings.pauseText.subtitle ? "" : "uppercase tracking-[0.34em]"
              }`}
            >
              {settings.pauseText.subtitle ?? "Standby"}
            </p>
          )}
        </div>
      </div>
    </StageFrame>
  );
}

/** 경기 사이 휴식(브레이크) 화면 — 대기(Idle)와 구분되는 별도 장면. */
export function BreakScene({ snapshot }: { snapshot: any }) {
  const accent = accentOf(snapshot);
  const theme = snapshot?.theme;
  const { settings, logo, mark } = useBroadcastLook();
  const title = theme?.clanName || snapshot?.room?.name || "DROP.ing";

  return (
    <StageFrame accent={accent}>
      <div className="flex h-full w-full items-center px-28">
        <div className="w-full max-w-[1320px]">
          <div className="mb-8 flex items-center gap-5">
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logo}
                alt=""
                className="h-16 w-16 rounded-sm object-cover"
              />
            ) : (
              <div
                className="flex h-16 w-16 items-center justify-center border-y text-2xl font-black"
                style={{ borderColor: accent }}
              >
                {mark}
              </div>
            )}
            <div>
              <HudLabel color={accent}>BREAK TIME</HudLabel>
              <p className="mt-2 text-2xl font-black text-white/72">{title}</p>
            </div>
          </div>
          <HudRule color={accent} />
          <h1 className="text-[86px] font-black leading-[0.96] tracking-normal text-white">
            {settings.pauseText.title ?? "잠시 후 계속됩니다"}
          </h1>
          {(settings.pauseText.subtitle ??
            (settings.show.englishLabels ? "Be Right Back" : null)) && (
            <p
              className={`mt-8 text-2xl font-black text-white/36 ${
                settings.pauseText.subtitle ? "" : "uppercase tracking-[0.34em]"
              }`}
            >
              {settings.pauseText.subtitle ?? "Be Right Back"}
            </p>
          )}
          <BreakCountdown
            endsAt={snapshot?.broadcast?.breakEndsAt ?? null}
            accent={accent}
          />
        </div>
      </div>
    </StageFrame>
  );
}

/**
 * 휴식 카운트다운 — 조작 패널에서 "휴식 N분"을 누르면 서버가 종료 시각을 저장한다.
 * 0이 되면 "곧 재개합니다"로 바뀌고, 장면은 방송인이 직접 넘긴다(자동 전환하지 않는다).
 */
function BreakCountdown({
  endsAt,
  accent,
}: {
  endsAt: string | null;
  accent: string;
}) {
  const target = endsAt ? Date.parse(endsAt) : NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(target)) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [target]);
  if (!Number.isFinite(target)) return null;
  const left = Math.max(0, Math.ceil((target - now) / 1000));
  const mm = String(Math.floor(left / 60)).padStart(2, "0");
  const ss = String(left % 60).padStart(2, "0");
  return (
    <div className="mt-12 flex items-end gap-6">
      {left > 0 ? (
        <>
          <span className="pb-3 text-2xl font-black text-white/50">
            재개까지
          </span>
          <span
            className="text-[120px] font-black tabular-nums leading-none"
            style={{ color: accent }}
          >
            {mm}:{ss}
          </span>
        </>
      ) : (
        <span
          className="text-[64px] font-black leading-none"
          style={{ color: accent }}
        >
          곧 재개합니다
        </span>
      )}
    </div>
  );
}

export function WaitingScene({ snapshot }: { snapshot: any }) {
  const accent = accentOf(snapshot);
  const room = snapshot?.room ?? {};
  const count = room.participantCount ?? 0;
  const max = room.maxParticipants ?? 10;
  const participants: any[] = room.participants ?? [];
  const progress = Math.max(0, Math.min(100, (count / Math.max(max, 1)) * 100));
  const participantColumns =
    participants.length > 36
      ? "grid-cols-8"
      : participants.length > 25
        ? "grid-cols-6"
        : "grid-cols-5";
  const participantCell =
    participants.length > 36
      ? "gap-1 px-2 py-1.5 text-[11px]"
      : participants.length > 25
        ? "gap-1.5 px-2.5 py-2 text-xs"
        : "gap-2 px-3 py-2.5 text-sm";
  const badgeText =
    participants.length > 36
      ? "text-[8px]"
      : participants.length > 25
        ? "text-[9px]"
        : "text-[10px]";
  // 티어 줄은 이름보다 한 단계 작게 — 40인 그리드에서도 두 줄이 안정적으로 들어간다
  const tierText =
    participants.length > 36
      ? "text-[9px]"
      : participants.length > 25
        ? "text-[10px]"
        : "text-[11px]";
  const tierIconSize =
    participants.length > 36 ? 11 : participants.length > 25 ? 13 : 15;

  return (
    <StageFrame accent={accent}>
      <div className="flex h-full w-full flex-col justify-center gap-12 px-28 py-24">
        <div className="grid w-full grid-cols-[minmax(0,1fr)_420px] items-center gap-16">
          <div className="min-w-0">
            <HudLabel color={accent}>WAITING ROOM</HudLabel>
            <h1 className="mt-6 max-w-[1180px] text-[82px] font-black leading-[0.96] tracking-normal text-white">
              {room.name ?? "내전 대기 중"}
            </h1>
            <p className="mt-8 text-2xl font-black uppercase tracking-[0.32em] text-white/38">
              DROP.ing Custom Match
            </p>
          </div>

          <div className="bg-black/20 px-7 py-8">
            <HudLabel color={accent}>PLAYERS</HudLabel>
            <div className="mt-5 flex items-end gap-4">
              <span className="text-[132px] font-black leading-none text-white">
                {count}
              </span>
              <span className="mb-4 text-[44px] font-black leading-none text-white/35">
                / {max}
              </span>
            </div>
            <div className="mt-7 h-2 bg-white/10">
              <div
                className="h-full"
                style={{ width: `${progress}%`, background: accent }}
              />
            </div>
            <p className="mt-5 text-lg font-black text-white/44">모이는 중</p>
          </div>
        </div>

        {participants.length > 0 && (
          <div className="bg-black/18 px-6 py-5">
            <div className="mb-4 flex items-center justify-between">
              <HudLabel color={accent}>WAITING PLAYERS</HudLabel>
              <p className="text-sm font-black uppercase tracking-[0.28em] text-white/32">
                {participants.length} Players
              </p>
            </div>
            <div className={`grid ${participantColumns} gap-2.5`}>
              {participants.map((participant, index) => {
                const badge = tierBadge(
                  participant.tier,
                  participant.rank,
                  participant.lp,
                );
                return (
                  <div
                    key={participant.userId ?? index}
                    className={`flex min-w-0 items-center border-l border-white/12 bg-white/[0.035] ${participantCell}`}
                    // 티어 색을 좌측 보더로도 흘려 한눈에 티어 분포가 보이게 한다
                    // (언랭·미연동은 기본 보더 유지)
                    style={
                      badge.dim ? undefined : { borderLeftColor: badge.color }
                    }
                  >
                    <span className="w-5 shrink-0 text-xs font-black text-white/28">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col leading-tight">
                      <span className="truncate font-black text-white/84">
                        <PlayerName player={participant} fallback="대기자" />
                      </span>
                      <span
                        className={`flex min-w-0 items-center gap-1 font-black tracking-wide ${tierText}`}
                        style={{ color: badge.color }}
                      >
                        {badge.icon ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={badge.icon}
                            alt=""
                            width={tierIconSize}
                            height={tierIconSize}
                            className="shrink-0"
                          />
                        ) : (
                          /* 엠블럼이 없는 경우에도 자리를 잡아 텍스트 시작점을 맞춘다 */
                          <span
                            className="shrink-0"
                            style={{
                              width: tierIconSize,
                              height: tierIconSize,
                            }}
                          />
                        )}
                        <span className="truncate">{badge.text}</span>
                      </span>
                    </span>
                    {participant.isCaptain && (
                      <span
                        className={`shrink-0 font-black uppercase ${badgeText}`}
                        style={{ color: accent }}
                      >
                        CAP
                      </span>
                    )}
                    {participant.isReady && !participant.isCaptain && (
                      <span
                        className={`shrink-0 font-black uppercase text-emerald-300 ${badgeText}`}
                      >
                        READY
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </StageFrame>
  );
}

export function AuctionScene({ snapshot }: { snapshot: any }) {
  const accent = accentOf(snapshot);
  const teams: any[] = snapshot?.teams ?? [];

  return (
    <StageFrame accent={accent}>
      <div className="flex h-full w-full flex-col px-24 py-24">
        <div className="mb-8 flex items-end justify-between">
          <div>
            <HudLabel color={accent}>AUCTION DRAFT</HudLabel>
            <h1 className="mt-3 text-6xl font-black text-white">경매 진행</h1>
          </div>
          <p className="max-w-[720px] truncate text-right text-2xl font-black text-white/54">
            {snapshot?.room?.name ?? ""}
          </p>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-2 content-center gap-x-12 gap-y-5 xl:grid-cols-4">
          {teams.map((team, index) => {
            const teamColor = team.color || accent;
            const budget = team.remainingBudget ?? team.remainingGold ?? 0;
            const members = team.members ?? [];
            return (
              <div
                key={team.id ?? index}
                className="min-w-0 border-t border-white/12 px-1 py-5"
              >
                <div className="mb-4 flex items-center gap-3">
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ background: teamColor }}
                  />
                  <p className="min-w-0 flex-1 truncate text-2xl font-black text-white">
                    <TeamName team={team} />
                  </p>
                </div>
                <p className="mb-4 text-xl font-black tabular-nums text-amber-300">
                  {Number(budget).toLocaleString()}G
                </p>
                <div className="grid gap-1.5">
                  {members.slice(0, 5).map((member: any) => (
                    <div
                      key={member.userId ?? member.id ?? member.username}
                      className="grid grid-cols-[minmax(0,1fr)_64px] gap-2 text-sm font-bold text-white/72"
                    >
                      <span className="truncate">
                        <PlayerName player={member} fallback="-" />
                      </span>
                      <span className="text-right text-white/34">
                        {member.soldPrice != null ? `${member.soldPrice}G` : ""}
                      </span>
                    </div>
                  ))}
                  {members.length === 0 && (
                    <p className="text-sm font-bold text-white/26">영입 대기</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </StageFrame>
  );
}

// 롤 관전 오버레이용: 상단 게임 점수창 양옆에 붙는 팀 플랭크
function MatchFlank({
  team,
  side,
  score,
  win,
  lose,
  align,
}: {
  team: any;
  side: "BLUE" | "RED";
  score: number;
  win: boolean;
  lose: boolean;
  align: "left" | "right";
}) {
  const look = useBroadcastLook();
  const teamColor = sideColor(
    look,
    side === "BLUE" ? "blue" : "red",
    team?.color,
  );
  const right = align === "right";

  const scoreEl = (
    <span
      className="text-[64px] font-black tabular-nums leading-none"
      style={{ color: win ? teamColor : "#FFFFFF" }}
    >
      {score}
    </span>
  );
  const info = (
    <div className={right ? "min-w-0 text-right" : "min-w-0 text-left"}>
      <div
        className="flex items-center gap-2"
        style={{ justifyContent: right ? "flex-end" : "flex-start" }}
      >
        <span className="text-[11px] font-black uppercase tracking-[0.34em] text-white/45">
          {side} SIDE
        </span>
        {win && (
          <span
            className="text-[11px] font-black uppercase tracking-[0.24em]"
            style={{ color: teamColor }}
          >
            WIN
          </span>
        )}
      </div>
      <p className="max-w-[440px] truncate text-[34px] font-black leading-tight text-white">
        <TeamName team={team} fallback="미정" />
      </p>
    </div>
  );

  return (
    <div
      className="flex items-center gap-5 transition-all duration-500"
      style={{
        opacity: lose ? 0.45 : 1,
        filter: lose ? "grayscale(0.65)" : "none",
      }}
    >
      {right ? (
        <>
          {info}
          {scoreEl}
        </>
      ) : (
        <>
          {scoreEl}
          {info}
        </>
      )}
    </div>
  );
}

export function MatchScene({ snapshot }: { snapshot: any }) {
  const match = snapshot?.match;
  const accent = accentOf(snapshot);

  if (!match) {
    return (
      <StageFrame accent={accent} showTopRule={false}>
        <div className="flex h-full w-full items-center justify-center">
          <p className="text-4xl font-black uppercase tracking-widest text-white/30">
            No Live Match
          </p>
        </div>
      </StageFrame>
    );
  }

  const done = match.status === "COMPLETED";
  const blueWin = done && match.winnerId && match.winnerId === match.blue?.id;
  const redWin = done && match.winnerId && match.winnerId === match.red?.id;
  // 시리즈 스코어 필드가 있으면 사용, 없으면 승패 기반 폴백
  const blueScore = match.blueScore ?? (blueWin ? 1 : 0);
  const redScore = match.redScore ?? (redWin ? 1 : 0);

  return (
    // 롤 관전 위에 합성되는 오버레이라 배경 없이 투명하게 띄운다.
    <div className="relative h-full w-full text-white">
      {/* 상단: 게임 점수창 양옆 플랭킹 — 중앙(게임 점수·타이머)은 비운다 */}
      <div className="absolute inset-x-0 top-7 flex justify-center">
        <div className="flex items-center gap-[600px]">
          <MatchFlank
            team={match.blue}
            side="BLUE"
            score={blueScore}
            win={!!blueWin}
            lose={!!redWin}
            align="right"
          />
          <MatchFlank
            team={match.red}
            side="RED"
            score={redScore}
            win={!!redWin}
            lose={!!blueWin}
            align="left"
          />
        </div>
      </div>

      {/* 다른 경기 속보 — 미니맵 위에서 잠깐 떴다 사라진다 */}
      <SideResultBanner result={snapshot?.sideResult} />

      {/*
        경기 중 오버레이는 양옆 플랭킹(팀명 + 세트 스코어)만 남긴다.
        상단 중앙에 라운드/Match/Live 캡션이 있었는데, 롤 자체 점수창 바로 아래에
        붙어 관전 화면을 가렸다. 이 씬에서는 하단 바(LowerThird)도 띄우지 않으므로
        (page.tsx 의 persistent 참고) 화면을 최대한 비워 두는 쪽이 맞다.
      */}
    </div>
  );
}

/**
 * 다른 경기 결과 속보.
 *
 * 여러 경기가 동시에 도는 대진에서, 한 경기를 중계하는 동안 다른 경기가 먼저
 * 끝나면 시청자는 알 길이 없었다. 야구 중계에서 한쪽에 잠깐 떴다 사라지는
 * 배너처럼, 끝난 직후에만 오른쪽에서 밀려 들어왔다 같은 쪽으로 빠진다.
 *
 * 자리는 미니맵 바로 위다. 1920×1080 기준 미니맵이 아래 340px 안쪽을 차지하고,
 * 그 위는 관전 화면에서 비어 있어 인게임 정보를 가리지 않는다.
 */
function SideResultBanner({ result }: { result?: any }) {
  const hideAt: number | undefined = result?.hideAt;
  // 새 속보(hideAt·id 가 바뀜)가 오면 다시 보이는 상태로 — 예전엔 효과에서 되돌렸다
  // (react-hooks/set-state-in-effect)
  const bannerKey = `${hideAt}:${result?.id}`;
  const [leaving, setLeaving] = useResetOn(false, bannerKey);
  const [gone, setGone] = useResetOn(false, bannerKey);

  useEffect(() => {
    if (!hideAt) return;

    // 나가는 애니메이션(450ms)을 먼저 돌리고 실제로 걷는다.
    const outAt = hideAt - Date.now() - 450;
    const leaveTimer = setTimeout(() => setLeaving(true), Math.max(0, outAt));
    const goneTimer = setTimeout(
      () => setGone(true),
      Math.max(0, hideAt - Date.now()),
    );
    return () => {
      clearTimeout(leaveTimer);
      clearTimeout(goneTimer);
    };
  }, [hideAt, result?.id, setLeaving, setGone]);

  if (!result || gone) return null;

  const blue = result.blue;
  const red = result.red;
  const blueWon = result.winnerId && result.winnerId === blue?.id;
  const redWon = result.winnerId && result.winnerId === red?.id;
  const roundLabel =
    result.bracketRound ||
    (result.round != null ? `${result.round}라운드` : null);

  // 다전제면 세트 스코어(2-1)를, 단판이면 승패만 보여 준다.
  const isSeries = (result.bestOf ?? 1) > 1;
  const row = (team: any, won: boolean, score?: number) => (
    <div className="flex items-center gap-3">
      <span
        className="h-8 w-1 shrink-0 rounded-full"
        style={{ backgroundColor: team?.color ?? "rgba(255,255,255,0.35)" }}
      />
      <span
        className={
          won
            ? "min-w-0 flex-1 truncate text-[22px] font-black text-white"
            : "min-w-0 flex-1 truncate text-[22px] font-bold text-white/50"
        }
      >
        <TeamName team={team} fallback="TBD" />
      </span>
      {isSeries ? (
        <span
          className={
            won
              ? "shrink-0 text-[26px] font-black tabular-nums text-white"
              : "shrink-0 text-[26px] font-black tabular-nums text-white/45"
          }
        >
          {score ?? 0}
        </span>
      ) : (
        won && (
          <span className="shrink-0 rounded-md bg-white/90 px-2.5 py-0.5 text-[15px] font-black tracking-wider text-black">
            WIN
          </span>
        )
      )}
    </div>
  );

  return (
    <div
      className="pointer-events-none absolute bottom-[360px] right-10 w-[420px]"
      style={{
        animation: leaving
          ? "nexus-side-result-out 450ms ease-in both"
          : "nexus-side-result-in 520ms cubic-bezier(0.16, 1, 0.3, 1) both",
      }}
    >
      <div className="overflow-hidden rounded-l-xl border-y border-l border-white/15 bg-black/78 shadow-[0_20px_60px_rgba(0,0,0,0.5)] backdrop-blur-sm">
        <div className="flex items-center justify-between gap-3 border-b border-white/10 bg-white/[0.06] px-5 py-2">
          <span className="text-[13px] font-black uppercase tracking-[0.2em] text-white/70">
            다른 경기 종료
          </span>
          <span className="shrink-0 text-[13px] font-bold text-white/50">
            {roundLabel ? `${roundLabel} · ` : ""}
            Match {result.matchNumber ?? "-"}
            {isSeries ? ` · BO${result.bestOf}` : ""}
          </span>
        </div>
        <div className="space-y-2 px-5 py-4">
          {row(blue, !!blueWon, result.blueScore)}
          {row(red, !!redWon, result.redScore)}
        </div>
      </div>
    </div>
  );
}

export function MatchResultScene({ snapshot }: { snapshot: any }) {
  const match = snapshot?.match;
  const accent = accentOf(snapshot);
  if (!match) return <MatchScene snapshot={snapshot} />;

  const winner =
    match.winnerId === match.blue?.id
      ? match.blue
      : match.winnerId === match.red?.id
        ? match.red
        : null;
  const loser = winner?.id === match.blue?.id ? match.red : match.blue;
  const roundLabel =
    match.bracketRound ||
    (match.round != null ? `${match.round}라운드` : "경기");

  return (
    <StageFrame accent={winner?.color ?? accent}>
      {match.riot ? (
        // Riot 기록이 있는 판 — 승리 → 게임 흐름 → MVP → ACE → 스코어보드 순서로 재생
        <ResultSequence
          match={match}
          winner={winner}
          loser={loser}
          roundLabel={roundLabel}
          roomName={snapshot?.room?.name ?? null}
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center px-24 text-center">
          <div style={{ animation: "nexus-result-rise 700ms ease-out both" }}>
            <HudLabel color={winner?.color ?? accent}>MATCH RESULT</HudLabel>
            <p className="mt-4 text-xl font-black uppercase tracking-[0.26em] text-white/40">
              {roundLabel}
              {match.matchNumber != null ? ` · MATCH ${match.matchNumber}` : ""}
            </p>
            <div className="mt-12 flex items-center justify-center gap-14">
              <div className="min-w-[520px] border-y border-white/18 py-10">
                <p className="text-sm font-black uppercase tracking-[0.34em] text-amber-300">
                  Winner
                </p>
                <h1
                  className="mt-5 truncate text-[82px] font-black leading-none"
                  style={{ color: winner?.color ?? accent }}
                >
                  <TeamName team={winner} fallback="결과 확인 중" />
                </h1>
                <div className="mt-8 flex justify-center -space-x-2">
                  {(winner?.members ?? []).slice(0, 5).map((member: any) => (
                    // 방송 토큰 스냅샷의 외부 아바타 URL을 그대로 표시한다.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={member.userId}
                      src={
                        member.avatar ||
                        "/images/placeholders/non-avatar-64.png"
                      }
                      alt=""
                      className="h-16 w-16 rounded-full border-2 border-[#05070d] object-cover"
                    />
                  ))}
                </div>
              </div>
              <div className="text-5xl font-black text-white/18">VS</div>
              <div className="min-w-[420px] py-10 opacity-45">
                <p className="text-sm font-black uppercase tracking-[0.34em] text-white/40">
                  Match Complete
                </p>
                <p className="mt-5 truncate text-[54px] font-black leading-none text-white">
                  <TeamName team={loser} fallback="상대 팀" />
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </StageFrame>
  );
}

const ROLE_ORDER = ["TOP", "JUNGLE", "MID", "ADC", "SUPPORT"];
const ROLE_NAMES: Record<string, string> = {
  TOP: "TOP",
  JUNGLE: "JGL",
  MID: "MID",
  MIDDLE: "MID",
  ADC: "ADC",
  BOTTOM: "ADC",
  SUPPORT: "SUP",
  UTILITY: "SUP",
};

function roleKeyOf(member: any) {
  return normalizeRole(member?.assignedRole);
}

function introRosterOf(team: any) {
  const members: any[] = team?.members ?? [];
  const byRole = new Map<string, any>();
  const unassigned: any[] = [];
  for (const member of members) {
    const role = roleKeyOf(member);
    if (role && ROLE_ORDER.includes(role) && !byRole.has(role)) {
      byRole.set(role, member);
    } else {
      unassigned.push(member);
    }
  }
  return ROLE_ORDER.map((role) => ({
    role,
    member: byRole.get(role) ?? unassigned.shift(),
  }));
}

function MatchIntroTeam({
  team,
  side,
  badges,
}: {
  team: any;
  side: "left" | "right";
  /** 선수별 랭킹 순위·칭찬 (스냅샷 match.badges) */
  badges?: Record<string, any>;
}) {
  const look = useBroadcastLook();
  const roster = introRosterOf(team);
  const color = sideColor(look, side === "left" ? "blue" : "red", team?.color);

  return (
    <section className="min-w-0">
      <div className="flex items-end justify-between gap-4">
        <div
          className={
            side === "right"
              ? "order-2 min-w-0 text-right"
              : "min-w-0 text-left"
          }
        >
          <p className="text-xs font-black uppercase tracking-[0.3em] text-white/36">
            {side === "left" ? "Blue Side" : "Red Side"}
          </p>
          <h2
            className="mt-2 truncate text-[42px] font-black leading-none"
            style={{ color }}
          >
            <TeamName team={team} fallback="팀 미정" />
          </h2>
        </div>
        {team?.balanceTotal != null && (
          <div
            className={side === "right" ? "order-1 text-left" : "text-right"}
          >
            <p className="text-[10px] font-black uppercase tracking-[0.14em] text-white/34">
              Team Score
            </p>
            <p
              className="mt-1 text-2xl font-black tabular-nums"
              style={{ color }}
            >
              {Number(team.balanceTotal).toFixed(1)}
            </p>
          </div>
        )}
      </div>
      {/* 한 장의 판 안에 5줄 — 줄 사이는 가는 구분선 하나만. 예전엔 줄마다 위아래 테두리가 있어
          줄 사이에 선이 두 줄씩 겹쳤다(2026-11-06 운영자 피드백). 바깥쪽 끝에 팀 색 띠. */}
      <div
        className="mt-5 overflow-hidden rounded-xl bg-black/40 ring-1 ring-white/[0.07]"
        style={{
          boxShadow: `inset ${side === "left" ? "4px" : "-4px"} 0 0 ${color}`,
        }}
      >
        {roster.map(({ role, member }, index) => (
          <div
            key={role}
            className={`grid h-[96px] items-center gap-4 px-6 ${
              index > 0 ? "border-t border-white/[0.06]" : ""
            } ${
              side === "left"
                ? "grid-cols-[54px_64px_minmax(0,1fr)]"
                : "grid-cols-[minmax(0,1fr)_64px_54px] text-right"
            }`}
            style={{
              animation: `nexus-roster-in-${side} 520ms ease-out ${220 + index * 360}ms both`,
            }}
          >
            {side === "left" ? (
              <>
                <IntroRole role={role} />
                <IntroAvatar member={member} color={color} />
                <IntroMember
                  member={member}
                  role={role}
                  side={side}
                  badge={member ? badges?.[member.userId] : undefined}
                />
              </>
            ) : (
              <>
                <IntroMember
                  member={member}
                  role={role}
                  side={side}
                  badge={member ? badges?.[member.userId] : undefined}
                />
                <IntroAvatar member={member} color={color} />
                <IntroRole role={role} />
              </>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function IntroRole({ role }: { role: string }) {
  return (
    <div className="flex flex-col items-center gap-1">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={getRoleIcon(role) ?? undefined}
        alt=""
        className="h-5 w-5 brightness-0 invert opacity-70"
      />
      <span className="text-[10px] font-black tracking-[0.12em] text-white/48">
        {ROLE_NAMES[role]}
      </span>
    </div>
  );
}

function IntroAvatar({ member, color }: { member?: any; color?: string }) {
  return (
    // 방송 토큰 스냅샷의 외부 아바타 URL을 그대로 표시한다.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={member?.avatar || "/images/placeholders/non-avatar-64.png"}
      alt=""
      className="h-14 w-14 rounded-full object-cover"
      style={{ boxShadow: `0 0 0 2px ${color ?? "rgba(255,255,255,0.16)"}99` }}
    />
  );
}

function IntroMember({
  member,
  role,
  side,
  badge,
}: {
  member?: any;
  role: string;
  side: "left" | "right";
  badge?: {
    rank: number | null;
    score: number | null;
    commendations: number;
    topTag: string | null;
  };
}) {
  const { settings, accent } = useBroadcastLook();
  const showBadge = settings.show.playerBadges && badge;
  const preferences = (member?.championPreferences ?? [])
    .filter((item: any) => normalizeRole(item.role) === role)
    .sort((a: any, b: any) => Number(a.order ?? 0) - Number(b.order ?? 0))
    .slice(0, 5);

  return (
    <div className="min-w-0">
      <div
        className={`flex min-w-0 items-center gap-2 ${side === "right" ? "justify-end" : ""}`}
      >
        <p className="truncate text-xl font-black text-white">
          <PlayerName player={member} fallback="미정" />
        </p>
        <span className="shrink-0 text-[11px] font-bold uppercase text-white/42">
          {member?.tier ?? "UNRANKED"}
        </span>
        {member?.lineScore != null && (
          <span className="shrink-0 text-sm font-black tabular-nums text-white/72">
            {Number(member.lineScore).toFixed(1)}
          </span>
        )}
        {/* 랭킹 순위·칭찬 — 사이트 랭킹·칭찬과 같은 값 */}
        {showBadge && badge.rank != null && (
          <span
            className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-black tabular-nums"
            style={{ background: `${accent}33`, color: "#fff" }}
          >
            랭킹 #{badge.rank}
          </span>
        )}
        {showBadge && badge.commendations > 0 && (
          <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[11px] font-black text-white/80">
            칭찬 {badge.commendations}
            {badge.topTag ? ` · ${commendationTagLabel(badge.topTag)}` : ""}
          </span>
        )}
      </div>
      <div
        className={`mt-2 flex h-7 items-center gap-1.5 ${side === "right" ? "justify-end" : ""}`}
      >
        {preferences.length > 0
          ? preferences.map((preference: any, index: number) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={`${preference.championId}-${index}`}
                src={getChampionIconUrl(preference.championId)}
                alt=""
                className="h-7 w-7 rounded-full border border-white/18 object-cover"
              />
            ))
          : null}
      </div>
    </div>
  );
}

export function MatchIntroScene({ snapshot }: { snapshot: any }) {
  const match = snapshot?.match;
  const accent = accentOf(snapshot);
  if (!match) return <MatchScene snapshot={snapshot} />;

  const roundLabel =
    match.bracketRound ||
    (match.round != null ? `${match.round}라운드` : "경기");

  return (
    <StageFrame accent={accent}>
      <div className="flex h-full w-full flex-col px-20 py-14">
        <div className="mb-7 flex items-end justify-between">
          <div>
            <HudLabel color={accent}>STARTING LINEUP</HudLabel>
            <h1 className="mt-2 text-[58px] font-black uppercase leading-none text-white">
              Match Intro
            </h1>
          </div>
          <p className="text-right text-lg font-black uppercase tracking-[0.22em] text-white/42">
            {roundLabel}
            {match.matchNumber != null ? ` · MATCH ${match.matchNumber}` : ""}
          </p>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_120px_minmax(0,1fr)] items-center gap-7">
          <MatchIntroTeam team={match.blue} side="left" badges={match.badges} />
          <div className="flex h-full items-center justify-center">
            <span className="text-[58px] font-black italic text-white/22">
              VS
            </span>
          </div>
          <MatchIntroTeam team={match.red} side="right" badges={match.badges} />
        </div>
      </div>
    </StageFrame>
  );
}

export function LineupOverlayScene({ snapshot }: { snapshot: any }) {
  const match = snapshot?.match;
  if (!match) return <div className="h-full w-full bg-transparent" />;

  return (
    <div className="relative h-full w-full overflow-hidden bg-transparent text-white">
      <style>{broadcastBgCss}</style>
      <div className="absolute inset-x-8 top-8 flex items-start justify-between gap-[460px]">
        <div className="w-[690px] border-y border-blue-400/35 bg-black/80 p-5 shadow-[0_24px_80px_rgba(0,0,0,0.5)] backdrop-blur-sm">
          <MatchIntroTeam team={match.blue} side="left" badges={match.badges} />
        </div>
        <div className="w-[690px] border-y border-red-400/35 bg-black/80 p-5 shadow-[0_24px_80px_rgba(0,0,0,0.5)] backdrop-blur-sm">
          <MatchIntroTeam team={match.red} side="right" badges={match.badges} />
        </div>
      </div>
    </div>
  );
}

function filledRoleCount(members: any[]) {
  const roles = new Set<string>();
  for (const member of members) {
    const role = roleKeyOf(member);
    if (role && ROLE_ORDER.includes(role)) roles.add(role);
  }
  return roles.size;
}

function RoleSlot({
  role,
  member,
  compact = false,
}: {
  role: string;
  member?: any;
  compact?: boolean;
}) {
  const roleTier = member?.roleTiers?.find(
    (entry: any) => normalizeRole(entry.role) === role,
  );
  const badge = member
    ? tierBadge(
        roleTier?.tier ?? member.tier,
        roleTier?.rank ?? member.rank,
        roleTier?.lp ?? member.lp,
      )
    : null;

  return (
    <div
      className={`grid min-w-0 ${compact ? "grid-cols-[44px_minmax(0,1fr)]" : "grid-cols-[52px_minmax(0,1fr)]"} items-center bg-white/[0.045] ${
        compact ? "gap-2 px-2.5 py-2" : "gap-3 px-3.5 py-3"
      }`}
    >
      <div className="flex items-center gap-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={getRoleIcon(role) ?? undefined}
          alt=""
          width={compact ? 16 : 20}
          height={compact ? 16 : 20}
          className={`brightness-0 invert ${member ? "opacity-90" : "opacity-28"}`}
        />
        <span
          className={`font-black uppercase text-white/62 ${compact ? "text-[10px]" : "text-xs"}`}
        >
          {ROLE_NAMES[role]}
        </span>
      </div>

      {member ? (
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={`${compact ? "h-7 w-7" : "h-9 w-9"} shrink-0 overflow-hidden rounded-full bg-white/10`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={member.avatar || "/images/placeholders/non-avatar-64.png"}
              alt=""
              className={`${compact ? "h-7 w-7" : "h-9 w-9"} rounded-full object-cover`}
            />
          </div>
          <span className="min-w-0 flex-1">
            <p
              className={`truncate font-black text-white ${compact ? "text-sm" : "text-base"}`}
            >
              <PlayerName player={member} />
            </p>
            {badge && (
              <p
                className={`truncate font-black ${compact ? "text-[9px]" : "text-[10px]"}`}
                style={{ color: badge.color }}
              >
                {badge.text}
              </p>
            )}
          </span>
        </div>
      ) : (
        <p
          className={`truncate font-black uppercase tracking-[0.12em] text-white/24 ${compact ? "text-[10px]" : "text-xs"}`}
        >
          Waiting
        </p>
      )}
    </div>
  );
}

function RoleSelectionTeam({
  team,
  accent,
  compact = false,
}: {
  team: any;
  accent: string;
  compact?: boolean;
}) {
  const members: any[] = team?.members ?? [];
  const color = team?.color ?? accent;
  const memberByRole = new Map<string, any>();
  const waitingMembers: any[] = [];

  for (const member of members) {
    const role = roleKeyOf(member);
    if (role && ROLE_ORDER.includes(role) && !memberByRole.has(role)) {
      memberByRole.set(role, member);
    } else {
      waitingMembers.push(member);
    }
  }

  const filledRoles = ROLE_ORDER.filter((role) => memberByRole.has(role));

  return (
    <section
      className="min-w-0 overflow-hidden border-t-2 bg-black/34"
      style={{ borderTopColor: color }}
    >
      <div
        className={`flex items-center justify-between px-5 ${compact ? "py-2" : "py-3"}`}
        style={{ background: `${color}12` }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="h-3 w-3 shrink-0" style={{ background: color }} />
          <p className="truncate text-xl font-black text-white">
            <TeamName team={team} fallback="팀" />
          </p>
        </div>
        <span className="text-xs font-black text-white/42">
          {filledRoles.length}/5 선택 완료
        </span>
      </div>

      <div className={`grid ${compact ? "gap-2 p-3" : "gap-3 p-4"}`}>
        {ROLE_ORDER.map((role) => (
          <RoleSlot
            key={role}
            role={role}
            member={memberByRole.get(role)}
            compact={compact}
          />
        ))}

        {waitingMembers.length > 0 && (
          <div className="flex min-w-0 flex-wrap gap-1.5 pt-1">
            {waitingMembers.map((member) => (
              <span
                key={member.id ?? member.userId ?? member.username}
                className="max-w-[150px] truncate bg-white/[0.04] px-2 py-1 text-[10px] font-black text-white/36"
              >
                <PlayerName player={member} />
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function RoleSelectionScene({ snapshot }: { snapshot: any }) {
  const accent = accentOf(snapshot);
  const teams: any[] = snapshot?.teams ?? [];
  const assigned = teams.reduce(
    (sum, team) => sum + filledRoleCount(team.members ?? []),
    0,
  );
  const total = teams.length * ROLE_ORDER.length;
  const progress = Math.max(
    0,
    Math.min(100, (assigned / Math.max(total, 1)) * 100),
  );
  const teamColumns = Math.min(Math.max(teams.length, 1), 4);
  const compactTeams =
    teams.length > 2 || teams.some((team) => (team.members ?? []).length >= 5);

  return (
    <StageFrame accent={accent}>
      <div
        className={`flex h-full w-full flex-col px-24 ${compactTeams ? "py-14" : "py-24"}`}
      >
        <div
          className={`${compactTeams ? "mb-5" : "mb-8"} flex items-end justify-between`}
        >
          <div>
            <HudLabel color={accent}>ROLE SELECTION</HudLabel>
            <h1 className="mt-2 text-[68px] font-black uppercase leading-none text-white">
              역할 선택
            </h1>
            <p className="mt-3 text-lg font-black text-white/42">
              원하는 포지션을 선택하세요. 선택된 포지션은 팀 내에서 잠깁니다.
            </p>
          </div>
          <div className="w-[360px] text-right">
            <p className="text-sm font-black uppercase tracking-[0.28em] text-white/34">
              Locked
            </p>
            <p className="mt-1 text-4xl font-black text-white">
              {assigned}/{total}
            </p>
            <div className="mt-3 h-1.5 bg-white/10">
              <div
                className="h-full"
                style={{ width: `${progress}%`, background: accent }}
              />
            </div>
          </div>
        </div>

        <div
          className={`grid min-h-0 flex-1 content-center ${compactTeams ? "gap-3" : "gap-5"}`}
          style={{
            gridTemplateColumns: `repeat(${teamColumns}, minmax(0, 1fr))`,
          }}
        >
          {teams.map((team) => (
            <RoleSelectionTeam
              key={team.id ?? team.name}
              team={team}
              accent={accent}
              compact={compactTeams}
            />
          ))}
        </div>
      </div>
    </StageFrame>
  );
}

/** 대진표 부제 — 방 이름 · N팀 토너먼트 */
function bracketSubtitle(snapshot: any, matches: any[]) {
  const teamIds = new Set<string>();
  for (const m of matches) {
    if (m.blue?.id) teamIds.add(m.blue.id);
    if (m.red?.id) teamIds.add(m.red.id);
  }
  const teamCount = Math.max(snapshot?.teams?.length ?? 0, teamIds.size);
  const isDouble = matches.some((m) => m.bracketType === "DOUBLE_ELIMINATION");
  const kind = isDouble ? "더블 엘리미네이션" : "토너먼트";
  return [snapshot?.room?.name, teamCount > 0 ? `${teamCount}팀 ${kind}` : kind]
    .filter(Boolean)
    .join(" · ");
}

/** 방송 대진표 장면 — 시안 C1. 배경은 꾸미기 배경(StageFrame), 판은 BracketBoard */
export function BracketScene({ snapshot }: { snapshot: any }) {
  const accent = accentOf(snapshot);
  const { settings } = useBroadcastLook();
  const matches: any[] = snapshot?.matches ?? [];
  const focusMatchId = snapshot?.focusMatchId ?? null;
  const focus =
    matches.length > 0 ? focusOf(layoutBracket(matches), focusMatchId) : null;
  const teamName = (team: any) =>
    team ? teamDisplayName(team, settings.teamLabel) || "미정" : "미정";

  return (
    <StageFrame accent={accent}>
      <BracketHeader
        english={{
          title: "BRACKET",
          right:
            focus?.match.status === "IN_PROGRESS"
              ? "NOW PLAYING"
              : "SELECTED MATCH",
        }}
        title="대진표"
        sub={bracketSubtitle(snapshot, matches)}
        right={
          focus
            ? {
                label:
                  focus.match.status === "IN_PROGRESS"
                    ? "지금 경기"
                    : "선택한 경기",
                value: (
                  <>
                    {focus.label.ko}
                    {focus.label.ko.endsWith("결승")
                      ? ""
                      : ` ${focus.index}경기`}
                    {" · "}
                    <i className="not-italic" style={{ color: accent }}>
                      {teamName(focus.match.blue)} vs{" "}
                      {teamName(focus.match.red)}
                    </i>
                  </>
                ),
              }
            : null
        }
      />
      {matches.length === 0 ? (
        <div className="absolute inset-x-0 top-[370px] bottom-[150px] flex items-center justify-center">
          <p className="text-3xl font-semibold text-white/40">
            대진표가 아직 만들어지지 않았어요
          </p>
        </div>
      ) : (
        <BracketBoard
          matches={matches}
          accent={accent}
          focusMatchId={focusMatchId}
        />
      )}
    </StageFrame>
  );
}

/** 토너먼트 종료 후: 마지막 한 경기 대신 우승 팀과 완료된 전체 대진을 유지한다. */
export function TournamentSummaryScene({ snapshot }: { snapshot: any }) {
  const accent = accentOf(snapshot);
  const { settings } = useBroadcastLook();
  const matches: any[] = snapshot?.matches ?? [];
  const completed = matches.filter((match) => match.winnerId);
  const finalMatch =
    completed.find((match) => match.bracketRound === "GF") ??
    [...completed].sort(
      (a, b) =>
        Number(b.round ?? 0) - Number(a.round ?? 0) ||
        Number(b.matchNumber ?? 0) - Number(a.matchNumber ?? 0),
    )[0];
  const winner =
    finalMatch?.winnerId === finalMatch?.blue?.id
      ? finalMatch.blue
      : finalMatch?.winnerId === finalMatch?.red?.id
        ? finalMatch.red
        : null;

  return (
    <StageFrame accent={accent}>
      <BracketHeader
        english={{ title: "TOURNAMENT COMPLETE", right: "CHAMPION" }}
        title="최종 결과"
        sub={bracketSubtitle(snapshot, matches)}
        right={{
          label: "우승",
          value: (
            <i className="not-italic" style={{ color: accent }}>
              {winner
                ? teamDisplayName(winner, settings.teamLabel) || "우승 팀"
                : "결과 집계 중"}
            </i>
          ),
        }}
      />
      {matches.length === 0 ? (
        <div className="absolute inset-x-0 top-[370px] bottom-[150px] flex items-center justify-center">
          <p className="text-3xl font-semibold text-white/40">
            완료된 대진이 없어요
          </p>
        </div>
      ) : (
        <BracketBoard
          matches={matches}
          accent={accent}
          focusMatchId={finalMatch?.id ?? null}
        />
      )}
    </StageFrame>
  );
}

function RevealMemberRow({
  member,
  teamColor,
  isCaptain,
  justSwapped = false,
}: {
  member: any;
  teamColor: string;
  isCaptain: boolean;
  /** 자동 밸런스 검토 중 이 라인 자리에 방금 다른 사람이 들어왔다 */
  justSwapped?: boolean;
}) {
  // 대기화면과 같은 배지 규칙을 써서 방송 전체의 티어 표기를 통일한다
  const badge = tierBadge(member.tier, member.rank, member.lp);
  // 자동 밸런스 검토처럼 라인이 배정된 로스터는 라인 아이콘을 함께 보여준다
  const roleIcon = member.assignedRole
    ? getRoleIcon(member.assignedRole)
    : null;

  return (
    // 프레임리스: 테두리·배경 없이, 행 자체를 실하게 만들어 내용이 곧 블록이 되게 한다.
    // 아바타를 키우고 이름/티어를 2행으로 쌓으면 행 하나가 덩어리로 읽혀서
    // 세로를 꽉 채워도 흩어져 보이지 않는다.
    <div
      className="relative flex h-full min-h-0 w-full items-center gap-4 rounded-xl"
      style={
        justSwapped
          ? {
              animation: "bc-lane-swap 2.4s ease-out",
              ["--bc-swap" as string]: `${teamColor}55`,
            }
          : undefined
      }
    >
      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-full bg-white/10">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={member.avatar || "/images/placeholders/non-avatar-64.png"}
          alt=""
          className="h-14 w-14 rounded-full object-cover"
        />
      </div>
      {roleIcon && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          src={roleIcon}
          alt={member.assignedRole}
          className="h-6 w-6 shrink-0 brightness-0 invert opacity-70"
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col justify-center leading-tight">
        <p className="truncate text-2xl font-black text-white">
          <PlayerName player={member} />
          {isCaptain && (
            <span
              className="ml-2 align-middle text-sm font-black"
              style={{ color: teamColor }}
            >
              C
            </span>
          )}
        </p>
        <span
          className="mt-0.5 flex items-center gap-1.5 text-sm font-black"
          style={{ color: badge.color }}
        >
          {badge.icon && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={badge.icon}
              alt=""
              width={18}
              height={18}
              className="shrink-0"
            />
          )}
          <span className="truncate">{badge.text}</span>
        </span>
      </div>
      <div className="flex flex-shrink-0 items-center">
        {member.soldPrice != null ? (
          <span className="text-2xl font-black" style={{ color: teamColor }}>
            {member.soldPrice}
            <span className="ml-0.5 text-sm opacity-60">P</span>
          </span>
        ) : member.lineScore != null ? (
          <div className="text-right">
            <p className="text-[10px] font-black uppercase tracking-[0.16em] text-white/35">
              Line Score
            </p>
            <p
              className="text-2xl font-black tabular-nums"
              style={{ color: teamColor }}
            >
              {Number(member.lineScore).toFixed(1)}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 자동 밸런스 2팀 대진 — 같은 라인끼리 가운데 라인 아이콘을 사이에 두고 마주 본다.
 * 게임 로비처럼 "이 줄은 미드 맞대결"이 한눈에 읽히게 하는 것이 목적이다.
 * 교체가 일어나면 바뀐 라인 카드가 팀 컬러로 번쩍인다.
 */
function LaneFaceOff({
  teams,
  accent,
  swappedSlots,
}: {
  teams: any[];
  accent: string;
  swappedSlots: Set<string>;
}) {
  const [left, right] = teams;
  const leftColor = left?.color || "#3B82F6";
  const rightColor = right?.color || "#EF4444";
  const byRole = (team: any) => {
    const map = new Map<string, any>();
    for (const member of team?.members ?? []) {
      const role = normalizeRole(member.assignedRole);
      if (role) map.set(role, member);
    }
    return map;
  };
  const leftByRole = byRole(left);
  const rightByRole = byRole(right);
  const gap =
    typeof left?.balanceTotal === "number" &&
    typeof right?.balanceTotal === "number"
      ? Math.abs(left.balanceTotal - right.balanceTotal)
      : null;

  return (
    <div className="mt-2 flex min-h-0 flex-1 flex-col gap-4">
      {/* 팀 머리 — 양 끝에 팀명·팀 점수, 가운데 점수 차 */}
      <div className="grid grid-cols-[1fr_168px_1fr] items-end gap-6">
        <FaceOffTeamHead team={left} color={leftColor} side="left" />
        <div className="text-center">
          <p className="text-5xl font-black italic tracking-tight text-white/90">
            VS
          </p>
          {gap !== null && (
            <p className="mt-1 text-sm font-black tabular-nums text-white/45">
              차이 <span style={{ color: accent }}>{gap.toFixed(1)}</span>
            </p>
          )}
        </div>
        <FaceOffTeamHead team={right} color={rightColor} side="right" />
      </div>

      <div className="grid min-h-0 flex-1 grid-rows-5 gap-3">
        {ROLE_ORDER.map((role) => {
          const roleIcon = getRoleIcon(role);
          return (
            <div
              key={role}
              className="grid min-h-0 grid-cols-[1fr_168px_1fr] items-stretch gap-6"
            >
              <FaceOffCard
                member={leftByRole.get(role)}
                team={left}
                color={leftColor}
                side="left"
                swapped={swappedSlots.has(`${left?.id}:${role}`)}
              />
              {/* 가운데 라인 축 — 위아래 줄을 잇는 얇은 선 위에 라인 아이콘 */}
              <div className="relative flex flex-col items-center justify-center gap-1.5">
                <span className="absolute inset-y-[-8px] left-1/2 w-px -translate-x-1/2 bg-white/10" />
                <span
                  className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-white/15 bg-[#0B0D11]"
                  style={{ boxShadow: `0 0 28px ${accent}33` }}
                >
                  {roleIcon && (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={roleIcon}
                      alt={role}
                      className="h-9 w-9 brightness-0 invert"
                    />
                  )}
                </span>
                <span className="relative rounded bg-[#0B0D11] px-1.5 text-xs font-black tracking-[0.3em] text-white/55">
                  {ROLE_NAMES[role] ?? role}
                </span>
              </div>
              <FaceOffCard
                member={rightByRole.get(role)}
                team={right}
                color={rightColor}
                side="right"
                swapped={swappedSlots.has(`${right?.id}:${role}`)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FaceOffTeamHead({
  team,
  color,
  side,
}: {
  team: any;
  color: string;
  side: "left" | "right";
}) {
  return (
    <div
      className={`flex items-end gap-5 ${side === "right" ? "flex-row-reverse text-right" : ""}`}
    >
      <span
        className="mb-1.5 h-10 w-1.5 shrink-0 rounded-full"
        style={{ background: color, boxShadow: `0 0 18px ${color}` }}
      />
      <p
        className="min-w-0 flex-1 truncate text-4xl font-black text-white"
        style={{ textShadow: `0 0 28px ${color}66` }}
      >
        <TeamName team={team} />
      </p>
      {team?.balanceTotal != null && (
        <div className="shrink-0">
          <p className="text-[11px] font-black uppercase tracking-[0.16em] text-white/35">
            Team Score
          </p>
          <p className="text-4xl font-black tabular-nums" style={{ color }}>
            {Number(team.balanceTotal).toFixed(1)}
          </p>
        </div>
      )}
    </div>
  );
}

function FaceOffCard({
  member,
  team,
  color,
  side,
  swapped,
}: {
  member: any;
  team: any;
  color: string;
  side: "left" | "right";
  swapped: boolean;
}) {
  const inward = side === "left" ? "90deg" : "270deg";
  if (!member) {
    return (
      <div className="flex items-center justify-center rounded-2xl border border-dashed border-white/15 text-lg font-black text-white/25">
        비어 있음
      </div>
    );
  }
  const role = normalizeRole(member.assignedRole);
  // 배정 라인 티어가 있으면 그것, 없으면 솔로랭크
  const roleTier = (member.roleTiers ?? []).find(
    (entry: any) => normalizeRole(entry.role) === role,
  );
  const badge = roleTier
    ? tierBadge(roleTier.tier, roleTier.rank, null)
    : tierBadge(member.tier, member.rank, null);
  const champions: string[] = (member.championPreferences ?? [])
    .filter((entry: any) => normalizeRole(entry.role) === role)
    .sort((a: any, b: any) => a.order - b.order)
    .slice(0, 3)
    .map((entry: any) => entry.championId);
  const isCaptain = member.userId === team?.captainId;

  return (
    <div
      className={`relative flex min-h-0 items-center gap-5 overflow-hidden rounded-2xl border px-6 ${
        side === "right" ? "flex-row-reverse text-right" : ""
      }`}
      style={{
        borderColor: `${color}55`,
        // 바깥쪽이 진하고 가운데(맞대결 축)로 갈수록 옅어진다
        background: `linear-gradient(${inward}, ${color}40, ${color}0f 70%, rgba(11,13,17,0.6))`,
        ...(swapped
          ? {
              animation: "bc-lane-swap 2.4s ease-out",
              ["--bc-swap" as string]: `${color}88`,
            }
          : null),
      }}
    >
      {/* 바깥 가장자리 팀 컬러 띠 */}
      <span
        className={`absolute inset-y-0 w-1.5 ${side === "left" ? "left-0" : "right-0"}`}
        style={{ background: color }}
      />
      <div
        className="h-[72px] w-[72px] shrink-0 overflow-hidden rounded-full bg-white/10"
        style={{ boxShadow: `0 0 0 3px ${color}aa` }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={member.avatar || "/images/placeholders/non-avatar-64.png"}
          alt=""
          className="h-full w-full object-cover"
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 leading-tight">
        <p
          className={`flex min-w-0 items-center gap-2 ${side === "right" ? "flex-row-reverse" : ""}`}
        >
          <span className="truncate text-[28px] font-black text-white">
            <PlayerName player={member} />
          </span>
          {isCaptain && (
            <span
              className="shrink-0 rounded px-1.5 py-0.5 text-xs font-black text-black"
              style={{ background: color }}
            >
              C
            </span>
          )}
        </p>
        <div
          className={`flex items-center gap-3 ${side === "right" ? "flex-row-reverse" : ""}`}
        >
          <span
            className={`flex items-center gap-1.5 text-base font-black ${side === "right" ? "flex-row-reverse" : ""}`}
            style={{ color: badge.color }}
          >
            {badge.icon && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={badge.icon} alt="" width={22} height={22} />
            )}
            {badge.text}
          </span>
          {champions.length > 0 && (
            <span
              className={`flex items-center gap-1 ${side === "right" ? "flex-row-reverse" : ""}`}
            >
              {champions.map((championId) => {
                const url = getChampionIconUrl(championId);
                return url ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    key={championId}
                    src={url}
                    alt={championId}
                    className="h-8 w-8 rounded-md border border-white/15 object-cover"
                  />
                ) : null;
              })}
            </span>
          )}
        </div>
      </div>
      {member.lineScore != null && (
        <div className="shrink-0">
          <p className="text-[10px] font-black uppercase tracking-[0.16em] text-white/40">
            Line Score
          </p>
          <p className="text-[34px] font-black tabular-nums text-white">
            {Number(member.lineScore).toFixed(1)}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * 팀 공개(reveal) 장면 — 팀 확정(DRAFT_COMPLETED) 시점의 최종 로스터 소개.
 * 자동배정/수동편성 모드에서는 드래프트 과정이 없어 이 장면이 유일한 팀 소개다.
 * 경매 방이면 낙찰가를 함께 표시한다.
 */
export function TeamRevealScene({ snapshot }: { snapshot: any }) {
  const accent = accentOf(snapshot);
  const teams: any[] = snapshot?.teams ?? [];
  const roomName = snapshot?.room?.name ?? "";
  const isAutoBalanceReview =
    snapshot?.room?.teamMode === "AUTO_BALANCE" &&
    (snapshot?.room?.status === "DRAFT_COMPLETED" ||
      snapshot?.room?.status === "ROLE_SELECTION");

  // 검토 중 핵심 지표 — 방장 화면과 같은 값을 시청자도 본다.
  // 재편성·교체가 일어나면 폴링 주기(5초) 안에 갱신된다.
  const totals = teams
    .map((team) => team.balanceTotal)
    .filter((total: unknown): total is number => typeof total === "number");
  const scoreGap =
    isAutoBalanceReview && totals.length > 1 && totals.length === teams.length
      ? Math.max(...totals) - Math.min(...totals)
      : null;
  const rerollCount = snapshot?.room?.autoBalanceRerollCount ?? 0;

  // 자동 밸런스는 팀장이 아무 라인이나 될 수 있다. 팀장을 맨 위에 올리면
  // 교체할 때마다 행 순서가 흔들려 팀끼리 라인 줄이 안 맞는다.
  // 그래서 자동 밸런스 방은 팀장과 상관없이 라인 순으로만 세운다.
  // 같은 줄 = 같은 라인이라, 교체하면 그 사람이 자기 라인 줄로 들어간다.
  const laneLayout = snapshot?.room?.teamMode === "AUTO_BALANCE";

  // 교체 감지: 팀·라인 자리마다 누가 있었는지 기억했다가 바뀐 자리를 잠깐 강조한다.
  // (첫 화면은 비교 대상이 없으니 강조하지 않는다)
  const slotOwnersRef = useRef<Map<string, string> | null>(null);
  const [swappedSlots, setSwappedSlots] = useState<Set<string>>(new Set());
  const slotSignature = laneLayout
    ? teams
        .flatMap((team) =>
          (team.members ?? []).map(
            (member: any) =>
              `${team.id}:${member.assignedRole ?? "-"}=${member.userId}`,
          ),
        )
        .sort()
        .join("|")
    : "";
  useEffect(() => {
    if (!laneLayout) return;
    const next = new Map<string, string>();
    for (const team of teams) {
      for (const member of team.members ?? []) {
        if (member.assignedRole) {
          next.set(`${team.id}:${member.assignedRole}`, member.userId);
        }
      }
    }
    const previous = slotOwnersRef.current;
    slotOwnersRef.current = next;
    if (!previous) return;
    const changed = new Set<string>();
    next.forEach((userId, slot) => {
      const before = previous.get(slot);
      if (before && before !== userId) changed.add(slot);
    });
    if (changed.size === 0) return;
    setSwappedSlots(changed);
    const timer = setTimeout(() => setSwappedSlots(new Set()), 2400);
    return () => clearTimeout(timer);
  }, [slotSignature]); // eslint-disable-line react-hooks/exhaustive-deps

  // 2팀 롤 자동 밸런스는 라인 맞대결 화면으로 보여준다.
  // 3팀 이상은 마주 볼 상대가 없어 기존 팀 칸 배치(라인 순 정렬)를 쓴다.
  const faceOff =
    laneLayout &&
    teams.length === 2 &&
    teams.every((team) =>
      (team.members ?? []).every((member: any) =>
        ROLE_ORDER.includes(normalizeRole(member.assignedRole) ?? ""),
      ),
    );

  // 팀마다 인원이 달라도 행 높이를 맞추기 위해 최대 인원 기준으로 트랙을 잡는다.
  // (1fr 트랙이라 남는 세로 공간 없이 패널을 꽉 채운다)
  const maxMembers = Math.max(
    1,
    ...teams.map((team) => (team.members ?? []).length),
  );

  // 팀이 늘어나면 한 줄로는 패널 폭이 모자라 행 내용이 밖으로 넘친다.
  // 4팀부터 2줄로 개행해 폭을 확보한다.
  const columns =
    teams.length <= 3 ? Math.max(teams.length, 1) : Math.ceil(teams.length / 2);
  const rows = Math.ceil(teams.length / Math.max(columns, 1));

  // 확보한 칸에 맞춰 패널을 통째로 축소한다. 개별 요소를 따로 줄이지 않고
  // transform 으로 비율을 유지한 채 줄여야 여백·테두리까지 같이 작아진다.
  // 기준(scale 1)은 3열 1행 — 이때 패널 폭이 원래 디자인 폭과 같다.
  const panelScale = Math.min(1, (3 / columns) * (rows > 1 ? 0.62 : 1));

  return (
    <StageFrame accent={accent}>
      {/* 라인 교체 강조 — 팀 컬러 빛이 행 뒤에서 번졌다 사라진다 */}
      <style>{`
        @keyframes bc-lane-swap {
          0% { background: var(--bc-swap); box-shadow: 0 0 0 2px var(--bc-swap); transform: translateX(10px); }
          25% { transform: translateX(0); }
          100% { background: transparent; box-shadow: 0 0 0 0 transparent; }
        }
      `}</style>
      <div className="flex h-full w-full flex-col px-24 pb-36 pt-16">
        <div className="flex items-end justify-between gap-8">
          <div className="min-w-0">
            <HudLabel color={accent}>
              {isAutoBalanceReview ? "AUTO BALANCE REVIEW" : "TEAMS LOCKED IN"}
            </HudLabel>
            <p className="mt-2 truncate text-5xl font-black">{roomName}</p>
          </div>
          {isAutoBalanceReview && (scoreGap !== null || rerollCount > 0) ? (
            <div className="flex flex-shrink-0 items-end gap-10 text-right">
              {rerollCount > 0 && (
                <div>
                  <p className="text-[11px] font-black uppercase tracking-[0.16em] text-white/35">
                    Rerolls
                  </p>
                  <p className="text-4xl font-black tabular-nums text-white/60">
                    {rerollCount}
                  </p>
                </div>
              )}
              {scoreGap !== null && !faceOff && (
                <div>
                  <p className="text-[11px] font-black uppercase tracking-[0.16em] text-white/35">
                    Score Gap
                  </p>
                  <p
                    className="text-4xl font-black tabular-nums"
                    style={{ color: accent }}
                  >
                    {scoreGap.toFixed(1)}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <p className="flex-shrink-0 text-3xl font-black text-white/45">
              {teams.length} TEAMS
            </p>
          )}
        </div>

        <HudRule color={accent} />

        {faceOff ? (
          <LaneFaceOff
            teams={teams}
            accent={accent}
            swappedSlots={swappedSlots}
          />
        ) : (
          <div
            className="grid min-h-0 flex-1 gap-x-14 gap-y-10"
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
            }}
          >
            {teams.map((team) => {
              const teamColor = team.color || accent;
              // 소개 순서: 팀장 → 라인 순(탑·정글·미드·원딜·서포) → 역할 미정
              // 기존에는 DB가 돌려주는 순서(경매 낙찰 순 등)를 그대로 써서
              // orderBy 가 없는 만큼 조회마다 순서가 달라질 수 있었다.
              const roleRank = (member: any) => {
                const index = ROLE_ORDER.indexOf(member.assignedRole);
                return index === -1 ? ROLE_ORDER.length : index;
              };
              const members = [...(team.members ?? [])].sort((a, b) => {
                // 자동 밸런스는 라인 줄을 맞추려고 팀장 우선을 쓰지 않는다
                if (!laneLayout) {
                  const aCaptain = a.userId === team.captainId ? 0 : 1;
                  const bCaptain = b.userId === team.captainId ? 0 : 1;
                  if (aCaptain !== bCaptain) return aCaptain - bCaptain;
                }

                const byRole = roleRank(a) - roleRank(b);
                if (byRole !== 0) return byRole;

                // 라인까지 같으면 닉네임으로 고정해 순서가 흔들리지 않게 한다
                return String(a.username ?? "").localeCompare(
                  String(b.username ?? ""),
                  "ko",
                );
              });
              return (
                <div key={team.id} className="min-w-0 overflow-hidden">
                  {/* 축소 레이어: 실제 칸보다 1/scale 만큼 크게 그린 뒤 통째로 줄인다.
                    폰트·아바타·여백·테두리가 같은 비율로 작아진다. */}
                  <div
                    className="flex"
                    style={{
                      width: `${100 / panelScale}%`,
                      height: `${100 / panelScale}%`,
                      transform: `scale(${panelScale})`,
                      transformOrigin: "top left",
                    }}
                  >
                    {/* 색 면·스파인이 로스터보다 넓으면 오른쪽이 비어 보인다.
                      축소율과 무관하게 화면상 폭이 일정하도록 상한을 보정한다. */}
                    <div
                      className="relative flex w-full min-w-0 flex-col py-2 pl-6 pr-5"
                      style={{ maxWidth: `${Math.round(520 / panelScale)}px` }}
                    >
                      {/* 팀 스파인: 블록의 세로 범위를 팀 컬러로 잡아준다.
                        테두리 대신 이 한 줄이 "여기부터 여기까지 한 팀"을 말한다. */}
                      <span
                        className="absolute inset-y-0 left-0 w-[3px]"
                        style={{
                          background: `linear-gradient(180deg, ${teamColor}, ${teamColor}33)`,
                        }}
                      />
                      {/* 팀명을 로스터와 같은 좌측 정렬선에 붙여 제목이 뜨지 않게 한다 */}
                      <div className="flex items-end justify-between gap-4">
                        <p
                          className="min-w-0 truncate text-3xl font-black tracking-wide text-white"
                          style={{ textShadow: `0 0 24px ${teamColor}55` }}
                        >
                          <TeamName team={team} />
                        </p>
                        {team.balanceTotal != null && (
                          <div className="shrink-0 text-right">
                            <p className="text-[10px] font-black uppercase tracking-[0.16em] text-white/35">
                              Team Score
                            </p>
                            <p
                              className="text-2xl font-black tabular-nums"
                              style={{ color: teamColor }}
                            >
                              {Number(team.balanceTotal).toFixed(1)}
                            </p>
                          </div>
                        )}
                      </div>
                      <div
                        // 행이 덩어리로 읽히므로 1fr 로 세로를 꽉 채운다
                        className="mt-4 grid min-h-0 flex-1 gap-3"
                        style={{
                          gridTemplateRows: `repeat(${maxMembers}, minmax(0, 1fr))`,
                        }}
                      >
                        {members.map((member) => (
                          <RevealMemberRow
                            key={member.userId}
                            member={member}
                            teamColor={teamColor}
                            isCaptain={member.userId === team.captainId}
                            justSwapped={swappedSlots.has(
                              `${team.id}:${member.assignedRole}`,
                            )}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </StageFrame>
  );
}

export function RoomScene({ snapshot }: { snapshot: any }) {
  const status = snapshot?.room?.status;
  const teamMode = snapshot?.room?.teamMode;
  // "AUCTION"은 RoomStatus enum에 없는 값 — 경매 단계는 DRAFT + teamMode로 판별한다.
  if (status === "DRAFT" && teamMode === "AUCTION") {
    return <AuctionScene snapshot={snapshot} />;
  }
  return <WaitingScene snapshot={snapshot} />;
}
