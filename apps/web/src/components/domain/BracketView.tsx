"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { UserName } from "@/components/cosmetics/UserName";
import { getDoubleElimFeeders } from "@nexus/types";
import {
  CheckCircle2,
  CircleDashed,
  Clock3,
  Trophy,
  Swords,
  ShieldX,
} from "lucide-react";
import { useResetOn } from "@/hooks/useResetOn";

interface TeamMember {
  id: string;
  /** 회원 id — "내 경기" 판별용 (id 는 팀원 행 id 라 회원과 다르다) */
  userId?: string;
  username: string;
  assignedRole?: string | null;
  championPreferences?: Array<{
    role: string;
    championId: string;
    order: number;
  }>;
}

interface Team {
  id: string;
  name: string;
  score?: number;
  captain?: { id: string; username: string };
  members?: TeamMember[];
}

// "팀장닉 팀" 형태로 표시. 팀장 정보가 없으면 원래 name으로 폴백.
export function getTeamDisplayName(team?: Team): string {
  if (!team) return "TBD";
  if (team.captain?.username) return `${team.captain.username} 팀`;
  return team.name;
}

/**
 * 화면용 팀 이름 — 팀장 이름에 그 사람이 장착한 닉네임 글꼴을 입힌다 (Task 22).
 * `suffix` 가 false 면 「팀」을 붙이지 않는다(좁은 칸).
 */
export function TeamDisplayName({
  team,
  suffix = true,
}: {
  team?: Team;
  suffix?: boolean;
}) {
  if (!team) return <>TBD</>;
  if (!team.captain?.username)
    return <>{team.name.replace(/ 팀$/, suffix ? " 팀" : "")}</>;
  return (
    <>
      <UserName userId={team.captain.id}>{team.captain.username}</UserName>
      {suffix && " 팀"}
    </>
  );
}

export interface Match {
  // Exporting for use in other components
  id: string;
  round: number;
  matchNumber: number;
  team1?: Team;
  team2?: Team;
  winner?: Team;
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED";
  scheduledTime?: string;
  tournamentCode?: string;
  /** 지금 세트의 블루 진영 팀(가위바위보 결과). 아직 안 정했으면 null */
  blueSideTeamId?: string | null;
  bracketSection?: string; // "WB_R1", "WB_F", "LB_R1", "LB_F", "GF", etc.
  /** 기록과 입력된 승패를 대조한 결과(고쳤음·불일치) — 달랐던 판에만 있다 */
  resultCheck?: {
    state: "corrected" | "conflict";
    source: "riot" | "client";
    from: string | null;
    to: string | null;
  } | null;
  mvpUserId?: string;
  aceUserId?: string;
  /** 다전제 시리즈 길이. 1=단판 */
  bestOf?: number;
  /** 현재 진행 중이거나 다음에 치를 세트 번호 */
  currentGameNumber?: number;
  /**
   * 지금 가리키고 있는 세트(= `id`가 가리키는 Match) 자체의 상태.
   *
   * 위의 `status`는 시리즈(대진 슬롯) 상태라 세트 상태와 다르다.
   * 예를 들어 2세트가 막 만들어졌을 때 시리즈는 IN_PROGRESS지만 세트는 PENDING이다.
   * 시작·가위바위보·결과 보고처럼 "세트 하나"에 대한 동작은 반드시 이 값으로 판단해야 한다.
   * `status`로 판단하면 시작 버튼이 사라지거나, 아직 시작도 안 한 세트에
   * 결과 보고를 걸어 서버가 400으로 막는다.
   */
  currentGameStatus?: "PENDING" | "IN_PROGRESS" | "COMPLETED";
  /** 이 슬롯에 속한 세트(Match) id 목록 */
  gameIds?: string[];
}

/**
 * 카드 밀도.
 *
 * 8팀 더블 엘리미네이션은 상세 카드로 그리면 세로 2500px·가로 2100px 이라
 * 어떤 화면에도 안 들어간다. 컴팩트는 팀명과 점수만 남겨 한 화면에 담는다.
 */
type Density = "compact" | "detailed";

/** 밀도별 카드 치수 — 트리 정렬 여백 계산이 이 값에 묶여 있다. */
const DENSITY = {
  // 상세 카드(타일형) 높이는 약 150~170px. 칸 높이를 카드보다 조금만 크게 잡아야
  // 위아래로 흩어지지 않는다 — 예전 420px 은 카드 사이가 240px 씩 비었다.
  detailed: { card: "w-[320px] md:w-[400px]", slotGap: 184, minColumn: 200 },
  compact: { card: "w-[208px] md:w-[232px]", slotGap: 104, minColumn: 120 },
} as const;

interface BracketViewProps {
  matches: Match[];
  rounds: number;
  onMatchClick: (match: Match) => void;
}

