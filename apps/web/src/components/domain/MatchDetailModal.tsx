"use client";

import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Loader2, Swords, Trophy, Copy, ShieldCheck, AlertCircle, Sword } from 'lucide-react';
import { Match, SideTag, getTeamDisplayName, getTeamSide } from './BracketView';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuthStore } from '@/stores/auth-store';
import { matchApi } from '@/lib/api-client';
import { connectMatchSocket, matchSocketHelpers } from '@/lib/socket-client';
import { MatchRpsFlow, type RpsStateData, type RpsRevealData, type RpsHand } from './MatchRpsFlow';
import { ChampionIcon, PositionIcon, POSITION_LABELS } from '@/app/[game]/tournaments/[id]/lobby/_components/icons';
import { TierBadge } from '@/components/domain/TierBadge';
import { PlayerHoverCard } from '@/components/domain/PlayerHoverCard';
import { PlayerProfileModal } from '@/components/domain/PlayerProfileModal';
import { cn } from '@/lib/utils';
import { useQuery } from "@tanstack/react-query";

type LaneKey = 'TOP' | 'JUNGLE' | 'MID' | 'ADC' | 'SUPPORT';
const LANES: LaneKey[] = ['TOP', 'JUNGLE', 'MID', 'ADC', 'SUPPORT'];

// 서버에서 들어오는 다양한 표기를 표준 5개 라인으로 정규화
function normalizeLane(role?: string | null): LaneKey | null {
  if (!role) return null;
  const r = role.toUpperCase();
  if (r === 'TOP') return 'TOP';
  if (r === 'JUNGLE') return 'JUNGLE';
  if (r === 'MID' || r === 'MIDDLE') return 'MID';
  if (r === 'ADC' || r === 'BOTTOM') return 'ADC';
  if (r === 'SUPPORT' || r === 'UTILITY') return 'SUPPORT';
  return null;
}

interface RiotInfo {
  gameName: string;
  tagLine: string;
  tier?: string;
  rank?: string;
  mainRole?: string | null;
  subRole?: string | null;
  championPreferences?: Array<{ role: string; championId: string; order: number }>;
  balanceScores?: Record<string, number> | null;
}

interface MatchMember {
  assignedRole?: string | null;
  user: {
    id: string;
    username: string;
    avatar?: string | null;
    riotAccounts?: RiotInfo[];
  };
}

/** 승패 대조에 쓴 기록의 출처 이름 */
const RESULT_SOURCE_LABEL = { riot: 'Riot 기록', client: '방장 앱 결과창' } as const;

interface FullMatchDetails {
  teamA?: { id: string; name: string; captain?: { id: string; username: string }; members: MatchMember[] };
  teamB?: { id: string; name: string; captain?: { id: string; username: string }; members: MatchMember[] };
  winnerId?: string;
}

interface MatchDetailModalProps {
  match: Match | null;
  isOpen: boolean;
  isHost?: boolean;
  onClose: () => void;
  onReportResult: (matchId: string, winnerId: string) => Promise<void>;
  /** 스트리머 모드 방 — 팀장은 승패를 보고하지 못하고 방장만 보고한다 */
  hostOnlyResult?: boolean;
}

/**
 * 매치가 바뀌면 매치별 상태(가위바위보·오류·진행 중 표시 등)를 모두 처음으로 — 이전 매치의
 * RPS·오류가 새 매치에 남는 버그 방지. 예전엔 효과에서 set 을 8번 불렀는데
 * (react-hooks/set-state-in-effect), 매치 id 를 key 로 줘서 새로 만들면 한 번에 초기화된다.
 */
export function MatchDetailModal(props: MatchDetailModalProps) {
  return <MatchDetailModalInner key={props.match?.id ?? "none"} {...props} />;
}

