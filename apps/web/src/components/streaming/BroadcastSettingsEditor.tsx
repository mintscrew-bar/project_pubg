"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronDown,
  ImagePlus,
  Loader2,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import {
  DEFAULT_BROADCAST_SETTINGS,
  normalizeBroadcastSettings,
  type BroadcastSettings,
} from "@nexus/types";
import { Button, Switch } from "@/components/ui";
import { useToast } from "@/components/ui/Toast";
import { useAuthStore } from "@/stores/auth-store";
import { broadcastApi } from "@/lib/api-client";
import { useIsClient } from "@/hooks/useIsClient";
import { useDesktopMode } from "@/hooks/useDesktopMode";

/**
 * 방송 오버레이 꾸미기 — 방송인이 자기 OBS 오버레이를 직접 바꾼다.
 *
 * 왼쪽 미리보기는 /broadcast/sample 을 iframe 으로 띄우고, 고칠 때마다 설정을
 * postMessage 로 보내 바로 다시 그린다(목업 데이터). 저장하면 송출 중인 오버레이도
 * 몇 초 안에(방이 있으면 즉시) 바뀐다.
 */

const MESSAGE_TYPE = "nexus-broadcast-settings";

/** 방송 조작(「화면 문구」·공지)에서 고치는 설정 — 꾸미기에선 다루지 않는다 */
const CONTROL_KEYS: (keyof BroadcastSettings)[] = [
  "title",
  "subtitle",
  "titleOn",
  "pauseText",
  "announcementPresets",
];

const PREVIEW_SCENES = [
  // 배그 방송 장면만 — 롤 시절 경매·팀 확정·경기 중·대진표 장면은 배그 방에서 나오지 않는다(2026-12-21)
  { key: "pubgLobby", label: "대기실" },
  // 팀 구성 방식별 — 경매·스네이크는 실시간, 자동 배정은 검토, 자유 구성은 빈 자리
  { key: "pubgAuction", label: "경매" },
  { key: "pubgDraft", label: "스네이크" },
  { key: "pubgReview", label: "자동 배정" },
  { key: "pubgManual", label: "자유 구성" },
  { key: "pubgConfirmed", label: "팀 확정" },
  { key: "killHud", label: "킬내기 HUD" },
  { key: "killBoard", label: "킬내기 현황" },
  { key: "killResult", label: "킬내기 결과" },
  { key: "brHud", label: "배틀로얄 HUD" },
  { key: "brBoard", label: "배틀로얄 현황" },
  { key: "brResult", label: "배틀로얄 결과" },
  { key: "idle", label: "방송 대기" },
] as const;

/** 빠른 설정 — 여러 항목을 한 번에 바꾼다. 바꾼 뒤에도 하나씩 더 고칠 수 있다 */
const QUICK_PRESETS: {
  key: BroadcastSettings["preset"];
  label: string;
  desc: string;
  apply: (s: BroadcastSettings) => BroadcastSettings;
}[] = [
  {
    key: "default",
    label: "기본",
    desc: "DROP.ing 기본 모습",
    apply: (s) => ({
      ...s,
      preset: "default",
      background: { type: "aurora", intensity: 50 },
      transition: {
        ...s.transition,
        style: "wipe",
        speed: "normal",
        showLabel: true,
      },
      show: { ...s.show, englishLabels: true },
      font: "default",
    }),
  },
  {
    key: "minimal",
    label: "미니멀",
    desc: "효과 줄이고 한글만, 담백하게",
    apply: (s) => ({
      ...s,
      preset: "minimal",
      background: { type: "solid", intensity: 30 },
      transition: {
        ...s.transition,
        style: "fade",
        speed: "fast",
        showLabel: false,
      },
      show: { ...s.show, englishLabels: false },
      font: "default",
    }),
  },
  {
    key: "glass",
    label: "화려하게",
    desc: "입자 배경 + 굵은 제목체",
    apply: (s) => ({
      ...s,
      preset: "glass",
      background: { type: "particles", intensity: 75 },
      transition: {
        ...s.transition,
        style: "slide",
        speed: "normal",
        showLabel: true,
      },
      show: { ...s.show, englishLabels: true },
      font: "display",
    }),
  },
];

/** 고를 수 있는 값들의 한글 이름 */
const BACKGROUND_LABELS: Record<
  BroadcastSettings["background"]["type"],
  string
