"use client";

import { DurationHmInput } from "@/components/rooms/DurationHmInput";
import { useEffect, useMemo, useState } from "react";
import { ConfirmModal, Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Label } from "@/components/ui/Label";
import { Switch } from "@/components/ui/Switch";
import {
  Users,
  Lock,
  Unlock,
  Gavel,
  ListOrdered,
  Trophy,
  Info,
  Eye,
  EyeOff,
  GitBranch,
  Scale,
  ArrowLeftRight,
  DoorOpen,
  Radio,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { userApi } from "@/lib/api-client";
import { useAuthStore } from "@/stores/auth-store";
import { RoomSettingsDto, useLobbyStore } from "@/stores/lobby-store";
import { SeriesPresetSelector } from "@/components/rooms/SeriesPresetSelector";
import {
  teamModeGuides,
  TeamModeHelp,
  type TeamMode,
} from "@/components/rooms/TeamModeHelp";
import {
  DEFAULT_PUBG_GAME_MODE,
  DEFAULT_SERIES_PRESET,
  isValidPubgRoomSize,
  normalizeSeriesPreset,
  teamCountForRoom,
  type SeriesPreset,
  type GameTitle,
  type PubgGameMode,
} from "@nexus/types";
import { killMatchSizeOptions, roomSizeOptions } from "@/lib/room-size-options";
import { useOpenCount } from "@/hooks/useOpenCount";
import type { KillMatchWinRule } from "@nexus/types";
import {
  KillMatchWinRuleFields,
  isValidKillMatchTarget,
  isValidKillMatchScores,
  killMatchScoreInputsOf,
  killMatchScorePayload,
  swapKillMatchDefaults,
} from "@/components/rooms/KillMatchWinRuleFields";

type TeamCaptainSelection = "RANDOM" | "TIER" | "MANUAL" | "VOLUNTEER";
type AuctionCaptainSelection = "TIER" | "MANUAL" | "VOLUNTEER";
type SnakeCaptainSelection = "RANDOM" | "TIER" | "MANUAL" | "VOLUNTEER";

interface RoomSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  room: {
    id: string;
    name: string;
    maxParticipants: number;
    isPrivate: boolean;
    teamMode: TeamMode;
    allowSpectators?: boolean;
    closeOnHostLeave?: boolean;
    /** 스트리머 모드 — 경기 승패를 방장만 입력한다 */
    streamerMode?: boolean;
    startingPoints?: number;
    minBidIncrement?: number;
    bidTimeLimit?: number;
    pickTimeLimit?: number;
    captainSelection?: TeamCaptainSelection;
    bracketFormat?: string;
    seriesPreset?: string | null;
    killMatchDurationMinutes?: number;
    killMatchWinRule?: KillMatchWinRule;
    killMatchTargetPoints?: number;
    killMatchKillPoints?: number | null;
    killMatchChickenPoints?: number | null;
    killMatchSanhokChickenPoints?: number | null;
    killMatchTop10Exempt?: boolean;
    killMatchDamagePoints?: boolean;
    battleRoyaleRounds?: number;
    /** 방이 속한 게임. 팀 인원·정원 선택지가 여기서 갈린다. */
    gameTitle?: GameTitle;
    /** 배그 방에서만 — 킬내기는 정원 선택지와 팀 수가 아예 다르다. */
    pubgGameMode?: PubgGameMode | null;
  };
}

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
    icon: <Gavel className="w-4 h-4" />,
  },
  {
    value: "SNAKE_DRAFT",
    label: "스네이크 드래프트",
    description: guides.SNAKE_DRAFT.summary,
    icon: <ListOrdered className="w-4 h-4" />,
  },
  {
    value: "AUTO_BALANCE",
    label: "자동 밸런스",
    description: guides.AUTO_BALANCE.summary,
    icon: <Scale className="w-4 h-4" />,
  },
  {
    value: "MANUAL_TEAM",
    label: "자유 팀 선택",
    description: guides.MANUAL_TEAM.summary,
    icon: <ArrowLeftRight className="w-4 h-4" />,
  },
];

const toAuctionCaptainSelection = (
  value?: TeamCaptainSelection,
): AuctionCaptainSelection =>
  value === "MANUAL" || value === "VOLUNTEER" || value === "TIER"
    ? value
    : "TIER";

const toSnakeCaptainSelection = (
  value?: TeamCaptainSelection,
): SnakeCaptainSelection => value ?? "RANDOM";

/** 팀장이 둘 이상 있어야 돌아가는 팀 구성 방식(경매·스네이크 드래프트) */
function needsTwoCaptains(mode: TeamMode): boolean {
  return mode === "AUCTION" || mode === "SNAKE_DRAFT";
}

