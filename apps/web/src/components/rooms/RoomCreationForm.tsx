"use client";

import {
  DurationHmInput,
  isValidKillMatchDuration,
} from "@/components/rooms/DurationHmInput";
import { useState } from "react";
import { useRoomStore } from "@/stores/room-store";
import { useRouter } from "next/navigation";
import {
  Users,
  Lock,
  Unlock,
  Gavel,
  ListOrdered,
  Layers,
  GitBranch,
  AlertTriangle,
  Server,
  Scale,
  ArrowLeftRight,
  Eye,
  EyeOff,
  DoorOpen,
  Radio,
  Check,
  FlaskConical,
} from "lucide-react";
import Link from "next/link";
import { adminApi, discordApi, userApi } from "@/lib/api-client";
import { useAuthStore } from "@/stores/auth-store";
import { SeriesPresetSelector } from "./SeriesPresetSelector";
import { Switch } from "@/components/ui/Switch";
import { teamModeGuides, TeamModeHelp, type TeamMode } from "./TeamModeHelp";
import {
  DEFAULT_SERIES_PRESET,
  GAMES,
  normalizeSeriesPreset,
  DEFAULT_PUBG_GAME_MODE,
  PUBG_PLATFORM_LABELS,
  getPubgGameMode,
  isValidPubgRoomSize,
  pubgGameModes,
  pubgRoomSizes,
  type PubgGameMode,
  type PubgPlatform,
  type SeriesPreset,
} from "@nexus/types";
import type { GameTitle } from "@nexus/types";
import { killMatchSizeOptions, roomSizeOptions } from "@/lib/room-size-options";
import { useGamePrefix } from "@/hooks/useCurrentGame";
import { killMatchUsesTime, type KillMatchWinRule } from "@nexus/types";
import {
  KillMatchWinRuleFields,
  isValidKillMatchTarget,
  isValidKillMatchScores,
  killMatchScorePayload,
  swapKillMatchDefaults,
  killMatchDefaultScoreInputs,
  type KillMatchScoreInputs,
} from "./KillMatchWinRuleFields";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";

interface RoomCreationFormProps {
  gameTitle?: GameTitle;
  /** 처음 골라져 있을 팀 구성 방식 — 없으면 경매 */
  initialTeamMode?: TeamMode;
  onCancel: () => void;
  onRoomCreated?: (roomId: string) => void;
}

type DiscordGuildOption = {
  guildId: string;
  guildName: string | null;
  status: "PENDING" | "ACTIVE" | "DISABLED";
};

/**
 * 팀 구성 모드 목록.
 *
 * 설명 문안이 게임마다 다르다(배그에는 라인 선택도 대진표도 없다).
 * 모듈 상수로 두면 롤 문안이 배그 화면에 그대로 박힌다.
 */
const buildTeamModes = (
  guides: Record<TeamMode, { summary: string }>,
): {
  value: TeamMode;
  label: string;
  description: string;
  icon: React.ReactNode;
}[] => [
  {
    value: "AUCTION",
    label: "경매 드래프트",
    description: guides.AUCTION.summary,
    icon: <Gavel className="w-5 h-5" />,
  },
  {
    value: "SNAKE_DRAFT",
    label: "스네이크 드래프트",
    description: guides.SNAKE_DRAFT.summary,
    icon: <ListOrdered className="w-5 h-5" />,
  },
  {
    value: "AUTO_BALANCE",
    label: "자동 밸런스",
    description: guides.AUTO_BALANCE.summary,
    icon: <Scale className="w-5 h-5" />,
  },
  {
    value: "MANUAL_TEAM",
    label: "자유 팀 선택",
    description: guides.MANUAL_TEAM.summary,
    icon: <ArrowLeftRight className="w-5 h-5" />,
  },
];

/** 팀 구성 카드가 가리키는 지명 방식 — 드래프트가 아닌 카드는 null */
type DraftStyleChoice = "SNAKE" | "TIER" | null;

/** 방 만들기 세 단계 — 한 화면에 할 일 하나 */
const STEPS = ["기본", "팀 구성", "세부 설정"] as const;
const LAST_STEP = STEPS.length - 1;

/**
 * 방식마다 다른 시작 조건(서버 검증과 같은 값 — room.service startGame, auction·snake-draft 시작 조건).
 * 숫자가 롤 기준(10명·팀마다 5명)이라 롤 방에서만 보인다. 배그는 경기 모드 설명이 대신한다.
 */
const START_CONDITION: Record<TeamMode, string> = {
  AUCTION: "최소 4명이면 정원이 덜 차도 시작할 수 있습니다.",
  SNAKE_DRAFT: "최소 10명이면 정원이 덜 차도 시작할 수 있습니다.",
  AUTO_BALANCE: "정원이 모두 차야 시작할 수 있습니다.",
  MANUAL_TEAM: "정원이 모두 차고 팀마다 5명씩 맞아야 시작할 수 있습니다.",
};

/** 고르는 칸(인원·방식·방장)의 공통 모양 */
const pickClass = (selected: boolean) =>
  cn(
    "rounded-lg border-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
    selected
      ? "border-accent-primary bg-accent-primary/10"
      : "border-bg-tertiary bg-bg-tertiary/50 hover:border-bg-elevated",
  );

const fieldLabel = "mb-2 block text-sm font-semibold text-text-primary";

/** 켜고 끄는 옵션 한 칸 */
function OptionToggle({
  id,
  icon,
  title,
  description,
  checked,
  onChange,
  children,
}: {
  id: string;
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg bg-bg-tertiary/50 px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          {icon}
          <div className="min-w-0">
            <div
              id={id}
              className="whitespace-nowrap font-medium text-text-primary"
            >
              {title}
            </div>
            <div className="text-xs text-text-secondary">{description}</div>
          </div>
        </div>
        <Switch
          checked={checked}
          onCheckedChange={onChange}
          aria-labelledby={id}
        />
      </div>
      {children}
    </div>
  );
}

/** 경기 모드 카드 — 배그 모드 + 벽킬내기(킬내기 방의 COOP 승부 방식) */
type ModeCardKey = PubgGameMode | "COOP";

