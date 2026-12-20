"use client";

import Image from "next/image";
import { Crown, Users } from "lucide-react";
import { useState } from "react";
import { teamSizeForRoom } from "@nexus/types";
import { CompactParticipantCard } from "./CompactParticipantCard";
import {
  EmptyPortraitSlot,
  PORTRAIT_GRID_COLS,
  PortraitParticipantCard,
  portraitCardSize,
} from "./PortraitParticipantCard";
import { useCosmeticLoadouts } from "@/components/cosmetics/useCosmeticLoadouts";

/**
 * 대기석에 한 번에 그리는 인원.
 *
 * 롤은 10~40명이라 전부 펼쳐도 됐지만 배그는 64~100명이다.
 * 카드마다 호버 프로필 조회가 걸려 있어 전부 펼치면 스크롤만으로도 부하가 크다.
 */
const WAITING_LIST_CHUNK = 40;

interface LobbyParticipantsListProps {
  room: any;
  currentUser: any;
  currentUserParticipant: any;
  currentUserIsSpectator: boolean;
  players: any[];
  spectators: any[];
  emptySlots: number;
  isCurrentUserHost: boolean;
  friendUserIds: Set<string>;
  sentFriendIds: Set<string>;
  addingFriend: string | null;
  setHoveredPlayer: (
    value: { id: string; rect: DOMRect; participant: any } | null,
  ) => void;
  scheduleHoverClose: () => void;
  cancelHoverClose: () => void;
  handleAddFriend: (userId: string) => void;
  setKickTarget: (value: { id: string; username: string } | null) => void;
  toggleSpectator: (onError?: (message: string) => void) => void;
  selectTeam: (
    teamId: string | null,
    onError?: (message: string) => void,
    onSuccess?: () => void,
    targetUserId?: string,
  ) => void;
  addToast: (
    message: string,
    type: "success" | "error" | "info" | "warning",
  ) => void;
  /**
   * list: 예전 2열 목록 (모바일). 맨 위 전환 버튼·맨 아래 관전자 목록 포함.
   * cards: 데스크톱 초상화 카드. 전환 버튼·관전자는 LobbySpectatorStrip 이 맡아서 여기선 뺀다.
   */
  layout?: "list" | "cards";
}