function MatchDetailModalInner({
  match,
  isOpen,
  isHost = false,
  onClose,
  onReportResult,
  hostOnlyResult = false,
}: MatchDetailModalProps) {
  const { user } = useAuthStore();
  const [copied, setCopied] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isReporting, setIsReporting] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  // 승리 팀을 고른 뒤 한 번 더 확인한다 — 버튼 한 번에 바로 기록돼 잘못 누르는 일이 있었다
  const [pendingWinner, setPendingWinner] = useState<{
    matchId: string;
    teamId: string;
  } | null>(null);
  const [profileUserId, setProfileUserId] = useState<string | null>(null);
  // 가위바위보 진영 결정
  const [rps, setRps] = useState<RpsStateData | null>(null);
  const [rpsReveal, setRpsReveal] = useState<RpsRevealData | null>(null);
  const [rpsError, setRpsError] = useState<string | null>(null);
  const rpsSeqRef = useRef(0);
  // 양 팀장 준비 대기 상태
  const [rpsReadyState, setRpsReadyState] = useState<{
    captainAId: string;
    captainBId: string;
    readyIds: string[];
    captainAIsBot?: boolean;
    captainBIsBot?: boolean;
  } | null>(null);

  // 모달이 PENDING 매치에 열려 있는 동안 /match 룸에 합류해 가위바위보 이벤트 수신
  useEffect(() => {
    if (!isOpen || !match?.id) return;
    const socket = connectMatchSocket();
    if (!socket) return;
    const matchId = match.id;
    socket.emit('join-match', { matchId });
    // 재연결(순단·서버 재시작)하면 서버에서는 새 소켓이라 방 멤버십이 사라진다.
    // 다시 입장하지 않으면 가위바위보 이벤트가 더 오지 않아 모달이 멈춘 것처럼 보인다
    // (2026-10-02 소켓 점검 M4). 서버는 join-match 때 진행 중인 판을 복원해 현재 상태를 보내 준다.
    // manager 의 reconnect 는 최초 연결에는 발생하지 않아 join 이 두 번 가지 않는다.
    const rejoin = () => socket.emit('join-match', { matchId });
    socket.io.on('reconnect', rejoin);

    const onState = (data: any) => {
      if (data?.matchId === matchId) setRps(data as RpsStateData);
    };
    const onReveal = (data: any) => {
      if (data?.matchId === matchId) {
        setRpsReveal({ ...data, seq: ++rpsSeqRef.current });
      }
    };
    const onError = (data: any) => {
      if (data?.matchId === matchId) {
        setRpsError(data?.error || '오류가 발생했습니다.');
        setTimeout(() => setRpsError(null), 4000);
      }
    };
    const onReadyState = (data: any) => {
      if (data?.matchId === matchId) setRpsReadyState(data);
    };
    socket.on('rps:state', onState);
    socket.on('rps:reveal', onReveal);
    socket.on('rps:error', onError);
    socket.on('rps:ready-state', onReadyState);
    return () => {
      socket.off('rps:state', onState);
      socket.off('rps:reveal', onReveal);
      socket.off('rps:error', onError);
      socket.off('rps:ready-state', onReadyState);
      socket.io.off('reconnect', rejoin);
      socket.emit('leave-match', { matchId });
    };
  }, [isOpen, match?.id]);

  // 세트 하나에 대한 동작(시작·가위바위보·결과 보고·라이브 조회)은 시리즈가 아니라
  // 그 세트의 상태로 판단해야 한다. match.status는 시리즈(대진 슬롯) 상태다.
  // 시리즈가 없는 레거시/외부 매치는 currentGameStatus가 없어 기존대로 status를 쓴다.
  const currentGameStatus = match ? (match.currentGameStatus ?? match.status) : null;

  // 세트가 시작(IN_PROGRESS)되면 가위바위보 상태 정리.
  // 단, 진영이 확정된(done) 결과는 남긴다. 서버는 진영이 정해지자마자 매치를
  // 시작하므로, 여기서 지우면 결과 화면이 뜨자마자 사라져 누가 어느 진영인지
  // 아무도 못 봤다(2026-10-01 운영자 제보).
  // 효과 대신 그리는 중에 상태가 바뀐 걸 알아채고 바로 고친다(React 문서의 "prop 이 바뀔 때
  // 상태 조정" 방식, react-hooks/set-state-in-effect).
  const [seenGameStatus, setSeenGameStatus] = useState(currentGameStatus);
  if (seenGameStatus !== currentGameStatus) {
    setSeenGameStatus(currentGameStatus);
    if (currentGameStatus && currentGameStatus !== 'PENDING') {
      setRps((prev) => (prev?.phase === 'done' ? prev : null));
      setRpsReveal(null);
    }
  }

  // 라인별 로스터에 쓰는 매치 상세.
  // MVP/ACE 투표와 별점 평가는 없앴다 — MVP/ACE 는 Riot 기록으로 자동으로 정하고
  // (api match/auto-mvp.util), 평판은 경기 뒤 칭찬 창(CommendationPrompt)이 받는다.
  // 매치 열릴 때마다 라인별 멤버 데이터를 React Query 로 다시 받는다(staleTime 0).
  // 예전엔 효과에서 setIsLoadingDetails·setFullMatch 했다. 실패하면 상세 없이 그린다.
  const detailsQuery = useQuery<FullMatchDetails | null>({
    queryKey: ['match-detail', match?.id],
    enabled: isOpen && !!match?.id,
    staleTime: 0,
    queryFn: async () => {
      try {
        return await matchApi.getMatch(match!.id);
      } catch {
        return null;
      }
    },
  });
  const fullMatch = detailsQuery.data ?? null;
  const isLoadingDetails = detailsQuery.isFetching && !detailsQuery.data;

  if (!match) return null;

  const handleCopyCode = () => {
    if (match.tournamentCode) {
      navigator.clipboard.writeText(match.tournamentCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  // 확인 중인 팀 — 다른 경기(다음 세트)로 바뀌었으면 고른 것을 버린다
  const confirmTeam =
    pendingWinner && match && pendingWinner.matchId === match.id
      ? [match.team1, match.team2].find((t) => t?.id === pendingWinner.teamId)
      : undefined;

  const handleReport = async (winnerId: string) => {
    setIsReporting(true);
    setReportError(null);
    try {
      await onReportResult(match.id, winnerId);
      // The modal will likely close or re-render with updated `match` prop
    } catch (err: any) {
      setReportError(err.message || '결과 보고에 실패했습니다.');
    } finally {
      setIsReporting(false);
      setPendingWinner(null);
    }
  };

  const getStatusBadge = (status: Match['status']) => {
    switch (status) {
      case 'IN_PROGRESS':
        return <Badge variant="primary">진행 중</Badge>;
      case 'COMPLETED':
        return <Badge variant="success">종료</Badge>;
      case 'PENDING':
      default:
        return <Badge variant="secondary">대기 중</Badge>;
    }
  };

  // 호스트 또는 양 팀 팀장이 결과 보고 가능.
  // 스트리머 모드 방은 방장만 — 서버도 같은 규칙으로 막는다(match.service reportMatchResult).
  const isCaptainOfMatch =
    !!(user?.id && match.team1?.captain?.id && user.id === match.team1.captain.id) ||
    !!(user?.id && match.team2?.captain?.id && user.id === match.team2.captain.id);
  const canManageMatch = isHost || (!hostOnlyResult && isCaptainOfMatch);

  // 가위바위보 진행 중 여부 + 팀(A/B) 매핑.
  // 진영 확정(done) 결과는 세트가 시작된 뒤에도 계속 보여준다.
  const rpsActive = !!rps && (currentGameStatus === 'PENDING' || rps.phase === 'done');
  // 지금 세트의 블루 진영 팀. 방금 끝난 가위바위보 결과가 대진표 재조회보다 빠르다.
  const blueSideTeamId =
    (rps?.phase === 'done' ? rps.blueSideTeamId : null) ?? match.blueSideTeamId ?? null;
  // 끝난 대진엔 진영을 안 보인다 — 마지막 세트 진영만 남아 있어 오해를 부른다.
  const showSides = match.status !== 'COMPLETED';
  const teamNameById = (id: string) =>
    match.team1?.id === id ? getTeamDisplayName(match.team1)
      : match.team2?.id === id ? getTeamDisplayName(match.team2) : '팀';
  const rpsTeamA = rps ? { id: rps.teamAId, name: teamNameById(rps.teamAId), color: null } : null;
  const rpsTeamB = rps ? { id: rps.teamBId, name: teamNameById(rps.teamBId), color: null } : null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        (match.bestOf ?? 1) > 1
          ? `매치 #${match.matchNumber} · ${match.currentGameNumber ?? 1}세트`
          : `매치 #${match.matchNumber} 상세 정보`
      }
      size="full"
      // 좌측 라인업(팀당 5명 가로 한 줄)이 스크롤 없이 들어가려면 폭이 필요하다
      className="!max-w-[1560px]"
    >
      {/* 대진 요약 — 상태 배지를 별도 행으로 빼지 않고 제목 줄에 붙인다 */}
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex flex-wrap items-center gap-x-1.5 text-lg font-bold text-text-primary">
          {/* 진영이 정해졌으면 팀 이름 옆에 블루/레드 태그 */}
          {showSides && <SideTag side={getTeamSide(blueSideTeamId, match.team1)} />}
          {getTeamDisplayName(match.team1)}
          <span className="mx-1 text-sm font-medium text-text-tertiary">vs</span>
          {showSides && <SideTag side={getTeamSide(blueSideTeamId, match.team2)} />}
          {getTeamDisplayName(match.team2)}
        </p>
        {getStatusBadge(match.status)}
      </div>

      {/* 데스크톱: 좌측 라인업 / 우측 액션(스코어보드·가위바위보·코드·보고) 2컬럼.
          모바일: 스코어보드 → 액션 → 라인업 순서로 쌓인다. */}
      <div className="grid gap-4 py-2 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        {/* ── 우측(모바일 상단): 가위바위보 → 스코어보드·보고 → 코드 순 액션 컬럼 ── */}
        <div className="order-1 min-w-0 space-y-4 lg:order-2">
        {/* 가위바위보 진영 결정 — 지금 당장 해야 하는 일이라 맨 위 */}
        {rpsActive && rps && rpsTeamA && rpsTeamB && (
          <div className="rounded-xl border border-bg-tertiary bg-bg-secondary/40 p-3">
            <MatchRpsFlow
              rps={rps}
              reveal={rpsReveal}
              currentUserId={user?.id}
              teamA={rpsTeamA}
              teamB={rpsTeamB}
              onSubmit={(hand: RpsHand) => { void matchSocketHelpers.rpsSubmit(match.id, hand); }}
              onChooseSide={(side) => { void matchSocketHelpers.rpsChooseSide(match.id, side); }}
            />
            {rpsError && (
              <p className="mt-2 text-center text-sm text-accent-danger">{rpsError}</p>
            )}
          </div>
        )}

        {/* 스코어보드 & 승리 팀 보고 — 진행 중엔 점수를 지켜보다가 끝나면 여기서 보고한다 */}
        <div className="rounded-xl border border-bg-tertiary bg-bg-secondary/40 p-3 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-text-primary">
              {(match.bestOf ?? 1) > 1
                ? `${match.bestOf}판 ${Math.floor((match.bestOf ?? 1) / 2) + 1}선`
                : '단판'}
            </span>
            <span className="text-text-secondary">
              {match.status === 'COMPLETED'
                ? (match.bestOf ?? 1) > 1
                  ? '시리즈 종료'
                  : '경기 종료'
                : (match.bestOf ?? 1) > 1
                  ? `${match.currentGameNumber ?? 1}세트 진행 중`
                  : match.status === 'IN_PROGRESS'
                    ? '진행 중'
                    : '대기 중'}
            </span>
          </div>
          <div className="flex items-center justify-center gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-right text-sm font-bold',
                match.status === 'COMPLETED' && match.winner?.id === match.team1?.id
                  ? 'text-accent-gold'
                  : 'text-text-primary',
              )}
            >
              {getTeamDisplayName(match.team1)}
            </span>
            {(match.bestOf ?? 1) > 1 ? (
              <span className="flex shrink-0 items-baseline gap-1.5 px-1">
                <span className="text-2xl font-black tabular-nums text-accent-primary">
                  {match.team1?.score ?? 0}
                </span>
                <span className="text-xs font-bold text-text-muted">vs</span>
                <span className="text-2xl font-black tabular-nums text-accent-primary">
                  {match.team2?.score ?? 0}
                </span>
              </span>
            ) : (
              <span className="shrink-0 px-1 text-xs font-bold text-text-muted">vs</span>
            )}
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-sm font-bold',
                match.status === 'COMPLETED' && match.winner?.id === match.team2?.id
                  ? 'text-accent-gold'
                  : 'text-text-primary',
              )}
            >
              {getTeamDisplayName(match.team2)}
            </span>
          </div>
          {match.status !== 'COMPLETED' &&
            (match.bestOf ?? 1) > 1 &&
            (match.currentGameNumber ?? 1) > 1 && (
              <p className="text-center text-xs text-text-tertiary">
                직전 세트와 블루·레드 진영이 자동으로 교대됩니다.
              </p>
            )}

          {/* 다 끝나면 승자 확정 표시 */}
          {match.status === 'COMPLETED' && match.winner && (
            <div className="flex items-center justify-center gap-1.5 rounded-lg bg-accent-success/10 py-2 text-sm font-bold text-accent-success">
              <Trophy className="h-4 w-4" />
              {getTeamDisplayName(match.winner)} 승리
            </div>
          )}

          {/* 기록(Riot·방장 앱 결과창)과 입력된 승패가 달랐던 판 — 고쳤는지, 못 고쳤는지 알린다 */}
          {match.status === 'COMPLETED' && match.resultCheck && (
            <p
              className={cn(
                'rounded-lg px-3 py-2 text-xs break-keep',
                match.resultCheck.state === 'conflict'
                  ? 'bg-accent-warning/10 text-accent-warning'
                  : 'bg-bg-tertiary/60 text-text-secondary',
              )}
            >
              {match.resultCheck.state === 'conflict'
                ? `${RESULT_SOURCE_LABEL[match.resultCheck.source]}으로는 ${match.resultCheck.to ?? '상대 팀'} 승리예요. 대진이 이미 다음으로 넘어가 자동으로 고치지 못했어요.`
                : `입력된 승패가 ${RESULT_SOURCE_LABEL[match.resultCheck.source]}과 달라 ${match.resultCheck.to ?? '상대 팀'} 승리로 고쳤어요.`}
            </p>
          )}

          {/* 스트리머 모드 방의 팀장 — 버튼이 왜 없는지 알려 준다 */}
          {hostOnlyResult && !isHost && isCaptainOfMatch && currentGameStatus === 'IN_PROGRESS' && (
            <p className="border-t border-bg-tertiary pt-3 text-xs text-text-secondary">
              스트리머 모드 방이라 경기 승패는 방장이 입력합니다.
            </p>
          )}

          {/* 세트가 끝나면 스코어보드에서 바로 보고한다 */}
          {canManageMatch && currentGameStatus === 'IN_PROGRESS' && (
            <div className="border-t border-bg-tertiary pt-3">
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-text-primary">
                <ShieldCheck className="h-4 w-4 text-accent-primary" />
                승리 팀 보고
              </h3>
              {confirmTeam ? (
                // 2단계 — 고른 팀이 맞는지 확인. 기록하면 대진이 바로 다음으로 넘어간다.
                <div className="rounded-lg bg-bg-tertiary/60 p-3">
                  <p className="text-sm font-semibold text-text-primary break-keep">
                    {getTeamDisplayName(confirmTeam)} 승리가 맞나요?
                  </p>
                  <p className="mt-0.5 text-xs text-text-secondary break-keep">
                    기록하면 대진이 바로 다음으로 넘어가요.
                  </p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <Button
                      variant="outline"
                      onClick={() => setPendingWinner(null)}
                      disabled={isReporting}
                    >
                      다시 고르기
                    </Button>
                    <Button
                      onClick={() => handleReport(confirmTeam.id)}
                      disabled={isReporting}
                    >
                      {isReporting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        '맞아요, 기록'
                      )}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    variant="outline"
                    onClick={() =>
                      setPendingWinner({ matchId: match.id, teamId: match.team1!.id })
                    }
                  >
                    {getTeamDisplayName(match.team1)} 승리
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() =>
                      setPendingWinner({ matchId: match.id, teamId: match.team2!.id })
                    }
                  >
                    {getTeamDisplayName(match.team2)} 승리
                  </Button>
                </div>
              )}
              {reportError && (
                <Alert variant="destructive" className="mt-2">
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle>오류</AlertTitle>
                  <AlertDescription>{reportError}</AlertDescription>
                </Alert>
              )}
            </div>
          )}
        </div>

        {currentGameStatus === 'PENDING' && !rpsActive && match.team1 && match.team2 && (() => {
          const captainAId = rpsReadyState?.captainAId ?? match.team1.captain?.id;
          const captainBId = rpsReadyState?.captainBId ?? match.team2.captain?.id;
          const isCaptain = !!(user?.id && (user.id === captainAId || user.id === captainBId));
          const isReady = isCaptain && !!(user?.id && rpsReadyState?.readyIds.includes(user.id));
          const aReady = captainAId ? (rpsReadyState?.readyIds.includes(captainAId) ?? false) : false;
          const bReady = captainBId ? (rpsReadyState?.readyIds.includes(captainBId) ?? false) : false;
          return (
            <div className="rounded-xl border border-bg-tertiary bg-bg-secondary/40 p-3 space-y-3">
              <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
                <Swords className="h-4 w-4 text-accent-primary" />
                {(match.currentGameNumber ?? 1) > 1
                  ? "다음 세트 시작 준비"
                  : "진영 결정 준비"}
              </h3>
              <div className="grid grid-cols-2 gap-2">
                {([
                  { team: match.team1, ready: aReady },
                  { team: match.team2, ready: bReady },
                ] as const).map(({ team, ready }) => (
                  <div key={team.id} className={cn(
                    "flex flex-col items-center gap-1 py-3 rounded-xl border transition-colors",
                    ready ? "border-accent-success bg-accent-success/10" : "border-bg-tertiary bg-bg-secondary",
                  )}>
                    <span className="text-xs font-semibold text-text-primary truncate max-w-[90%]">{team.name}</span>
                    <span className="text-xl">{ready ? "✅" : "⏳"}</span>
                    <span className={cn("text-xs", ready ? "text-accent-success font-medium" : "text-text-tertiary")}>
                      {ready ? "준비 완료" : "대기 중"}
                    </span>
                  </div>
                ))}
              </div>
              {isCaptain ? (
                <Button
                  className="w-full"
                  variant={isReady ? "secondary" : "primary"}
                  onClick={async () => {
                    setIsStarting(true);
                    try {
                      await matchSocketHelpers.rpsCaptainReady(match.id);
                    } finally {
                      setIsStarting(false);
                    }
                  }}
                  disabled={isStarting}
                >
                  {isStarting
                    ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    : isReady
                      ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      : <Swords className="mr-2 h-4 w-4" />}
                  {isReady ? "상대 팀장 대기 중..." : "준비 완료"}
                </Button>
              ) : (
                <p className="text-xs text-text-tertiary text-center">
                  {rpsReadyState?.captainAIsBot || rpsReadyState?.captainBIsBot
                    ? (match.currentGameNumber ?? 1) > 1
                      ? "봇은 자동으로 준비합니다"
                      : "봇은 자동으로 준비하고 가위바위보에 참여합니다"
                    : "팀장만 준비할 수 있습니다"}
                </p>
              )}
            </div>
          );
        })()}

        {/* 토너먼트 코드 — 행동 섹션 아래, 라인업 위 */}
        {match.status !== 'COMPLETED' && !rpsActive && (
          <div>
            <h3 className="text-md font-semibold mb-2 text-text-primary">토너먼트 코드</h3>
            {match.tournamentCode ? (
              <div className="flex items-center gap-2">
                <code className="flex-grow p-2 bg-bg-tertiary rounded font-mono text-text-primary select-all">
                  {match.tournamentCode}
                </code>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={handleCopyCode}
                  title="토너먼트 코드 복사"
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
            ) : (
              <p className="text-sm text-text-secondary text-center py-2">
                {!match.team1 || !match.team2
                  ? "팀이 확정되면 코드가 자동 생성됩니다."
                  : "커스텀 게임을 생성하고 직접 입장해주세요."}
              </p>
            )}
            {copied && <p className="text-xs text-accent-success mt-2 text-center">코드가 복사되었습니다!</p>}
          </div>
        )}

        </div>

        {/* ── 좌측: 팀 라인업 (모바일에선 맨 아래) ── */}
        <div className="order-2 min-w-0 lg:order-1">
          <LaneRoster
            teamA={fullMatch?.teamA}
            teamB={fullMatch?.teamB}
            fallbackTeam1Name={getTeamDisplayName(match.team1)}
            fallbackTeam2Name={getTeamDisplayName(match.team2)}
            winnerId={fullMatch?.winnerId}
            isLoading={!fullMatch && isLoadingDetails}
            onOpenProfile={setProfileUserId}
          />
        </div>
      </div>

      <div className="flex justify-end gap-3 pt-4">
        <Button variant="outline" onClick={onClose}>
          닫기
        </Button>
      </div>
      <PlayerProfileModal userId={profileUserId} onClose={() => setProfileUserId(null)} />
    </Modal>
  );
}

