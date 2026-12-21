/**
 * 방송 오버레이 커스터마이징(방송인별).
 *
 * 서버는 저장 전에, 오버레이는 그리기 전에 같은 normalizeBroadcastSettings 를 거친다.
 * 저장된 JSON 이 옛 모양이거나 일부가 빠져 있어도 항상 완전한 설정이 나온다 —
 * 새 항목을 추가해도 기존 방송인의 설정을 고쳐 쓸 필요가 없다.
 *
 * 값이 null 인 색·로고·문구는 "기본값을 쓴다"는 뜻이다. 기본값은 소속 클랜 테마
 * (강조색·엠블럼)이고, 그것도 없으면 넥서스 기본 색이다.
 */

export const BROADCAST_PRESETS = ["default", "minimal", "glass"] as const;
export type BroadcastPreset = (typeof BROADCAST_PRESETS)[number];

export const BROADCAST_FONTS = [
  "default", // 사이트 기본(Pretendard)
  "display", // 굵은 제목체 — Black Han Sans
  "rounded", // 둥근체 — Jua
  "handwriting", // 손글씨 — Nanum Pen Script
] as const;
export type BroadcastFont = (typeof BROADCAST_FONTS)[number];

/** 장면(대기·경매·대진표 등) 뒤에 깔리는 배경. 경기 중 점수판은 항상 투명이다. */
export const BROADCAST_BACKGROUNDS = [
  "aurora", // 천천히 움직이는 빛 + 격자 (기존 기본 모습)
  "gradient", // 움직이지 않는 은은한 그라데이션
  "solid", // 단색
  "grain", // 단색 + 필름 그레인
  "particles", // 떠다니는 입자
  "transparent", // 배경 없이 패널만 — 게임·캠 화면 위에 합성
  "studio",
  "technical",
  "image",
] as const;
export type BroadcastBackground = (typeof BROADCAST_BACKGROUNDS)[number];

export const BROADCAST_TRANSITIONS = [
  "wipe",
  "fade",
  "slide",
  "shutter",
  "diagonal",
  "center",
  "custom",
  "none",
] as const;
export type BroadcastTransitionStyle = (typeof BROADCAST_TRANSITIONS)[number];

export const BROADCAST_TRANSITION_SPEEDS = ["slow", "normal", "fast"] as const;
export type BroadcastTransitionSpeed =
  (typeof BROADCAST_TRANSITION_SPEEDS)[number];

export const BROADCAST_NAME_DISPLAYS = ["nickname", "riotId", "both"] as const;
export type BroadcastNameDisplay = (typeof BROADCAST_NAME_DISPLAYS)[number];

export const BROADCAST_TEAM_LABELS = ["team", "captain"] as const;
export type BroadcastTeamLabel = (typeof BROADCAST_TEAM_LABELS)[number];

export interface BroadcastSettings {
  colors: {
    /** 강조색. null 이면 클랜 강조색 → 넥서스 보라 */
    accent: string | null;
    /** 블루 진영/왼쪽 팀 색 */
    blue: string | null;
    /** 레드 진영/오른쪽 팀 색 */
    red: string | null;
  };
  /** 하단바·대기 화면 로고. null 이면 클랜 엠블럼 */
  logoUrl: string | null;
  /** 하단바 제목 (null 이면 방 제목) */
  title: string | null;
  /** 하단바 보조 문구 (null 이면 진행 단계) */
  subtitle: string | null;
  /** 하단바 문구 켜기 — 끄면 써 둔 문구를 두고 방 제목·진행 단계로 (방송 조작 「화면 문구」) */
  titleOn: boolean;
  show: {
    lowerThird: boolean;
    bidLog: boolean;
    pool: boolean;
    /** LIVE AUCTION·STARTING LINEUP 같은 영어 머리글 */
    englishLabels: boolean;
    /** 경매 매물 카드의 내전 지표 칸 */
    lotStats: boolean;
    /** 선수 소개의 랭킹 순위·칭찬 */
    playerBadges: boolean;
  };
  preset: BroadcastPreset;
  /** 전체 크기 배율 0.8 ~ 1.2 */
  scale: number;
  font: BroadcastFont;
  /**
   * 대기·휴식 화면 문구 — 둘 다 「지금은 경기 화면이 아니다」를 알리는 화면이라 하나로 쓴다.
   * 끄거나 비우면 화면마다 기본 문구(대기 "곧 방송을 시작합니다", 휴식 "잠시 후 계속됩니다").
   * (예전엔 idle·breakScreen 따로 — 정규화가 옮겨 준다)
   */
  pauseText: {
    on: boolean;
    title: string | null;
    subtitle: string | null;
  };
  background: {
    type: BroadcastBackground;
    /** 효과 세기 0 ~ 100 */
    intensity: number;
    imageUrl?: string | null;
    imageFit?: "cover" | "contain";
    imageDim?: number;
  };
  transition: {
    style: BroadcastTransitionStyle;
    speed: BroadcastTransitionSpeed;
    /** 전환 때 장면 이름(AUCTION DRAFT 등)을 띄울지 */
    showLabel: boolean;
    color?: string | null;
    backgroundColor?: string | null;
    videoUrl?: string | null;
    durationMs?: number;
    cutMs?: number;
  };
  sfx: {
    enabled: boolean;
    /** 0 ~ 100 */
    volume: number;
  };
  nameDisplay: BroadcastNameDisplay;
  teamLabel: BroadcastTeamLabel;
  /** 조작 패널 공지 문구 프리셋 — 자주 쓰는 안내를 한 번에 띄운다 (최대 6개, 80자) */
  announcementPresets: string[];
  /** 롤 밴픽 오버레이 — 앱이 챔피언 선택을 보내면 지금 장면 위로 밴픽 장면을 띄울지(끄면 조작 패널에서 직접) */
  draft: { autoShow: boolean };
  /**
   * 배그 킬내기 게임 위 HUD 자리.
   * 배그 화면은 위 가운데(나침반)·오른쪽 위(킬 로그)·왼쪽 아래(팀원 체력)·오른쪽 아래(미니맵)를
   * 쓰므로 비어 있는 왼쪽 가운데에 둔다. 화면 비율·HUD 크기 설정이 사람마다 달라 스트리머가 맞춘다.
   */
  killMatchHud: {
    /** 붙는 쪽 */
    side: "left" | "right";
    /** 1080p 기준 위에서 떨어진 거리(px) 40 ~ 700 */
    top: number;
    /** 크기 배율 0.7 ~ 1.4 */
    scale: number;
    /** 내 팀 팀원 기록 칸 */
    showMyTeam: boolean;
  };
}

