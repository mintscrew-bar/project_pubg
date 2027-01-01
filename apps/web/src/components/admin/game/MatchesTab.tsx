"use client";

import { useEffect, useMemo, useState } from "react";
import {
  adminApi,
  type AdminInternalMatch,
  type AdminInternalMatchDetail,
} from "@/lib/api-client";
import { ChampionImage } from "@/components/ChampionImage";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  LoadingSpinner,
  Modal,
} from "@/components/ui";
import {
  ChevronLeft,
  ChevronRight,
  Crown,
  Database,
  Search,
  Swords,
  Trash2,
  Trophy,
} from "lucide-react";

import type { AddToast } from "../shared";
import { useQueryDataSetter } from "@/hooks/useQuerySetter";
import { useQuery, useQueryClient } from "@tanstack/react-query";

const PAGE_SIZE = 20;

const STATUS_LABELS: Record<string, string> = {
  PENDING: "대기",
  IN_PROGRESS: "진행중",
  COMPLETED: "완료",
  CANCELLED: "취소",
};

const STATUS_VARIANTS: Record<string, "default" | "secondary" | "danger"> = {
  PENDING: "secondary",
  IN_PROGRESS: "default",
  COMPLETED: "default",
  CANCELLED: "danger",
};

const TEAM_MODE_LABELS: Record<string, string> = {
  SNAKE_DRAFT: "스네이크",
  AUCTION: "경매",
  MANUAL_TEAM: "수동 편성",
  RANDOM: "랜덤",
};

const POSITION_ORDER = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];