// ========================================
// LaneRoster — 라인별 (TOP/JUNGLE/MID/ADC/SUPPORT) 양팀 선수 표
// 호버 시 닉#태그 + 티어 + 주라인 + 주라인 선호 챔피언을 툴팁으로 표시
// ========================================

function LaneRoster({
  teamA,
  teamB,
  fallbackTeam1Name,
  fallbackTeam2Name,
  winnerId,
  isLoading = false,
  onOpenProfile,
}: {
  teamA?: FullMatchDetails['teamA'];
  teamB?: FullMatchDetails['teamB'];
  fallbackTeam1Name: string;
  fallbackTeam2Name: string;
  winnerId?: string;
  isLoading?: boolean;
  onOpenProfile: (userId: string) => void;
}) {
  // 라인별로 멤버를 분류. assignedRole이 없거나 알 수 없으면 'UNASSIGNED' 버킷에 모음.
  const groupByLane = (members?: MatchMember[]) => {
    const map = new Map<LaneKey | 'UNASSIGNED', MatchMember[]>();
    for (const m of members ?? []) {
      const lane = normalizeLane(m.assignedRole) ?? 'UNASSIGNED';
      if (!map.has(lane)) map.set(lane, []);
      map.get(lane)!.push(m);
    }
    return map;
  };

  const teamADisplay = teamA ? getTeamDisplayName({ id: teamA.id, name: teamA.name, captain: teamA.captain }) : fallbackTeam1Name;
  const teamBDisplay = teamB ? getTeamDisplayName({ id: teamB.id, name: teamB.name, captain: teamB.captain }) : fallbackTeam2Name;
  const isAWinner = winnerId && teamA && winnerId === teamA.id;
  const isBWinner = winnerId && teamB && winnerId === teamB.id;

  return (
    <section>
      <div className="mb-3 flex items-end justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-text-primary">팀 라인업</h3>
          <p className="mt-0.5 text-xs text-text-secondary">
            역할 선택에서 확정한 라인 기준 선호 챔피언입니다.
          </p>
        </div>
        <span className="hidden shrink-0 text-xs text-text-tertiary sm:block">선호 순서대로 최대 5개</span>
      </div>
      {isLoading ? (
        // 로드 전에 빈 패널을 그리면 "선수 정보가 없습니다"가 깜빡인다
        <div className="flex justify-center rounded-lg border border-bg-tertiary bg-bg-secondary py-10">
          <Loader2 className="h-6 w-6 animate-spin text-text-secondary" />
        </div>
      ) : (
        // 두 팀을 좌우로 나란히 놓고 각 팀은 라인 순서대로 세로로 쌓는다.
        // 같은 라인끼리 수평으로 마주 보게 되어 비교가 바로 된다.
        <div className="grid gap-3 lg:grid-cols-2">
          <TeamRosterPanel
            team={teamA}
            displayName={teamADisplay}
            isWinner={!!isAWinner}
            groupByLane={groupByLane}
            onOpenProfile={onOpenProfile}
          />
          <TeamRosterPanel
            team={teamB}
            displayName={teamBDisplay}
            isWinner={!!isBWinner}
            groupByLane={groupByLane}
            onOpenProfile={onOpenProfile}
          />
        </div>
      )}
    </section>
  );
}