export const DEFAULT_BROADCAST_SETTINGS: BroadcastSettings = {
  colors: { accent: null, blue: null, red: null },
  logoUrl: null,
  title: null,
  subtitle: null,
  titleOn: true,
  show: {
    lowerThird: true,
    bidLog: true,
    pool: true,
    englishLabels: true,
    lotStats: true,
    playerBadges: true,
  },
  preset: "default",
  scale: 1,
  font: "default",
  pauseText: { on: true, title: null, subtitle: null },
  background: {
    type: "aurora",
    intensity: 50,
    imageUrl: null,
    imageFit: "cover",
    imageDim: 40,
  },
  transition: {
    style: "wipe",
    speed: "normal",
    showLabel: true,
    color: null,
    backgroundColor: null,
    videoUrl: null,
    durationMs: 2000,
    cutMs: 1000,
  },
  // OBS 오디오 믹서에 소스가 새로 생기면 놀랄 수 있어 기본은 꺼 둔다
  sfx: { enabled: false, volume: 60 },
  nameDisplay: "nickname",
  teamLabel: "team",
  announcementPresets: [],
  draft: { autoShow: true },
  killMatchHud: { side: "left", top: 300, scale: 1, showMyTeam: true },
};

/** 넥서스 기본 진영 색 — 설정이 비었을 때 */
export const DEFAULT_BLUE = "#3B82F6";
export const DEFAULT_RED = "#EF4444";

const HEX = /^#[0-9a-fA-F]{6}$/;
/**
 * 로고 주소 — https 주소이거나 같은 사이트 경로(/uploads/...)만 받는다.
 * javascript: 같은 스킴이나 //다른호스트 형태는 막는다.
 */
const SAFE_URL = /^(https:\/\/|\/(?!\/))[^\s"'<>]+$/;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const color = (value: unknown): string | null =>
  typeof value === "string" && HEX.test(value) ? value.toUpperCase() : null;

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, max);
  return trimmed.length > 0 ? trimmed : null;
};

const bool = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

const oneOf = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T =>
  typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;