/** 초 단위 게임 시간을 "32분 14초" 형태로 */
function formatDuration(seconds: number | null) {
  if (!seconds || seconds <= 0) return "-";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}분 ${String(s).padStart(2, "0")}초`;
}

function formatDateTime(value: string | null) {
  if (!value) return "-";
  return new Date(value).toLocaleString("ko-KR", {
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 참가자를 라인 순서로 정렬 — Riot 표기와 동일한 순서로 읽히게 한다 */
function sortByPosition<T extends { position: string }>(list: T[]) {
  return [...list].sort((a, b) => {
    const ai = POSITION_ORDER.indexOf(a.position?.toUpperCase());
    const bi = POSITION_ORDER.indexOf(b.position?.toUpperCase());
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
}

export function MatchesTab({
  addToast,
  isAdmin = false,
}: {
  addToast: AddToast;
  isAdmin?: boolean;
}) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [collected, setCollected] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);

  // 서버 조회는 React Query 로 — 효과 안에서 setLoading·setMatches 를 부르지 않는다
  // (react-hooks/set-state-in-effect). 조건이 바뀌면 키가 바뀌어 새로 불러온다.
  const matchesQuery = useQuery({
    queryKey: ["admin-internal-matches", page, status, collected, search],
    queryFn: () =>
      adminApi.getInternalMatches({
        page,
        limit: PAGE_SIZE,
        status: (status || undefined) as
          AdminInternalMatch["status"] | undefined,
        collected: (collected || undefined) as
          "collected" | "pending" | undefined,
        search: search || undefined,
      }),
  });
  const matches: AdminInternalMatch[] = matchesQuery.data?.matches ?? [];
  const total: number = matchesQuery.data?.total ?? 0;
  const loading = matchesQuery.isLoading;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useEffect(() => {
    if (matchesQuery.isError) addToast("게임 기록 로드 실패", "error");
  }, [matchesQuery.isError, addToast]);

  const submitSearch = () => {
    setSearch(searchInput.trim());
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-text-primary">게임 기록</h2>
          <p className="mt-0.5 text-xs text-text-muted">
            실제로 진행된 게임 매치만 표시합니다. (외부 랭크 전적은 제외)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitSearch();
              }}
              placeholder="방 이름 · 호스트"
              aria-label="게임 기록 검색"
              className="h-9 w-48 pl-9 text-sm"
            />
          </div>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            aria-label="매치 상태 필터"
            className="rounded-lg bg-bg-tertiary px-3 py-1.5 text-sm text-text-primary focus:outline-none"
          >
            <option value="">전체 상태</option>
            <option value="COMPLETED">완료</option>
            <option value="IN_PROGRESS">진행중</option>
            <option value="PENDING">대기</option>
            <option value="CANCELLED">취소</option>
          </select>
          <select
            value={collected}
            onChange={(e) => {
              setCollected(e.target.value);
              setPage(1);
            }}
            aria-label="전적 수집 여부 필터"
            className="rounded-lg bg-bg-tertiary px-3 py-1.5 text-sm text-text-primary focus:outline-none"
          >
            <option value="">수집 전체</option>
            <option value="collected">수집 완료</option>
            <option value="pending">미수집</option>
          </select>
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex justify-center py-12">
              <LoadingSpinner />
            </div>
          ) : matches.length === 0 ? (
            <p className="py-12 text-center text-text-muted">
              조건에 맞는 게임 기록이 없습니다.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-sm">
                <thead>
                  <tr className="border-b border-bg-tertiary text-text-muted">
                    <th className="px-4 py-3 text-left font-medium">
                      방 / 호스트
                    </th>
                    <th className="px-4 py-3 text-left font-medium">대진</th>
                    <th className="px-4 py-3 text-left font-medium">승자</th>
                    <th className="px-4 py-3 text-left font-medium">인원</th>
                    <th className="px-4 py-3 text-left font-medium">시간</th>
                    <th className="px-4 py-3 text-left font-medium">상태</th>
                    <th className="px-4 py-3 text-left font-medium">전적</th>
                    <th className="px-4 py-3 text-left font-medium">
                      진행 시각
                    </th>
                    <th className="px-4 py-3 text-left font-medium">액션</th>
                  </tr>
                </thead>
                <tbody>
                  {matches.map((match) => (
                    <tr
                      key={match.id}
                      className="border-b border-bg-tertiary/50 hover:bg-bg-tertiary/30"
                    >
                      <td className="px-4 py-3">
                        <div className="font-medium text-text-primary">
                          {match.room?.name ?? "삭제된 방"}
                        </div>
                        <div className="text-xs text-text-muted">
                          {match.room?.host?.username ?? "-"}
                          {match.room?.teamMode && (
                            <>
                              {" · "}
                              {TEAM_MODE_LABELS[match.room.teamMode] ??
                                match.room.teamMode}
                            </>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-text-secondary">
                        {match.teamA?.name ?? "?"} vs {match.teamB?.name ?? "?"}
                        {match.bracketRound && (
                          <div className="text-xs text-text-muted">
                            {match.bracketRound}
                            {match.matchNumber ? ` #${match.matchNumber}` : ""}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {match.winner ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-accent-success">
                            <Trophy className="h-3.5 w-3.5" />
                            {match.winner.name}
                          </span>
                        ) : (
                          <span className="text-text-muted">-</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-text-muted">
                        {match._count.participants}명
                      </td>
                      <td className="px-4 py-3 text-text-muted">
                        {formatDuration(match.gameDuration)}
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          variant={STATUS_VARIANTS[match.status] ?? "default"}
                          className="text-[10px]"
                        >
                          {STATUS_LABELS[match.status] ?? match.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        {match.dataCollected ? (
                          <span className="inline-flex items-center gap-1 text-xs text-accent-success">
                            <Database className="h-3.5 w-3.5" />
                            수집됨
                          </span>
                        ) : (
                          <span
                            className="text-xs text-text-muted"
                            title={`수집 시도 ${match.collectAttempts}회`}
                          >
                            미수집
                            {match.collectAttempts > 0 &&
                              ` (${match.collectAttempts}회 시도)`}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-text-muted">
                        {formatDateTime(match.completedAt ?? match.createdAt)}
                      </td>
                      <td className="px-4 py-3">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setDetailId(match.id)}
                        >
                          상세
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-3">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            aria-label="이전 페이지"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-sm text-text-secondary">
            {page} / {totalPages} (총 {total}건)
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            aria-label="다음 페이지"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}

      {detailId && (
        <MatchDetailModal
          matchId={detailId}
          isAdmin={isAdmin}
          onClose={() => setDetailId(null)}
          addToast={addToast}
        />
      )}
    </div>
  );
}