function TeamRosterPanel({
  team,
  displayName,
  isWinner,
  groupByLane,
  onOpenProfile,
}: {
  team?: FullMatchDetails['teamA'];
  displayName: string;
  isWinner: boolean;
  groupByLane: (members?: MatchMember[]) => Map<LaneKey | 'UNASSIGNED', MatchMember[]>;
  onOpenProfile: (userId: string) => void;
}) {
  const membersByLane = groupByLane(team?.members);
  const orderedMembers = [
    ...LANES.flatMap((lane) => membersByLane.get(lane) ?? []),
    ...(membersByLane.get('UNASSIGNED') ?? []),
  ];
  const memberScores = orderedMembers.map((member) => {
    const lane = normalizeLane(member.assignedRole);
    const score = lane
      ? member.user.riotAccounts?.[0]?.balanceScores?.[lane]
      : undefined;
    return typeof score === 'number' && Number.isFinite(score) ? score : null;
  });
  const hasCompleteTeamScore =
    memberScores.length > 0 && memberScores.every((score) => score !== null);
  const teamScore = hasCompleteTeamScore
    ? memberScores.reduce<number>((total, score) => total + (score ?? 0), 0)
    : null;

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-bg-tertiary bg-bg-secondary">
      <div className="flex items-center justify-between gap-3 border-b border-bg-tertiary bg-bg-tertiary/60 px-3 py-2">
        <span className={cn('min-w-0 truncate text-sm font-bold', isWinner ? 'text-accent-gold' : 'text-text-primary')}>
          {isWinner && <Trophy className="mr-1 inline h-4 w-4" />}
          {displayName}
        </span>
        <span className="flex shrink-0 items-baseline gap-1.5">
          <span className="text-[11px] font-medium text-text-secondary">팀 총점</span>
          <strong className="text-lg font-black tabular-nums text-accent-primary">
            {teamScore !== null ? teamScore.toFixed(1) : '-'}
          </strong>
        </span>
      </div>
      <div className="divide-y divide-bg-tertiary">
        {orderedMembers.map((member) => (
          <RosterPlayerRow key={member.user.id} member={member} onOpenProfile={onOpenProfile} />
        ))}
        {orderedMembers.length === 0 && (
          <div className="px-4 py-8 text-center text-sm text-text-tertiary">선수 정보가 없습니다.</div>
        )}
      </div>
    </div>
  );
}