const clampNumber = (
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;

/** 공지 문구 길이 상한 — 조작 패널 공지와 같다 */
export const BROADCAST_ANNOUNCEMENT_MAX = 80;
/** 공지 프리셋 개수 상한 */
export const BROADCAST_ANNOUNCEMENT_PRESET_MAX = 6;

/**
 * 어떤 값이 와도 완전하고 안전한 설정으로 맞춘다.
 * 허용하지 않는 값은 조용히 기본값으로 돌린다 — 오버레이가 깨지는 것보다 낫다.
 */
export function normalizeBroadcastSettings(raw: unknown): BroadcastSettings {
  const d = DEFAULT_BROADCAST_SETTINGS;
  const r = asRecord(raw);
  const colors = asRecord(r.colors);
  const show = asRecord(r.show);
  // 대기·휴식 문구 — 새 모양(pauseText)이 있으면 그것, 없으면 옛 대기 문구(비었으면 옛 휴식 문구)
  const hasPause = typeof r.pauseText === "object" && r.pauseText !== null;
  const idle = asRecord(r.idle);
  const breakScreen = asRecord(r.breakScreen);
  const legacyPause =
    text(idle.title, 40) || text(idle.subtitle, 60) ? idle : breakScreen;
  const pause = hasPause ? asRecord(r.pauseText) : legacyPause;
  const background = asRecord(r.background);
  const transition = asRecord(r.transition);
  const sfx = asRecord(r.sfx);

  return {
    colors: {
      accent: color(colors.accent),
      blue: color(colors.blue),
      red: color(colors.red),
    },
    logoUrl:
      typeof r.logoUrl === "string" && SAFE_URL.test(r.logoUrl)
        ? r.logoUrl.slice(0, 500)
        : null,
    title: text(r.title, 40),
    subtitle: text(r.subtitle, 60),
    titleOn: bool(r.titleOn, d.titleOn),
    show: {
      lowerThird: bool(show.lowerThird, d.show.lowerThird),
      bidLog: bool(show.bidLog, d.show.bidLog),
      pool: bool(show.pool, d.show.pool),
      englishLabels: bool(show.englishLabels, d.show.englishLabels),
      lotStats: bool(show.lotStats, d.show.lotStats),
      playerBadges: bool(show.playerBadges, d.show.playerBadges),
    },
    preset: oneOf(r.preset, BROADCAST_PRESETS, d.preset),
    scale: Math.round(clampNumber(r.scale, 0.8, 1.2, d.scale) * 100) / 100,
    font: oneOf(r.font, BROADCAST_FONTS, d.font),
    pauseText: {
      on: hasPause ? bool(pause.on, d.pauseText.on) : d.pauseText.on,
      title: text(pause.title, 40),
      subtitle: text(pause.subtitle, 60),
    },
    background: {
      type: oneOf(background.type, BROADCAST_BACKGROUNDS, d.background.type),
      intensity: Math.round(
        clampNumber(background.intensity, 0, 100, d.background.intensity),
      ),
      imageUrl:
        typeof background.imageUrl === "string" &&
        SAFE_URL.test(background.imageUrl)
          ? background.imageUrl.slice(0, 500)
          : null,
      imageFit: oneOf(
        background.imageFit,
        ["cover", "contain"] as const,
        "cover",
      ),
      imageDim: Math.round(clampNumber(background.imageDim, 0, 100, 40)),
    },
    transition: {
      style: oneOf(transition.style, BROADCAST_TRANSITIONS, d.transition.style),
      speed: oneOf(
        transition.speed,
        BROADCAST_TRANSITION_SPEEDS,
        d.transition.speed,
      ),
      showLabel: bool(transition.showLabel, d.transition.showLabel),
      color: color(transition.color),
      backgroundColor: color(transition.backgroundColor),
      videoUrl:
        typeof transition.videoUrl === "string" &&
        SAFE_URL.test(transition.videoUrl)
          ? transition.videoUrl.slice(0, 500)
          : null,
      durationMs: Math.round(
        clampNumber(transition.durationMs, 500, 10000, 2000),
      ),
      cutMs: Math.round(
        clampNumber(
          transition.cutMs,
          0,
          clampNumber(transition.durationMs, 500, 10000, 2000),
          Math.min(1000, clampNumber(transition.durationMs, 500, 10000, 2000)),
        ),
      ),
    },
    sfx: {
      enabled: bool(sfx.enabled, d.sfx.enabled),
      volume: Math.round(clampNumber(sfx.volume, 0, 100, d.sfx.volume)),
    },
    nameDisplay: oneOf(r.nameDisplay, BROADCAST_NAME_DISPLAYS, d.nameDisplay),
    teamLabel: oneOf(r.teamLabel, BROADCAST_TEAM_LABELS, d.teamLabel),
    announcementPresets: Array.isArray(r.announcementPresets)
      ? r.announcementPresets
          .map((item) => text(item, BROADCAST_ANNOUNCEMENT_MAX))
          .filter((item): item is string => item !== null)
          .slice(0, BROADCAST_ANNOUNCEMENT_PRESET_MAX)
      : [],
    draft: {
      autoShow: bool(asRecord(r.draft).autoShow, d.draft.autoShow),
    },
    killMatchHud: (() => {
      const hud = asRecord(r.killMatchHud);
      return {
        side: oneOf(hud.side, ["left", "right"] as const, d.killMatchHud.side),
        top: Math.round(clampNumber(hud.top, 40, 700, d.killMatchHud.top)),
        scale:
          Math.round(
            clampNumber(hud.scale, 0.7, 1.4, d.killMatchHud.scale) * 20,
          ) / 20,
        showMyTeam: bool(hud.showMyTeam, d.killMatchHud.showMyTeam),
      };
    })(),
  };
}

/**
 * 화면에 쓸 설정 — 꺼 둔 문구는 비워(null) 기본 문구가 나오게 한다.
 * 써 둔 문구는 원본 설정에 그대로 남는다(방송 조작 「화면 문구」에서 다시 켜면 돌아온다).
 */
export function withTextToggles(
  settings: BroadcastSettings,
): BroadcastSettings {
  return {
    ...settings,
    title: settings.titleOn ? settings.title : null,
    subtitle: settings.titleOn ? settings.subtitle : null,
    pauseText: settings.pauseText.on
      ? settings.pauseText
      : { ...settings.pauseText, title: null, subtitle: null },
  };
}