function getMatchStatus(match: Match) {
  switch (match.status) {
    case "IN_PROGRESS":
      return {
        label: "진행 중",
        icon: <Swords className="h-3.5 w-3.5" />,
        className:
          "border-accent-primary/60 bg-accent-primary/10 text-accent-primary",
        dotClassName: "text-accent-primary",
        cardClassName:
          "border-accent-primary/60 shadow-[0_0_30px_rgba(59,130,246,0.12)]",
      };
    case "COMPLETED":
      return {
        label: "완료",
        icon: <CheckCircle2 className="h-3.5 w-3.5" />,
        className:
          "border-accent-success/50 bg-accent-success/10 text-accent-success",
        dotClassName: "text-accent-success",
        cardClassName: "border-accent-success/45",
      };
    default:
      return {
        label: "대기",
        icon: <Clock3 className="h-3.5 w-3.5" />,
        className: "border-bg-tertiary bg-bg-tertiary/70 text-text-secondary",
        dotClassName: "text-text-tertiary",
        cardClassName: "border-bg-tertiary",
      };
  }
}

/**
 * 이 팀의 진영. 진영이 안 정해졌거나 팀이 없으면 null.
 * 블루 팀 id 하나만 저장하므로 상대는 자동으로 레드다.
 */
export function getTeamSide(
  blueSideTeamId: string | null | undefined,
  team?: Team,
): "blue" | "red" | null {
  if (!blueSideTeamId || !team?.id) return null;
  return team.id === blueSideTeamId ? "blue" : "red";
}

/**
 * 진영 표시 태그. 팀 고유 색과 헷갈리지 않게 점이 아니라 글자 태그로 쓴다.
 * 컴팩트 카드에서는 폭이 좁아 한 글자(B/R)만 쓴다.
 */
export function SideTag({
  side,
  compact = false,
}: {
  side: "blue" | "red" | null;
  compact?: boolean;
}) {
  if (!side) return null;
  const isBlue = side === "blue";
  return (
    <span
      className={cn(
        "shrink-0 rounded border font-bold leading-none",
        compact ? "px-1 py-0.5 text-[9px]" : "px-1.5 py-0.5 text-[10px]",
        isBlue
          ? "border-blue-500/40 bg-blue-500/15 text-blue-400"
          : "border-red-500/40 bg-red-500/15 text-red-400",
      )}
      title={isBlue ? "블루 진영" : "레드 진영"}
    >
      {compact ? (isBlue ? "B" : "R") : isBlue ? "블루" : "레드"}
    </span>
  );
}

