"use client";

/**
 * 팀장 선정 단계 화면 (방장 지명 · 자원 모집).
 *
 * 경매 화면 안에 통째로 들어 있던 것을 스네이크 드래프트와 같이 쓰려고 떼어 냈다.
 * 서버가 보내는 단계 정보(`phase`)만 그리고, 지원·마감·지명은 부모가 넘긴 콜백으로 보낸다.
 *
 * 배그 방은 롤 티어·MMR 대신 배그 닉네임과 NEXUS 편성 점수로 보여 준다 —
 * 전에는 배그 방에서도 "MMR 자동 선정" 같은 롤 문구가 나왔다.
 */

import { useEffect, useState } from "react";
import { Check, Hand, Users } from "lucide-react";
import { Button, Card, CardContent } from "@/components/ui";
import { TeamModeHelp } from "@/components/rooms/TeamModeHelp";
import { cn } from "@/lib/utils";

/** 단계 화면에 쓰는 참가자 한 명. 롤은 tier/rank, 배그는 pubgName/nexusTier 가 온다. */
export interface CaptainCandidate {
  id: string;
  username: string;
  tier?: string | null;
  rank?: string | null;
  mmr?: number | null;
  pubgName?: string | null;
  nexusTier?: string | null;
}

export interface CaptainSelectionPhaseView {
  /** "MANUAL" | "VOLUNTEER" (경매 스토어 타입에는 TIER 도 들어 있어 string 으로 받는다) */
  mode: string;
  requiredCount: number;
  volunteers: string[];
  timerEnd: number | null;
  participants: CaptainCandidate[];
  hostId: string;
}

interface CaptainSelectionPanelProps {
  phase: CaptainSelectionPhaseView;
  currentUserId: string | null | undefined;
  isHost: boolean;
  /** 제목 옆 도움말에 쓸 팀 구성 방식 */
  teamMode: "AUCTION" | "SNAKE_DRAFT";
  /** "PUBG" 면 편성 점수 문구를 쓴다 */
  gameTitle?: string | null;
  onVolunteer: () => void;
  onFinalize: (selected?: string[]) => void;
  onSelectManual: (userIds: string[]) => void;
}

