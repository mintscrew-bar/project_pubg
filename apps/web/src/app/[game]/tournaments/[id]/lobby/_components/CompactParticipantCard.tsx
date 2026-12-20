"use client";

import { useRef } from "react";
import Image from "next/image";
import {
  ArrowLeftRight,
  Crown,
  UserMinus,
  UserPlus,
  Volume2,
  VolumeX,
} from "lucide-react";
import { TierBadge } from "@/components/domain/TierBadge";
import { PositionIcon } from "./icons";
import { getRoleTier } from "@/lib/role-tier";

/* ─── Compact Participant Card (for large rooms) ─── */
export function CompactParticipantCard({
  p,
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
  cardRef: _,
  // 방장의 팀원 옮기기 — 직접 팀 선택 대기실에서만 넘어온다
  onMove,
  isMoving = false,
}: any) {
  const riot = p.riotAccount;
  const pubg = p.pubgAccount;
  const mainRole = riot?.mainRole || null;
  const displayTier = getRoleTier(riot, mainRole);
  const compactRef = useRef<HTMLDivElement>(null);

  const handleMouseEnter = () => {
    cancelHoverClose?.();
    if (compactRef.current) {
      setHoveredPlayer({
        id: p.userId ?? p.id,
        rect: compactRef.current.getBoundingClientRect(),
        participant: p,
      });
    }
  };

  return (
    <div
      ref={compactRef}
      className={`group relative flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 transition-colors ${
        // 방장이 집은 참가자는 바탕색으로 짚어준다
        isMoving
          ? "bg-accent-primary/15"
          : "bg-bg-tertiary hover:bg-bg-elevated"
      }`}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={scheduleHoverClose ?? (() => setHoveredPlayer(null))}
    >
      {/* 준비 완료 — 왼쪽 초록 띠. 공간을 안 먹고 레이아웃 밀림이 없으며,
          대형 방에서도 띠 없는 카드(미준비)가 바로 짚인다 */}
      {p.isReady && (
        <span
          title="준비 완료"
          className="absolute inset-y-0 left-0 w-[3px] rounded-l-lg bg-accent-success"
        />
      )}
      {/* Avatar */}
      <div className="relative w-7 h-7 rounded-full bg-bg-elevated overflow-hidden flex-shrink-0">
        <Image
          src={p.avatar || "/images/placeholders/non-avatar-64.png"}
          alt={p.username}
          fill
          className="object-cover"
          unoptimized
        />
      </div>

      {/* Name + tier + position */}
      <div className="flex flex-col min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1">
          {p.isHost && (
            <Crown className="h-3 w-3 text-accent-gold flex-shrink-0" />
          )}
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-primary">
            {riot ? riot.gameName : pubg ? pubg.playerName : p.username}
          </span>
          {riot?.tier && (
            <span
              className="flex-shrink-0"
              title={displayTier ? "주 포지션 티어" : "솔로랭크 티어"}
            >
              <TierBadge
                tier={displayTier?.tier || riot.tier}
                rank={displayTier?.rank || riot.rank || undefined}
                size="sm"
                showIcon={false}
              />
            </span>
          )}
          {pubg && (
            <span className="flex-shrink-0 rounded bg-accent-primary/10 px-1 py-0.5 text-[9px] font-bold text-accent-primary">
              {pubg.lastMatchShard === "STEAM"
                ? "스배"
                : pubg.lastMatchShard === "KAKAO"
                  ? "카배"
                  : "미확인"}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {mainRole && (
            <PositionIcon position={mainRole} className="!w-3 !h-3" />
          )}
          {riot && (
            <span className="text-[10px] text-text-tertiary truncate">
              {p.username}
            </span>
          )}
          {pubg && (
            <span className="truncate text-[10px] text-text-tertiary">
              미검증
              {pubg.nexusTier ? ` · NEXUS ${pubg.nexusTier}` : ""}
              {pubg.rankedAvgDamage != null
                ? ` · 평딜 ${Math.round(pubg.rankedAvgDamage)}`
                : ""}
            </span>
          )}
        </div>
      </div>

      {/* 상태 표시(음성)를 먼저, 액션 버튼(친추·강퇴)을 뒤에 모은다 */}
      <div className="flex items-center gap-1 flex-shrink-0">
        {/* Discord 음성채널 참가 상태 뱃지 (inVoice가 정의된 경우만 표시) */}
        {p.inVoice !== undefined &&
          (p.inVoice ? (
            <span title="음성채널 참가 중" className="flex items-center">
              <Volume2 className="h-4 w-4 text-green-400 flex-shrink-0" />
            </span>
          ) : (
            <span title="음성채널 미참가" className="flex items-center">
              <VolumeX className="h-4 w-4 text-text-tertiary/50 flex-shrink-0" />
            </span>
          ))}
        {!isSelf && !isFriend && !isSent && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              handleAddFriend(p.userId);
            }}
            disabled={addingFriend === p.userId}
            className="opacity-60 group-hover:opacity-100 p-1.5 text-accent-primary hover:text-accent-hover hover:bg-accent-primary/10 rounded transition-all disabled:opacity-30"
            title="친구 추가"
          >
            <UserPlus className="h-4 w-4" />
          </button>
        )}
        {onMove && (
          <button
            type="button"
            onClick={onMove}
            aria-pressed={isMoving}
            className={`rounded p-1.5 transition-all ${
              isMoving
                ? "bg-accent-primary/20 text-accent-primary"
                : "text-text-secondary opacity-60 hover:bg-bg-elevated hover:text-text-primary group-hover:opacity-100"
            }`}
            title={isMoving ? "옮기기 취소" : "다른 팀으로 옮기기"}
          >
            <ArrowLeftRight className="h-4 w-4" />
          </button>
        )}
        {isCurrentUserHost && !isSelf && (
          <button
            onClick={() => setKickTarget({ id: p.id, username: p.username })}
            className="opacity-60 group-hover:opacity-100 p-1.5 text-accent-danger hover:text-accent-danger/80 hover:bg-accent-danger/10 rounded transition-all"
            title="강퇴"
          >
            <UserMinus className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