export function LobbyParticipantsList({
  room,
  currentUser,
  currentUserParticipant,
  currentUserIsSpectator,
  players,
  spectators,
  emptySlots,
  isCurrentUserHost,
  friendUserIds,
  sentFriendIds,
  addingFriend,
  setHoveredPlayer,
  scheduleHoverClose,
  cancelHoverClose,
  handleAddFriend,
  setKickTarget,
  toggleSpectator,
  selectTeam,
  addToast,
  layout = "list",
}: LobbyParticipantsListProps) {
  const isCards = layout === "cards";
  const cardSize = portraitCardSize(room.maxParticipants);
  const [expandedWaiting, setExpandedWaiting] = useState(false);
  // 팀이 많으면(배그 16팀) 카드가 세로로 끝없이 늘어난다. 접었다 펼 수 있게 둔다.
  const [collapsedTeams, setCollapsedTeams] = useState<Set<string>>(
    () => new Set(),
  );
  const toggleTeam = (teamId: string) =>
    setCollapsedTeams((current) => {
      const next = new Set(current);
      if (next.has(teamId)) next.delete(teamId);
      else next.add(teamId);
      return next;
    });
  // 팀 정원은 게임마다 다르다 — 롤 5인, 배그는 기본 4인 스쿼드(킬내기는 방장이 2~4인 선택)
  // (킬내기 2~4스쿼드, 배틀로얄 8~25스쿼드).
  const teamSize = teamSizeForRoom({
    gameTitle: room.gameTitle,
    pubgGameMode: room.pubgGameMode,
    pubgSquadSize: room.pubgSquadSize,
    maxParticipants: room.maxParticipants,
  });
  const manualTeams = room.teamMode === "MANUAL_TEAM" ? (room.teams ?? []) : [];
  const isManualTeamMode = manualTeams.length > 0 && room.status === "WAITING";
  // 방장이 옮기려고 집은 참가자. 집은 뒤 팀 카드(또는 대기석)를 눌러 내려놓는다 —
  // 끌어다 놓기는 폰에서 쓰기 어려워 「집기 → 놓기」 두 번 누르기로 했다.
  const [movingUserId, setMovingUserId] = useState<string | null>(null);
  const movingPlayer =
    isManualTeamMode && isCurrentUserHost && movingUserId
      ? (players.find((player: any) => player.userId === movingUserId) ?? null)
      : null;
  const dropMovingPlayer = (teamId: string | null, teamName: string) => {
    if (!movingPlayer) return;
    selectTeam(
      teamId,
      (err) => addToast(err, "error"),
      () => {
        addToast(
          `${movingPlayer.username}님을 ${teamName}(으)로 옮겼습니다.`,
          "success",
        );
        setMovingUserId(null);
      },
      movingPlayer.userId,
    );
  };
  const waitingPlayers = isManualTeamMode
    ? players.filter((player: any) => !player.teamId)
    : players;
  // 참가자들이 장착한 카드 장식 — 초상화 카드에서만 그린다(큰 방의 작은 카드는 장식이 없다)
  const loadouts = useCosmeticLoadouts(
    layout === "cards" && !isManualTeamMode
      ? waitingPlayers.map((player: any) => player.userId)
      : [],
  );
  const participantCard = (participant: any) => (
    <CompactParticipantCard
      key={participant.id}
      p={participant}
      isCurrentUserHost={isCurrentUserHost}
      isSelf={participant.userId === currentUser?.id}
      isFriend={friendUserIds.has(participant.userId)}
      isSent={sentFriendIds.has(participant.userId)}
      addingFriend={addingFriend}
      setHoveredPlayer={setHoveredPlayer}
      scheduleHoverClose={scheduleHoverClose}
      cancelHoverClose={cancelHoverClose}
      handleAddFriend={handleAddFriend}
      setKickTarget={setKickTarget}
      cardRef={null}
      // 방장만, 직접 팀 선택 대기실에서만 「옮기기」가 보인다 (본인은 팀 카드 버튼으로 옮긴다)
      onMove={
        isManualTeamMode &&
        isCurrentUserHost &&
        participant.userId !== currentUser?.id
          ? () =>
              setMovingUserId((current) =>
                current === participant.userId ? null : participant.userId,
              )
          : undefined
      }
      isMoving={movingPlayer?.userId === participant.userId}
    />
  );

  return (
    <div>
      {/* 관전자 전환 버튼 — 카드 배치에선 운영·관전 띠에 있다 */}
      {!isCards &&
        (room.allowSpectators || isCurrentUserHost) &&
        room.status === "WAITING" &&
        currentUserParticipant && (
          <button
            onClick={() =>
              toggleSpectator((err) =>
                addToast(
                  err.includes("::") ? (err.split("::")[1] ?? err) : err,
                  "error",
                ),
              )
            }
            className={`w-full mb-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors border ${
              currentUserIsSpectator
                ? "border-accent-primary/30 bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/20"
                : "border-bg-tertiary bg-bg-tertiary/50 text-text-secondary hover:bg-bg-tertiary"
            }`}
          >
            {currentUserIsSpectator
              ? isCurrentUserHost
                ? "선수로 참여"
                : "플레이어로 전환"
              : isCurrentUserHost
                ? "운영자로 전환"
                : "관전자로 전환"}
          </button>
        )}

      {isManualTeamMode && (
        <div className="mb-4 rounded-xl border border-bg-tertiary bg-bg-tertiary/25 p-3">
          <div className="mb-3">
            <p className="text-sm font-semibold text-text-primary">팀 선택</p>
            <p className="text-xs text-text-tertiary">
              팀을 이동하면 준비가 해제됩니다. 선택한 팀 카드에서 「팀
              나가기」로 대기석으로 돌아올 수 있어요.
              {isCurrentUserHost &&
                " 방장은 참가자 옆 화살표를 눌러 다른 팀으로 옮길 수 있습니다."}
            </p>
          </div>
          {/* 방장이 참가자를 집은 동안 — 어디에 놓을지 안내하고 대기석·취소를 둔다 */}
          {movingPlayer && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-accent-primary/10 px-3 py-2">
              <p className="min-w-0 flex-1 break-keep text-xs font-medium text-accent-primary">
                {movingPlayer.username}님을 옮길 팀을 누르세요.
              </p>
              {movingPlayer.teamId && (
                <button
                  type="button"
                  onClick={() => dropMovingPlayer(null, "대기석")}
                  className="whitespace-nowrap rounded-md bg-bg-tertiary px-2 py-1 text-xs font-medium text-text-secondary hover:bg-bg-elevated"
                >
                  대기석으로
                </button>
              )}
              <button
                type="button"
                onClick={() => setMovingUserId(null)}
                className="whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-text-tertiary hover:text-text-primary"
              >
                취소
              </button>
            </div>
          )}
          {/* 팀이 많아지면 2열로는 카드가 세로로 끝없이 늘어난다(배그 16팀). */}
          <div
            className={
              manualTeams.length > 8
                ? "grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
                : manualTeams.length > 4
                  ? "grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
                  : "grid gap-2 sm:grid-cols-2"
            }
          >
            {manualTeams.map((team: any) => {
              const members = players.filter(
                (player: any) => player.teamId === team.id,
              );
              const selected = currentUserParticipant?.teamId === team.id;
              const full = members.length >= teamSize;
              // 준비한 채로 팀을 옮기거나 나가면 서버가 준비를 푼다.
              // 도움말·부제목 안내는 잘 안 읽혀서, 누르기 직전(버튼)과 직후(토스트)에 알린다.
              const willUnready = Boolean(currentUserParticipant?.isReady);
              return (
                <div
                  key={team.id}
                  className={`min-w-0 rounded-lg border p-2.5 ${
                    selected
                      ? "border-accent-primary bg-accent-primary/10"
                      : "border-bg-elevated bg-bg-secondary"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleTeam(team.id)}
                    className="mb-2 flex w-full items-center justify-between"
                    aria-expanded={!collapsedTeams.has(team.id)}
                  >
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-text-primary">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: team.color || "#64748b" }}
                      />
                      {team.name}
                    </span>
                    <span className="text-xs text-text-tertiary">
                      {members.length}/{teamSize}
                    </span>
                  </button>
                  {!collapsedTeams.has(team.id) && (
                    <div className="mb-2 grid gap-1.5">
                      {members.map(participantCard)}
                      {members.length === 0 && (
                        <div className="rounded-md border border-dashed border-bg-elevated/60 py-2 text-center text-xs text-text-muted">
                          비어 있음
                        </div>
                      )}
                    </div>
                  )}
                  {movingPlayer ? (
                    // 방장이 참가자를 집은 상태 — 이 팀에 내려놓는다
                    <button
                      type="button"
                      disabled={full || movingPlayer.teamId === team.id}
                      onClick={() => dropMovingPlayer(team.id, team.name)}
                      className="w-full rounded-md bg-accent-primary/15 px-2 py-1.5 text-xs font-medium text-accent-primary transition-colors hover:bg-accent-primary/25 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {movingPlayer.teamId === team.id
                        ? "지금 이 팀"
                        : full
                          ? "가득 참"
                          : "여기로 옮기기"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      // 선택된 팀이면 '팀 나가기'로 동작 → 이동/나가기 동선을 카드 한 곳에 통일
                      disabled={currentUserIsSpectator || (!selected && full)}
                      onClick={() =>
                        selected
                          ? selectTeam(
                              null,
                              (err) => addToast(err, "error"),
                              () =>
                                willUnready
                                  ? addToast(
                                      "대기석으로 이동해 준비가 해제됐습니다.",
                                      "warning",
                                    )
                                  : addToast(
                                      "대기석으로 이동했습니다.",
                                      "info",
                                    ),
                            )
                          : selectTeam(
                              team.id,
                              (err) => addToast(err, "error"),
                              () =>
                                willUnready
                                  ? addToast(
                                      `${team.name}으로 이동해 준비가 해제됐습니다. 다시 준비해주세요.`,
                                      "warning",
                                    )
                                  : addToast(
                                      `${team.name}을 선택했습니다. 준비 상태를 확인해주세요.`,
                                      "success",
                                    ),
                            )
                      }
                      className={`w-full rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        selected
                          ? "bg-accent-primary/15 text-accent-primary hover:bg-accent-primary/25"
                          : "bg-bg-tertiary text-text-secondary hover:bg-bg-elevated"
                      }`}
                    >
                      {selected
                        ? willUnready
                          ? "팀 나가기 · 준비 해제"
                          : "팀 나가기"
                        : full
                          ? "가득 참"
                          : willUnready
                            ? "이동 · 준비 해제"
                            : "이 팀으로 이동"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {isManualTeamMode && (
        <div className="mb-2 flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-text-primary">대기석</p>
            <p className="text-xs text-text-tertiary">
              아직 팀을 고르지 않았거나 팀을 바꾸려는 플레이어
            </p>
          </div>
          <span className="text-xs text-text-tertiary">
            {waitingPlayers.length}명
          </span>
        </div>
      )}

      {/* 데스크톱 초상화 카드 — 팀 선택 모드는 팀 박스 구조라 아래 목록을 그대로 쓴다 */}
      {isCards && !isManualTeamMode && (
        <div className={`grid gap-3 ${PORTRAIT_GRID_COLS[cardSize]}`}>
          {(expandedWaiting
            ? waitingPlayers
            : waitingPlayers.slice(0, WAITING_LIST_CHUNK)
          ).map((participant: any) => (
            <PortraitParticipantCard
              key={participant.id}
              p={participant}
              size={cardSize}
              isCurrentUserHost={isCurrentUserHost}
              isSelf={participant.userId === currentUser?.id}
              isFriend={friendUserIds.has(participant.userId)}
              isSent={sentFriendIds.has(participant.userId)}
              addingFriend={addingFriend}
              setHoveredPlayer={setHoveredPlayer}
              scheduleHoverClose={scheduleHoverClose}
              cancelHoverClose={cancelHoverClose}
              handleAddFriend={handleAddFriend}
              setKickTarget={setKickTarget}
              frameCode={loadouts[participant.userId]?.CARD_FRAME}
              avatarFrameCode={loadouts[participant.userId]?.AVATAR_FRAME}
              nameStyleCode={loadouts[participant.userId]?.NAME_STYLE}
              nameTint={loadouts[participant.userId]?.nameTint}
            />
          ))}
          {/* 빈 자리도 칸으로 — 단, 큰 방(xs)은 수십 칸이 되니 아래 한 줄로만 */}
          {cardSize !== "xs" &&
            Array.from({ length: emptySlots }, (_, i) => (
              <EmptyPortraitSlot
                key={`empty-${i}`}
                size={cardSize}
                index={waitingPlayers.length + i + 1}
              />
            ))}
        </div>
      )}

      {/* 플레이어 목록 또는 자유 팀 편성 대기석 */}
      {(!isCards || isManualTeamMode) && (
        <div
          className={
            // 방장은 카드마다 버튼이 셋(친구·옮기기·강퇴)이라 폰 2열에서는 이름이 다 가려진다
            isManualTeamMode && isCurrentUserHost
              ? "grid grid-cols-1 gap-1.5 sm:grid-cols-2"
              : "grid grid-cols-2 gap-1.5"
          }
        >
          {(expandedWaiting
            ? waitingPlayers
            : waitingPlayers.slice(0, WAITING_LIST_CHUNK)
          ).map(participantCard)}
        </div>
      )}
      {!expandedWaiting && waitingPlayers.length > WAITING_LIST_CHUNK && (
        <button
          type="button"
          onClick={() => setExpandedWaiting(true)}
          className="mt-2 w-full rounded-lg border border-dashed border-bg-elevated/60 py-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
        >
          {waitingPlayers.length - WAITING_LIST_CHUNK}명 더 보기
        </button>
      )}
      {isManualTeamMode && waitingPlayers.length === 0 && (
        <div className="mt-2 text-center py-2 rounded-lg border border-dashed border-bg-elevated/60 text-sm text-text-muted">
          대기석이 비어 있습니다
        </div>
      )}
      {!isManualTeamMode &&
        emptySlots > 0 &&
        (!isCards || cardSize === "xs") && (
          <div className="mt-2 text-center py-2 rounded-lg border border-dashed border-bg-elevated/60 text-sm text-text-muted">
            <Users className="h-4 w-4 inline mr-1.5 opacity-50" />
            {emptySlots}자리 남음
          </div>
        )}

      {/* 관전자 섹션 — 카드 배치에선 운영·관전 띠에 있다 */}
      {!isCards && spectators.length > 0 && (
        <div className="mt-4">
          <div className="flex items-center gap-2 mb-2">
            <span className="text-xs font-semibold text-text-muted uppercase tracking-wider">
              관전자
            </span>
            <span className="text-xs text-text-muted">
              {spectators.length}명
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {spectators.map((p: any) => (
              <div
                key={p.id}
                className="flex items-center gap-1.5 px-2.5 py-1.5 bg-bg-tertiary/50 rounded-lg text-sm text-text-secondary"
              >
                {p.avatar ? (
                  <Image
                    src={p.avatar}
                    alt=""
                    width={20}
                    height={20}
                    className="rounded-full"
                  />
                ) : (
                  <div className="w-5 h-5 rounded-full bg-bg-elevated flex items-center justify-center text-[10px] font-bold text-text-muted">
                    {p.username?.[0]?.toUpperCase()}
                  </div>
                )}
                <span className="truncate max-w-[80px]">{p.username}</span>
                {p.isHost && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-accent-gold/10 px-1.5 py-0.5 text-[10px] font-semibold text-accent-gold">
                    <Crown className="h-3 w-3" />
                    운영자
                  </span>
                )}
                {p.userId === currentUser?.id && (
                  <span className="text-[10px] text-accent-primary font-semibold">
                    (나)
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