// 선수 한 명 = 한 줄. 5명이 세로로 쌓여도 스크롤이 안 생기도록 압축한다.
function RosterPlayerRow({ member, onOpenProfile }: { member: MatchMember; onOpenProfile: (userId: string) => void }) {
  const lane = normalizeLane(member.assignedRole);
  const riotAccount = member.user.riotAccounts?.[0];
  const lineScore = lane ? riotAccount?.balanceScores?.[lane] : undefined;
  const champions = (riotAccount?.championPreferences ?? [])
    .filter((preference) => normalizeLane(preference.role) === lane)
    .sort((left, right) => left.order - right.order)
    .slice(0, 5);

  return (
    <div className="min-w-0 px-3 py-2">
      {/* 윗줄: 라인 · 선수 · 티어 · 라인 점수 */}
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex w-14 shrink-0 items-center gap-1 text-xs font-bold text-text-secondary">
          {lane ? <PositionIcon position={lane} className="!h-4 !w-4 shrink-0" /> : null}
          {lane ? POSITION_LABELS[lane] : '미정'}
        </span>
        <div className="min-w-0 flex-1">
          <PlayerCell member={member} onOpenProfile={onOpenProfile} />
        </div>
        <TierBadge
          tier={riotAccount?.tier}
          rank={riotAccount?.rank}
          size="sm"
          className="shrink-0 text-[10px]"
        />
        <strong className="w-10 shrink-0 text-right text-sm tabular-nums text-accent-primary">
          {typeof lineScore === 'number' && Number.isFinite(lineScore) ? lineScore.toFixed(1) : '-'}
        </strong>
      </div>
      {/* 아랫줄: 선호 챔피언 — 초상화를 키워 한눈에 알아보게 하고, 폭은 윗줄과 나눠 쓴다 */}
      <div className="mt-1.5 flex gap-1 pl-16">
        {champions.length > 0 ? (
          champions.map((preference) => (
            <ChampionIcon
              key={`${member.user.id}-${preference.championId}`}
              championId={preference.championId}
              size={34}
            />
          ))
        ) : (
          <span className="text-[10px] leading-[34px] text-text-tertiary">선호 챔피언 없음</span>
        )}
      </div>
    </div>
  );
}