> = {
  aurora: "움직이는 빛",
  gradient: "그라데이션",
  solid: "단색",
  grain: "필름 그레인",
  particles: "입자",
  transparent: "투명",
  studio: "스튜디오",
  technical: "테크니컬",
  image: "직접 올린 이미지",
};
const FONT_LABELS: Record<BroadcastSettings["font"], string> = {
  default: "기본",
  display: "굵은 제목체",
  rounded: "둥근체",
  handwriting: "손글씨",
};
const TRANSITION_LABELS: Record<
  BroadcastSettings["transition"]["style"],
  string
> = {
  wipe: "와이프",
  fade: "페이드",
  slide: "슬라이드",
  shutter: "양옆 셔터",
  diagonal: "사선 스윕",
  center: "중앙 펼침",
  custom: "내 영상",
  none: "없음",
};
const SPEED_LABELS: Record<BroadcastSettings["transition"]["speed"], string> = {
  slow: "느리게",
  normal: "보통",
  fast: "빠르게",
};
const NAME_LABELS: Record<BroadcastSettings["nameDisplay"], string> = {
  nickname: "사이트 닉네임",
  riotId: "Riot ID",
  both: "둘 다",
};

export default function BroadcastSettingsEditor({
  embedded = false,
}: {
  embedded?: boolean;
}) {
  const desktop = useDesktopMode();
  const { isAuthenticated, isLoading } = useAuthStore();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  // 개발 중 ?preview=1 이면 미리보기 모드 — 하이드레이션 뒤에 주소를 읽는다
  // (예전엔 효과에서 읽어 setPreviewMode — react-hooks/set-state-in-effect)
  const isClient = useIsClient();
  const previewMode =
    isClient &&
    process.env.NODE_ENV !== "production" &&
    new URLSearchParams(window.location.search).get("preview") === "1";
  const previewUrlsRef = useRef<string[]>([]);
  useEffect(
    () => () => previewUrlsRef.current.forEach(URL.revokeObjectURL),
    [],
  );

  const { data: saved } = useQuery({
    queryKey: ["broadcastSettings"],
    queryFn: broadcastApi.getSettings,
    enabled: isAuthenticated && !previewMode,
  });
  const [draft, setDraft] = useState<BroadcastSettings>(
    DEFAULT_BROADCAST_SETTINGS,
  );
  // 서버 값이 처음 도착하면 편집본으로 옮긴다
  const loadedRef = useRef(false);
  useEffect(() => {
    if (saved && !loadedRef.current) {
      loadedRef.current = true;
      setDraft(normalizeBroadcastSettings(saved));
    }
  }, [saved]);

  // 화면 문구·공지 프리셋은 방송 조작에서 고친다 — 꾸미기 편집본은 늘 서버 최신 값을 쓴다
  // (꾸미기를 늦게 저장해도 조작에서 바꾼 문구를 옛 값으로 덮지 않게)
  const effective = useMemo<BroadcastSettings>(() => {
    if (!saved) return draft;
    const latest = normalizeBroadcastSettings(saved);
    const fromControl = Object.fromEntries(
      CONTROL_KEYS.map((key) => [key, latest[key]]),
    ) as Partial<BroadcastSettings>;
    return { ...draft, ...fromControl };
  }, [draft, saved]);

  const changedCount = useMemo(() => {
    const baseline = normalizeBroadcastSettings(
      saved ?? DEFAULT_BROADCAST_SETTINGS,
    );
    const normalizedDraft = normalizeBroadcastSettings(draft);
    return (Object.keys(draft) as (keyof BroadcastSettings)[]).filter(
      (key) =>
        !CONTROL_KEYS.includes(key) &&
        JSON.stringify(baseline[key]) !== JSON.stringify(normalizedDraft[key]),
    ).length;
  }, [saved, draft]);
  const dirty = changedCount > 0;

  const save = useMutation({
    mutationFn: () => broadcastApi.updateSettings(effective),
    onSuccess: (next) => {
      queryClient.setQueryData(["broadcastSettings"], next);
      setDraft(next);
      addToast("방송 화면 설정을 저장했습니다", "success");
    },
    onError: () =>
      addToast("저장하지 못했습니다. 다시 시도해 주세요.", "error"),
  });

  const [uploading, setUploading] = useState(false);
  const [uploadingBackground, setUploadingBackground] = useState(false);
  const [uploadingTransition, setUploadingTransition] = useState(false);
  const onBackground = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      addToast("배경 이미지는 5MB 이하로 올려주세요.", "error");
      return;
    }
    setUploadingBackground(true);
    try {
      const { url } = await broadcastApi.uploadBackground(file);
      setDraft((d) => ({
        ...d,
        background: { ...d.background, type: "image", imageUrl: url },
      }));
    } catch {
      addToast(
        "배경을 올리지 못했습니다. JPG·PNG·WebP·GIF 이미지를 확인해 주세요.",
        "error",
      );
    } finally {
      setUploadingBackground(false);
    }
  };
  const onLogo = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const { url } = await broadcastApi.uploadLogo(file);
      setDraft((d) => ({ ...d, logoUrl: url }));
    } catch {
      addToast("로고를 올리지 못했습니다. 5MB 이하 이미지만 됩니다.", "error");
    } finally {
      setUploading(false);
    }
  };
  const onTransition = async (file: File | undefined) => {
    if (!file) return;
    if (
      !file.name.toLowerCase().endsWith(".webm") ||
      file.size > 20 * 1024 * 1024
    ) {
      addToast("20MB 이하 WebM 영상만 올릴 수 있습니다.", "error");
      return;
    }
    setUploadingTransition(true);
    try {
      const objectUrl = URL.createObjectURL(file);
      const durationSeconds = await new Promise<number>((resolve, reject) => {
        const media = document.createElement("video");
        const timeout = window.setTimeout(
          () => finish(new Error("영상 정보를 읽지 못했습니다.")),
          10_000,
        );
        const finish = (error?: Error) => {
          window.clearTimeout(timeout);
          URL.revokeObjectURL(objectUrl);
          error ? reject(error) : resolve(media.duration);
        };
        media.preload = "metadata";
        media.onloadedmetadata = () => finish();
        media.onerror = () => finish(new Error("올바른 WebM 영상이 아닙니다."));
        // Only browser-generated, same-origin blob URLs may reach the video source.
        if (
          !objectUrl.startsWith("blob:") ||
          new URL(objectUrl).origin !== window.location.origin
        ) {
          finish(new Error("올바른 영상 URL이 아닙니다."));
          return;
        }
        media.src = objectUrl;
      });
      if (
        !Number.isFinite(durationSeconds) ||
        durationSeconds < 0.5 ||
        durationSeconds > 10
      ) {
        throw new Error("전환 영상은 0.5~10초 길이로 만들어 주세요.");
      }
      const { url } = previewMode
        ? { url: URL.createObjectURL(file) }
        : await broadcastApi.uploadTransition(file);
      if (previewMode) previewUrlsRef.current.push(url);
      const durationMs = Math.round(durationSeconds * 1000);
      setDraft((d) => ({
        ...d,
        transition: {
          ...d.transition,
          style: "custom",
          videoUrl: url,
          durationMs,
          cutMs: Math.round(durationMs / 2),
        },
      }));
      addToast(
        previewMode
          ? "미리보기용 전환 영상을 불러왔습니다."
          : "전환 영상을 불러왔습니다. 저장하면 방송에 적용됩니다.",
        "success",
      );
    } catch (error) {
      addToast(
        error instanceof Error && error.message.includes("전환 영상은")
          ? error.message
          : "전환 영상을 올리지 못했습니다. 20MB 이하의 재생 가능한 WebM인지 확인해 주세요.",
        "error",
      );
    } finally {
      setUploadingTransition(false);
    }
  };

  // 편집 도우미 — 중첩 항목 하나만 바꾼다
  const set = useCallback(
    <K extends keyof BroadcastSettings>(key: K, value: BroadcastSettings[K]) =>
      setDraft((d) => ({ ...d, [key]: value })),
    [],
  );

  // ── 미리보기 iframe ──
  const [scene, setScene] = useState<string>("killHud");
  const frameRef = useRef<HTMLIFrameElement>(null);
  const post = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage(
      { type: MESSAGE_TYPE, settings: effective, sceneKey: scene },
      window.location.origin,
    );
  }, [effective, scene]);
  useEffect(() => {
    post();
  }, [post]);
  useEffect(() => {
    const onReady = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === `${MESSAGE_TYPE}:ready`) post();
    };
    window.addEventListener("message", onReady);
    return () => window.removeEventListener("message", onReady);
  }, [post]);

  if (!isLoading && !isAuthenticated && !previewMode) {
    return (
      <main className="mx-auto max-w-xl px-4 py-20 text-center">
        <p className="text-text-secondary">
          로그인하면 방송 화면을 꾸밀 수 있습니다.
        </p>
        <Link
          href="/auth/login"
          className="mt-4 inline-block text-accent-primary"
        >
          로그인
        </Link>
        {process.env.NODE_ENV !== "production" && (
          <Link
            href="/settings/broadcast?preview=1"
            className="mt-3 block text-sm text-text-tertiary underline hover:text-text-primary"
          >
            로컬 설정 화면 미리보기
          </Link>
        )}
      </main>
    );
  }

  return (
    <main
      className={embedded ? "py-4" : "mx-auto max-w-[1600px] px-4 py-6 md:px-6"}
    >
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          {!embedded && (
            <Link
              href={desktop ? "/streaming" : "/settings?tab=broadcast"}
              className="inline-flex items-center gap-1.5 rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-secondary hover:text-accent-primary"
            >
              <ArrowLeft className="h-4 w-4" />{" "}
              {desktop ? "방송 홈" : "채널·OBS 연결"}
            </Link>
          )}
          <h1 className="mt-2 text-2xl font-bold text-text-primary">
            방송 화면 꾸미기
          </h1>
          <p className="mt-1 text-sm text-text-secondary">
            OBS 오버레이의 색·로고·배경·전환·효과음을 바꿉니다. 저장하면 송출
            중인 화면에도 바로 반영됩니다.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {dirty && (
            <span
              role="status"
              className="mr-2 text-xs font-semibold text-amber-400"
            >
              ● 저장 안 한 변경 {changedCount}개
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={!dirty || save.isPending}
            onClick={() =>
              setDraft(
                normalizeBroadcastSettings(saved ?? DEFAULT_BROADCAST_SETTINGS),
              )
            }
          >
            되돌리기
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDraft(DEFAULT_BROADCAST_SETTINGS)}
          >
            <RotateCcw className="mr-1.5 h-4 w-4" /> 기본값으로
          </Button>
          <Button
            size="sm"
            disabled={
              previewMode ||
              !dirty ||
              save.isPending ||
              uploading ||
              uploadingBackground ||
              uploadingTransition ||
              (draft.transition.style === "custom" &&
                !draft.transition.videoUrl)
            }
            onClick={() => save.mutate()}
          >
            {save.isPending ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <Save className="mr-1.5 h-4 w-4" />
            )}
            {previewMode ? "미리보기 전용" : dirty ? "저장" : "저장됨"}
          </Button>
        </div>
      </div>

      {previewMode && (
        <div className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
          미리보기 모드입니다. 설정을 바꾸면 왼쪽 화면에 바로 반영됩니다. 변경
          사항은 저장되지 않습니다.
        </div>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        {/* ── 설정 ── */}
        <div className="order-2 min-w-0 space-y-2 xl:max-h-[calc(100dvh-210px)] xl:overflow-y-auto xl:pr-1">
          <Section title="킬내기 HUD · 게임 위 자리" defaultOpen>
            <p className="mb-3 text-xs leading-relaxed text-text-tertiary">
              킬내기가 진행 중일 때 게임 화면 위에 뜨는 순위판입니다. 내 방송
              주소는 내가 참가한 방을 따라가고, 내 팀에 「MY」 와 팀원 기록이
              붙습니다. 배그 팀원 체력(왼쪽 아래)·미니맵(오른쪽 아래)을 가리지
              않게 맞추세요.
            </p>
            <p className="mb-1.5 text-sm text-text-secondary">위치</p>
            <Choice
              options={
                [
                  ["left", "왼쪽"],
                  ["right", "오른쪽"],
                ] as const
              }
              value={draft.killMatchHud.side}
              onChange={(v) => {
                setScene("killHud");
                set("killMatchHud", { ...draft.killMatchHud, side: v });
              }}
            />
            <RangeRow
              label="위에서 거리"
              min={40}
              max={700}
              step={10}
              value={draft.killMatchHud.top}
              display={`${draft.killMatchHud.top}px`}
              onChange={(v) => {
                setScene("killHud");
                set("killMatchHud", { ...draft.killMatchHud, top: v });
              }}
            />
            <RangeRow
              label="크기"
              min={0.7}
              max={1.4}
              step={0.05}
              value={draft.killMatchHud.scale}
              display={`${Math.round(draft.killMatchHud.scale * 100)}%`}
              onChange={(v) => {
                setScene("killHud");
                set("killMatchHud", {
                  ...draft.killMatchHud,
                  scale: Math.round(v * 20) / 20,
                });
              }}
            />
            <ToggleRow
              label="내 팀 기록 칸 (팀원 K·D·A)"
              checked={draft.killMatchHud.showMyTeam}
              onChange={(v) => {
                setScene("killHud");
                set("killMatchHud", { ...draft.killMatchHud, showMyTeam: v });
              }}
            />
            <p className="mt-2 text-xs text-text-tertiary">
              기준은 1920×1080 방송 화면입니다. 위치는 화면 끝에서 18px
              떨어집니다.
            </p>
          </Section>
          <Section
            title={`이 장면 · ${PREVIEW_SCENES.find((item) => item.key === scene)?.label ?? "대기실"}`}
            defaultOpen
          >
            <p className="mb-3 text-xs leading-relaxed text-text-tertiary">
              {scene === "match"
                ? "현재 경기 점수판 미리보기입니다. 실시간 관전 정보판은 준비 중입니다."
                : "아래 설정은 다른 방송 장면에도 함께 적용됩니다."}
            </p>
            <ToggleRow
              label="영문 머리글"
              checked={draft.show.englishLabels}
              onChange={(v) => set("show", { ...draft.show, englishLabels: v })}
            />
            <ToggleRow
              label="하단바"
              checked={draft.show.lowerThird}
              onChange={(v) => set("show", { ...draft.show, lowerThird: v })}
            />
            {scene === "auction" &&
              (
                [
                  ["pool", "남은 선수 목록"],
                  ["bidLog", "입찰 기록"],
                  ["lotStats", "매물 선수 내전 기록"],
                ] as const
              ).map(([key, label]) => (
                <ToggleRow
                  key={key}
                  label={label}
                  checked={draft.show[key]}
                  onChange={(v) => set("show", { ...draft.show, [key]: v })}
                />
              ))}
            {scene === "bracketSingle" && (
              <Choice
                options={[
                  ["team", "팀 이름"],
                  ["captain", "팀장 이름"],
                ]}
                value={draft.teamLabel}
                onChange={(v) => set("teamLabel", v)}
              />
            )}
          </Section>
          <Section title="색 · 로고">
            <div className="grid grid-cols-3 gap-3">
              <ColorField
                label="강조색"
                value={draft.colors.accent}
                fallback="#8B5CF6"
                onChange={(v) => set("colors", { ...draft.colors, accent: v })}
              />
              <ColorField
                label="블루 팀"
                value={draft.colors.blue}
                fallback="#3B82F6"
                onChange={(v) => set("colors", { ...draft.colors, blue: v })}
              />
              <ColorField
                label="레드 팀"
                value={draft.colors.red}
                fallback="#EF4444"
                onChange={(v) => set("colors", { ...draft.colors, red: v })}
              />
            </div>
            <p className="mt-2 text-xs text-text-tertiary">
              비워 두면 클랜 강조색 → DROP.ing 기본색을 씁니다.
            </p>
            <div className="mt-4 flex items-center gap-3">
              <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-lg border border-bg-tertiary bg-bg-tertiary/40">
                {draft.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={draft.logoUrl}
                    alt="로고"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-xs text-text-tertiary">NX</span>
                )}
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-bg-tertiary px-3 py-2 text-sm text-text-primary hover:bg-bg-tertiary/50">
                {uploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ImagePlus className="h-4 w-4" />
                )}
                로고 올리기
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => onLogo(e.target.files?.[0])}
                />
              </label>
              {draft.logoUrl && (
                <button
                  type="button"
                  onClick={() => set("logoUrl", null)}
                  className="text-sm text-text-tertiary hover:text-accent-danger"
                >
                  지우기
                </button>
              )}
            </div>
            <p className="mt-2 text-xs text-text-tertiary">
              하단바·대기·휴식 화면 문구는 「조작」 탭의 화면 문구에서 바꿔요.
            </p>
          </Section>

          <Section title="보여줄 요소">
            {(
              [
                ["lowerThird", "하단바"],
                ["pool", "경매: 남은 선수 목록"],
                ["bidLog", "경매: 입찰 기록"],
                ["lotStats", "경매: 매물 선수 내전 기록"],
                ["playerBadges", "선수 소개: 랭킹 순위·칭찬"],
                ["englishLabels", "영어 머리글 (LIVE AUCTION 등)"],
              ] as const
            ).map(([key, label]) => (
              <ToggleRow
                key={key}
                label={label}
                checked={draft.show[key]}
                onChange={(v) => set("show", { ...draft.show, [key]: v })}
              />
            ))}
          </Section>

          <Section title="배경 · 크기 · 글꼴">
            <p className="mb-1.5 text-sm text-text-secondary">배경 효과</p>
            <Choice
              options={
                Object.entries(BACKGROUND_LABELS) as [
                  BroadcastSettings["background"]["type"],
                  string,
                ][]
              }
              value={draft.background.type}
              onChange={(v) =>
                set("background", { ...draft.background, type: v })
              }
            />
            {draft.background.type === "image" && (
              <div className="mt-4 space-y-3">
                <p className="text-xs text-text-tertiary">
                  1920×1080 권장 · JPG, PNG, WebP, GIF · 최대 5MB. 업로드 후
                  저장하면 방송에 적용됩니다.
                </p>
                <input
                  aria-label="방송 배경 이미지 업로드"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  disabled={uploadingBackground}
                  onChange={(e) => {
                    void onBackground(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                {uploadingBackground && (
                  <p className="text-sm">배경 업로드 중…</p>
                )}
                {draft.background.imageUrl && (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={draft.background.imageUrl}
                      alt="선택한 방송 배경"
                      className="aspect-video w-full rounded-lg bg-black object-contain"
                    />
                    <Choice
                      options={[
                        ["cover", "화면 채우기"],
                        ["contain", "이미지 전체 보기"],
                      ]}
                      value={draft.background.imageFit ?? "cover"}
                      onChange={(v) =>
                        set("background", { ...draft.background, imageFit: v })
                      }
                    />
                    <RangeRow
                      label="배경 어둡기"
                      min={0}
                      max={100}
                      step={5}
                      value={draft.background.imageDim ?? 40}
                      display={`${draft.background.imageDim ?? 40}%`}
                      onChange={(v) =>
                        set("background", { ...draft.background, imageDim: v })
                      }
                    />
                    <button
                      type="button"
                      className="text-sm text-text-secondary underline"
                      onClick={() =>
                        set("background", {
                          ...draft.background,
                          type: "aurora",
                          imageUrl: null,
                        })
                      }
                    >
                      이미지 사용 해제 · 기본 배경으로
                    </button>
                  </>
                )}
                {!draft.background.imageUrl && (
                  <p className="text-sm text-text-secondary">
                    배경으로 사용할 이미지를 올려주세요.
                  </p>
                )}
              </div>
            )}
            {draft.background.type !== "image" &&
              draft.background.type !== "transparent" &&
              draft.background.type !== "solid" && (
                <RangeRow
                  label="효과 세기"
                  min={0}
                  max={100}
                  step={5}
                  value={draft.background.intensity}
                  display={`${draft.background.intensity}`}
                  onChange={(v) =>
                    set("background", { ...draft.background, intensity: v })
                  }
                />
              )}
            {draft.background.type === "transparent" && (
              <p className="mt-2 text-xs text-text-tertiary">
                장면 뒤 배경을 빼고 패널만 띄웁니다. 게임·캠 화면 위에 합성할 때
                쓰세요.
              </p>
            )}
            <RangeRow
              label="크기 배율"
              min={0.8}
              max={1.2}
              step={0.05}
              value={draft.scale}
              display={`${Math.round(draft.scale * 100)}%`}
              onChange={(v) => set("scale", Math.round(v * 100) / 100)}
            />
            <p className="mb-1.5 mt-3 text-sm text-text-secondary">글꼴</p>
            <Choice
              options={
                Object.entries(FONT_LABELS) as [
                  BroadcastSettings["font"],
                  string,
                ][]
              }
              value={draft.font}
              onChange={(v) => set("font", v)}
            />
          </Section>

          <Section title="화면 전환 · 효과음">
            <p className="mb-1.5 text-sm text-text-secondary">전환 방식</p>
            <Choice
              options={
                Object.entries(TRANSITION_LABELS) as [
                  BroadcastSettings["transition"]["style"],
                  string,
                ][]
              }
              value={draft.transition.style}
              onChange={(v) =>
                set("transition", { ...draft.transition, style: v })
              }
            />
            {draft.transition.style !== "none" && (
              <>
                {draft.transition.style !== "custom" && (
                  <>
                    <p className="mb-1.5 mt-3 text-sm text-text-secondary">
                      속도
                    </p>
                    <Choice
                      options={
                        Object.entries(SPEED_LABELS) as [
                          BroadcastSettings["transition"]["speed"],
                          string,
                        ][]
                      }
                      value={draft.transition.speed}
                      onChange={(v) =>
                        set("transition", { ...draft.transition, speed: v })
                      }
                    />
                    <ToggleRow
                      label="전환 때 장면 이름 띄우기"
                      checked={draft.transition.showLabel}
                      onChange={(v) =>
                        set("transition", { ...draft.transition, showLabel: v })
                      }
                    />
                  </>
                )}
                {draft.transition.style === "custom" ? (
                  <div className="mt-4 space-y-3 rounded-lg border border-bg-tertiary p-3">
                    <p className="text-xs text-text-secondary">
                      투명 배경 WebM 권장 · 0.5~10초 · 최대 20MB
                    </p>
                    {!draft.transition.videoUrl && (
                      <p className="text-sm text-amber-400">
                        영상을 올리면 저장할 수 있습니다.
                      </p>
                    )}
                    <input
                      aria-label="사용자 전환 영상 업로드"
                      type="file"
                      accept="video/webm,.webm"
                      disabled={uploadingTransition}
                      onChange={(e) => {
                        void onTransition(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                    {uploadingTransition && (
                      <p className="text-sm">전환 영상 업로드 중…</p>
                    )}
                    {draft.transition.videoUrl && (
                      <video
                        src={draft.transition.videoUrl}
                        controls
                        muted
                        playsInline
                        className="max-h-32 w-full rounded bg-black"
                      />
                    )}
                    <RangeRow
                      label="전환 길이"
                      min={500}
                      max={10000}
                      step={100}
                      value={draft.transition.durationMs ?? 2000}
                      display={`${((draft.transition.durationMs ?? 2000) / 1000).toFixed(1)}초`}
                      onChange={(v) =>
                        set("transition", {
                          ...draft.transition,
                          durationMs: v,
                          cutMs: Math.min(draft.transition.cutMs ?? v / 2, v),
                        })
                      }
                    />
                    <RangeRow
                      label="장면 교체 시점"
                      min={0}
                      max={draft.transition.durationMs ?? 2000}
                      step={50}
                      value={draft.transition.cutMs ?? 1000}
                      display={`${((draft.transition.cutMs ?? 1000) / 1000).toFixed(2)}초`}
                      onChange={(v) =>
                        set("transition", { ...draft.transition, cutMs: v })
                      }
                    />
                  </div>
                ) : (
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <ColorField
                      label="전환 색"
                      value={draft.transition.color ?? null}
                      fallback={draft.colors.accent ?? "#8B5CF6"}
                      onChange={(v) =>
                        set("transition", { ...draft.transition, color: v })
                      }
                    />
                    <ColorField
                      label="바탕 색"
                      value={draft.transition.backgroundColor ?? null}
                      fallback="#09090B"
                      onChange={(v) =>
                        set("transition", {
                          ...draft.transition,
                          backgroundColor: v,
                        })
                      }
                    />
                  </div>
                )}
              </>
            )}
            <ToggleRow
              label="경매 효과음 (입찰·낙찰)"
              checked={draft.sfx.enabled}
              onChange={(v) => set("sfx", { ...draft.sfx, enabled: v })}
            />
            {draft.sfx.enabled && (
              <>
                <RangeRow
                  label="효과음 볼륨"
                  min={0}
                  max={100}
                  step={5}
                  value={draft.sfx.volume}
                  display={`${draft.sfx.volume}`}
                  onChange={(v) => set("sfx", { ...draft.sfx, volume: v })}
                />
                <p className="text-xs text-text-tertiary">
                  OBS 브라우저 소스 속성에서 &quot;OBS를 통해 오디오
                  제어&quot;를 켜야 방송에 소리가 나갑니다.
                </p>
              </>
            )}
          </Section>

          <Section title="이름 표시">
            <p className="mb-1.5 text-sm text-text-secondary">선수 이름</p>
            <Choice
              options={
                Object.entries(NAME_LABELS) as [
                  BroadcastSettings["nameDisplay"],
                  string,
                ][]
              }
              value={draft.nameDisplay}
              onChange={(v) => set("nameDisplay", v)}
            />
            <p className="mb-1.5 mt-3 text-sm text-text-secondary">팀 이름</p>
            <Choice
              options={[
                ["team", "팀 이름"],
                ["captain", "팀장 이름"],
              ]}
              value={draft.teamLabel}
              onChange={(v) => set("teamLabel", v)}
            />
          </Section>
        </div>

        {/* ── 미리보기 ── */}
        <div className="order-1 min-w-0 xl:sticky xl:top-16">
          <div
            role="tablist"
            aria-label="미리보기 장면"
            className="flex overflow-x-auto"
          >
            {PREVIEW_SCENES.map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={scene === item.key}
                onClick={() => setScene(item.key)}
                className={`shrink-0 rounded-t-lg px-3 py-2 text-xs font-semibold transition-colors ${
                  scene === item.key
                    ? "bg-black text-white"
                    : "bg-bg-secondary text-text-tertiary hover:text-text-primary"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="relative aspect-video w-full overflow-hidden rounded-b-xl rounded-tr-xl bg-black">
            <iframe
              ref={frameRef}
              src="/broadcast/sample"
              title="방송 화면 미리보기"
              className="absolute inset-0 h-full w-full"
              onLoad={post}
            />
          </div>
          <div className="mt-3 grid gap-4 rounded-xl bg-bg-secondary p-4 sm:grid-cols-2">
            <div>
              <p className="mb-2 text-xs font-semibold text-text-tertiary">
                빠른 설정
              </p>
              <Choice
                options={QUICK_PRESETS.map((p) => [p.key, p.label] as const)}
                value={draft.preset}
                onChange={(key) =>
                  setDraft((d) =>
                    QUICK_PRESETS.find((p) => p.key === key)!.apply(d),
                  )
                }
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <ColorField
                label="강조색"
                value={draft.colors.accent}
                fallback="#8B5CF6"
                onChange={(v) => set("colors", { ...draft.colors, accent: v })}
              />
              <ColorField
                label="블루 팀"
                value={draft.colors.blue}
                fallback="#3B82F6"
                onChange={(v) => set("colors", { ...draft.colors, blue: v })}
              />
              <ColorField
                label="레드 팀"
                value={draft.colors.red}
                fallback="#EF4444"
                onChange={(v) => set("colors", { ...draft.colors, red: v })}
              />
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold text-text-tertiary">
                글꼴
              </p>
              <Choice
                options={
                  Object.entries(FONT_LABELS) as [
                    BroadcastSettings["font"],
                    string,
                  ][]
                }
                value={draft.font}
                onChange={(v) => set("font", v)}
              />
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold text-text-tertiary">
                배경
              </p>
              <Choice
                options={
                  Object.entries(BACKGROUND_LABELS) as [
                    BroadcastSettings["background"]["type"],
                    string,
                  ][]
                }
                value={draft.background.type}
                onChange={(v) =>
                  set("background", { ...draft.background, type: v })
                }
              />
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              setScene((current) =>
                current === "matchIntro" ? "matchDone" : "matchIntro",
              )
            }
            className="mt-3 rounded-lg bg-bg-secondary px-3 py-2 text-xs font-semibold text-text-secondary hover:text-text-primary"
          >
            전환 다시 보기
          </button>
          <p className="mt-2 text-xs text-text-tertiary">
            예시 장면을 선택해 전환을 확인하세요. 선택한 색과 전환 방식이 바로
            반영됩니다.
          </p>
        </div>
      </div>
    </main>
  );
}

function Section({
  title,
  children,
  defaultOpen = false,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <details
      className="group/section rounded-xl bg-bg-secondary p-4"
      open={defaultOpen}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-text-primary">
        {title}
        <ChevronDown className="h-4 w-4 shrink-0 text-text-tertiary group-open/section:rotate-180" />
      </summary>
      <div className="mt-4 space-y-2">{children}</div>
    </details>
  );
}

function Choice<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map(([key, label]) => (
        <button
          key={key}
          type="button"
          onClick={() => onChange(key)}
          aria-pressed={value === key}
          className={`rounded-lg border px-3 py-1.5 text-sm transition-colors ${
            value === key
              ? "border-accent-primary bg-accent-primary/10 text-accent-primary"
              : "border-bg-tertiary text-text-secondary hover:text-text-primary"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 py-1">
      <span className="text-sm text-text-secondary">{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function RangeRow({
  label,
  min,
  max,
  step,
  value,
  display,
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  display: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="mt-3">
      <div className="mb-1 flex justify-between text-sm">
        <span className="text-text-secondary">{label}</span>
        <span className="tabular-nums text-text-primary">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[var(--accent-primary,#8B5CF6)]"
      />
    </div>
  );
}

function ColorField({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string;
  value: string | null;
  fallback: string;
  onChange: (value: string | null) => void;
}) {
  return (
    <div>
      <p className="mb-1 text-xs text-text-secondary">{label}</p>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          value={value ?? fallback}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-9 w-12 cursor-pointer rounded border border-bg-tertiary bg-transparent"
          aria-label={`${label} 고르기`}
        />
        {value ? (
          <button
            type="button"
            onClick={() => onChange(null)}
            className="text-text-tertiary hover:text-text-primary"
            aria-label={`${label} 기본값으로`}
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <span className="text-[11px] text-text-tertiary">기본</span>
        )}
      </div>
    </div>
  );
}

function TextField({
  label,
  placeholder,
  value,
  max,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string | null;
  max: number;
  onChange: (value: string | null) => void;
}) {
  return (
    <label className="mt-3 block">
      <span className="mb-1 block text-sm text-text-secondary">{label}</span>
      <input
        type="text"
        value={value ?? ""}
        maxLength={max}
        placeholder={placeholder}
        onChange={(e) =>
          onChange(e.target.value === "" ? null : e.target.value)
        }
        className="w-full rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent-primary focus:outline-none"
      />
    </label>
  );
}