function RoomSettingsModalInner({
  isOpen,
  onClose,
  room,
}: RoomSettingsModalProps) {
  const { updateRoomSettings } = useLobbyStore();
  // 팀 인원과 정원 선택지는 게임뿐 아니라 배그 모드에 따라서도 갈린다.
  // 배그는 모든 모드에서 4인 스쿼드를 구성한다.
  const gameTitle: GameTitle = room.gameTitle ?? "LOL";
  // 팀 구성 설명은 게임마다 다르다. 이 방의 게임 기준으로 고른다.
  const TEAM_MODES = buildTeamModes(teamModeGuides(gameTitle));
  // 팀 인원·팀 수 계산에는 방의 값을 그대로 쓴다. 없는 모드를 채워 넣으면
  // 모드가 비어 있는 배그 방의 팀 수가 조용히 달라진다
  // (모드 없음 → 4인 스쿼드, 킬내기로 채우면 → 정원의 절반이 한 팀).
  const pubgGameMode: PubgGameMode | null = room.pubgGameMode ?? null;
  // 정원 선택지만은 모드를 하나 골라야 만들 수 있다. `roomSizeOptions("PUBG")`
  // 는 모드 전체의 합집합이라 그대로 쓰면 배틀로얄 방에 킬내기 정원
  // (6·8·14·16)이 섞여 나오고, 고르면 서버가 되돌려보낸다.
  const playerOptions = useMemo(() => {
    if (gameTitle !== "PUBG") return roomSizeOptions(gameTitle);
    const mode = pubgGameMode ?? DEFAULT_PUBG_GAME_MODE;
    // 킬내기 8·12·16명, 벽킬내기 4·8·12·16명 (벽킬내기는 방을 만들 때 모드로 정해진다)
    // 벽킬내기 ↔ 킬내기는 설정 창에서 바꿀 수 없으니 방의 승부 방식을 그대로 쓴다
    if (mode === "KILL_MATCH")
      return killMatchSizeOptions(room.killMatchWinRule ?? undefined);
    return roomSizeOptions(gameTitle).filter((option) =>
      isValidPubgRoomSize(option.value, mode),
    );
  }, [gameTitle, pubgGameMode, room.killMatchWinRule]);
  // 매 렌더 새 객체가 되면 effect deps 에 못 넣는다. 값 두 개로 들고 다닌다.
  const teamShape = useMemo(
    () => ({ gameTitle, pubgGameMode }),
    [gameTitle, pubgGameMode],
  );

  // Basic settings
  const [name, setName] = useState(room.name);
  const [maxParticipants, setMaxParticipants] = useState(room.maxParticipants);
  const [isPrivate, setIsPrivate] = useState(room.isPrivate);
  const [password, setPassword] = useState("");
  // 한 스쿼드(4명, 벽킬내기)는 팀장이 하나라 경매·스네이크 드래프트를 못 쓴다.
  // 예전에 4명 + 경매로 만들어진 방도 있을 수 있으니 열 때부터 자동 밸런스로 맞춰 둔다
  // (방 값과 달라지므로 「바뀐 내용 있음」으로 잡혀 저장하면 고쳐진다).
  const [teamMode, setTeamMode] = useState<TeamMode>(
    gameTitle === "PUBG" &&
      room.maxParticipants === 4 &&
      needsTwoCaptains(room.teamMode)
      ? "AUTO_BALANCE"
      : room.teamMode,
  );
  const [allowSpectators, setAllowSpectators] = useState(
    room.allowSpectators ?? true,
  );
  const [closeOnHostLeave, setCloseOnHostLeave] = useState(
    room.closeOnHostLeave ?? false,
  );
  const [streamerMode, setStreamerMode] = useState(room.streamerMode ?? false);

  // 스트리머 모드 토글은 채널 인증을 마친 스트리머에게 보인다. 이미 켜진 방이면
  // 인증이 없어도 보여 준다 — 방장을 넘겨받은 사람이 끌 수 있어야 해서다.
  // 서버도 같은 규칙으로 막는다(room.service updateRoomSettings).
  const userId = useAuthStore((state) => state.user?.id);
  const streamerQuery = useQuery({
    queryKey: ["room-create", "my-streamer-verified", userId],
    enabled: !!userId && gameTitle === "LOL",
    staleTime: 5 * 60 * 1000,
    queryFn: async () =>
      (await userApi.getStreamerProfiles()).some(
        (profile) => profile.isActive !== false && !!profile.verifiedAt,
      ),
  });
  // 승패 버튼은 롤 대진표에만 있어서 롤 방에서만 보여 준다
  const showStreamerMode =
    gameTitle === "LOL" &&
    ((room.streamerMode ?? false) || streamerQuery.data === true);

  // Auction settings
  const [startingPoints, setStartingPoints] = useState(
    room.startingPoints ?? 1000,
  );
  const [minBidIncrement, setMinBidIncrement] = useState(
    room.minBidIncrement ?? 50,
  );
  const [bidTimeLimit, setBidTimeLimit] = useState(room.bidTimeLimit ?? 30);

  // Snake draft settings
  const [pickTimeLimit, setPickTimeLimit] = useState(room.pickTimeLimit ?? 60);
  const [snakeCaptainSelection, setSnakeCaptainSelection] =
    useState<SnakeCaptainSelection>(
      toSnakeCaptainSelection(room.captainSelection),
    );
  const [auctionCaptainSelection, setAuctionCaptainSelection] =
    useState<AuctionCaptainSelection>(
      toAuctionCaptainSelection(room.captainSelection),
    );

  // Bracket format
  const [useDoubleElim, setUseDoubleElim] = useState(
    room.bracketFormat === "DOUBLE_ELIMINATION",
  );
  // 다전제 프리셋 — 방 크기가 바뀌면 팀 수가 달라져 이전 선택이 무효일 수 있다.
  const [seriesPreset, setSeriesPreset] = useState<SeriesPreset>(
    normalizeSeriesPreset(
      room.seriesPreset,
      teamCountForRoom({ ...teamShape, maxParticipants: room.maxParticipants }),
    ),
  );

  const [isSubmitting, setIsSubmitting] = useState(false);
  /**
   * 진행시간·총 경기 수는 **문자열로** 들고 있는다.
   *
   * 숫자로 두고 `Number(값)` 을 그대로 받으면 칸을 비우는 순간 0이 되고,
   * 그 0이 저장까지 흘러간다. 숫자를 고치려면 한 번은 비워야 하므로
   * 빈 칸을 허용하고 저장할 때 막는다.
   */
  const [killMatchDurationMinutes, setKillMatchDurationMinutes] = useState(
    String(room.killMatchDurationMinutes ?? 60),
  );
  const [battleRoyaleRounds, setBattleRoyaleRounds] = useState(
    String(room.battleRoyaleRounds ?? 3),
  );
  const [killMatchWinRule, setKillMatchWinRule] = useState<KillMatchWinRule>(
    room.killMatchWinRule ?? "TARGET_OR_TIME",
  );
  const [killMatchTargetPoints, setKillMatchTargetPoints] = useState(
    String(room.killMatchTargetPoints ?? 20),
  );
  // 킬·치킨·사녹 치킨 점수 — 저장값(없으면 승부 방식 기본값)으로 채운다
  const [killMatchScores, setKillMatchScores] = useState(() =>
    killMatchScoreInputsOf(room),
  );
  const isKillMatchRoom = pubgGameMode === "KILL_MATCH";
  const scoresValid =
    !isKillMatchRoom || isValidKillMatchScores(killMatchScores);
  const targetNeeded = isKillMatchRoom && killMatchWinRule !== "TIME";
  const targetValid =
    !targetNeeded || isValidKillMatchTarget(killMatchTargetPoints);
  const pubgNumberInput = isKillMatchRoom
    ? killMatchDurationMinutes
    : battleRoyaleRounds;
  const pubgNumberRange = isKillMatchRoom
    ? { min: 10, max: 360, label: "진행시간은 10~360분" }
    : { min: 1, max: 20, label: "총 경기 수는 1~20판" };
  const parsedPubgNumber = Number(pubgNumberInput);
  const pubgNumberValid =
    pubgNumberInput.trim() !== "" &&
    Number.isInteger(parsedPubgNumber) &&
    parsedPubgNumber >= pubgNumberRange.min &&
    parsedPubgNumber <= pubgNumberRange.max;
  const [error, setError] = useState<string | null>(null);
  const [isCloseConfirmOpen, setIsCloseConfirmOpen] = useState(false);
  const selectedPlayerOption = playerOptions.find(
    (option) => option.value === maxParticipants,
  );
  const resetsManualTeamSetup =
    (room.teamMode === "MANUAL_TEAM" || teamMode === "MANUAL_TEAM") &&
    (room.teamMode !== teamMode || room.maxParticipants !== maxParticipants);
  const currentParticipantCount =
    (room as { participants?: unknown[] }).participants?.length ?? 0;
  const changesRosterCapacity =
    maxParticipants !== room.maxParticipants && currentParticipantCount > 0;
  const changesTeamFlow = teamMode !== room.teamMode;

  const isDirty =
    name !== room.name ||
    maxParticipants !== room.maxParticipants ||
    isPrivate !== room.isPrivate ||
    teamMode !== room.teamMode ||
    allowSpectators !== (room.allowSpectators ?? true) ||
    closeOnHostLeave !== (room.closeOnHostLeave ?? false) ||
    streamerMode !== (room.streamerMode ?? false) ||
    startingPoints !== (room.startingPoints ?? 1000) ||
    minBidIncrement !== (room.minBidIncrement ?? 50) ||
    bidTimeLimit !== (room.bidTimeLimit ?? 30) ||
    pickTimeLimit !== (room.pickTimeLimit ?? 60) ||
    auctionCaptainSelection !==
      toAuctionCaptainSelection(room.captainSelection) ||
    snakeCaptainSelection !== toSnakeCaptainSelection(room.captainSelection) ||
    useDoubleElim !== (room.bracketFormat === "DOUBLE_ELIMINATION") ||
    seriesPreset !==
      normalizeSeriesPreset(
        room.seriesPreset,
        teamCountForRoom({
          ...teamShape,
          maxParticipants: room.maxParticipants,
        }),
      ) ||
    password.length > 0 ||
    killMatchDurationMinutes !== String(room.killMatchDurationMinutes ?? 60) ||
    killMatchWinRule !== (room.killMatchWinRule ?? "TARGET_OR_TIME") ||
    killMatchTargetPoints !== String(room.killMatchTargetPoints ?? 20) ||
    JSON.stringify(killMatchScores) !==
      JSON.stringify(killMatchScoreInputsOf(room)) ||
    battleRoyaleRounds !== String(room.battleRoyaleRounds ?? 3);

  const requestClose = () => {
    if (isSubmitting) return;
    if (isDirty) {
      setIsCloseConfirmOpen(true);
      return;
    }
    onClose();
  };

  // 열 때마다 방의 현재 값으로 시작한다 — 창을 새로 만들어(useOpenCount key) useState 초기값이
  // 다시 적용된다. 예전엔 열림 효과에서 하나씩 setX 로 되돌렸다(set-state-in-effect).

  // 인원(=팀 수)이 바뀌면 고를 수 있는 프리셋 목록도 갈아끼워진다.
  const handleParticipantChange = (value: number) => {
    setMaxParticipants(value);
    // 한 스쿼드(4명) 방은 팀장이 하나라 경매·스네이크 드래프트를 못 쓴다 —
    // 방 만들기 폼과 같이 자동 밸런스로 되돌린다
    if (gameTitle === "PUBG" && value === 4 && needsTwoCaptains(teamMode))
      setTeamMode("AUTO_BALANCE");
    setSeriesPreset(
      normalizeSeriesPreset(
        seriesPreset,
        teamCountForRoom({ ...teamShape, maxParticipants: value }),
      ),
    );
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setError("방 제목을 입력해주세요.");
      return;
    }
    // 빈 칸을 그대로 둘 수 있게 했으므로 저장에서 막는다.
    if (gameTitle === "PUBG" && !pubgNumberValid) {
      setError(
        pubgNumberInput.trim() === ""
          ? `${isKillMatchRoom ? "진행시간" : "총 경기 수"}을 입력해야 저장할 수 있습니다.`
          : `${pubgNumberRange.label} 사이의 정수로 입력해주세요.`,
      );
      return;
    }
    if (!targetValid) {
      setError("목표 점수는 1~300 사이의 정수로 입력해주세요.");
      return;
    }
    if (!scoresValid) {
      setError("킬·치킨 점수는 0~100 사이의 정수로 입력해주세요.");
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      const settingsToUpdate: RoomSettingsDto = {
        name: name.trim(),
        maxParticipants,
        teamMode,
        allowSpectators,
        closeOnHostLeave,
        // 토글이 안 보이는 방(배그·비스트리머)은 값을 보내지 않는다
        ...(showStreamerMode ? { streamerMode } : {}),
        startingPoints,
        killMatchDurationMinutes: Number(killMatchDurationMinutes),
        ...(isKillMatchRoom
          ? {
              killMatchWinRule,
              ...killMatchScorePayload(killMatchScores),
              ...(targetNeeded
                ? { killMatchTargetPoints: Number(killMatchTargetPoints) }
                : {}),
            }
          : {}),
        battleRoyaleRounds: Number(battleRoyaleRounds),
        minBidIncrement,
        bidTimeLimit,
        pickTimeLimit,
        captainSelection:
          teamMode === "AUCTION"
            ? auctionCaptainSelection
            : teamMode === "SNAKE_DRAFT"
              ? snakeCaptainSelection
              : undefined,
        bracketFormat: selectedPlayerOption?.supportsDE
          ? useDoubleElim
            ? "DOUBLE_ELIMINATION"
            : "SINGLE_ELIMINATION"
          : undefined,
        // 더블 일리미네이션은 아직 다전제를 지원하지 않는다.
        seriesPreset:
          selectedPlayerOption?.supportsDE && useDoubleElim
            ? DEFAULT_SERIES_PRESET
            : seriesPreset,
      };

      if (isPrivate) {
        if (password) {
          settingsToUpdate.password = password;
        }
      } else {
        settingsToUpdate.password = null;
      }

      await updateRoomSettings(room.id, settingsToUpdate);
      setIsCloseConfirmOpen(false);
      onClose();
    } catch (err: any) {
      setError(
        err.response?.data?.message ||
          err.message ||
          "설정 저장에 실패했습니다.",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <Modal isOpen={isOpen} onClose={requestClose} title="방 설정" size="lg">
        <div className="space-y-6">
          {/* 기본 정보 */}
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
              <Info className="w-4 h-4" />
              기본 정보
            </h3>

            <div className="space-y-2">
              <Label htmlFor="name">방 제목</Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={50}
              />
              <p className="text-text-tertiary text-xs">{name.length}/50자</p>
            </div>
          </div>

          {/* 참가 인원 */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
              <Users className="w-4 h-4" />
              참가 인원
            </h3>
            <div className="grid grid-cols-3 gap-2">
              {playerOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => handleParticipantChange(option.value)}
                  className={`p-2 rounded-lg border-2 transition-all text-center ${
                    maxParticipants === option.value
                      ? "border-accent-primary bg-accent-primary/10"
                      : "border-bg-tertiary hover:border-bg-elevated bg-bg-tertiary/50"
                  }`}
                >
                  <div className="font-bold text-text-primary text-sm">
                    {option.label}
                  </div>
                  <div className="text-xs text-text-secondary">
                    {option.description}
                  </div>
                  <div className="text-xs text-accent-primary mt-1">
                    {option.format}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* 더블 일리미네이션 (4/8팀 전용) */}
          {selectedPlayerOption?.supportsDE && (
            <div className="p-3 bg-bg-tertiary/50 rounded-lg border border-bg-elevated">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-accent-primary" />
                  <div>
                    <div className="text-text-primary text-sm font-medium">
                      더블 일리미네이션
                    </div>
                    <div className="text-text-secondary text-xs">
                      패자도 패자조에서 재도전 가능 (총 경기 수 증가)
                    </div>
                  </div>
                </div>
                <Switch
                  checked={useDoubleElim}
                  onCheckedChange={setUseDoubleElim}
                  aria-label="더블 일리미네이션"
                />
              </div>
              {useDoubleElim && (
                <p className="text-xs text-accent-primary mt-2">
                  {selectedPlayerOption.teams === 4
                    ? "4팀 DE: 승자조(3경기) + 패자조(2경기) + 그랜드파이널(1경기) = 총 6경기"
                    : "8팀 DE: 승자조(7경기) + 패자조(6경기) + 그랜드파이널(1경기) = 총 14경기"}
                </p>
              )}
            </div>
          )}

          {/* 다전제 프리셋 — 더블 일리미네이션은 아직 단판만 지원한다 */}
          {gameTitle === "LOL" &&
            !(selectedPlayerOption?.supportsDE && useDoubleElim) && (
              <SeriesPresetSelector
                teamCount={selectedPlayerOption?.teams ?? 0}
                value={seriesPreset}
                onChange={setSeriesPreset}
              />
            )}

          {/* 킬내기 방 — 진행시간은 점수·목표 점수와 같은 줄 끝에 놓는다(방 만들기와 같은 모양) */}
          {gameTitle === "PUBG" && isKillMatchRoom && (
            <div>
              <KillMatchWinRuleFields
                rule={killMatchWinRule}
                onRuleChange={setKillMatchWinRule}
                target={killMatchTargetPoints}
                onTargetChange={setKillMatchTargetPoints}
                scores={killMatchScores}
                onScoresChange={setKillMatchScores}
                duration={
                  killMatchWinRule === "TARGET" ? undefined : (
                    <div>
                      <label
                        htmlFor="settingsKillMatchDuration"
                        className="mb-1 block whitespace-nowrap text-xs text-text-secondary"
                      >
                        진행시간
                      </label>
                      <DurationHmInput
                        id="settingsKillMatchDuration"
                        minutes={Number(killMatchDurationMinutes)}
                        onChange={(minutes) =>
                          setKillMatchDurationMinutes(String(minutes))
                        }
                        invalid={!pubgNumberValid}
                      />
                    </div>
                  )
                }
              />
              {killMatchWinRule !== "TARGET" && !pubgNumberValid && (
                <span className="mt-1 block text-xs leading-5 text-accent-danger">
                  진행시간은 10분~6시간 사이로 입력해주세요.
                </span>
              )}
            </div>
          )}
          {gameTitle === "PUBG" && !isKillMatchRoom && (
            <label className="block text-sm text-text-primary">
              총 경기 수
              <input
                type="number"
                className="input mt-2"
                min={pubgNumberRange.min}
                max={pubgNumberRange.max}
                value={pubgNumberInput}
                aria-invalid={!pubgNumberValid}
                onChange={(event) => setBattleRoyaleRounds(event.target.value)}
              />
              {!pubgNumberValid && (
                <span className="mt-2 block text-sm text-accent-danger">
                  {pubgNumberInput.trim() === ""
                    ? "값을 입력해야 저장할 수 있습니다."
                    : `${pubgNumberRange.label} 사이의 정수로 입력해주세요.`}
                </span>
              )}
            </label>
          )}

          {/* 팀 구성 방식 */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
              <Trophy className="w-4 h-4" />팀 구성 방식
            </h3>
            <div className="grid grid-cols-2 gap-2">
              {TEAM_MODES.filter(
                (mode) =>
                  // 한 스쿼드(4명)는 팀장이 하나라 경매·드래프트를 못 한다
                  !(
                    gameTitle === "PUBG" &&
                    maxParticipants === 4 &&
                    needsTwoCaptains(mode.value)
                  ),
              ).map((mode) => (
                <div
                  key={mode.value}
                  className={`flex min-w-0 items-start gap-0.5 rounded-lg border-2 p-1.5 transition-all ${
                    teamMode === mode.value
                      ? "border-accent-primary bg-accent-primary/10"
                      : "border-bg-tertiary hover:border-bg-elevated bg-bg-tertiary/50"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setTeamMode(mode.value)}
                    aria-pressed={teamMode === mode.value}
                    className="flex min-w-0 flex-1 items-start gap-2 rounded-md p-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                  >
                    <div
                      className={`p-1.5 rounded-lg ${teamMode === mode.value ? "bg-accent-primary text-accent-on" : "bg-bg-elevated text-text-secondary"}`}
                    >
                      {mode.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="font-semibold text-text-primary text-sm">
                        {mode.label}
                      </div>
                      <div className="text-xs text-text-secondary leading-snug">
                        {mode.description}
                      </div>
                    </div>
                  </button>
                  <TeamModeHelp mode={mode.value} compact />
                </div>
              ))}
            </div>
          </div>

          {/* 경매 드래프트 상세 설정 */}
          {teamMode === "AUCTION" && (
            <div className="p-4 bg-bg-tertiary/50 rounded-lg border border-bg-elevated space-y-4">
              <div className="flex items-center gap-2 text-text-primary font-semibold text-sm">
                <Gavel className="w-4 h-4" />
                경매 설정
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="settings-starting-points" className="text-xs">
                    시작 포인트
                  </Label>
                  <select
                    id="settings-starting-points"
                    value={startingPoints}
                    onChange={(e) => setStartingPoints(Number(e.target.value))}
                    className="mt-1 w-full input text-sm"
                  >
                    <option value={500}>500 포인트</option>
                    <option value={1000}>1,000 포인트</option>
                    <option value={1500}>1,500 포인트</option>
                    <option value={2000}>2,000 포인트</option>
                  </select>
                </div>
                <div>
                  <Label
                    htmlFor="settings-min-bid-increment"
                    className="text-xs"
                  >
                    최소 입찰 단위
                  </Label>
                  <select
                    id="settings-min-bid-increment"
                    value={minBidIncrement}
                    onChange={(e) => setMinBidIncrement(Number(e.target.value))}
                    className="mt-1 w-full input text-sm"
                  >
                    <option value={10}>10 포인트</option>
                    <option value={25}>25 포인트</option>
                    <option value={50}>50 포인트</option>
                    <option value={100}>100 포인트</option>
                  </select>
                </div>
              </div>

              <div>
                <Label htmlFor="settings-bid-time-limit" className="text-xs">
                  입찰 제한 시간
                </Label>
                <select
                  id="settings-bid-time-limit"
                  value={bidTimeLimit}
                  onChange={(e) => setBidTimeLimit(Number(e.target.value))}
                  className="mt-1 w-full input text-sm"
                >
                  <option value={15}>15초</option>
                  <option value={30}>30초</option>
                  <option value={45}>45초</option>
                  <option value={60}>60초</option>
                </select>
              </div>

              <div>
                <Label
                  htmlFor="settings-auction-captain-selection"
                  className="text-xs"
                >
                  팀장 선정 방식
                </Label>
                <select
                  id="settings-auction-captain-selection"
                  value={auctionCaptainSelection}
                  onChange={(e) =>
                    setAuctionCaptainSelection(
                      e.target.value as AuctionCaptainSelection,
                    )
                  }
                  className="mt-1 w-full input text-sm"
                >
                  <option value="TIER">자동 (MMR 기준 상위 N명)</option>
                  <option value="MANUAL">방장 직접 지명</option>
                  <option value="VOLUNTEER">자원 모집 (30초 타이머)</option>
                </select>
                {auctionCaptainSelection === "VOLUNTEER" && (
                  <p className="text-xs text-text-tertiary mt-1">
                    경매 시작 시 30초 동안 자원자를 모집합니다. 방장은 조기
                    마감할 수 있습니다.
                  </p>
                )}
                {auctionCaptainSelection === "MANUAL" && (
                  <p className="text-xs text-text-tertiary mt-1">
                    경매 시작 전 방장이 참가자 중 팀장을 직접 지명합니다.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* 스네이크 드래프트 상세 설정 */}
          {teamMode === "SNAKE_DRAFT" && (
            <div className="p-4 bg-bg-tertiary/50 rounded-lg border border-bg-elevated space-y-4">
              <div className="flex items-center gap-2 text-text-primary font-semibold text-sm">
                <ListOrdered className="w-4 h-4" />
                스네이크 드래프트 설정
              </div>

              <div>
                <Label
                  htmlFor="settings-snake-captain-selection"
                  className="text-xs"
                >
                  팀장 선정 방식
                </Label>
                <select
                  id="settings-snake-captain-selection"
                  value={snakeCaptainSelection}
                  onChange={(e) =>
                    setSnakeCaptainSelection(
                      e.target.value as SnakeCaptainSelection,
                    )
                  }
                  className="mt-1 w-full input text-sm"
                >
                  <option value="RANDOM">랜덤 선정</option>
                  <option value="TIER">티어 기반 (높은 티어 우선)</option>
                  <option value="MANUAL">방장 직접 지명</option>
                  <option value="VOLUNTEER">자원 모집 (30초 타이머)</option>
                </select>
                {snakeCaptainSelection === "VOLUNTEER" && (
                  <p className="text-xs text-text-tertiary mt-1">
                    드래프트 시작 시 30초 동안 자원자를 모집합니다. 모자란
                    자리는 점수 상위로 채웁니다.
                  </p>
                )}
                {snakeCaptainSelection === "MANUAL" && (
                  <p className="text-xs text-text-tertiary mt-1">
                    드래프트 시작 전 방장이 참가자 중 팀장을 직접 지명합니다.
                  </p>
                )}
              </div>

              <div>
                <Label htmlFor="settings-pick-time-limit" className="text-xs">
                  픽 제한 시간
                </Label>
                <select
                  id="settings-pick-time-limit"
                  value={pickTimeLimit}
                  onChange={(e) => setPickTimeLimit(Number(e.target.value))}
                  className="mt-1 w-full input text-sm"
                >
                  <option value={30}>30초</option>
                  <option value={45}>45초</option>
                  <option value={60}>60초</option>
                  <option value={90}>90초</option>
                </select>
              </div>
            </div>
          )}

          {/* 추가 설정 */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-text-primary">
              추가 설정
            </h3>

            {/* 폰에서는 한 줄에 하나 — 두 칸이면 이름이 「스트리머/모드」처럼 꺾인다 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* 비공개 설정 */}
              <div className="p-3 bg-bg-tertiary/50 rounded-lg border border-bg-elevated">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {isPrivate ? (
                      <Lock className="w-4 h-4 text-accent-gold" />
                    ) : (
                      <Unlock className="w-4 h-4 text-text-secondary" />
                    )}
                    <div>
                      <div className="text-text-primary font-medium text-sm">
                        비공개 방
                      </div>
                      <div className="text-text-secondary text-xs">
                        비밀번호 사용
                      </div>
                    </div>
                  </div>
                  <Switch checked={isPrivate} onCheckedChange={setIsPrivate} />
                </div>

                {isPrivate && (
                  <div className="mt-3">
                    <Input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="새 비밀번호 (변경 시에만)"
                      className="text-sm"
                    />
                  </div>
                )}
              </div>

              {/* 관전 허용 설정 */}
              <div className="p-3 bg-bg-tertiary/50 rounded-lg border border-bg-elevated">
                <div className="flex items-center justify-between h-full">
                  <div className="flex items-center gap-2">
                    {allowSpectators ? (
                      <Eye className="w-4 h-4 text-accent-success" />
                    ) : (
                      <EyeOff className="w-4 h-4 text-text-secondary" />
                    )}
                    <div>
                      <div className="text-text-primary font-medium text-sm">
                        관전 허용
                      </div>
                      <div className="text-text-secondary text-xs">
                        관전자 입장 가능
                      </div>
                    </div>
                  </div>
                  <Switch
                    checked={allowSpectators}
                    onCheckedChange={setAllowSpectators}
                  />
                </div>
              </div>

              {/* 방장 퇴장 시 해산 설정 */}
              <div className="p-3 bg-bg-tertiary/50 rounded-lg border border-bg-elevated">
                <div className="flex items-center justify-between h-full">
                  <div className="flex items-center gap-2">
                    <DoorOpen
                      className={`w-4 h-4 ${
                        closeOnHostLeave
                          ? "text-accent-warning"
                          : "text-text-secondary"
                      }`}
                    />
                    <div>
                      <div className="text-text-primary font-medium text-sm">
                        방장 퇴장 시 해산
                      </div>
                      <div className="text-text-secondary text-xs">
                        대기실에서 나가면 방 삭제
                      </div>
                    </div>
                  </div>
                  <Switch
                    checked={closeOnHostLeave}
                    onCheckedChange={setCloseOnHostLeave}
                  />
                </div>
              </div>

              {/* 스트리머 모드 — 인증된 스트리머의 롤 방(또는 이미 켜진 방)에서만 */}
              {showStreamerMode && (
                <div className="p-3 bg-bg-tertiary/50 rounded-lg border border-bg-elevated">
                  <div className="flex items-center justify-between h-full">
                    <div className="flex items-center gap-2">
                      <Radio
                        className={`w-4 h-4 ${
                          streamerMode
                            ? "text-accent-primary"
                            : "text-text-secondary"
                        }`}
                      />
                      <div>
                        <div className="text-text-primary font-medium text-sm">
                          스트리머 모드
                        </div>
                        <div className="text-text-secondary text-xs">
                          승패는 방장만 입력
                        </div>
                      </div>
                    </div>
                    <Switch
                      checked={streamerMode}
                      onCheckedChange={setStreamerMode}
                    />
                  </div>
                </div>
              )}
            </div>
            <p className="text-xs text-text-tertiary">
              Discord 음성 서버는 방 생성 시 선택한 서버를 유지합니다. 음성 채널
              변경은 Discord에서 직접 진행해주세요.
            </p>
          </div>

          {/* 요약 */}
          <div className="p-3 bg-accent-primary/5 rounded-lg border border-accent-primary/20">
            <div className="text-xs text-text-secondary">
              <span className="font-semibold text-text-primary">
                {selectedPlayerOption?.label ?? `${maxParticipants}명`}
              </span>
              {selectedPlayerOption && (
                <> ({selectedPlayerOption.description})</>
              )}
              {" • "}
              <span className="font-semibold text-text-primary">
                {TEAM_MODES.find((m) => m.value === teamMode)?.label}
              </span>
              {selectedPlayerOption?.supportsDE && (
                <>
                  {" • "}
                  <span
                    className={
                      useDoubleElim ? "text-accent-primary font-semibold" : ""
                    }
                  >
                    {useDoubleElim ? "더블 일리미네이션" : "싱글 일리미네이션"}
                  </span>
                </>
              )}
              {" • "}
              <span
                className={
                  isPrivate ? "text-accent-gold" : "text-accent-success"
                }
              >
                {isPrivate ? "비공개" : "공개"}
              </span>
              {" • "}
              <span>{allowSpectators ? "관전 허용" : "관전 비허용"}</span>
              {closeOnHostLeave && (
                <>
                  {" • "}
                  <span>방장 퇴장 시 해산</span>
                </>
              )}
              {showStreamerMode && streamerMode && (
                <>
                  {" • "}
                  <span className="whitespace-nowrap">스트리머 모드</span>
                </>
              )}
            </div>
          </div>

          {resetsManualTeamSetup && (
            <div className="p-3 bg-accent-warning/10 rounded-lg border border-accent-warning/30">
              <p className="text-sm font-medium text-accent-warning">
                저장하면 현재 팀 선택과 준비 상태가 초기화됩니다.
              </p>
              <p className="mt-1 text-xs text-text-secondary">
                자유 팀 선택 모드 또는 참가 인원이 바뀌면 새 팀 슬롯으로 다시
                편성해야 합니다.
              </p>
            </div>
          )}

          {(changesRosterCapacity || changesTeamFlow) &&
            !resetsManualTeamSetup && (
              <div className="rounded-lg border border-accent-warning/30 bg-accent-warning/10 p-3">
                <p className="text-sm font-medium text-accent-warning">
                  저장하면 현재 참가자 흐름에 영향을 줄 수 있습니다.
                </p>
                <p className="mt-1 text-xs text-text-secondary">
                  팀 구성 방식이나 참가 인원을 바꾸면 준비 상태·팀 배정·시작
                  조건을 다시 확인해야 합니다.
                  {changesRosterCapacity &&
                  currentParticipantCount > maxParticipants
                    ? ` 현재 참가자 ${currentParticipantCount}명이 새 정원 ${maxParticipants}명을 초과합니다.`
                    : ""}
                </p>
              </div>
            )}

          {error && (
            <div className="p-3 bg-accent-danger/10 border border-accent-danger/20 rounded-lg">
              <p className="text-accent-danger text-sm">{error}</p>
            </div>
          )}
        </div>

        <div className="sticky bottom-0 -mx-4 -mb-4 mt-4 flex justify-end gap-3 border-t border-bg-tertiary bg-bg-secondary/95 px-4 py-4 backdrop-blur-sm">
          <Button
            variant="outline"
            onClick={requestClose}
            disabled={isSubmitting}
          >
            취소
          </Button>
          <Button
            onClick={handleSave}
            isLoading={isSubmitting}
            loadingText="저장 중..."
          >
            저장
          </Button>
        </div>
      </Modal>
      <ConfirmModal
        isOpen={isCloseConfirmOpen}
        onClose={() => setIsCloseConfirmOpen(false)}
        onConfirm={() => {
          setIsCloseConfirmOpen(false);
          onClose();
        }}
        title="변경사항을 버릴까요?"
        message="저장하지 않은 방 설정 변경사항이 사라집니다."
        confirmText="버리고 닫기"
        cancelText="계속 편집"
        variant="warning"
      />
    </>
  );
}

/**
 * 열 때마다 새로 만든다 — 방의 최신 값으로 시작하고 지난번 입력이 남지 않게(useOpenCount key).
 * 닫을 때는 그대로 두어 닫힘 애니메이션이 산다.
 */
export function RoomSettingsModal(props: RoomSettingsModalProps) {
  const openCount = useOpenCount(props.isOpen);
  return <RoomSettingsModalInner key={openCount} {...props} />;
}