// 한 명의 선수 셀 — 호버하면 PlayerHoverCard 표시
function PlayerCell({ member, onOpenProfile }: { member: MatchMember; onOpenProfile: (userId: string) => void }) {
  const [hovered, setHovered] = useState<DOMRect | null>(null);
  const hoverTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHoverClose = () => { if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current); };
  const scheduleHoverClose = () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => setHovered(null), 80);
  };

  return (
    <>
      <div
        className="relative flex min-w-0 items-center gap-2 py-0.5 cursor-default"
        onMouseEnter={(e) => {
          cancelHoverClose();
          const rect = e.currentTarget.getBoundingClientRect();
          hoverTimerRef.current = setTimeout(() => setHovered(rect), 300);
        }}
        onMouseLeave={scheduleHoverClose}
      >
        <div className="h-7 w-7 flex-shrink-0 overflow-hidden rounded-full bg-bg-tertiary">
          {member.user.avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={member.user.avatar} alt={member.user.username} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-[10px] font-bold text-text-tertiary">
              {member.user.username.charAt(0).toUpperCase()}
            </div>
          )}
        </div>
        <span className="truncate text-sm font-medium text-text-primary">{member.user.username}</span>
      </div>
      {hovered && (
        <PlayerHoverCard
          userId={member.user.id}
          anchorRect={hovered}
          onOpenProfile={(uid) => { setHovered(null); onOpenProfile(uid); }}
          onMouseEnter={cancelHoverClose}
          onMouseLeave={scheduleHoverClose}
        />
      )}
    </>
  );
}