export function RoomCreationForm({
  gameTitle = "PUBG",
  initialTeamMode,
  onCancel,
  onRoomCreated,
}: RoomCreationFormProps) {
  const router = useRouter();
  const gamePrefix = useGamePrefix();
  const { createRoom, isLoading } = useRoomStore();
  const { user, isAuthenticated, isLoading: authLoading } = useAuthStore();
  const [name, setName] = useState("");
  const game = GAMES[gameTitle];
  // 팀 구성 설명은 게임마다 다르다. 방을 만들 게임 기준으로 고른다 —
  // 이 폼은 경로가 아니라 고른 게임을 따라간다.
  const TEAM_MODES = buildTeamModes(teamModeGuides(gameTitle));
  const [killMatchDurationMinutes, setKillMatchDurationMinutes] = useState(60);
  // 킬내기 승부 방식 — 기본은 목표 선착 + 시간 제한 (2026-12-21 사용자 결정)
  const [killMatchWinRule, setKillMatchWinRule] =
    useState<KillMatchWinRule>("TARGET_OR_TIME");
  const [killMatchTargetPoints, setKillMatchTargetPoints] = useState("20");
  // 킬·치킨·사녹 치킨 점수 — 승부 방식 기본값으로 채워 두고 방장이 고친다
  const [killMatchScores, setKillMatchScores] = useState<KillMatchScoreInputs>(
    () => killMatchDefaultScoreInputs("TARGET_OR_TIME"),
  );
  /**
   * 총 경기 수는 **문자열로** 들고 있는다.
   *
   * 숫자로 두고 `Number(값) || 1` 로 받으면 칸을 비우는 순간 1로 튕겨서
   * "12"를 치려고 지우면 "1"이 남고 "112"가 된다. 빈 칸을 그대로 두고
   * 제출할 때 검사한다.
   */
  const [battleRoyaleRounds, setBattleRoyaleRounds] = useState("3");
  const [pubgPlatform, setPubgPlatform] = useState<PubgPlatform>("STEAM");
  // 배그는 경기 모드에 따라 정원과 고를 수 있는 팀 편성이 달라진다.
  const [pubgGameMode, setPubgGameMode] = useState<PubgGameMode>(
    DEFAULT_PUBG_GAME_MODE,
  );
  /**
   * 경기 모드 카드 — 벽킬내기는 저장으로는 「킬내기 + 승부 방식 COOP」지만
   * 고르는 화면에서는 따로 된 모드로 보여 준다(2026-12-22 사용자 결정).
   */
  const modeCards = pubgGameModes().flatMap(
    (
      mode,
    ): {
      key: ModeCardKey;
      label: string;
      description: string;
      roomSizes: readonly number[];
    }[] =>
      mode.mode === "KILL_MATCH"
        ? [
            {
              key: "KILL_MATCH",
              label: mode.label,
              description: mode.description,
              roomSizes: pubgRoomSizes("KILL_MATCH", "TARGET_OR_TIME"),
            },
            {
              key: "COOP",
              label: "벽킬내기",
              description:
                "상대 팀 없이 모두 한편입니다. 모든 스쿼드 점수를 합쳐 제한시간 안에 목표를 채우면 성공, 못 채우면 벌칙입니다.",
              roomSizes: pubgRoomSizes("KILL_MATCH", "COOP"),
            },
          ]
        : [
            {
              key: mode.mode,
              label: mode.label,
              description: mode.description,
              roomSizes: mode.roomSizes,
            },
          ],
  );
  const selectedModeCard: ModeCardKey =
    pubgGameMode === "KILL_MATCH" && killMatchWinRule === "COOP"
      ? "COOP"
      : pubgGameMode;

  // 모드마다 참가 정원 선택지는 다르지만 배그 팀 인원은 항상 4명이다.
  const playerOptions =
    gameTitle !== "PUBG"
      ? roomSizeOptions(gameTitle)
      : pubgGameMode === "KILL_MATCH"
        ? // 킬내기 8·12·16명, 벽킬내기 4·8·12·16명
          killMatchSizeOptions(killMatchWinRule)
        : roomSizeOptions(gameTitle).filter((option) =>
            isValidPubgRoomSize(option.value, pubgGameMode),
          );
  const [maxParticipants, setMaxParticipants] = useState(
    gameTitle === "PUBG"
      ? (getPubgGameMode(DEFAULT_PUBG_GAME_MODE).roomSizes[0] ?? 16)
      : (game.roomSizes[0] ?? 10),
  );
  const [teamMode, setTeamMode] = useState<TeamMode>(
    initialTeamMode ?? "AUCTION",
  );
  const [isPrivate, setIsPrivate] = useState(false);
  const [password, setPassword] = useState("");
  const [allowSpectators, setAllowSpectators] = useState(true);
  // 기본은 꺼짐 — 방장이 나가면 지금처럼 다음 참가자에게 방장을 넘긴다.
  const [closeOnHostLeave, setCloseOnHostLeave] = useState(false);
  // 스트리머 모드 — 켜면 경기 승패를 방장(스트리머)만 보고한다
  const [streamerMode, setStreamerMode] = useState(false);
  const [hostAsSpectator, setHostAsSpectator] = useState(false);
  // 관리자 1인 테스트방 — 혼자서 오버레이·전적 수집을 끝까지 돌려 보는 방.
  // 비공개·최소 정원으로 만들고 남은 자리를 봇으로 채운다. 봇이 낀 판은 랭킹에서 빠진다.
  const [soloTest, setSoloTest] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // 지금 보는 단계(0 기본 · 1 팀 구성 · 2 세부 설정)
  const [step, setStep] = useState(0);
  // 고른 Discord 서버. null 은 "아직 손대지 않음" — 그때는 연동한 첫 서버를 기본으로 잡는다.
  const [guildChoice, setGuildChoice] = useState<string | null>(null);

  // 경매 설정
  const [startingPoints, setStartingPoints] = useState(1000);
  const [minBidIncrement, setMinBidIncrement] = useState(50);
  const [bidTimeLimit, setBidTimeLimit] = useState(30);

  // 스네이크 드래프트 설정
  const [pickTimeLimit, setPickTimeLimit] = useState(60);
  // 지명 방식 — 팀 구성 카드에서는 「티어 드래프트」가 따로 보이지만,
  // 서버에는 스네이크 드래프트의 한 갈래(draftStyle)로 보낸다
  const [draftStyle, setDraftStyle] = useState<"SNAKE" | "TIER">("SNAKE");
  const [captainSelection, setCaptainSelection] = useState<
    "RANDOM" | "TIER" | "MANUAL" | "VOLUNTEER"
  >("RANDOM");
  const [auctionCaptainSelection, setAuctionCaptainSelection] = useState<
    "TIER" | "MANUAL" | "VOLUNTEER"
  >("TIER");

  // 브래킷 포맷 (4/8팀 전용)
  const [useDoubleElim, setUseDoubleElim] = useState(false);
  // 다전제 프리셋. 방 크기를 바꾸면 팀 수가 달라져 이전 선택이 무효일 수 있다.
  const [seriesPreset, setSeriesPreset] = useState<SeriesPreset>(
    DEFAULT_SERIES_PRESET,
  );

  // 내 디스코드 연동 서버 목록 — 로그인했을 때만 React Query 로 받는다(예전엔 효과에서
  // setIsLoadingGuilds·setDiscordGuilds — react-hooks/set-state-in-effect).
  const guildsEnabled = !authLoading && isAuthenticated && !!user;
  const guildsQuery = useQuery<DiscordGuildOption[]>({
    queryKey: ["discord", "my-guild-links", user?.id],
    enabled: guildsEnabled,
    queryFn: async () =>
      (await discordApi.getMyGuildLinks()).guilds.filter(
        (guild) => guild.status === "ACTIVE",
      ),
  });
  const discordGuilds = guildsEnabled ? (guildsQuery.data ?? []) : [];
  const isLoadingGuilds = guildsEnabled && guildsQuery.isLoading;
  // 이 사이트에는 공용(기본) Discord 서버가 없어, 서버를 고르지 않으면 음성 채널이 만들어지지 않는다.
  // 그래서 연동한 서버가 있으면 그 서버를 먼저 골라 둔다(직접 "선택 안 함"으로 바꿀 수는 있다).
  const selectedDiscordGuildId = guildChoice ?? discordGuilds[0]?.guildId ?? "";
  const setSelectedDiscordGuildId = setGuildChoice;
  const guildLoadError =
    guildsEnabled && guildsQuery.isError
      ? "연동 서버 목록을 불러오지 못했습니다. 서버 없이는 음성 채널이 만들어지지 않습니다."
      : null;

  // 채널 인증을 마친 스트리머에게만 「스트리머 모드」 토글을 보여 준다.
  // 서버도 같은 조건으로 막으므로(room.service createRoom) 여기는 노출만 가린다.
  const streamerQuery = useQuery({
    queryKey: ["room-create", "my-streamer-verified", user?.id],
    enabled: guildsEnabled,
    staleTime: 5 * 60 * 1000,
    queryFn: async () =>
      (await userApi.getStreamerProfiles()).some(
        (profile) => profile.isActive !== false && !!profile.verifiedAt,
      ),
  });
  // 승패 버튼은 롤 대진표에만 있어서 롤 방에서만 보여 준다
  // 1인 테스트방은 관리자·배그 방에서만
  const canSoloTest = user?.role === "ADMIN" && gameTitle === "PUBG";
  const canUseStreamerMode =
    guildsEnabled && streamerQuery.data === true && gameTitle === "LOL";

  // 인원(=팀 수)이 바뀌면 고를 수 있는 프리셋 목록도 갈아끼워진다.
  // 이전 선택이 새 팀 수에서 유효하지 않으면 단판으로 되돌린다.
  const handleParticipantChange = (value: number) => {
    setMaxParticipants(value);
    // 한 스쿼드 방은 상대가 없으니 벽킬내기만 된다. 팀장이 둘 있어야 하는
    // 경매·스네이크 드래프트도 못 쓴다.
    // 한 스쿼드(4명, 벽킬내기)는 팀장이 하나라 경매·스네이크 드래프트를 못 쓴다
    if (value === 4) {
      if (teamMode === "AUCTION" || teamMode === "SNAKE_DRAFT")
        setTeamMode("AUTO_BALANCE");
    }
    const nextTeams = playerOptions.find((o) => o.value === value)?.teams ?? 0;
    setSeriesPreset(normalizeSeriesPreset(seriesPreset, nextTeams));
  };

  const parsedRounds = Number(battleRoyaleRounds);
  const roundsValid =
    battleRoyaleRounds.trim() !== "" &&
    Number.isInteger(parsedRounds) &&
    parsedRounds >= 1 &&
    parsedRounds <= 20;
  const needsRounds = gameTitle === "PUBG" && pubgGameMode === "BATTLE_ROYALE";
  // 킬내기 목표 점수 — 목표를 쓰는 승부 방식일 때만 따진다
  const needsTarget =
    gameTitle === "PUBG" &&
    pubgGameMode === "KILL_MATCH" &&
    killMatchWinRule !== "TIME";
  const targetValid = isValidKillMatchTarget(killMatchTargetPoints);
  const needsScores = gameTitle === "PUBG" && pubgGameMode === "KILL_MATCH";
  const scoresValid = isValidKillMatchScores(killMatchScores);

  /**
   * 경기 모드가 바뀌면 정원 선택지가 통째로 달라진다
   * (킬내기는 8명 고정, 배틀로얄은 16명부터).
   * 이전 정원이 새 모드에서 유효하지 않으면 그 모드의 첫 정원으로 옮긴다.
   */
  const handlePubgModeChange = (card: ModeCardKey) => {
    // 벽킬내기 카드 = 킬내기 방 + 승부 방식 COOP. 저장은 킬내기로 하고 화면에서만 나눈다
    const mode: PubgGameMode = card === "COOP" ? "KILL_MATCH" : card;
    const nextRule: KillMatchWinRule =
      card === "COOP"
        ? "COOP"
        : killMatchWinRule === "COOP"
          ? "TARGET_OR_TIME"
          : killMatchWinRule;
    if (nextRule !== killMatchWinRule) {
      // 손대지 않은 점수·목표 칸은 새 방식 기본값으로
      const swapped = swapKillMatchDefaults(
        killMatchWinRule,
        nextRule,
        killMatchScores,
        killMatchTargetPoints,
      );
      setKillMatchScores(swapped.scores);
      setKillMatchTargetPoints(swapped.target);
      setKillMatchWinRule(nextRule);
    }
    setPubgGameMode(mode);
    const sizes = pubgRoomSizes(mode, nextRule);
    if (!sizes.includes(maxParticipants)) {
      handleParticipantChange(sizes[0] ?? 16);
    }
    // 자유 매치는 수동 팀 배정만 쓴다.
    const allowed = getPubgGameMode(mode).teamModes;
    if (!allowed.includes(teamMode as never)) {
      setTeamMode(allowed[0] as TeamMode);
    }
  };

  // 단계마다 넘어갈 조건 — 차야 「다음」·「방 만들기」에 불이 들어온다
  const nameReady = name.trim().length > 0;
  const passwordReady = !isPrivate || password.length >= 4;
  // 진행시간(시간·분 두 칸)은 승부 방식이 시간을 쓸 때만 — 10분~6시간
  const needsDuration =
    pubgGameMode === "KILL_MATCH" && killMatchUsesTime(killMatchWinRule);
  const durationValid = isValidKillMatchDuration(killMatchDurationMinutes);
  // 총 경기 수(배틀로얄)·킬내기 목표 점수는 「세부 설정」에서 적는다 — 비었거나 범위를 벗어나면 만들지 못한다
  const stepReady =
    step === 0
      ? nameReady
      : step === 2
        ? passwordReady &&
          (!needsRounds || roundsValid) &&
          (!needsTarget || targetValid) &&
          (!needsScores || scoresValid) &&
          (!needsDuration || durationValid)
        : true;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    // 마지막 단계가 아니면 제출(엔터 포함)은 다음 단계로 넘어가는 것이다
    if (step < LAST_STEP) {
      if (stepReady) setStep(step + 1);
      return;
    }

    if (!name.trim()) {
      setErrorMessage("방 제목을 입력해주세요");
      setStep(0);
      return;
    }

    // 빈 칸을 그대로 둘 수 있게 했으므로 제출에서도 막는다.
    if (needsTarget && !targetValid) {
      setErrorMessage("목표 점수는 1~300 사이의 정수로 입력해주세요");
      setStep(LAST_STEP);
      return;
    }
    if (needsScores && !scoresValid) {
      setErrorMessage("킬·치킨 점수는 0~100 사이의 정수로 입력해주세요");
      setStep(LAST_STEP);
      return;
    }
    if (needsRounds && !roundsValid) {
      setErrorMessage(
        battleRoyaleRounds.trim() === ""
          ? "총 경기 수를 입력해야 방을 만들 수 있습니다"
          : "총 경기 수는 1~20 사이의 정수로 입력해주세요",
      );
      setStep(LAST_STEP);
      return;
    }

    const selectedOption = playerOptions.find(
      (opt) => opt.value === maxParticipants,
    );
    const testRoom = canSoloTest && soloTest;
    // 테스트방은 그 모드의 가장 작은 정원(킬내기 8명 = 2팀)으로 만든다
    const roomSize = testRoom
      ? (playerOptions[0]?.value ?? maxParticipants)
      : maxParticipants;
    // 한 스쿼드(4명)는 팀장이 하나라 경매·스네이크 드래프트를 못 쓴다.
    // 테스트방이 정원을 가장 작은 값으로 덮어쓰면 화면에서 고른 팀 구성과
    // 어긋날 수 있으니, 보내기 직전의 최종 정원으로 한 번 더 맞춘다.
    const finalTeamMode: TeamMode =
      gameTitle === "PUBG" &&
      roomSize === 4 &&
      (teamMode === "AUCTION" || teamMode === "SNAKE_DRAFT")
        ? "AUTO_BALANCE"
        : teamMode;
    const roomData = {
      name: testRoom ? `[테스트] ${name.trim()}` : name.trim(),
      gameTitle,
      maxParticipants: roomSize,
      teamMode: finalTeamMode,
      // 테스트방은 목록에 안 보이게 비공개로 — 비밀번호는 아무도 칠 일이 없어 무작위로
      password: testRoom
        ? crypto.randomUUID().slice(0, 12)
        : isPrivate
          ? password
          : undefined,
      allowSpectators: allowSpectators,
      closeOnHostLeave,
      streamerMode: canUseStreamerMode && streamerMode,
      hostAsSpectator,
      // 테스트방은 디스코드 음성 채널을 만들지 않는다(음성 입장 조건에 막히지 않게)
      discordGuildId: testRoom
        ? undefined
        : selectedDiscordGuildId || undefined,
      pubgPlatform: gameTitle === "PUBG" ? pubgPlatform : undefined,
      pubgGameMode: gameTitle === "PUBG" ? pubgGameMode : undefined,
      killMatchDurationMinutes,
      killMatchWinRule,
      // 목표 점수·총 경기 수는 실제로 쓰는 방에서만 보낸다. 안 쓰는 칸은 비워 둔 채
      // 넘어올 수 있는데, 그 0이 그대로 나가면 서버 검증(1 이상)에 걸려
      // 화면에 보이지도 않는 칸 때문에 방이 안 만들어진다. 안 보내면 서버 기본값이 들어간다.
      ...(needsTarget
        ? { killMatchTargetPoints: Number(killMatchTargetPoints) }
        : {}),
      ...(needsScores ? killMatchScorePayload(killMatchScores) : {}),
      ...(needsRounds ? { battleRoyaleRounds: parsedRounds } : {}),
      // Auction settings
      startingPoints,
      minBidIncrement,
      bidTimeLimit,
      // Snake draft settings
      pickTimeLimit,
      ...(finalTeamMode === "SNAKE_DRAFT" ? { draftStyle } : {}),
      captainSelection:
        finalTeamMode === "AUCTION"
          ? auctionCaptainSelection
          : captainSelection,
      // Bracket format
      bracketFormat:
        selectedOption?.supportsDE && useDoubleElim
          ? "DOUBLE_ELIMINATION"
          : "SINGLE_ELIMINATION",
      // 더블 일리미네이션은 아직 다전제를 지원하지 않는다 (서버도 단판으로 강제).
      seriesPreset:
        selectedOption?.supportsDE && useDoubleElim
          ? DEFAULT_SERIES_PRESET
          : seriesPreset,
    };

    const newRoom = await createRoom(roomData);
    if (newRoom && testRoom) {
      // 남은 자리를 봇으로 채운다 — 실패해도 방은 만들어졌으니 로비의 「봇 채우기」로 다시 하면 된다
      await adminApi.addBotToRoom(newRoom.id, roomSize).catch(() => undefined);
    }
    if (newRoom) {
      if (onRoomCreated) {
        onRoomCreated(newRoom.id);
      } else {
        router.push(`/${game.slug}/tournaments/${newRoom.id}/lobby`);
      }
    } else {
      // 스토어의 error 는 이 함수가 시작될 때(렌더 시점) 값이라 방금 실패한 요청의
      // 사유가 들어 있지 않다. 실패 직후의 스토어 값을 직접 읽는다.
      // 입력 검증 실패는 사유가 배열로 오므로 한 줄로 잇는다.
      const reason: unknown = useRoomStore.getState().error;
      const reasonText = Array.isArray(reason)
        ? reason.filter((line) => typeof line === "string").join(" ")
        : typeof reason === "string"
          ? reason
          : "";
      setErrorMessage(
        reasonText || "방을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.",
      );
    }
  };

  const selectedPlayerOption = playerOptions.find(
    (opt) => opt.value === maxParticipants,
  );
  const selectedDiscordServerLabel = selectedDiscordGuildId
    ? discordGuilds.find((guild) => guild.guildId === selectedDiscordGuildId)
        ?.guildName || "연동 Discord 서버"
    : "Discord 서버 없음";

  const usesDoubleElim = !!selectedPlayerOption?.supportsDE && useDoubleElim;
  const modeLabel =
    teamMode === "SNAKE_DRAFT" && draftStyle === "TIER"
      ? "티어 드래프트"
      : TEAM_MODES.find((m) => m.value === teamMode)?.label;

  return (
    <form onSubmit={handleSubmit} className="flex flex-col">
      {/*
        세 단계로 나눈다(2026-12-17 사용자 결정) — 기본 → 팀 구성 → 세부 설정.
        예전에는 좌우 두 칸에 전부 펴서 창이 화면 두 배 길이였고(보이는 높이 731px 에 내용 1,299px),
        아래 버튼 줄 밑으로 내용이 비쳤다. 처음 여는 사람용 말풍선 안내(RoomCreationTour)는
        단계 나눔과 칸마다의 설명이 대신한다.
      */}
      <ol className="flex items-center gap-2 sm:gap-3">
        {STEPS.map((label, i) => {
          const done = i < step;
          const current = i === step;
          // 지나온 단계는 언제든, 앞 단계는 방 제목이 있을 때만 건너뛸 수 있다
          const reachable = i <= step || nameReady;
          return (
            <li
              key={label}
              className={cn(
                "flex items-center gap-2 sm:gap-3",
                i < LAST_STEP && "flex-1",
              )}
            >
              <button
                type="button"
                onClick={() => reachable && setStep(i)}
                disabled={!reachable}
                aria-current={current ? "step" : undefined}
                className="flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary disabled:cursor-not-allowed"
              >
                <span
                  className={cn(
                    "grid h-7 w-7 flex-none place-items-center rounded-full text-xs font-bold transition-colors",
                    current
                      ? "bg-accent-primary text-accent-on"
                      : done
                        ? "bg-accent-primary/20 text-accent-primary"
                        : "bg-bg-tertiary text-text-tertiary",
                  )}
                >
                  {done ? <Check className="h-3.5 w-3.5" /> : i + 1}
                </span>
                <span
                  className={cn(
                    "whitespace-nowrap text-sm font-bold",
                    current
                      ? "text-text-primary"
                      : done
                        ? "text-text-secondary"
                        : "text-text-tertiary",
                  )}
                >
                  {label}
                </span>
              </button>
              {i < LAST_STEP && (
                <span
                  aria-hidden
                  className={cn(
                    "h-px flex-1",
                    done ? "bg-accent-primary/50" : "bg-bg-tertiary",
                  )}
                />
              )}
            </li>
          );
        })}
      </ol>

      {/* 단계가 바뀌어도 창 높이가 출렁이지 않게 최소 높이를 둔다 */}
      <div className="mt-5 space-y-6 pb-5 sm:min-h-[472px]">
        {step === 0 && (
          <>
            <h3 className="text-lg font-extrabold text-text-primary">
              어떤 방을 열까요?
            </h3>

            {/* 방 제목과 플랫폼을 한 줄로 — 「기본」이 한 화면에 들어가도록 */}
            <div
              className={cn(
                "grid gap-x-4 gap-y-6",
                gameTitle === "PUBG" && "sm:grid-cols-[minmax(0,1fr)_15rem]",
              )}
            >
              <div>
                <label htmlFor="name" className={fieldLabel}>
                  방 제목 <span className="text-accent-danger">*</span>
                </label>
                <input
                  type="text"
                  id="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="예: 다이아+ 경매 게임, 즐겜팟 모집"
                  className="w-full input"
                  maxLength={50}
                  required
                />
                <p className="mt-1 text-xs text-text-tertiary">
                  게임 목록과 Discord 카테고리에 같은 제목으로 표시됩니다.{" "}
                  {name.length}/50자
                </p>
              </div>
              {gameTitle === "PUBG" && (
                <div>
                  <label htmlFor="pubgPlatform" className={fieldLabel}>
                    플랫폼
                  </label>
                  <select
                    id="pubgPlatform"
                    value={pubgPlatform}
                    onChange={(e) =>
                      setPubgPlatform(e.target.value as PubgPlatform)
                    }
                    className="w-full input"
                  >
                    <option value="STEAM">Steam (스팀 배틀그라운드)</option>
                    <option value="KAKAO">Kakao (카카오 배틀그라운드)</option>
                  </select>
                  <p className="mt-1 text-xs leading-5 text-text-tertiary">
                    [{PUBG_PLATFORM_LABELS[pubgPlatform].short}] 표시 ·
                    스배·카배는 같이 못 합니다
                  </p>
                </div>
              )}
            </div>

            {gameTitle === "PUBG" && (
              <div>
                <span className={fieldLabel}>경기 모드</span>
                {/*
                  경기 모드는 참가 인원과 같은 카드로 고른다. 모드마다 정원과 결과 처리가
                  통째로 달라지므로 설명을 함께 보여야 한다(드롭다운은 열기 전까지 안 보인다).
                */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {modeCards.map((mode) => (
                    <button
                      key={mode.key}
                      type="button"
                      onClick={() => handlePubgModeChange(mode.key)}
                      aria-pressed={selectedModeCard === mode.key}
                      className={cn(
                        pickClass(selectedModeCard === mode.key),
                        "px-3 py-2.5",
                      )}
                    >
                      <div className="font-bold text-text-primary">
                        {mode.label}
                      </div>
                      <div className="mt-0.5 break-keep text-xs leading-5 text-text-secondary">
                        {mode.description}
                      </div>
                      <div className="mt-0.5 whitespace-nowrap text-xs text-accent-primary">
                        {mode.roomSizes[0]}~
                        {mode.roomSizes[mode.roomSizes.length - 1]}명
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <span className={fieldLabel}>
                <Users className="mr-2 inline h-4 w-4" />
                참가 인원
              </span>
              <div
                className={cn(
                  "grid grid-cols-2 gap-2",
                  // 선택지가 적으면(킬내기 3개) 넓은 칸으로, 많으면 다섯 칸으로
                  playerOptions.length <= 4
                    ? "sm:grid-cols-3"
                    : "sm:grid-cols-5",
                )}
              >
                {playerOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => handleParticipantChange(option.value)}
                    aria-pressed={maxParticipants === option.value}
                    className={cn(
                      pickClass(maxParticipants === option.value),
                      "px-3 py-2.5",
                    )}
                  >
                    <div className="whitespace-nowrap font-bold text-text-primary">
                      {option.label}
                    </div>
                    <div className="whitespace-nowrap text-xs text-text-secondary">
                      {option.description}
                    </div>
                    <div className="mt-0.5 break-keep text-xs leading-4 text-accent-primary">
                      {option.format}
                    </div>
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs leading-5 text-text-tertiary">
                선수로 참가하는 인원만 셉니다. 운영자 방장과 관전자는 정원에서
                빠집니다.
              </p>
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <h3 className="text-lg font-extrabold text-text-primary">
              팀을 어떻게 짤까요?
            </h3>

            <div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {/* 배그는 경기 모드가 팀 편성 선택지를 더 좁힌다(자유 매치는 수동 배정만). */}
                {TEAM_MODES.filter((mode) =>
                  gameTitle === "PUBG"
                    ? getPubgGameMode(pubgGameMode).teamModes.includes(
                        mode.value as never,
                      ) &&
                      // 한 스쿼드(4명)는 팀장이 하나라 경매·드래프트를 못 한다
                      !(
                        maxParticipants === 4 &&
                        (mode.value === "AUCTION" ||
                          mode.value === "SNAKE_DRAFT")
                      )
                    : game.teamModes.includes(mode.value),
                )
                  // 배그 방에서는 스네이크 옆에 「티어 드래프트」 카드를 하나 더 둔다
                  .flatMap((mode) =>
                    mode.value === "SNAKE_DRAFT" && gameTitle === "PUBG"
                      ? [
                          { ...mode, style: "SNAKE" as DraftStyleChoice },
                          {
                            ...mode,
                            style: "TIER" as DraftStyleChoice,
                            label: "티어 드래프트",
                            description:
                              "등급이 비슷한 사람끼리 묶고, 묶음마다 팀장이 한 명씩 지명합니다.",
                            icon: <Layers className="w-5 h-5" />,
                          },
                        ]
                      : [{ ...mode, style: null as DraftStyleChoice }],
                  )
                  .map((mode) => {
                    const selected =
                      teamMode === mode.value &&
                      (mode.style === null || mode.style === draftStyle);
                    return (
                      <div
                        key={`${mode.value}-${mode.style ?? ""}`}
                        className={cn(
                          pickClass(selected),
                          "flex items-start gap-1 p-1.5",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setTeamMode(mode.value);
                            if (mode.style) setDraftStyle(mode.style);
                          }}
                          aria-pressed={selected}
                          className="flex min-w-0 flex-1 items-start gap-3 rounded-md p-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                        >
                          <span
                            className={cn(
                              "grid h-9 w-9 flex-none place-items-center rounded-lg",
                              selected
                                ? "bg-accent-primary text-accent-on"
                                : "bg-bg-elevated text-text-secondary",
                            )}
                          >
                            {mode.icon}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block font-bold text-text-primary">
                              {mode.label}
                            </span>
                            <span className="mt-0.5 block break-keep text-sm leading-5 text-text-secondary">
                              {mode.description}
                            </span>
                          </span>
                        </button>
                        {mode.style !== "TIER" && (
                          <TeamModeHelp mode={mode.value} />
                        )}
                      </div>
                    );
                  })}
              </div>
              {gameTitle === "LOL" && (
                <p className="mt-2 text-xs text-text-tertiary">
                  {modeLabel}: {START_CONDITION[teamMode]}
                </p>
              )}
            </div>

            {/* 더블 일리미네이션 옵션 (4/8팀 전용) */}
            {selectedPlayerOption?.supportsDE && (
              <OptionToggle
                id="double-elimination-label"
                icon={
                  <GitBranch className="h-5 w-5 shrink-0 text-accent-primary" />
                }
                title="더블 일리미네이션"
                description="진 팀도 패자조에서 한 번 더 싸웁니다 (경기 수가 늘어납니다)"
                checked={useDoubleElim}
                onChange={setUseDoubleElim}
              >
                {useDoubleElim && (
                  <p className="mt-2 text-xs text-accent-primary">
                    {selectedPlayerOption.teams === 4
                      ? "4팀: 승자조 3경기 + 패자조 2경기 + 그랜드파이널 1경기 = 6경기. 다전제 없이 단판으로 진행합니다."
                      : "8팀: 승자조 7경기 + 패자조 6경기 + 그랜드파이널 1경기 = 14경기. 다전제 없이 단판으로 진행합니다."}
                  </p>
                )}
              </OptionToggle>
            )}

            {/* 다전제 프리셋 — 더블 일리미네이션은 아직 단판만 지원한다 */}
            {gameTitle === "LOL" && !usesDoubleElim && (
              <SeriesPresetSelector
                teamCount={selectedPlayerOption?.teams ?? 0}
                value={seriesPreset}
                onChange={setSeriesPreset}
                wide
              />
            )}
          </>
        )}

        {step === 2 && (
          <>
            <h3 className="text-lg font-extrabold text-text-primary">
              세부 설정을 확인해 주세요
            </h3>

            {/* 경기 규칙(총 경기 수·킬내기 승부 방식·진행시간)은 원래 「기본」에 있었다.
                킬내기 승부 방식이 붙으면서 「기본」이 한 화면을 넘어 여기로 옮겼다. */}
            {gameTitle === "PUBG" && pubgGameMode !== "FREE_MATCH" && (
              <div>
                <span className={fieldLabel}>경기 규칙</span>
                <div className="grid gap-6 sm:grid-cols-2">
                  {pubgGameMode === "BATTLE_ROYALE" && (
                    <div>
                      <label
                        htmlFor="battleRoyaleRounds"
                        className={fieldLabel}
                      >
                        총 경기 수
                      </label>
                      <input
                        id="battleRoyaleRounds"
                        type="number"
                        min={1}
                        max={20}
                        className="w-full input"
                        value={battleRoyaleRounds}
                        onChange={(e) => setBattleRoyaleRounds(e.target.value)}
                        aria-invalid={!roundsValid}
                      />
                      {roundsValid ? (
                        <p className="mt-1 text-xs leading-5 text-text-tertiary">
                          {maxParticipants}명 · {maxParticipants / 4}팀이 탈락
                          없이 {parsedRounds}판 모두 참가합니다. 킬·순위 점수를
                          합산해 최종 순위를 정합니다.
                        </p>
                      ) : (
                        <p className="mt-1 text-xs leading-5 text-accent-danger">
                          {battleRoyaleRounds.trim() === ""
                            ? "총 경기 수를 입력해야 방을 만들 수 있습니다."
                            : "총 경기 수는 1~20 사이의 정수로 입력해주세요."}
                        </p>
                      )}
                    </div>
                  )}
                  {pubgGameMode === "KILL_MATCH" && (
                    <div className="sm:col-span-2">
                      <KillMatchWinRuleFields
                        rule={killMatchWinRule}
                        onRuleChange={setKillMatchWinRule}
                        target={killMatchTargetPoints}
                        onTargetChange={setKillMatchTargetPoints}
                        scores={killMatchScores}
                        onScoresChange={setKillMatchScores}
                      />
                    </div>
                  )}
                  {pubgGameMode === "KILL_MATCH" &&
                    killMatchUsesTime(killMatchWinRule) && (
                      <div>
                        <label
                          htmlFor="killMatchDurationMinutes"
                          className={fieldLabel}
                        >
                          {killMatchWinRule === "COOP" ? "벽킬내기" : "킬내기"}{" "}
                          진행시간
                        </label>
                        <DurationHmInput
                          id="killMatchDurationMinutes"
                          minutes={killMatchDurationMinutes}
                          onChange={setKillMatchDurationMinutes}
                          invalid={!durationValid}
                        />
                        {!durationValid && (
                          <p className="mt-1 text-xs leading-5 text-accent-danger">
                            진행시간은 10분~6시간 사이로 입력해주세요.
                          </p>
                        )}
                        <p className="mt-1 text-xs leading-5 text-text-tertiary">
                          제한시간 안에 시작한 경기는 종료 후에도 자동
                          집계합니다.
                        </p>
                      </div>
                    )}
                </div>
              </div>
            )}

            {/* 경매 드래프트 상세 설정 */}
            {teamMode === "AUCTION" && (
              <div>
                <span className={fieldLabel}>경매 설정</span>
                <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4">
                  <div>
                    <label
                      htmlFor="startingPoints"
                      className="mb-1 block text-xs text-text-secondary"
                    >
                      시작 포인트
                    </label>
                    <select
                      id="startingPoints"
                      value={startingPoints}
                      onChange={(e) =>
                        setStartingPoints(Number(e.target.value))
                      }
                      className="w-full input text-sm"
                    >
                      <option value={500}>500 포인트</option>
                      <option value={1000}>1,000 포인트</option>
                      <option value={1500}>1,500 포인트</option>
                      <option value={2000}>2,000 포인트</option>
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="minBidIncrement"
                      className="mb-1 block text-xs text-text-secondary"
                    >
                      최소 입찰 단위
                    </label>
                    <select
                      id="minBidIncrement"
                      value={minBidIncrement}
                      onChange={(e) =>
                        setMinBidIncrement(Number(e.target.value))
                      }
                      className="w-full input text-sm"
                    >
                      <option value={10}>10 포인트</option>
                      <option value={25}>25 포인트</option>
                      <option value={50}>50 포인트</option>
                      <option value={100}>100 포인트</option>
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="bidTimeLimit"
                      className="mb-1 block text-xs text-text-secondary"
                    >
                      입찰 제한 시간
                    </label>
                    <select
                      id="bidTimeLimit"
                      value={bidTimeLimit}
                      onChange={(e) => setBidTimeLimit(Number(e.target.value))}
                      className="w-full input text-sm"
                    >
                      <option value={15}>15초</option>
                      <option value={30}>30초</option>
                      <option value={45}>45초</option>
                      <option value={60}>60초</option>
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="auctionCaptainSelection"
                      className="mb-1 block text-xs text-text-secondary"
                    >
                      팀장 선정
                    </label>
                    <select
                      id="auctionCaptainSelection"
                      value={auctionCaptainSelection}
                      onChange={(e) =>
                        setAuctionCaptainSelection(
                          e.target.value as "TIER" | "MANUAL" | "VOLUNTEER",
                        )
                      }
                      className="w-full input text-sm"
                    >
                      <option value="TIER">자동 (점수 상위)</option>
                      <option value="MANUAL">방장 직접 지명</option>
                      <option value="VOLUNTEER">자원 모집</option>
                    </select>
                  </div>
                </div>
                <p className="mt-2 text-xs leading-5 text-text-tertiary">
                  시작 포인트는 팀장마다 선수 영입에 쓸 전체 예산입니다. 입찰이
                  들어오면 마감이 10초씩 늘어나고, 지금 시점 기준 최대 30초까지
                  늘어납니다.{" "}
                  {auctionCaptainSelection === "TIER" &&
                    "팀장은 고도화 점수 상위 순으로 자동 선정합니다."}
                  {auctionCaptainSelection === "MANUAL" &&
                    "경매 시작 전 방장이 참가자 중 팀장을 직접 지명합니다."}
                  {auctionCaptainSelection === "VOLUNTEER" &&
                    "경매 시작 때 30초 동안 팀장 자원자를 모집하고(방장이 일찍 마감 가능), 모자라면 점수 순으로 채웁니다."}
                </p>
              </div>
            )}

            {/* 스네이크 드래프트 상세 설정 */}
            {teamMode === "SNAKE_DRAFT" && (
              <div>
                <span className={fieldLabel}>
                  {draftStyle === "TIER"
                    ? "티어 드래프트 설정"
                    : "스네이크 드래프트 설정"}
                </span>
                <div
                  className={cn(
                    "grid gap-3",
                    draftStyle === "TIER" ? "grid-cols-1" : "grid-cols-2",
                  )}
                >
                  <div>
                    <label
                      htmlFor="captainSelection"
                      className="mb-1 block text-xs text-text-secondary"
                    >
                      팀장 선정
                    </label>
                    <select
                      id="captainSelection"
                      value={captainSelection}
                      onChange={(e) =>
                        setCaptainSelection(
                          e.target.value as
                            "RANDOM" | "TIER" | "MANUAL" | "VOLUNTEER",
                        )
                      }
                      className="w-full input text-sm"
                    >
                      <option value="RANDOM">랜덤 선정</option>
                      <option value="TIER">
                        {gameTitle === "PUBG"
                          ? "등록 점수 기준 (상위 N명)"
                          : "고도화 점수 기준 (상위 N명)"}
                      </option>
                      <option value="MANUAL">방장 직접 지명</option>
                      <option value="VOLUNTEER">자원 모집 (30초)</option>
                    </select>
                  </div>
                  {/* 티어 드래프트는 제한 시간이 없다 */}
                  <div className={draftStyle === "TIER" ? "hidden" : undefined}>
                    <label
                      htmlFor="pickTimeLimit"
                      className="mb-1 block text-xs text-text-secondary"
                    >
                      픽 제한 시간
                    </label>
                    <select
                      id="pickTimeLimit"
                      value={pickTimeLimit}
                      onChange={(e) => setPickTimeLimit(Number(e.target.value))}
                      className="w-full input text-sm"
                    >
                      <option value={30}>30초</option>
                      <option value={45}>45초</option>
                      <option value={60}>60초</option>
                      <option value={90}>90초</option>
                    </select>
                  </div>
                </div>
                <p className="mt-2 text-xs leading-5 text-text-tertiary">
                  {draftStyle === "TIER"
                    ? "남은 사람을 편성 점수순으로 팀 수만큼씩 묶습니다. 묶음마다 지명 순서가 한 칸씩 밀리고, 마지막 차례 팀장은 남은 한 명을 자동으로 받습니다. 제한 시간은 없습니다."
                    : "픽 제한 시간은 팀장이 한 명을 지명할 수 있는 시간입니다. 시간이 끝나면 그 순서는 서버가 처리합니다."}
                  {gameTitle === "PUBG" &&
                    " 점수가 없는 계정은 자동 선정 점수에서 제외됩니다."}
                </p>
              </div>
            )}

            {/* 방장 참여 방식·Discord 서버는 원래 「기본」에 있었다. 킬내기 승부 방식이
                붙으면서 「기본」이 한 화면을 넘어 스크롤이 생겨 여기로 옮겼다. */}
            <div className="grid gap-6 sm:grid-cols-2">
              {/* 방장 권한과 선수 참가 여부는 별개다. 중계·대회 운영자는 선수 슬롯을 차지하지 않는다. */}
              <div>
                <span className={fieldLabel}>방장 참여 방식</span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setHostAsSpectator(false)}
                    aria-pressed={!hostAsSpectator}
                    className={cn(pickClass(!hostAsSpectator), "px-3 py-2.5")}
                  >
                    <span className="flex items-center gap-1.5 whitespace-nowrap font-bold text-text-primary">
                      <Users className="h-4 w-4 text-accent-primary" />
                      선수로 참가
                    </span>
                    <span className="mt-0.5 block text-xs leading-5 text-text-secondary">
                      정원과 팀 편성에 들어갑니다
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setHostAsSpectator(true)}
                    aria-pressed={hostAsSpectator}
                    className={cn(pickClass(hostAsSpectator), "px-3 py-2.5")}
                  >
                    <span className="flex items-center gap-1.5 whitespace-nowrap font-bold text-text-primary">
                      <Eye className="h-4 w-4 text-accent-primary" />
                      운영자로 진행
                    </span>
                    <span className="mt-0.5 block text-xs leading-5 text-text-secondary">
                      선수 자리 없이 운영만 합니다
                    </span>
                  </button>
                </div>
                {hostAsSpectator && (
                  <p className="mt-2 text-xs text-accent-primary">
                    게임 계정 없이도 만들 수 있고, 시작·편성·결과 입력 권한은
                    그대로입니다.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="discordGuildId" className={fieldLabel}>
                  <Server className="mr-2 inline h-4 w-4" />
                  Discord 서버
                </label>
                <select
                  id="discordGuildId"
                  value={selectedDiscordGuildId}
                  onChange={(e) => setSelectedDiscordGuildId(e.target.value)}
                  className="w-full input"
                  disabled={isLoadingGuilds}
                >
                  <option value="">선택 안 함 (음성 채널 없음)</option>
                  {discordGuilds.map((guild) => (
                    <option key={guild.guildId} value={guild.guildId}>
                      {guild.guildName || `Discord 서버 (${guild.guildId})`}
                    </option>
                  ))}
                </select>
                {isLoadingGuilds ? (
                  <p className="mt-1 text-xs text-text-tertiary">
                    연동 서버 목록을 불러오는 중입니다.
                  </p>
                ) : guildLoadError ? (
                  <p className="mt-1 text-xs text-accent-danger">
                    {guildLoadError}
                  </p>
                ) : (
                  <p className="mt-2 text-xs leading-5 text-text-tertiary">
                    {selectedDiscordGuildId
                      ? "이 서버에 방 제목으로 대기실·팀 음성 채널이 생깁니다."
                      : "서버를 고르지 않으면 음성 채널이 만들어지지 않습니다."}
                    참가자는{" "}
                    <strong className="text-text-secondary">
                      대기실 음성에 들어와야 시작
                    </strong>
                    할 수 있고, 서버는 만든 뒤 바꿀 수 없습니다.
                  </p>
                )}
              </div>
            </div>
            <div>
              <span className={fieldLabel}>입장과 운영</span>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {canSoloTest && (
                  <OptionToggle
                    id="solo-test-label"
                    icon={
                      <FlaskConical
                        className={`h-5 w-5 shrink-0 ${soloTest ? "text-accent-gold" : "text-text-secondary"}`}
                      />
                    }
                    title="1인 테스트방 (관리자)"
                    description={`비공개·${playerOptions[0]?.value ?? 8}명으로 만들고 나머지를 봇으로 채웁니다. 내 판만 집계되고 랭킹에는 안 올라갑니다`}
                    checked={soloTest}
                    onChange={setSoloTest}
                  />
                )}
                <OptionToggle
                  id="private-room-label"
                  icon={
                    isPrivate ? (
                      <Lock className="h-5 w-5 shrink-0 text-accent-gold" />
                    ) : (
                      <Unlock className="h-5 w-5 shrink-0 text-text-secondary" />
                    )
                  }
                  title="비공개 방"
                  description="비밀번호를 아는 사람만 들어옵니다"
                  checked={isPrivate}
                  onChange={setIsPrivate}
                >
                  {isPrivate && (
                    <div className="mt-3">
                      <label
                        htmlFor="password"
                        className="mb-1 block text-xs text-text-secondary"
                      >
                        비밀번호 (4자 이상)
                      </label>
                      <input
                        type="password"
                        id="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="비밀번호를 입력하세요"
                        className="w-full input"
                        required={isPrivate}
                        minLength={4}
                      />
                    </div>
                  )}
                </OptionToggle>
                <OptionToggle
                  id="allow-spectators-label"
                  icon={
                    allowSpectators ? (
                      <Eye className="h-5 w-5 shrink-0 text-accent-success" />
                    ) : (
                      <EyeOff className="h-5 w-5 shrink-0 text-text-secondary" />
                    )
                  }
                  title="관전 허용"
                  description="정원과 별도로 관전자가 들어옵니다"
                  checked={allowSpectators}
                  onChange={setAllowSpectators}
                />
                <OptionToggle
                  id="close-on-host-leave-label"
                  icon={
                    <DoorOpen
                      className={cn(
                        "h-5 w-5 shrink-0",
                        closeOnHostLeave
                          ? "text-accent-warning"
                          : "text-text-secondary",
                      )}
                    />
                  }
                  title="방장 퇴장 시 해산"
                  description="대기실에서 방장이 나가면 방이 사라집니다"
                  checked={closeOnHostLeave}
                  onChange={setCloseOnHostLeave}
                />
                {/* 스트리머 모드 — 인증된 스트리머의 롤 방에서만 보인다 */}
                {canUseStreamerMode && (
                  <OptionToggle
                    id="streamer-mode-label"
                    icon={
                      <Radio
                        className={cn(
                          "h-5 w-5 shrink-0",
                          streamerMode
                            ? "text-accent-primary"
                            : "text-text-secondary",
                        )}
                      />
                    }
                    title="스트리머 모드"
                    description="경기 승패는 방장만 입력할 수 있습니다"
                    checked={streamerMode}
                    onChange={setStreamerMode}
                  />
                )}
              </div>
            </div>

            {/* 요약 — 만들기 전에 한 번 더 본다 */}
            <div className="rounded-lg bg-accent-primary/[0.07] px-4 py-3 text-sm leading-6 text-text-secondary">
              <span className="font-semibold text-text-primary">
                {name.trim() || "방 제목 없음"}
              </span>
              {", "}
              <span className="font-semibold text-text-primary">
                {selectedPlayerOption?.label}
              </span>{" "}
              {selectedPlayerOption?.description}
              {", "}
              <span className="font-semibold text-text-primary">
                {modeLabel}
              </span>
              {selectedPlayerOption?.supportsDE &&
                (useDoubleElim ? ", 더블 일리미네이션" : ", 싱글 일리미네이션")}
              {", "}
              <span
                className={
                  isPrivate ? "text-accent-gold" : "text-accent-success"
                }
              >
                {isPrivate ? "비공개" : "공개"}
              </span>
              {allowSpectators ? ", 관전 허용" : ", 관전 비허용"}
              {closeOnHostLeave && ", 방장 퇴장 시 해산"}
              {canUseStreamerMode && streamerMode && ", 스트리머 모드"}
              {hostAsSpectator ? ", 운영자 방장" : ", 선수 방장"}
              {", "}
              <span className="font-semibold text-text-primary">
                {selectedDiscordServerLabel}
              </span>
            </div>
          </>
        )}

        {/* 에러 메시지 (계정 연동 에러 시 안내 링크 포함) */}
        {errorMessage &&
          (() => {
            const isDiscordError = errorMessage.includes("DISCORD_NOT_LINKED");
            const isRiotError = errorMessage.includes("RIOT_NOT_LINKED");
            const isPubgError = errorMessage.includes("PUBG_NOT_LINKED");
            const displayMessage = errorMessage.includes("::")
              ? errorMessage.split("::")[1]
              : errorMessage;

            return (
              <div className="rounded-lg bg-accent-danger/10 p-4">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-accent-danger" />
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-accent-danger">
                      {displayMessage}
                    </p>
                    {/* 계정 연동 페이지로 안내 */}
                    {isDiscordError && (
                      <Link
                        href="/settings"
                        className="inline-block text-sm text-accent-primary hover:underline"
                      >
                        설정 페이지에서 Discord 연동하기
                      </Link>
                    )}
                    {isRiotError && (
                      <Link
                        href="/settings/game-accounts/lol"
                        className="inline-block text-sm text-accent-primary hover:underline"
                      >
                        Riot 계정 연동하기
                      </Link>
                    )}
                    {isPubgError && (
                      <Link
                        href="/settings/game-accounts/pubg"
                        className="inline-block text-sm text-accent-primary hover:underline"
                      >
                        PUBG 계정 등록하기
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}
      </div>

      {/*
        버튼 줄 — 창 아래에 붙는다. 창 본문(스크롤 칸)은 안쪽 여백이 16px 라, bottom-0 으로 붙이면
        그 여백만큼 버튼 줄 밑으로 내용이 비쳤다. 여백만큼 더 내려 붙이고(-bottom-4) 바탕을 불투명하게 둔다.
      */}
      <div className="sticky -bottom-4 z-10 -mx-4 -mb-4 flex items-center gap-3 border-t border-bg-tertiary bg-bg-secondary px-4 py-4">
        <button
          type="button"
          onClick={step === 0 ? onCancel : () => setStep(step - 1)}
          className="whitespace-nowrap rounded-lg bg-bg-tertiary px-5 py-2.5 font-semibold text-text-primary transition-colors hover:bg-bg-elevated"
          disabled={isLoading}
        >
          {step === 0 ? "취소" : "이전"}
        </button>
        {/* 지금까지 고른 것 — 폰에서는 자리가 없어 뺀다 */}
        <p className="hidden min-w-0 flex-1 truncate text-sm text-text-secondary sm:block">
          {step === LAST_STEP ? null : nameReady ? (
            <>
              <span className="font-semibold text-text-primary">
                {name.trim()}
              </span>
              {", "}
              {selectedPlayerOption?.label} {selectedPlayerOption?.description}
              {step > 0 && `, ${modeLabel}`}
            </>
          ) : (
            "방 제목을 적으면 다음으로 넘어갈 수 있습니다"
          )}
        </p>
        <button
          type="submit"
          className="ml-auto flex items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent-primary px-6 py-2.5 font-semibold text-accent-on transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
          disabled={isLoading || !stepReady}
        >
          {step < LAST_STEP ? (
            "다음"
          ) : isLoading ? (
            <>
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
              만드는 중...
            </>
          ) : (
            "방 만들기"
          )}
        </button>
      </div>
    </form>
  );
}
