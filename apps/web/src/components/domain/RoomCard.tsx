"use client";

import React from "react";
import { Card, CardContent, CardFooter, Badge } from "@/components/ui";
import { StreamerModeBadge } from "@/components/rooms/StreamerModeBadge";
import { cn, getRelativeTime } from "@/lib/utils";
import {
  ArrowRight,
  ArrowLeftRight,
  Eye,
  EyeOff,
  Gavel,
  ListOrdered,
  LockKeyhole,
  Scale,
  Server,
  Users,
} from "lucide-react";
import { PUBG_PLATFORM_LABELS, getPubgGameMode } from "@nexus/types";
import { getRoomEntry, roomModeLabel } from "./room-entry";

interface Room {
  id: string;
  name: string;
  hostId: string;
  hostName?: string;
  host?: { id: string; username: string; avatar?: string };
  maxParticipants: number;
  isPrivate: boolean;
  status:
    | "WAITING"
    | "IN_PROGRESS"
    | "COMPLETED"
    | "DRAFT"
    | "DRAFT_COMPLETED"
    | "TEAM_SELECTION"
    | "ROLE_SELECTION";
  teamMode: "AUCTION" | "SNAKE_DRAFT" | "AUTO_BALANCE" | "MANUAL_TEAM";
  createdAt: string;
  discordGuildId?: string | null;
  allowSpectators?: boolean;
  participants?: any[];
  /** 호스트가 방송 중이면 채워진다. 라이브 조회 실패 시에는 null이라 뱃지가 숨는다. */
  hostLive?: { platform: string; channelUrl: string } | null;
  /** 스트리머 모드 방 — 경기 승패를 방장만 입력한다 */
  streamerMode?: boolean;
  gameTitle?: "LOL" | "PUBG";
  pubgPlatform?: "STEAM" | "KAKAO" | null;
  pubgGameMode?: "KILL_MATCH" | "BATTLE_ROYALE" | "FREE_MATCH" | null;
  /** 킬내기 승부 방식 — COOP 이면 「벽킬내기」로 보여 준다 */
  killMatchWinRule?: string | null;
}

interface RoomCardProps {
  room: Room;
  currentUserId?: string;
  onClick?: () => void;
  className?: string;
}

/**
 * 호스트 방송 중 뱃지. 카드 클릭(방 입장)과 겹치지 않게 클릭을 가로채
 * 방송으로 보낸다.
 */
function HostLiveBadge({ channelUrl }: { channelUrl: string }) {
  return (
    <a
      href={channelUrl}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      title="호스트가 방송 중입니다"
      className="flex flex-shrink-0 items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white transition-opacity hover:opacity-80"
    >
      <span className="h-1 w-1 animate-pulse rounded-full bg-white" />
      LIVE
    </a>
  );
}

const getModeLabel = roomModeLabel;

const getStatusBadge = (status: string) => {
  switch (status) {
    case "WAITING":
      return <Badge variant="default">대기 중</Badge>;
    case "IN_PROGRESS":
      return <Badge variant="primary">진행 중</Badge>;
    case "COMPLETED":
      return <Badge variant="success">완료</Badge>;
    default:
      return <Badge variant="default">{status}</Badge>;
  }
};

/** 팀 구성 방식 아이콘 — 컴포넌트를 골라 돌려주지 않고 요소를 바로 만든다(그릴 때 정해지는 태그 경고 방지) */
const modeIcon = (mode: Room["teamMode"], className: string) => {
  switch (mode) {
    case "AUCTION":
      return <Gavel className={className} />;
    case "SNAKE_DRAFT":
      return <ListOrdered className={className} />;
    case "AUTO_BALANCE":
      return <Scale className={className} />;
    default:
      return <ArrowLeftRight className={className} />;
  }
};