function MatchDetailModal({
  matchId,
  isAdmin,
  onClose,
  addToast,
}: {
  matchId: string;
  isAdmin: boolean;
  onClose: () => void;
  addToast: AddToast;
}) {
  const [retrying, setRetrying] = useState(false);
  // 상세 — 고른 경기가 바뀌면 키가 바뀌어 새로 불러온다. 수집 재시도 직후엔 캐시를 고친다(setDetail).
  const detailKey = ["admin-internal-match", matchId];
  const detailQuery = useQuery({
    queryKey: detailKey,
    queryFn: () =>
      adminApi.getInternalMatchDetail(
        matchId,
      ) as Promise<AdminInternalMatchDetail>,
  });
  const detail = detailQuery.data ?? null;
  const loading = detailQuery.isLoading;
  const setDetail = useQueryDataSetter<AdminInternalMatchDetail | null>(
    detailKey,
    null,
  );
  // 못 불러오면 예전처럼 알리고 창을 닫는다
  useEffect(() => {
    if (!detailQuery.isError) return;
    addToast("게임 상세 로드 실패", "error");
    onClose();
  }, [detailQuery.isError, addToast, onClose]);

  // 참가자를 Nexus 팀 기준으로 나눈다. 전적 미수집 매치는 참가자 자체가 비어 있을 수 있다.
  const teams = useMemo(() => {
    if (!detail) return [];
    const groups: {
      id: string | null;
      name: string;
      isWinner: boolean;
      isBlueSide: boolean;
      players: AdminInternalMatchDetail["participants"];
      stats: AdminInternalMatchDetail["teamStats"][number] | undefined;
    }[] = [];

    for (const team of [detail.teamA, detail.teamB]) {
      if (!team) continue;
      groups.push({
        id: team.id,
        name: team.name,
        isWinner: detail.winnerId === team.id,
        isBlueSide: detail.blueSideTeamId === team.id,
        players: sortByPosition(
          detail.participants.filter((p) => p.teamId === team.id),
        ),
        stats: detail.teamStats.find((s) => s.teamId === team.id),
      });
    }
    return groups;
  }, [detail]);

  // 어느 팀에도 매칭되지 않은 참가자(팀 삭제 등) — 누락 없이 보여준다.
  const orphanPlayers = useMemo(() => {
    if (!detail) return [];
    const teamIds = new Set(teams.map((t) => t.id));
    return sortByPosition(
      detail.participants.filter((p) => !p.teamId || !teamIds.has(p.teamId)),
    );
  }, [detail, teams]);

  return (
    <Modal isOpen onClose={onClose} title="게임 상세" size="lg">
      {loading || !detail ? (
        <div className="flex justify-center py-16">
          <LoadingSpinner />
        </div>
      ) : (
        <div className="space-y-5">
          {/* 요약 */}
          <div className="rounded-xl border border-bg-tertiary bg-bg-tertiary/30 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-text-primary">
                {detail.room?.name ?? "삭제된 방"}
              </span>
              <Badge
                variant={STATUS_VARIANTS[detail.status] ?? "default"}
                className="text-[10px]"
              >
                {STATUS_LABELS[detail.status] ?? detail.status}
              </Badge>
              {detail.dataCollected && (
                <Badge variant="secondary" className="text-[10px]">
                  전적 수집됨
                </Badge>
              )}
            </div>

            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3">
              <SummaryItem
                label="호스트"
                value={detail.room?.host?.username ?? "-"}
              />
              <SummaryItem
                label="팀 구성"
                value={
                  detail.room?.teamMode
                    ? (TEAM_MODE_LABELS[detail.room.teamMode] ??
                      detail.room.teamMode)
                    : "-"
                }
              />
              <SummaryItem
                label="게임 시간"
                value={formatDuration(detail.gameDuration)}
              />
              <SummaryItem
                label="시작"
                value={formatDateTime(detail.startedAt)}
              />
              <SummaryItem
                label="종료"
                value={formatDateTime(detail.completedAt)}
              />
              <SummaryItem label="패치" value={detail.patchVersion ?? "-"} />
              <SummaryItem
                label="Riot 매치 ID"
                value={detail.riotMatchId ?? "-"}
              />
              <SummaryItem
                label="MVP"
                value={detail.mvpUser?.username ?? "-"}
              />
              <SummaryItem
                label="ACE"
                value={detail.aceUser?.username ?? "-"}
              />
            </dl>

            {!detail.dataCollected && (
              <p className="mt-3 text-xs text-text-muted">
                아직 Riot 전적이 수집되지 않았습니다. 수집 시도{" "}
                {detail.collectAttempts}회
                {detail.lastCollectAttemptAt &&
                  ` · 마지막 시도 ${formatDateTime(detail.lastCollectAttemptAt)}`}
              </p>
            )}
            {/* 시도 상한을 넘기면 수집기가 이 경기를 더 안 본다. Riot 쪽 문제가
                풀린 뒤 횟수를 0 으로 돌려 다시 대상에 넣는다.
                코드 없는 경기도 외부 토너먼트 코드로 했을 수 있어 버튼을 연다 —
                그런 경기는 서버가 바로 크로스레퍼런스를 돌린다. */}
            {/* 이미 수집된 경기도 Riot 매치 ID 가 있으면 "다시 수집"으로 연다.
                11-02 이전 저장분은 부계정·대타를 빼고 저장했다 — 다시 받으면 채워진다. */}
            {isAdmin &&
              (!detail.dataCollected ||
                !!detail.riotMatchId ||
                detail.dataSource === "client") &&
              detail.status === "COMPLETED" && (
                <button
                  type="button"
                  disabled={retrying}
                  onClick={async () => {
                    setRetrying(true);
                    try {
                      const { mode } = await adminApi.retryMatchCollection(
                        detail.id,
                      );
                      addToast(
                        mode === "crossref"
                          ? "Riot 에서 찾기 시작했습니다. 1~10분 뒤 새로고침해 보세요."
                          : "다음 수집 주기(15분 이내)에 다시 가져옵니다.",
                        "success",
                      );
                      setDetail({
                        ...detail,
                        collectAttempts: 0,
                        lastCollectAttemptAt: null,
                      });
                    } catch (error: any) {
                      addToast(
                        error?.response?.data?.message ?? "처리 실패",
                        "error",
                      );
                    } finally {
                      setRetrying(false);
                    }
                  }}
                  className="mt-2 rounded-lg bg-bg-tertiary px-3 py-1.5 text-xs font-medium text-text-secondary hover:text-text-primary disabled:opacity-50"
                >
                  {/* 방장 결과창 전적은 Riot 기록을 찾아 덮어쓴다 */}
                  {detail.dataSource === "client"
                    ? "Riot 기록 찾기 (결과창 전적 덮어쓰기)"
                    : detail.dataCollected
                      ? "다시 수집 (빠진 참가자 채우기)"
                      : "수집 재시도 (시도 횟수 초기화)"}
                </button>
              )}
          </div>

          {/* 팀별 스코어보드 */}
          {teams.length === 0 ? (
            <p className="py-8 text-center text-sm text-text-muted">
              팀 정보가 없습니다.
            </p>
          ) : (
            teams.map((team) => (
              <TeamScoreboard key={team.id ?? team.name} team={team} />
            ))
          )}

          {orphanPlayers.length > 0 && (
            <TeamScoreboard
              team={{
                id: null,
                name: "팀 미상",
                isWinner: false,
                isBlueSide: false,
                players: orphanPlayers,
                stats: undefined,
              }}
            />
          )}

          {/* 잘못된 기록 정정 — 메달·전적이 바뀌는 조치라 관리자만 */}
          {isAdmin && (
            <MatchCorrectionPanel
              detail={detail}
              addToast={addToast}
              onDeleted={onClose}
            />
          )}
        </div>
      )}
    </Modal>
  );
}