function TeamSlot({
  team,
  isWinner,
  side = null,
  density = "detailed",
}: {
  team?: Team;
  isWinner: boolean;
  /** 지금 세트의 진영. 시리즈가 끝났거나 아직 안 정했으면 null */
  side?: "blue" | "red" | null;
  density?: Density;
}) {
  const compact = density === "compact";
  return (
    <div
      className={cn(
        "rounded-md border transition-colors",
        compact ? "px-2 py-1" : "px-3 py-3",
        isWinner
          ? "border-accent-primary/50 bg-accent-primary/10"
          : team
            ? "border-bg-tertiary bg-bg-tertiary/70"
            : "border-dashed border-bg-tertiary bg-bg-tertiary/30",
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "h-2.5 w-2.5 shrink-0 rounded-full",
              isWinner
                ? "bg-accent-primary"
                : team
                  ? "bg-accent-primary/70"
                  : "bg-text-tertiary/50",
            )}
          />
          <span
            className={cn(
              "truncate font-bold",
              compact ? "text-xs" : "text-sm",
              team ? "text-text-primary" : "text-text-tertiary",
            )}
          >
            <TeamDisplayName team={team} />
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <SideTag side={side} compact={compact} />
          {team?.score !== undefined && (
            <span
              className={cn(
                "font-bold text-text-primary",
                compact ? "text-sm" : "text-base",
              )}
            >
              {team.score}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// --- Shared match card ---
function MatchCard({
  match,
  onMatchClick,
  innerRef,
  density = "detailed",
}: {
  match: Match;
  density?: Density;
  onMatchClick: (m: Match) => void;
  // 연결선 오버레이가 카드 위치를 측정하기 위한 ref 콜백 (DE 전용)
  innerRef?: (el: HTMLButtonElement | null) => void;
}) {
  const status = getMatchStatus(match);
  const compact = density === "compact";
  // 끝난 대진엔 진영을 안 보인다 — 마지막 세트 진영만 남아 있어 오해를 부른다.
  const sideBlueId = match.status === "COMPLETED" ? null : match.blueSideTeamId;

  // 이긴 팀이 정해진 뒤에만 진 팀을 흐리게 한다
  const winnerId = match.winner?.id;

  // 승리 효과는 "보고 있는 중에 승자가 정해진 순간"에만 재생한다.
  // 페이지를 새로 열 때 끝난 경기들이 한꺼번에 반짝이지 않게, 이전 렌더의
  // 승자를 기억해 두고 없음 → 있음으로 바뀔 때만 켠다 (렌더 중 상태 갱신 패턴).
  // 훅이라 컴팩트 분기보다 먼저 부른다.
  const [prevWinnerId, setPrevWinnerId] = React.useState(winnerId);
  const [celebrate, setCelebrate] = React.useState(false);
  if (prevWinnerId !== winnerId) {
    setPrevWinnerId(winnerId);
    setCelebrate(!prevWinnerId && !!winnerId);
  }

  // 컴팩트는 한 줄 머리글 + 팀 두 줄만 남긴다. 나머지 정보(섹션명·세트 진행·
  // 예정 시각)는 카드를 열면 볼 수 있으므로 여기서는 접는다.
  if (compact) {
    return (
      <button
        ref={innerRef}
        type="button"
        className={cn(
          "group relative shrink-0 rounded-md border bg-bg-secondary/95 p-1.5 text-left shadow-md shadow-black/10 transition-all hover:border-accent-primary/70 hover:shadow-lg",
          DENSITY.compact.card,
          status.cardClassName,
        )}
        onClick={() => onMatchClick(match)}
        title={`Match ${match.matchNumber}${(match.bestOf ?? 1) > 1 ? ` · BO${match.bestOf}` : ""} · ${status.label} — 클릭해 상세 열기`}
      >
        <div className="mb-1 flex items-center justify-between gap-1.5 px-1">
          <span className="truncate text-[10px] font-semibold uppercase tracking-wider text-text-tertiary">
            M{match.matchNumber}
            {(match.bestOf ?? 1) > 1 && (
              <span className="ml-1 text-accent-primary">BO{match.bestOf}</span>
            )}
          </span>
          <span className={cn("shrink-0", status.dotClassName)}>
            {status.icon}
          </span>
        </div>
        <div className="space-y-1">
          <TeamSlot
            team={match.team1}
            isWinner={!!match.winner && match.winner.id === match.team1?.id}
            side={getTeamSide(sideBlueId, match.team1)}
            density="compact"
          />
          <TeamSlot
            team={match.team2}
            isWinner={!!match.winner && match.winner.id === match.team2?.id}
            side={getTeamSide(sideBlueId, match.team2)}
            density="compact"
          />
        </div>
      </button>
    );
  }

  return (
    <button
      ref={innerRef}
      type="button"
      className={cn(
        "group relative shrink-0 rounded-xl border bg-bg-secondary p-3 text-left transition-colors hover:border-accent-primary/70",
        DENSITY.detailed.card,
        match.status === "IN_PROGRESS"
          ? "border-accent-primary/50"
          : "border-bg-elevated/40",
      )}
      onClick={() => onMatchClick(match)}
      title="클릭해 매치 상세 열기 (라인업·진영 결정·결과 보고)"
    >
      {/* 머리글 한 줄 — 경기 번호·다전제 길이·상태 알약 */}
      <div className="mb-2.5 flex items-center gap-2 px-0.5">
        <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-tertiary">
          Match {match.matchNumber}
        </span>
        {(match.bestOf ?? 1) > 1 && (
          <span className="text-[10px] font-semibold text-accent-primary">
            BO{match.bestOf}
          </span>
        )}
        <span className="ml-auto">
          <MatchStatusBadge match={match} />
        </span>
      </div>

      <div className="space-y-1.5">
        <TeamTile
          team={match.team1}
          isWinner={!!winnerId && winnerId === match.team1?.id}
          isLoser={!!winnerId && winnerId !== match.team1?.id}
          celebrate={celebrate}
          side={getTeamSide(sideBlueId, match.team1)}
        />
        <TeamTile
          team={match.team2}
          isWinner={!!winnerId && winnerId === match.team2?.id}
          isLoser={!!winnerId && winnerId !== match.team2?.id}
          celebrate={celebrate}
          side={getTeamSide(sideBlueId, match.team2)}
        />
      </div>

      {match.scheduledTime && match.status === "PENDING" && (
        <div className="mt-2.5 flex items-center justify-center gap-1.5 text-xs text-text-secondary">
          <Clock3 className="h-3.5 w-3.5" />
          {new Date(match.scheduledTime).toLocaleString("ko-KR")}
        </div>
      )}
    </button>
  );
}

/**
 * 상세 카드의 상태 알약 — 사이트 공용 Badge 와 같은 모양.
 * 진행 중인 다전제는 몇 세트째인지 알약 안에 함께 쓴다.
 */
function MatchStatusBadge({ match }: { match: Match }) {
  const base =
    "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold";
  // 다전제 세트 사이 — 시리즈는 진행 중이지만 다음 세트가 아직 시작 전
  if (
    match.status === "IN_PROGRESS" &&
    match.currentGameStatus === "PENDING" &&
    (match.bestOf ?? 1) > 1
  ) {
    return (
      <span className={cn(base, "bg-accent-warning/20 text-accent-warning")}>
        {match.currentGameNumber ?? 1}세트 대기
      </span>
    );
  }
  if (match.status === "IN_PROGRESS") {
    return (
      <span className={cn(base, "bg-accent-primary/20 text-accent-primary")}>
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-primary" />
        {(match.bestOf ?? 1) > 1
          ? `${match.currentGameNumber ?? 1}세트 진행 중`
          : "진행 중"}
      </span>
    );
  }
  if (match.status === "COMPLETED") {
    return (
      <span className={cn(base, "bg-accent-success/20 text-accent-success")}>
        완료
      </span>
    );
  }
  return (
    <span className={cn(base, "bg-bg-elevated text-text-secondary")}>대기</span>
  );
}

/**
 * 상세 카드의 팀 한 줄 — 방 카드 안쪽 정보 칸처럼 둥근 타일 두 개(팀 · 점수).
 * 이긴 팀은 사이트 메인색(점수 칸을 꽉 채움), 진 팀은 글자를 흐리게, 빈 자리(TBD)는 점선.
 *
 * celebrate 가 켜지면(보는 중에 승자가 정해진 순간) 이긴 팀 타일에 빛이 한 번
 * 쓸고 지나가고, 점수 칸이 튀어 오르며, "WIN" 글자가 잠깐 떴다 사라진다.
 * 트로피 아이콘은 두지 않는다. 키프레임은 globals.css.
 */
function TeamTile({
  team,
  isWinner,
  isLoser,
  celebrate = false,
  side,
}: {
  team?: Team;
  isWinner: boolean;
  isLoser: boolean;
  celebrate?: boolean;
  side: "blue" | "red" | null;
}) {
  const memberCount = team?.members?.length ?? 0;
  const dim = !team || isLoser;
  const play = celebrate && isWinner;
  return (
    <div className="flex items-stretch gap-1.5">
      <div
        className={cn(
          "relative flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-lg border px-3 py-2 transition-colors duration-500",
          isWinner
            ? "border-accent-primary/50 bg-accent-primary/10"
            : team
              ? "border-bg-elevated/30 bg-bg-elevated/20"
              : "border-dashed border-bg-elevated/40",
        )}
      >
        {/* 승리 순간 한 번 쓸고 지나가는 빛 */}
        {play && (
          <span className="bracket-win-shine pointer-events-none absolute inset-y-0 -left-1/2 w-1/2" />
        )}
        <div className="min-w-0 flex-1">
          <p
            className={cn(
              "truncate text-sm font-bold tracking-[-0.02em] transition-colors duration-500",
              dim ? "text-text-tertiary" : "text-text-primary",
            )}
          >
            <TeamDisplayName team={team} />
          </p>
          {/* 팀 이름이 이미 "팀장 팀"이라 팀장 대신 인원수를 붙인다 */}
          {memberCount > 0 && (
            <p className="truncate text-[10px] text-text-tertiary">
              {memberCount}명
            </p>
          )}
        </div>
        <SideTag side={side} />
        {/* 승리 순간 잠깐 떴다 사라지는 WIN 글자 — 평소엔 점수 칸 색만으로 승리를 보인다 */}
        {play && (
          <span className="bracket-win-flash pointer-events-none absolute right-3 top-1/2 text-base font-black italic tracking-[0.12em] text-accent-primary">
            WIN
          </span>
        )}
      </div>
      {/* 점수 타일 — 아직 점수가 없으면 대시 */}
      <div
        className={cn(
          "flex w-11 shrink-0 items-center justify-center rounded-lg border text-lg font-black tabular-nums transition-colors duration-500",
          isWinner
            ? "border-accent-primary bg-accent-primary text-accent-on"
            : "border-bg-elevated/30 bg-bg-elevated/20",
          !isWinner && (dim ? "text-text-tertiary" : "text-text-primary"),
          play && "bracket-win-pop",
        )}
      >
        {team?.score ?? <span className="text-sm text-text-tertiary">–</span>}
      </div>
    </div>
  );
}

function RoundHeader({
  title,
  count,
  isFinal = false,
  density = "detailed",
}: {
  title: string;
  count: number;
  isFinal?: boolean;
  density?: Density;
}) {
  const compact = density === "compact";
  return (
    <div
      className={cn(
        "flex items-center justify-between rounded-lg border border-bg-tertiary bg-bg-secondary/80",
        compact ? "mb-2 px-2 py-1" : "mb-4 px-3 py-2",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {isFinal ? (
          <Trophy
            className={cn(
              "shrink-0 text-accent-gold",
              compact ? "h-3 w-3" : "h-4 w-4",
            )}
          />
        ) : (
          <CircleDashed
            className={cn(
              "shrink-0 text-text-tertiary",
              compact ? "h-3 w-3" : "h-4 w-4",
            )}
          />
        )}
        <h3
          className={cn(
            "truncate font-bold text-text-primary",
            compact ? "text-xs" : "text-sm",
          )}
        >
          {title}
        </h3>
      </div>
      <span
        className={cn(
          "rounded-md bg-bg-tertiary font-semibold text-text-secondary",
          compact ? "px-1.5 text-[10px]" : "px-2 py-0.5 text-xs",
        )}
      >
        {count}경기
      </span>
    </div>
  );
}

// 컬럼 사이 연결선이 차지하는 가로 간격(px). 들어오는 가로선·컬럼 우측 마진과 맞춘다.
const CONNECTOR_GAP = "w-8 md:w-12";
const CONNECTOR_MARGIN = "mr-8 md:mr-12";

/**
 * 대진 트리의 매치 한 칸을 감싸 연결선을 그린다.
 * - tree 모드: 이전 라운드에서 들어오는 가로선 + 다음 라운드로 합쳐지는 세로 절반선(페어 결합).
 *   상단 칸(짝수 index)은 중앙→아래로, 하단 칸(홀수 index)은 중앙→위로 절반씩 그려
 *   두 칸의 중앙을 잇고, 그 중점이 다음 라운드 매치 높이와 정렬된다.
 * - flow 모드: 페어링을 단정할 수 없는 패자조용. 들어오는 가로선만 그려 진행 방향만 표시.
 */
function BracketCell({
  children,
  index,
  isFirstColumn,
  isLastColumn,
  mode = "tree",
}: {
  children: React.ReactNode;
  index: number;
  isFirstColumn: boolean;
  isLastColumn: boolean;
  mode?: "tree" | "flow";
}) {
  return (
    <div className="relative flex flex-1 items-center">
      {/* 이전 라운드에서 들어오는 가로 연결선 */}
      {!isFirstColumn && (
        <span
          className={cn(
            "pointer-events-none absolute right-full top-1/2 hidden h-px -translate-y-1/2 bg-bg-tertiary md:block",
            CONNECTOR_GAP,
          )}
        />
      )}
      {children}
      {/* 다음 라운드로 합쳐지는 세로 절반선 (tree 모드 전용) */}
      {mode === "tree" && !isLastColumn && (
        <span
          className={cn(
            "pointer-events-none absolute left-full hidden w-px bg-bg-tertiary md:block",
            index % 2 === 0 ? "top-1/2 h-1/2" : "bottom-1/2 h-1/2",
          )}
        />
      )}
    </div>
  );
}

function getRoundName(round: number, rounds: number): string {
  if (round === rounds) return "결승";
  if (round === rounds - 1) return "준결승";
  if (round === rounds - 2) return "8강";
  return `${round}라운드`;
}

function getRoundHeight(matchCount: number, density: Density): number {
  const { slotGap, minColumn } = DENSITY[density];
  return Math.max(
    minColumn,
    matchCount * slotGap +
      Math.max(0, matchCount - 1) * (density === "compact" ? 8 : 16),
  );
}

// --- Standard (single-elim / round-robin) bracket ---
function StandardBracket({
  matches,
  rounds,
  onMatchClick,
  density,
}: BracketViewProps & { density: Density }) {
  const matchesByRound = React.useMemo(() => {
    const grouped: Record<number, Match[]> = {};
    for (let i = 1; i <= rounds; i++) {
      grouped[i] = matches
        .filter((m) => m.round === i)
        .sort((a, b) => a.matchNumber - b.matchNumber);
    }
    return grouped;
  }, [matches, rounds]);

  const maxMatchesInRound = Math.max(
    1,
    ...Object.values(matchesByRound).map((roundMatches) => roundMatches.length),
  );
  const roundHeight = getRoundHeight(maxMatchesInRound, density);
  const isRoundRobin = rounds === 1 && matches.length > 1;
  // rounds>1 = 엘리미네이션 트리. 연결선과 중앙 정렬을 적용한다.
  const isTree = rounds > 1;

  return (
    <div className="w-max">
      <div
        className={cn(
          "flex min-w-max",
          density === "compact" ? "p-2" : "p-2 md:p-4",
        )}
      >
        {Array.from({ length: rounds }, (_, i) => i + 1).map((round) => (
          <div
            key={round}
            className={cn(
              "relative flex shrink-0 flex-col last:mr-0",
              DENSITY[density].card,
              isTree
                ? density === "compact"
                  ? "mr-5"
                  : CONNECTOR_MARGIN
                : density === "compact"
                  ? "mr-3"
                  : "mr-6 md:mr-8",
            )}
          >
            <RoundHeader
              title={isRoundRobin ? "리그전" : getRoundName(round, rounds)}
              count={matchesByRound[round]?.length || 0}
              isFinal={!isRoundRobin && round === rounds}
              density={density}
            />
            {isTree ? (
              <div
                className="flex flex-1 flex-col"
                style={{ minHeight: roundHeight }}
              >
                {matchesByRound[round]?.map((match, index) => (
                  <BracketCell
                    key={match.id}
                    index={index}
                    isFirstColumn={round === 1}
                    isLastColumn={round === rounds}
                  >
                    <MatchCard
                      match={match}
                      onMatchClick={onMatchClick}
                      density={density}
                    />
                  </BracketCell>
                ))}
              </div>
            ) : (
              <div
                className={cn(
                  "flex flex-col",
                  density === "compact" ? "gap-2" : "gap-7",
                )}
              >
                {matchesByRound[round]?.map((match) => (
                  <MatchCard
                    key={match.id}
                    match={match}
                    onMatchClick={onMatchClick}
                    density={density}
                  />
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// Section label order for DE display
const WB_SECTIONS = ["WB_R1", "WB_R2", "WB_R3", "WB_F"];
const LB_SECTIONS = ["LB_R1", "LB_R2", "LB_R3", "LB_SEMI", "LB_F"];

const SECTION_LABELS: Record<string, string> = {
  WB_R1: "WB 1라운드",
  WB_R2: "WB 준결승",
  WB_R3: "WB 8강",
  WB_F: "WB 결승",
  LB_R1: "LB 1라운드",
  LB_R2: "LB 2라운드",
  LB_R3: "LB 3라운드",
  LB_SEMI: "LB 준결승",
  LB_F: "LB 결승",
  GF: "그랜드파이널",
};

// --- Double Elimination bracket ---
function DoubleEliminationBracket({
  matches,
  onMatchClick,
  density,
}: {
  matches: Match[];
  onMatchClick: (m: Match) => void;
  density: Density;
}) {
  const bySec = React.useMemo(() => {
    const map: Record<string, Match[]> = {};
    for (const m of matches) {
      const sec = m.bracketSection || "unknown";
      if (!map[sec]) map[sec] = [];
      map[sec].push(m);
    }
    // Sort within each section by matchNumber
    Object.values(map).forEach((arr) =>
      arr.sort((a, b) => a.matchNumber - b.matchNumber),
    );
    return map;
  }, [matches]);

  const presentWB = WB_SECTIONS.filter((s) => bySec[s]?.length);
  const presentLB = LB_SECTIONS.filter((s) => bySec[s]?.length);
  const hasGF = !!bySec["GF"]?.length;

  // 승자조는 라운드마다 정확히 절반으로 줄어드는 정상 트리 → 연결선과 중앙 정렬 적용.
  const wbHeight = getRoundHeight(
    Math.max(1, ...presentWB.map((s) => bySec[s]?.length || 1)),
    density,
  );

  /**
   * 라운드 축을 공유하는 열 배치.
   *
   * 승자조와 패자조를 세로로 쌓으면 8팀 기준 세로 2500px 이 되고, 무엇보다
   * "WB 몇 라운드에서 진 팀이 LB 어디로 가는지"가 눈에 들어오지 않는다.
   * 패자조는 승자조보다 한 열 뒤에서 시작한다 — LB_R1 은 WB_R1 의 패자를
   * 받으므로 WB_R2 와 같은 열에 서고, 그 뒤로 하나씩 밀린다.
   *
   *   열0      열1      열2     열3       열4    열5
   *   WB_R1 → WB_R2 →  WB_F ────────────────────→ GF
   *     ↓패자   ↓패자    ↓패자                     ↑
   *          LB_R1 → LB_R2 → LB_SEMI → LB_F ─────┘
   */
  const layout = React.useMemo(() => {
    const cells: {
      section: string;
      column: number;
      row: "wb" | "lb" | "gf";
      tree: boolean;
    }[] = [];
    presentWB.forEach((section, index) =>
      cells.push({ section, column: index, row: "wb", tree: true }),
    );
    presentLB.forEach((section, index) =>
      cells.push({ section, column: index + 1, row: "lb", tree: false }),
    );
    const columnCount =
      Math.max(0, ...cells.map((cell) => cell.column + 1)) || 1;
    if (hasGF) {
      cells.push({
        section: "GF",
        column: columnCount,
        row: "gf",
        tree: false,
      });
    }
    return { cells, columnCount: hasGF ? columnCount + 1 : columnCount };
  }, [presentWB, presentLB, hasGF]);

  // ── 연결선 오버레이: 카드 위치를 측정해 토폴로지대로 SVG 선을 그린다.
  //   승자조 내부 진출선은 CSS 트리(BracketCell)가 이미 그리므로 SVG는
  //   (1) 패자조 진출선, (2) 패자 하강선, (3) 밴드를 넘는 결승행 선만 그린다.
  const containerRef = React.useRef<HTMLDivElement>(null);
  const cardRefs = React.useRef(new Map<string, HTMLElement>());
  const [positions, setPositions] = React.useState<
    Record<string, { x: number; y: number; w: number; h: number }>
  >({});

  const registerCard = React.useCallback(
    (key: string) => (el: HTMLButtonElement | null) => {
      if (el) cardRefs.current.set(key, el);
      else cardRefs.current.delete(key);
    },
    [],
  );

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const crect = container.getBoundingClientRect();
      const next: Record<
        string,
        { x: number; y: number; w: number; h: number }
      > = {};
      cardRefs.current.forEach((el, key) => {
        const r = el.getBoundingClientRect();
        next[key] = {
          x: r.left - crect.left,
          y: r.top - crect.top,
          w: r.width,
          h: r.height,
        };
      });
      setPositions(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [matches]);

  // 토폴로지 + 측정 위치로 그릴 연결선 목록을 만든다.
  const edges = React.useMemo(() => {
    const counts: Record<string, number> = {};
    Object.keys(bySec).forEach((s) => (counts[s] = bySec[s].length));
    const list: {
      id: string;
      d: string;
      kind: "winner" | "loser";
    }[] = [];

    Object.entries(bySec).forEach(([section, sectionMatches]) => {
      sectionMatches.forEach((_, index) => {
        const feeders = getDoubleElimFeeders(section, index, counts);
        const src = positions[`${section}:${index}`];
        if (!src) return;

        const addEdge = (
          target: { section: string; slotIndex: number } | null,
          kind: "winner" | "loser",
        ) => {
          if (!target) return;
          const tgt = positions[`${target.section}:${target.slotIndex}`];
          if (!tgt) return;
          const sx = src.x + src.w;
          const sy = src.y + src.h / 2;
          const tx = tgt.x;
          const ty = tgt.y + tgt.h / 2;
          const midX = Math.max(sx + 14, (sx + tx) / 2);
          list.push({
            id: `${section}:${index}-${kind}`,
            d: `M ${sx} ${sy} H ${midX} V ${ty} H ${tx}`,
            kind,
          });
        };

        // 승자조 내부(WB→WB) 진출선은 CSS 트리가 담당하므로 SVG에서 제외.
        if (
          feeders.winner &&
          !(
            (section === "WB_R1" || section === "WB_R2") &&
            feeders.winner.section.startsWith("WB")
          )
        ) {
          addEdge(feeders.winner, "winner");
        }
        addEdge(feeders.loser, "loser");
      });
    });
    return list;
  }, [bySec, positions]);

  // tree=true(승자조)면 CSS 연결선 트리, false(패자조·GF)면 카드만. 모든 카드는
  // 연결선 측정을 위해 registerCard로 ref를 등록한다.
  const renderSection = (
    section: string,
    opts: { tree: boolean; index: number; count: number },
  ) => (
    <div className={cn("flex flex-col", DENSITY[density].card)}>
      <RoundHeader
        title={SECTION_LABELS[section] || section}
        count={bySec[section]?.length || 0}
        isFinal={section === "GF" || section.endsWith("_F")}
        density={density}
      />
      {opts.tree ? (
        <div className="flex flex-1 flex-col" style={{ minHeight: wbHeight }}>
          {bySec[section]?.map((match, index) => (
            <BracketCell
              key={match.id}
              index={index}
              isFirstColumn={opts.index === 0}
              isLastColumn={opts.index === opts.count - 1}
            >
              <MatchCard
                match={match}
                onMatchClick={onMatchClick}
                density={density}
                innerRef={registerCard(`${section}:${index}`)}
              />
            </BracketCell>
          ))}
        </div>
      ) : (
        <div
          className={cn(
            "flex flex-col justify-around",
            density === "compact"
              ? "min-h-[72px] gap-2"
              : "min-h-[188px] gap-5",
          )}
        >
          {bySec[section]?.map((match, index) => (
            <MatchCard
              key={match.id}
              match={match}
              onMatchClick={onMatchClick}
              density={density}
              innerRef={registerCard(`${section}:${index}`)}
            />
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="w-max">
      {/* isolate로 자체 stacking context 생성 → svg(z-0)는 보드 위·카드(z-10) 아래에 안전히 깔린다. */}
      <div ref={containerRef} className="relative isolate min-w-max p-2 md:p-4">
        {/* 연결선 SVG (카드 뒤, 보드 위) */}
        <svg
          className="pointer-events-none absolute inset-0 z-0 h-full w-full"
          aria-hidden
        >
          {edges.map((edge) => (
            <path
              key={edge.id}
              d={edge.d}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              className={
                edge.kind === "winner"
                  ? "text-accent-primary/45"
                  : "text-accent-danger/40"
              }
              strokeDasharray={edge.kind === "loser" ? "5 4" : undefined}
            />
          ))}
        </svg>

        {/* 조 구분 범례 — 행 라벨을 따로 두지 않고 여기서 색만 알려준다 */}
        <div className="relative z-10 mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 px-1">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-accent-gold">
            <Trophy className="h-3.5 w-3.5" />
            승자조
          </span>
          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-accent-danger">
            <ShieldX className="h-3.5 w-3.5" />
            패자조
          </span>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-text-tertiary">
            <span className="h-px w-5 bg-accent-primary/60" />
            승자 진출
          </span>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-text-tertiary">
            <span
              className="h-px w-5"
              style={{
                backgroundImage:
                  "repeating-linear-gradient(90deg, currentColor 0 5px, transparent 5px 9px)",
              }}
            />
            패자 하강
          </span>
        </div>

        {/*
          승자조는 윗줄, 패자조는 아랫줄, 그랜드파이널은 마지막 열에서 두 줄에
          걸친다. 열이 곧 라운드라 "이 라운드에서 진 팀이 어디로 가는지"가
          같은 세로선 위에서 읽힌다.
        */}
        <div
          className="relative z-10 grid"
          style={{
            gridTemplateColumns: `repeat(${layout.columnCount}, max-content)`,
            columnGap: density === "compact" ? 20 : 48,
            rowGap: density === "compact" ? 20 : 40,
          }}
        >
          {layout.cells.map((cell) => (
            <div
              key={cell.section}
              style={
                cell.row === "gf"
                  ? {
                      gridColumn: cell.column + 1,
                      gridRow: "1 / span 2",
                      alignSelf: "center",
                    }
                  : {
                      gridColumn: cell.column + 1,
                      gridRow: cell.row === "wb" ? 1 : 2,
                    }
              }
            >
              {renderSection(cell.section, {
                tree: cell.tree,
                index: cell.column,
                count: layout.columnCount,
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 화면 맞춤이 줄일 수 있는 하한 — 이보다 작으면 팀명이 안 읽힌다. */
const MIN_ZOOM = 0.45;

// --- Main BracketView ---
export function BracketView({
  matches,
  rounds,
  onMatchClick,
}: BracketViewProps) {
  const isDoubleElim = matches.some(
    (m) => m.bracketSection?.startsWith("LB") || m.bracketSection === "GF",
  );

  // 대진이 클수록 상세 카드로는 한 화면에 안 들어온다. 8팀 더블 엘리미네이션은
  // 상세 기준 세로 2500px 이라 처음부터 컴팩트로 연다.
  const isLarge = isDoubleElim || matches.length > 4;
  const [density, setDensity] = React.useState<Density>(
    isLarge ? "compact" : "detailed",
  );
  // 밀도를 바꾸면 콘텐츠 폭이 달라지므로 배율을 되돌린다(효과 없이 — useResetOn)
  const [zoom, setZoom] = useResetOn(1, density);

  const viewportRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  // 축소하면 transform 이 레이아웃 높이를 줄여주지 않아 아래에 빈 공간이 남는다.
  // 실제 높이를 재서 래퍼에 배율을 곱한 높이를 준다.
  const [contentHeight, setContentHeight] = React.useState(0);

  React.useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => setContentHeight(content.scrollHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
    // ResizeObserver 가 내용 변화까지 잡아주므로 matches 는 의존성에 넣지 않는다
    // (매 렌더 새 배열이라 넣으면 구독만 계속 다시 만든다).
  }, [density]);

  /**
   * 대진 전체가 보이도록 배율을 맞춘다.
   *
   * 컴팩트로 줄여도 팀이 많으면 가로가 남는다. 그때는 축소가 유일한 수단이라
   * 폭 비율로 배율을 정하고, 이름이 안 읽힐 만큼은 줄이지 않는다(MIN_ZOOM).
   */
  const fitToScreen = React.useCallback(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;
    // 지금 배율을 걷어낸 실제 콘텐츠 폭
    const naturalWidth = content.scrollWidth;
    if (naturalWidth <= 0) return;
    const next = (viewport.clientWidth - 8) / naturalWidth;
    setZoom(Math.max(MIN_ZOOM, Math.min(1, next)));
  }, [setZoom]);

  const inner = isDoubleElim ? (
    <DoubleEliminationBracket
      matches={matches}
      onMatchClick={onMatchClick}
      density={density}
    />
  ) : (
    <StandardBracket
      matches={matches}
      rounds={rounds}
      onMatchClick={onMatchClick}
      density={density}
    />
  );

  return (
    <div className="w-full">
      <div className="mb-2 flex flex-wrap items-center justify-end gap-2 px-2">
        <div className="flex items-center rounded-lg border border-bg-tertiary bg-bg-secondary p-0.5">
          {(["compact", "detailed"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setDensity(value)}
              title={
                value === "compact"
                  ? "한 화면에 담기 — 팀명과 점수만 표시"
                  : "자세히 보기 — 매치 정보를 모두 표시"
              }
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-bold transition-colors",
                density === value
                  ? "bg-bg-tertiary text-text-primary"
                  : "text-text-tertiary hover:text-text-secondary",
              )}
            >
              {value === "compact" ? "간략히" : "자세히"}
            </button>
          ))}
        </div>

        <div className="flex items-center rounded-lg border border-bg-tertiary bg-bg-secondary p-0.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - 0.1))}
            disabled={zoom <= MIN_ZOOM}
            title="축소"
            className="rounded-md px-2 py-1 text-xs font-bold text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary disabled:opacity-40"
          >
            −
          </button>
          <button
            type="button"
            onClick={fitToScreen}
            title="전체가 보이도록 배율을 맞춥니다"
            className="min-w-[52px] rounded-md px-2 py-1 text-xs font-bold tabular-nums text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
          >
            {zoom === 1 ? "맞춤" : `${Math.round(zoom * 100)}%`}
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1, z + 0.1))}
            disabled={zoom >= 1}
            title="확대"
            className="rounded-md px-2 py-1 text-xs font-bold text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary disabled:opacity-40"
          >
            +
          </button>
        </div>
      </div>

      {/*
        축소는 transform 으로 한다 — 레이아웃을 다시 계산하지 않으므로 연결선
        측정값이 흔들리지 않는다. 대신 축소한 만큼 아래에 빈 공간이 남으므로
        래퍼 높이를 배율에 맞춰 줄인다.
      */}
      <div ref={viewportRef} className="w-full overflow-x-auto">
        <div
          style={
            zoom === 1 || contentHeight === 0
              ? undefined
              : { height: contentHeight * zoom }
          }
        >
          <div
            ref={contentRef}
            style={
              zoom === 1
                ? undefined
                : { transform: `scale(${zoom})`, transformOrigin: "top left" }
            }
          >
            {inner}
          </div>
        </div>
      </div>
    </div>
  );
}