export function CaptainSelectionPanel({
  phase,
  currentUserId,
  isHost,
  teamMode,
  gameTitle,
  onVolunteer,
  onFinalize,
  onSelectManual,
}: CaptainSelectionPanelProps) {
  const isPubg = gameTitle === "PUBG";
  // 자동으로 채울 때 기준이 되는 점수 이름
  const scoreName = isPubg ? "편성 점수" : "MMR";

  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [volunteerTimer, setVolunteerTimer] = useState(0);

  // 자원 마감까지 남은 초 (표시용. 실제 마감은 서버 타이머가 한다)
  useEffect(() => {
    if (!phase.timerEnd) return;
    const tick = () =>
      setVolunteerTimer(
        Math.max(0, Math.floor((phase.timerEnd! - Date.now()) / 1000)),
      );
    tick();
    const interval = setInterval(tick, 200);
    return () => clearInterval(interval);
  }, [phase.timerEnd]);

  const { mode, requiredCount, volunteers } = phase;
  // 자원을 취소한 사람은 방장이 골라 둔 목록에서도 빠진 것으로 본다
  const selectedCaptains =
    mode === "VOLUNTEER"
      ? pickedIds.filter((id) => volunteers.includes(id))
      : pickedIds;
  const participants = phase.participants ?? [];

  /** 이름 아래 한 줄: 롤은 "티어 랭크 · MMR", 배그는 "배그 닉네임 · N티어" */
  const detailLine = (p: CaptainCandidate, withScore = false) => {
    if (p.tier) {
      return withScore && p.mmr != null
        ? `${p.tier} ${p.rank ?? ""} · MMR ${p.mmr}`
        : `${p.tier} ${p.rank ?? ""}`;
    }
    if (isPubg) {
      const parts = [
        p.pubgName,
        p.nexusTier ? `${p.nexusTier}티어` : "등급 산정 전",
      ].filter(Boolean);
      return parts.join(" · ");
    }
    return null;
  };

  const toggleSelected = (id: string) =>
    setPickedIds(
      selectedCaptains.includes(id)
        ? selectedCaptains.filter((x) => x !== id)
        : selectedCaptains.length < requiredCount
          ? [...selectedCaptains, id]
          : selectedCaptains,
    );

  const isVolunteer = volunteers.includes(currentUserId ?? "");
  const tooManyVolunteers = volunteers.length > requiredCount;
  const meParticipant = participants.find((p) => p.id === currentUserId);
  const volunteerParticipants = participants.filter((p) =>
    volunteers.includes(p.id),
  );
  const otherWaitingParticipants = participants.filter(
    (p) => p.id !== currentUserId && !volunteers.includes(p.id),
  );
  const selectedCaptainSummary = participants
    .filter((p) => selectedCaptains.includes(p.id))
    .map((p) => p.username)
    .join(", ");
  const volunteerConfirmSummary = volunteerParticipants
    .slice(0, requiredCount)
    .map((p) => p.username)
    .join(", ");
  const captainFooterSummary =
    mode === "MANUAL" || tooManyVolunteers
      ? selectedCaptainSummary
        ? `확정 대상: ${selectedCaptainSummary}`
        : `${requiredCount}명을 선택해야 확정할 수 있습니다.`
      : volunteers.length === 0
        ? `지원자 없이 ${scoreName} 상위 참가자로 자동 선정합니다.`
        : volunteers.length < requiredCount
          ? `현재 지원: ${volunteerConfirmSummary} · 부족분은 ${scoreName}로 자동 선정`
          : `확정 대상: ${volunteerConfirmSummary}`;
  const progressPct = Math.min(100, (volunteers.length / requiredCount) * 100);
  // 자원자가 모자라면 서버가 점수 상위로 채운다
  const willBeFilledByScore =
    !tooManyVolunteers && volunteers.length < requiredCount;

  return (
    <div className="flex-grow min-h-0 p-4 md:p-8">
      <div className="container mx-auto flex h-[calc(100vh-6rem)] max-w-4xl min-h-[520px] flex-col">
        {/* 헤더 */}
        <div className="mb-4 flex-shrink-0 text-center">
          <h1 className="mb-1 flex items-center justify-center gap-2 text-2xl font-bold text-text-primary">
            팀장 선정
            <TeamModeHelp mode={teamMode} compact />
          </h1>
          {mode === "VOLUNTEER" && (
            <p className="text-text-secondary">
              필요 팀장{" "}
              <span className="font-bold text-accent-primary">
                {requiredCount}명
              </span>
              {phase.timerEnd && (
                <span className="ml-3 text-accent-warning font-mono text-lg">
                  {volunteerTimer}초
                </span>
              )}
            </p>
          )}
          {mode === "MANUAL" && (
            <p className="text-text-secondary">
              {isHost ? (
                <>
                  참가자 중{" "}
                  <span className="font-bold text-accent-primary">
                    {requiredCount}명
                  </span>
                  의 팀장을 선택해주세요
                </>
              ) : (
                <>
                  방장이{" "}
                  <span className="font-bold text-accent-primary">
                    {requiredCount}명
                  </span>
                  의 팀장을 선택하고 있습니다
                </>
              )}
            </p>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1 pb-4">
          {/* ─── 자원 모집 ─── */}
          {mode === "VOLUNTEER" && (
            <>
              {/* 1) 내 카드 — 지원/취소 버튼 */}
              {meParticipant && (
                <Card className="mb-4 p-0">
                  <CardContent className="p-3 sm:p-5">
                    <div className="flex items-center gap-4 mb-4">
                      <div
                        className={cn(
                          "w-12 h-12 rounded-full flex items-center justify-center text-base font-bold flex-shrink-0 transition-colors",
                          isVolunteer
                            ? "bg-accent-primary text-accent-on"
                            : "bg-bg-elevated text-text-primary",
                        )}
                      >
                        {meParticipant.username[0]?.toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-text-primary truncate">
                          {meParticipant.username}
                        </div>
                        {detailLine(meParticipant, true) && (
                          <div className="text-xs text-text-tertiary truncate">
                            {detailLine(meParticipant, true)}
                          </div>
                        )}
                        <div
                          className={cn(
                            "mt-1 text-xs font-medium",
                            isVolunteer
                              ? "text-accent-success"
                              : "text-text-tertiary",
                          )}
                        >
                          {isVolunteer
                            ? "✓ 팀장 지원 완료"
                            : "아직 지원하지 않음"}
                        </div>
                      </div>
                    </div>
                    <Button
                      onClick={onVolunteer}
                      variant={isVolunteer ? "secondary" : "primary"}
                      className="w-full"
                      size="lg"
                    >
                      {isVolunteer ? (
                        "지원 취소"
                      ) : (
                        <>
                          <Hand className="w-4 h-4 mr-2" />
                          팀장 지원하기
                        </>
                      )}
                    </Button>
                  </CardContent>
                </Card>
              )}

              {/* 2) 자원자 현황 — 넘치면 방장이 여기서 고른다 */}
              <Card className="mb-4 p-0">
                <CardContent className="p-3 sm:p-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-semibold text-text-primary">
                      자원자 현황
                    </span>
                    <span
                      className={cn(
                        "text-sm font-bold tabular-nums",
                        tooManyVolunteers
                          ? "text-accent-warning"
                          : "text-accent-primary",
                      )}
                    >
                      {volunteers.length}/{requiredCount}명
                    </span>
                  </div>
                  <div className="h-1.5 bg-bg-tertiary rounded-full overflow-hidden mb-3">
                    <div
                      className={cn(
                        "h-full transition-all",
                        tooManyVolunteers
                          ? "bg-accent-warning"
                          : "bg-accent-primary",
                      )}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  {volunteerParticipants.length === 0 ? (
                    <p className="text-xs text-text-tertiary text-center py-2">
                      아직 자원한 사람이 없습니다.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {volunteerParticipants.map((p) => {
                        const isSelected =
                          tooManyVolunteers && selectedCaptains.includes(p.id);
                        const canHostSelect = tooManyVolunteers && isHost;
                        return (
                          <div
                            key={p.id}
                            className={cn(
                              "m-keep-border flex items-center gap-2.5 p-2 rounded-lg border transition-all",
                              canHostSelect
                                ? "cursor-pointer hover:border-accent-primary/50"
                                : "cursor-default",
                              isSelected
                                ? "border-accent-primary bg-accent-primary/10"
                                : "border-bg-tertiary bg-bg-secondary",
                            )}
                            onClick={() =>
                              canHostSelect && toggleSelected(p.id)
                            }
                          >
                            <div className="w-7 h-7 rounded-full bg-accent-primary/20 text-accent-primary flex items-center justify-center text-xs font-bold flex-shrink-0">
                              {p.username[0]?.toUpperCase()}
                            </div>
                            <div className="flex-1 min-w-0">
                              <span className="text-sm font-medium text-text-primary truncate block">
                                {p.username}
                              </span>
                              {detailLine(p) && (
                                <span className="text-[11px] text-text-tertiary truncate block">
                                  {detailLine(p)}
                                </span>
                              )}
                            </div>
                            {isSelected && (
                              <Check className="w-4 h-4 text-accent-primary flex-shrink-0" />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {tooManyVolunteers && (
                    <p className="text-xs text-accent-warning mt-3 text-center">
                      {isHost
                        ? `자원자가 초과되었습니다. ${requiredCount}명을 선택해 확정해주세요.`
                        : "자원자가 초과되어 방장이 선택합니다."}
                    </p>
                  )}
                  {willBeFilledByScore && volunteers.length > 0 && (
                    <p className="text-xs text-text-tertiary mt-3 text-center">
                      자원자가 부족하면 부족한 자리는 {scoreName} 상위 참가자로
                      자동 채워집니다.
                    </p>
                  )}
                </CardContent>
              </Card>

              {/* 3) 아직 지원하지 않은 참가자 */}
              {otherWaitingParticipants.length > 0 && (
                <Card className="mb-4 p-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-2">
                      대기 중 ({otherWaitingParticipants.length})
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {otherWaitingParticipants.map((p) => (
                        <div
                          key={p.id}
                          className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-bg-secondary text-xs text-text-secondary"
                          title={
                            detailLine(p)
                              ? `${p.username} · ${detailLine(p)}`
                              : p.username
                          }
                        >
                          <div className="w-4 h-4 rounded-full bg-bg-elevated flex items-center justify-center text-[9px] font-bold">
                            {p.username[0]?.toUpperCase()}
                          </div>
                          <span className="truncate max-w-[120px]">
                            {p.username}
                          </span>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          )}

          {/* ─── 방장 지명 ─── */}
          {mode === "MANUAL" &&
            (isHost ? (
              <div className="mb-6 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {participants.map((p) => {
                  const isSelected = selectedCaptains.includes(p.id);
                  return (
                    <div
                      key={p.id}
                      className={cn(
                        "m-keep-border flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all",
                        isSelected
                          ? "border-accent-primary bg-accent-primary/10"
                          : "border-bg-tertiary bg-bg-secondary hover:border-accent-primary/50",
                      )}
                      onClick={() => toggleSelected(p.id)}
                    >
                      <div className="w-8 h-8 rounded-full bg-bg-elevated flex items-center justify-center text-sm font-bold text-text-primary flex-shrink-0">
                        {p.username[0]?.toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <span className="font-medium text-text-primary truncate block">
                          {p.username}
                        </span>
                        {detailLine(p, true) && (
                          <span className="text-xs text-text-tertiary truncate block">
                            {detailLine(p, true)}
                          </span>
                        )}
                      </div>
                      {isSelected && (
                        <Check className="w-4 h-4 text-accent-primary flex-shrink-0" />
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              /* 방장이 아닌 사람: 고르는 중 안내 + 참가자 목록 */
              <Card className="mb-6 p-0">
                <CardContent className="p-3 sm:p-5">
                  <div className="flex items-center gap-2 mb-4">
                    <Users className="w-4 h-4 text-accent-primary animate-pulse" />
                    <p className="text-text-primary font-medium">
                      방장이 팀장을 선택 중입니다
                    </p>
                  </div>
                  {participants.length > 0 ? (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {participants.map((p) => (
                        <div
                          key={p.id}
                          className="flex items-center gap-2.5 p-2 rounded-lg bg-bg-secondary"
                        >
                          <div className="w-7 h-7 rounded-full bg-bg-elevated flex items-center justify-center text-xs font-bold text-text-primary flex-shrink-0">
                            {p.username[0]?.toUpperCase()}
                          </div>
                          <div className="flex-1 min-w-0">
                            <span className="text-sm font-medium text-text-primary truncate block">
                              {p.username}
                            </span>
                            {detailLine(p) && (
                              <span className="text-[11px] text-text-tertiary truncate block">
                                {detailLine(p)}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-text-tertiary text-center py-2">
                      잠시만 기다려주세요...
                    </p>
                  )}
                </CardContent>
              </Card>
            ))}
        </div>

        {/* 방장 마감/확정 버튼 */}
        {isHost && (
          <div className="flex-shrink-0 border-t border-bg-tertiary bg-bg-primary/95 px-1 pt-4 backdrop-blur">
            <p className="mx-auto mb-3 max-w-xl truncate text-center text-xs font-medium text-text-secondary">
              {captainFooterSummary}
            </p>
            <div className="flex justify-center">
              {mode === "VOLUNTEER" ? (
                <Button
                  onClick={() =>
                    onFinalize(tooManyVolunteers ? selectedCaptains : undefined)
                  }
                  disabled={
                    tooManyVolunteers &&
                    selectedCaptains.length !== requiredCount
                  }
                  size="lg"
                  className="w-full sm:w-auto"
                >
                  <Users className="w-4 h-4 mr-2" />
                  {tooManyVolunteers
                    ? `${selectedCaptains.length}/${requiredCount}명 선택 후 확정`
                    : volunteers.length === requiredCount
                      ? "팀장 확정"
                      : volunteers.length === 0
                        ? `${scoreName} 자동 선정으로 시작`
                        : `지금 마감 (부족분 ${scoreName} 자동)`}
                </Button>
              ) : (
                <Button
                  onClick={() => onSelectManual(selectedCaptains)}
                  disabled={selectedCaptains.length !== requiredCount}
                  size="lg"
                  className="w-full sm:w-auto"
                >
                  <Check className="w-4 h-4 mr-2" />
                  팀장 {selectedCaptains.length}/{requiredCount}명 확정
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