export const RoomCard: React.FC<RoomCardProps> = ({
  room,
  currentUserId,
  onClick,
  className,
}) => {
  // 들어갈 수 있는지 판단은 데스크톱 앱 카드와 같이 쓴다(room-entry.ts)
  const {
    currentPlayers,
    isFull,
    isParticipant,
    canEnter,
    enterAs,
    occupancy,
  } = getRoomEntry(room, currentUserId);
  const canJoinAsPlayer = enterAs === "join";
  const canWatch = enterAs === "watch";

  return (
    <Card
      hoverable={canEnter}
      onClick={canEnter ? onClick : undefined}
      className={cn(
        "group relative flex h-full flex-col overflow-hidden rounded-2xl border-bg-tertiary/45 bg-bg-secondary p-0 shadow-[0_8px_24px_rgb(0_0_0/0.10)] transition-all duration-200",
        canEnter &&
          "hover:-translate-y-1 hover:border-accent-primary/30 hover:shadow-[0_18px_42px_rgb(0_0_0/0.20)]",
        !canEnter && "opacity-70 cursor-not-allowed",
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-accent-primary/50 to-transparent opacity-0 transition-opacity group-hover:opacity-100"
      />

      <CardContent className="flex-1 p-5 sm:p-6">
        {/* Header */}
        <div className="mb-6 flex items-start justify-between gap-5">
          <div className="flex min-w-0 items-start gap-3.5">
            <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-accent-primary/[0.09] text-accent-primary shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]">
              {modeIcon(room.teamMode, "h-4 w-4")}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-base font-bold tracking-[-0.02em] text-text-primary md:text-lg">
                  {room.name}
                </h3>
                {/* 스배/카배는 같이 플레이할 수 없어서 제목 옆에 항상 붙인다. */}
                {room.gameTitle === "PUBG" && room.pubgPlatform && (
                  <span className="flex-shrink-0 rounded-full bg-accent-primary/10 px-2 py-0.5 text-[10px] font-bold text-accent-primary">
                    {PUBG_PLATFORM_LABELS[room.pubgPlatform].short}
                  </span>
                )}
                {room.gameTitle === "PUBG" && room.pubgGameMode && (
                  <span className="flex-shrink-0 rounded-full bg-bg-elevated px-2 py-0.5 text-[10px] font-bold text-text-primary">
                    {room.killMatchWinRule === "COOP"
                      ? "벽킬내기"
                      : getPubgGameMode(room.pubgGameMode).label}
                  </span>
                )}
                {room.isPrivate && (
                  <LockKeyhole className="h-3.5 w-3.5 flex-shrink-0 text-accent-warning" />
                )}
                {room.hostLive && (
                  <HostLiveBadge channelUrl={room.hostLive.channelUrl} />
                )}
              </div>
              {/* 스트리머 모드 배지는 제목 줄이 아니라 여기 — 제목 줄에 LIVE 와 같이 서면
                  좁은 카드에서 방 제목이 「시...」로 잘렸다 */}
              <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
                {room.streamerMode && <StreamerModeBadge />}
                <p className="min-w-0 truncate text-xs text-text-tertiary">
                  {room.host?.username ||
                    room.hostName ||
                    `User ${room.hostId.slice(0, 8)}`}{" "}
                  방장 · {getRelativeTime(room.createdAt)}
                </p>
              </div>
            </div>
          </div>
          <div className="flex-shrink-0">{getStatusBadge(room.status)}</div>
        </div>

        {/* Room Info */}
        <div className="grid grid-cols-3 gap-3">
          {/*
            배그는 경기 모드가 1순위다. 킬내기와 배틀로얄은 정원도 진행도
            결과 처리도 다른 사실상 다른 경기라, 팀 편성 방식보다 먼저 눈에
            들어와야 한다. 팀 편성은 그 안에서 사람을 담는 방법이라 아래 줄로.
            롤은 경기 모드가 하나뿐이라 지금처럼 팀 편성이 이 칸을 쓴다.
          */}
          <div className="rounded-xl border border-bg-elevated/30 bg-bg-elevated/20 px-3.5 py-4">
            <p className="mb-2.5 text-[10px] font-semibold tracking-[0.1em] text-text-tertiary">
              MODE
            </p>
            {room.gameTitle === "PUBG" && room.pubgGameMode ? (
              <>
                <p className="truncate text-xs font-semibold text-text-primary">
                  {room.killMatchWinRule === "COOP"
                    ? "벽킬내기"
                    : getPubgGameMode(room.pubgGameMode).label}
                </p>
                <p className="mt-1 truncate text-[10px] text-text-tertiary">
                  {getModeLabel(room.teamMode)}
                </p>
              </>
            ) : (
              <p className="truncate text-xs font-semibold text-text-secondary">
                {getModeLabel(room.teamMode)}
              </p>
            )}
          </div>
          <div className="rounded-xl border border-bg-elevated/30 bg-bg-elevated/20 px-3.5 py-4">
            <div className="mb-2.5 flex items-center gap-1.5 text-text-tertiary">
              <Server className="h-3 w-3" />
              <p className="text-[10px] font-semibold tracking-[0.1em]">
                생성 서버
              </p>
            </div>
            <p className="truncate text-xs font-semibold text-text-secondary">
              {room.discordGuildId ? "Discord 서버" : "DROP.ing 서버"}
            </p>
          </div>
          <div className="rounded-xl border border-bg-elevated/30 bg-bg-elevated/20 px-3.5 py-4">
            <div className="mb-2.5 flex items-center gap-1.5 text-text-tertiary">
              {room.allowSpectators === false ? (
                <EyeOff className="h-3 w-3" />
              ) : (
                <Eye className="h-3 w-3" />
              )}
              <p className="text-[10px] font-semibold tracking-[0.1em]">
                관전 허용
              </p>
            </div>
            <p
              className={cn(
                "truncate text-xs font-semibold",
                room.allowSpectators === false
                  ? "text-text-tertiary"
                  : "text-accent-success",
              )}
            >
              {room.allowSpectators === false ? "비허용" : "허용"}
            </p>
          </div>
        </div>
      </CardContent>

      <CardFooter className="m-0 border-t border-bg-tertiary/35 bg-bg-primary/10 px-5 py-4 sm:px-6 sm:py-5">
        <div className="min-w-0">
          <div className="flex w-28 max-w-full items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-text-tertiary">
              <Users className="h-3 w-3" />
              <p className="text-[10px] font-semibold tracking-[0.1em]">
                참가 인원
              </p>
            </div>
            <span
              className={cn(
                "flex-none text-xs font-bold tabular-nums",
                isFull ? "text-accent-danger" : "text-accent-success",
              )}
            >
              {currentPlayers}/{room.maxParticipants}
            </span>
          </div>
          <div className="mt-2.5 h-1 w-28 max-w-full overflow-hidden rounded-full bg-bg-elevated">
            <div
              className={cn(
                "h-full rounded-full",
                isFull ? "bg-accent-danger" : "bg-accent-success",
              )}
              style={{ width: `${occupancy}%` }}
            />
          </div>
        </div>
        {!isParticipant && canJoinAsPlayer && (
          <div className="ml-auto flex items-center gap-1.5">
            <Users className="h-3.5 w-3.5 text-accent-primary" />
            <span className="text-xs font-semibold text-accent-primary">
              참가 가능
            </span>
            <ArrowRight className="h-3.5 w-3.5 text-accent-primary transition-transform group-hover:translate-x-1" />
          </div>
        )}
        {!isParticipant && canWatch && (
          <div className="ml-auto flex items-center gap-1.5">
            <Eye className="h-3.5 w-3.5 text-accent-primary" />
            <span className="text-xs font-semibold text-accent-primary">
              관전 가능
            </span>
            <ArrowRight className="h-3.5 w-3.5 text-accent-primary transition-transform group-hover:translate-x-1" />
          </div>
        )}
        {isParticipant && (
          <div className="ml-auto flex items-center gap-1.5">
            <span className="text-xs font-semibold text-accent-primary">
              재입장
            </span>
            <ArrowRight className="h-3.5 w-3.5 text-accent-primary transition-transform group-hover:translate-x-1" />
          </div>
        )}
      </CardFooter>
    </Card>
  );
};