/**
 * 내전 기록 정정 칸 — 승패 바꾸기·무효 매치 삭제.
 *
 * 두 조치 모두 사유를 받아 감사 로그·메달 회수 기록에 남긴다. 서버가
 * 메달 회수/지급과 참가자 전적·랭킹 재계산까지 한 번에 처리한다.
 * 대진표 다음 라운드에 이미 반영된 경기·다전제 세트는 서버가 막고 이유를 돌려준다.
 */
function MatchCorrectionPanel({
  detail,
  addToast,
  onDeleted,
}: {
  detail: AdminInternalMatchDetail;
  addToast: AddToast;
  onDeleted: () => void;
}) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"winner" | "delete" | null>(null);
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);

  // 지금 이긴 쪽의 반대 칸이 바꿀 대상이다. 승자가 비어 있으면(무승부·미기록) 고를 수 없다.
  const winnerKey = detail.winner?.id ?? detail.winnerId;
  const currentSlot =
    winnerKey && winnerKey === detail.teamA?.id
      ? "A"
      : winnerKey && winnerKey === detail.teamB?.id
        ? "B"
        : null;
  const targetSlot =
    currentSlot === "A" ? "B" : currentSlot === "B" ? "A" : null;
  const targetTeam = targetSlot === "A" ? detail.teamA : detail.teamB;
  const canChangeWinner =
    detail.status === "COMPLETED" && !!targetSlot && !!targetTeam;

  const open = (next: "winner" | "delete") => {
    setMode((prev) => (prev === next ? null : next));
    setMemo("");
  };

  /**
   * 정정 뒤 화면 캐시를 전부 낡은 것으로 표시해 바뀐 승패·삭제가 어디서든 바로 보이게 한다.
   *
   * 관리자 목록·상세만 비우면, 정정 직전에 받아 둔 참가자 프로필의 내전 승률
   * (hoverProfile, 10분 재사용)·랭킹·내전 기록이 그대로 남는다. 서버는 이미 다시
   * 계산했는데 같은 탭에서 프로필을 열면 예전 승률이 보였다(2026-12-05).
   * 어떤 참가자의 어떤 화면이 캐시에 있는지 일일이 고르기보다 전체를 무효화한다 —
   * 지금 화면에 떠 있는 것만 다시 받고 나머지는 다음에 열 때 새로 받는다.
   *
   * 삭제한 매치의 상세는 다시 받으면 404 라서 무효화 대신 캐시에서 지운다.
   */
  const refresh = async (deleted: boolean) => {
    if (deleted) {
      queryClient.removeQueries({
        queryKey: ["admin-internal-match", detail.id],
      });
    }
    await queryClient.invalidateQueries();
  };

  const submit = async () => {
    const reason = memo.trim();
    if (!reason || !mode) return;
    setBusy(true);
    try {
      if (mode === "winner" && targetSlot) {
        const result = await adminApi.changeInternalMatchWinner(
          detail.id,
          targetSlot,
          reason,
        );
        addToast(
          `${result.winnerName ?? "상대 팀"} 승리로 고쳤습니다. 메달 회수 ${result.medalClawed} · 지급 ${result.medalGranted}`,
          "success",
        );
        setMode(null);
        setMemo("");
        await refresh(false);
      } else if (mode === "delete") {
        const result = await adminApi.deleteInternalMatch(detail.id, reason);
        addToast(
          `매치를 삭제했습니다. 메달 ${result.medalClawed}개 회수 · 참가자 ${result.affectedUsers}명 전적 재계산`,
          "success",
        );
        // 상세 창을 먼저 닫아 지워진 매치를 다시 부르지 않게 한다
        onDeleted();
        await refresh(true);
      }
    } catch (error: any) {
      addToast(error?.response?.data?.message ?? "처리 실패", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl bg-bg-tertiary/30 p-4">
      <p className="text-sm font-semibold text-text-primary">기록 정정</p>
      <p className="mt-1 text-xs text-text-muted">
        승패를 바꾸거나 무효 매치를 지웁니다. 그 판 메달과 참가자 전적·랭킹이
        함께 바뀝니다.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        {canChangeWinner && (
          <Button
            size="sm"
            variant={mode === "winner" ? "primary" : "outline"}
            onClick={() => open("winner")}
            disabled={busy}
          >
            <Trophy className="mr-1.5 h-3.5 w-3.5" />
            {targetTeam!.name} 승리로 바꾸기
          </Button>
        )}
        <Button
          size="sm"
          variant={mode === "delete" ? "danger" : "outline"}
          onClick={() => open("delete")}
          disabled={busy}
        >
          <Trash2 className="mr-1.5 h-3.5 w-3.5" />
          매치 삭제
        </Button>
      </div>

      {mode && (
        <div className="mt-3 space-y-2">
          <p className="text-xs text-text-secondary">
            {mode === "winner" ? (
              <>
                <b className="text-text-primary">{targetTeam?.name}</b> 승리로
                고칩니다. 잘못 받은 승리 메달은 회수하고, 실제 승자에게 승리
                메달을 줍니다.
              </>
            ) : (
              <>
                이 매치를 <b className="text-accent-danger">완전히 지웁니다</b>.
                이 판으로 지급된 메달은 모두 회수(무효 처리)되고, 되돌릴 수
                없습니다.
              </>
            )}
          </p>
          <Input
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            placeholder="사유 (예: 테스트 방, 결과 잘못 입력)"
            maxLength={500}
          />
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setMode(null)}
              disabled={busy}
            >
              취소
            </Button>
            <Button
              size="sm"
              variant={mode === "delete" ? "danger" : "primary"}
              onClick={submit}
              disabled={busy || !memo.trim()}
            >
              {busy ? "처리 중…" : mode === "delete" ? "삭제" : "승패 바꾸기"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-text-muted">{label}</dt>
      <dd className="truncate font-medium text-text-secondary" title={value}>
        {value}
      </dd>
    </div>
  );
}

function TeamScoreboard({
  team,
}: {
  team: {
    id: string | null;
    name: string;
    isWinner: boolean;
    isBlueSide: boolean;
    players: AdminInternalMatchDetail["participants"];
    stats: AdminInternalMatchDetail["teamStats"][number] | undefined;
  };
}) {
  const totals = team.players.reduce(
    (acc, p) => ({
      kills: acc.kills + p.kills,
      deaths: acc.deaths + p.deaths,
      assists: acc.assists + p.assists,
      gold: acc.gold + p.goldEarned,
    }),
    { kills: 0, deaths: 0, assists: 0, gold: 0 },
  );

  return (
    <div
      className={`overflow-hidden rounded-xl border ${
        team.isWinner
          ? "border-accent-success/30 bg-accent-success/[0.06]"
          : "border-bg-tertiary bg-bg-secondary/40"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-bg-tertiary/70 px-4 py-2.5">
        <div className="flex items-center gap-2">
          {team.isWinner ? (
            <Crown className="h-4 w-4 text-accent-success" />
          ) : (
            <Swords className="h-4 w-4 text-text-tertiary" />
          )}
          <span className="font-semibold text-text-primary">{team.name}</span>
          {team.isBlueSide && (
            <Badge variant="secondary" className="text-[10px]">
              블루
            </Badge>
          )}
          {team.isWinner && (
            <Badge variant="default" className="text-[10px]">
              승리
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-text-muted">
          <span>
            {totals.kills} / {totals.deaths} / {totals.assists}
          </span>
          <span>{totals.gold.toLocaleString()} G</span>
          {team.stats && (
            <>
              <span>타워 {team.stats.towerKills}</span>
              <span>드래곤 {team.stats.dragonKills}</span>
              <span>바론 {team.stats.baronKills}</span>
            </>
          )}
        </div>
      </div>

      {team.players.length === 0 ? (
        <p className="px-4 py-6 text-center text-xs text-text-muted">
          참가자 전적이 없습니다.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-xs">
            <thead>
              <tr className="text-text-muted">
                <th className="px-4 py-2 text-left font-medium">플레이어</th>
                <th className="px-3 py-2 text-left font-medium">라인</th>
                <th className="px-3 py-2 text-right font-medium">KDA</th>
                <th className="px-3 py-2 text-right font-medium">CS</th>
                <th className="px-3 py-2 text-right font-medium">골드</th>
                <th className="px-3 py-2 text-right font-medium">딜량</th>
                <th className="px-3 py-2 text-right font-medium">시야</th>
              </tr>
            </thead>
            <tbody>
              {team.players.map((p) => (
                <tr key={p.id} className="border-t border-bg-tertiary/40">
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-2">
                      <ChampionImage
                        championKey={p.championName}
                        size={24}
                        className="flex-shrink-0 rounded"
                      />
                      <div className="min-w-0">
                        <div className="truncate font-medium text-text-primary">
                          {p.user?.username ??
                            (p.riotIdSnapshot
                              ? `${p.riotIdSnapshot} (미연동)`
                              : "탈퇴한 유저")}
                        </div>
                        <div className="truncate text-[10px] text-text-muted">
                          {p.championName}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-text-muted">
                    {p.position || "-"}
                  </td>
                  <td className="px-3 py-2 text-right text-text-secondary">
                    {p.kills} / {p.deaths} / {p.assists}
                  </td>
                  <td className="px-3 py-2 text-right text-text-muted">
                    {p.totalMinionsKilled + p.neutralMinionsKilled}
                  </td>
                  <td className="px-3 py-2 text-right text-text-muted">
                    {p.goldEarned.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-right text-text-muted">
                    {p.totalDamageDealtToChampions.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-right text-text-muted">
                    {p.visionScore}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
