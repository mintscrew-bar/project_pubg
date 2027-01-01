"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  calculateProvisionalPoints,
  KILL_MATCH_DRAFT_DAMAGE_MAX,
  type KillMatchDraft,
  type KillMatchDraftState,
  type PubgPointRule,
} from "@nexus/types";
import { scrimApi } from "@/lib/api-client";
import { connectScrimSocket } from "@/lib/socket-client";
import { useToast } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";

type Team = {
  id: string;
  name: string;
  members?: {
    userId?: string;
    user?: { id?: string; username?: string | null };
  }[];
};

type Round = {
  roundNumber: number;
  resultSource: string | null;
  results: {
    teamId: string | null;
    placement: number;
    kills: number;
    deaths: number;
    points: number;
  }[];
};

const emptyDraft = (teamId: string): KillMatchDraft => ({
  teamId,
  placement: null,
  players: {},
  editingRound: null,
  updatedBy: null,
});

const EMPTY_DRAFTS: Record<string, KillMatchDraft> = {};
const EMPTY_UPLOADS: KillMatchDraftState["uploads"] = {};

const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);

/**
 * 킬내기 수기 결과 — 팀이 **같이** 적는 판.
 *
 * PUBG 공개 API 는 판이 끝나고 10~15분 뒤에야 기록을 줘서 그동안 점수가 멈춰 보였다.
 * 예전에는 한 사람이 팀 킬·사망 합계를 더해서 적었는데, 팀원에게 일일이 물어야 했다
 * (사용자 지적 2026-12-24). 지금은 팀원 네 줄이 한 표에 보이고 각자 자기 줄만 누른다.
 *
 *  - 누가 한 칸을 고치면 팀원 화면에 바로 반영된다. 올리기 전에는 점수에 안 들어간다.
 *  - 사망은 숫자가 아니라 「죽음」 표시 하나 — 스쿼드에서 한 사람은 한 번만 죽는다.
 *  - 화면에는 「매치 결과 입력」 버튼만 두고 표는 팝업으로 띄운다. 입력창이 현황 위에 나와
 *    있으면 정작 봐야 할 점수가 아래로 밀린다(사용자 지적 2026-12-24).
 *  - 올린 판은 「고치기」로 같은 표를 다시 연다. PUBG 기록이 오면 그 값으로 바뀐다.
 */
export function ProvisionalBoard({
  roomId,
  teams,
  myTeamId,
  isHost,
  meId,
  rounds,
  pointRule,
  editRequest,
  onSaved,
}: {
  roomId: string;
  teams: Team[];
  myTeamId: string | null;
  isHost: boolean;
  meId?: string;
  rounds: Round[];
  pointRule: PubgPointRule;
  /** 매치 기록 표에서 수기 칸을 눌렀을 때 — 그 판을 고치기로 연다 */
  editRequest?: { roundNumber: number; nonce: number } | null;
  onSaved: () => Promise<unknown> | void;
}) {
  const { addToast } = useToast();
  const [open, setOpen] = useState(false);
  const [teamId, setTeamId] = useState(myTeamId ?? teams[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // 모든 팀을 만질 수 있는 사람 = 스쿼드에 들어가지 않고 관전하는 방장.
  // 스쿼드에서 같이 뛰는 방장은 팀원과 똑같이 자기 스쿼드만 본다(서버도 같은 기준).
  const allTeams = isHost && !myTeamId;
  const visible = useCallback(
    (id: string) => allTeams || id === myTeamId,
    [allTeams, myTeamId],
  );

  // 작성 중인 판은 React Query 캐시에 둔다 — 처음 한 번 받아 오고, 그 뒤로는 소켓으로
  // 들어온 칸과 내가 누른 칸을 캐시에 바로 써넣는다.
  const queryClient = useQueryClient();
  const stateQuery = useQuery<KillMatchDraftState>({
    queryKey: ["provisionalDraft", roomId],
    queryFn: () => scrimApi.getProvisionalDraft(roomId),
    // 못 받아도 빈 판으로 적을 수 있다
    retry: false,
  });
  const drafts = stateQuery.data?.drafts ?? EMPTY_DRAFTS;
  const uploads = stateQuery.data?.uploads ?? EMPTY_UPLOADS;
  const patchState = useCallback(
    (change: (state: KillMatchDraftState) => KillMatchDraftState) =>
      queryClient.setQueryData<KillMatchDraftState>(
        ["provisionalDraft", roomId],
        (state) => change(state ?? { drafts: {}, uploads: {} }),
      ),
    [queryClient, roomId],
  );
  const setDrafts = useCallback(
    (
      change: (
        drafts: Record<string, KillMatchDraft>,
      ) => Record<string, KillMatchDraft>,
    ) => patchState((state) => ({ ...state, drafts: change(state.drafts) })),
    [patchState],
  );
  const setUploads = useCallback(
    (
      change: (
        uploads: KillMatchDraftState["uploads"],
      ) => KillMatchDraftState["uploads"],
    ) => patchState((state) => ({ ...state, uploads: change(state.uploads) })),
    [patchState],
  );
  const reload = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: ["provisionalDraft", roomId],
      }),
    [queryClient, roomId],
  );

  // 팀원이 고친 칸을 바로 받는다
  useEffect(() => {
    const socket = connectScrimSocket();
    if (!socket) return;
    const onDraft = (payload: {
      draft?: KillMatchDraft;
      uploaded?: { roundNumber: number; by: string | null; edited: boolean };
    }) => {
      const draft = payload?.draft;
      if (draft && visible(draft.teamId)) {
        setDrafts((prev) => ({ ...prev, [draft.teamId]: draft }));
      }
      const uploaded = payload?.uploaded;
      if (uploaded) {
        setUploads((prev) => ({
          ...prev,
          [String(uploaded.roundNumber)]: {
            by: uploaded.by,
            edited: uploaded.edited,
          },
        }));
      }
    };
    socket.on("provisional-draft", onDraft);
    // 연결이 끊겼다 붙으면 그 사이 바뀐 값을 다시 받는다
    socket.on("connect", reload);
    return () => {
      socket.off("provisional-draft", onDraft);
      socket.off("connect", reload);
    };
  }, [visible, reload, setDrafts, setUploads]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((timer) => clearTimeout(timer));
  }, []);

  // 스쿼드에 든 사람은 언제나 자기 스쿼드 — 팀 고르기는 관전하는 방장에게만 있다
  const team = allTeams
    ? (teams.find((t) => t.id === teamId) ?? teams[0])
    : teams.find((t) => t.id === myTeamId);
  const draft = (team && drafts[team.id]) || emptyDraft(team?.id ?? "");
  const members = (team?.members ?? [])
    .map((member) => ({
      userId: member.userId ?? member.user?.id ?? "",
      name: member.user?.username ?? "팀원",
    }))
    .filter((member) => member.userId);
  const rows = members.map((member) => ({
    ...member,
    kills: draft.players[member.userId]?.kills ?? 0,
    died: draft.players[member.userId]?.died ?? false,
    damage: draft.players[member.userId]?.damage ?? 0,
    by: draft.players[member.userId]?.by ?? null,
    touched: !!draft.players[member.userId],
  }));
  const total =
    draft.placement !== null
      ? calculateProvisionalPoints(draft.placement, rows, pointRule)
      : calculateProvisionalPoints(0, rows, pointRule);
  const editing = draft.editingRound !== null;
  // 이 팀이 올려 둔 수기 판 — PUBG 기록이 오면 목록에서 사라진다
  const uploaded = rounds.filter(
    (round) =>
      round.resultSource === "PROVISIONAL" &&
      round.results[0]?.teamId === team?.id,
  );
  // 접혀 있을 때 팀원이 적고 있으면 알려 준다
  const inProgress =
    draft.placement !== null || Object.keys(draft.players).length > 0;

  // 버튼에 띄울 표시 — 내가 볼 수 있는 팀 중 누가 적고 있거나, 올려 둔 수기 판이 있으면
  const writing = Object.values(drafts).find(
    (item) =>
      visible(item.teamId) &&
      (item.placement !== null || Object.keys(item.players).length > 0),
  );
  const writingBy = writing ? writing.updatedBy : undefined;
  const pendingCount = rounds.filter(
    (round) =>
      round.resultSource === "PROVISIONAL" &&
      !!round.results[0]?.teamId &&
      visible(round.results[0].teamId),
  ).length;

  const fail = (err: any, fallback: string) => {
    addToast(err?.response?.data?.message || fallback, "error");
    void reload();
  };

  /** 화면은 바로 바꾸고, 서버에는 잠깐 모아서 마지막 값만 보낸다(연타 대비) */
  const send = (
    key: string,
    data: Parameters<typeof scrimApi.patchProvisionalDraft>[1],
  ) => {
    const pending = timers.current;
    const previous = pending.get(key);
    if (previous) clearTimeout(previous);
    pending.set(
      key,
      setTimeout(() => {
        pending.delete(key);
        scrimApi
          .patchProvisionalDraft(roomId, {
            ...(allTeams && team ? { teamId: team.id } : {}),
            ...data,
          })
          .catch((err) => fail(err, "저장하지 못했습니다."));
      }, 250),
    );
  };

  const setPlayer = (
    userId: string,
    next: { kills?: number; died?: boolean; damage?: number },
  ) => {
    if (!team) return;
    const current = draft.players[userId] ?? { kills: 0, died: false };
    const merged = { ...current, ...next };
    setDrafts((prev) => ({
      ...prev,
      [team.id]: {
        ...draft,
        players: { ...draft.players, [userId]: merged },
      },
    }));
    // 킬과 사망은 따로 보낸다 — 서버가 안 보낸 쪽은 지금 값을 지킨다
    if (next.kills !== undefined)
      send(`k:${team.id}:${userId}`, {
        playerUserId: userId,
        kills: merged.kills,
      });
    if (next.died !== undefined)
      send(`d:${team.id}:${userId}`, {
        playerUserId: userId,
        died: merged.died,
      });
    if (next.damage !== undefined)
      send(`g:${team.id}:${userId}`, {
        playerUserId: userId,
        damage: merged.damage ?? 0,
      });
  };

  const setPlacement = (value: number | null) => {
    if (!team) return;
    setDrafts((prev) => ({
      ...prev,
      [team.id]: { ...draft, placement: value },
    }));
    send(
      `p:${team.id}`,
      value === null ? { clearPlacement: true } : { placement: value },
    );
  };

  /** 모아 둔 저장을 기다렸다가 올린다 — 방금 누른 값이 빠지면 안 된다 */
  const flush = () =>
    new Promise<void>((resolve) =>
      setTimeout(resolve, timers.current.size ? 450 : 0),
    );

  const submit = async () => {
    if (!team) return;
    setBusy(true);
    try {
      await flush();
      await scrimApi.submitProvisionalDraft(
        roomId,
        allTeams ? team.id : undefined,
      );
      addToast(
        editing
          ? "수기 결과를 고쳤습니다."
          : "매치 결과를 입력했습니다. PUBG 기록이 오면 그 값으로 바뀝니다.",
        "success",
      );
      setOpen(false);
      await onSaved();
    } catch (err) {
      fail(err, "올리지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!team) return;
    setBusy(true);
    try {
      const cleared = await scrimApi.clearProvisionalDraft(
        roomId,
        allTeams ? team.id : undefined,
      );
      setDrafts((prev) => ({ ...prev, [team.id]: cleared }));
      setOpen(false);
    } catch (err) {
      fail(err, "비우지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const startEdit = useCallback(
    async (roundNumber: number) => {
      setBusy(true);
      try {
        const next: KillMatchDraft = await scrimApi.editProvisional(
          roomId,
          roundNumber,
        );
        setDrafts((prev) => ({ ...prev, [next.teamId]: next }));
        setTeamId(next.teamId);
        setOpen(true);
      } catch (err: any) {
        addToast(
          err?.response?.data?.message || "이 판을 열지 못했습니다.",
          "error",
        );
      } finally {
        setBusy(false);
      }
    },
    [roomId, addToast, setDrafts],
  );

  // 매치 기록 표에서 수기 칸을 누르면 여기로 온다
  const handledNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!editRequest || handledNonce.current === editRequest.nonce) return;
    handledNonce.current = editRequest.nonce;
    void startEdit(editRequest.roundNumber);
  }, [editRequest, startEdit]);

  const remove = async () => {
    if (!team || draft.editingRound === null) return;
    if (!window.confirm("이 수기 결과를 지울까요?")) return;
    setBusy(true);
    try {
      await scrimApi.removeProvisional(roomId, draft.editingRound);
      const cleared = await scrimApi.clearProvisionalDraft(
        roomId,
        allTeams ? team.id : undefined,
      );
      setDrafts((prev) => ({ ...prev, [team.id]: cleared }));
      setOpen(false);
      await onSaved();
    } catch (err) {
      fail(err, "지우지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  if (!team) return null;

  const penaltyOf = (userId: string) => pointRule.deathPointsByUser?.[userId];
  // 킬딜내기 방에서만 딜 칸을 둔다
  const withDamage = !!pointRule.damagePerPoint;
  const pill =
    "flex h-9 items-center justify-center whitespace-nowrap rounded-lg border px-3 text-[13px] font-bold transition-colors";
  const pillOff = "border-white/15 bg-bg-tertiary text-text-secondary";

  return (
    <>
      {/* 화면에는 버튼 하나만 둔다 — 입력창이 현황 위에 나와 있으면 점수가 아래로 밀린다 */}
      <Button
        type="button"
        variant="secondary"
        onClick={() => setOpen(true)}
        // 폰(360px)에서 종료 버튼과 한 줄에 들어가게 좌우 여백만 줄인다
        className="whitespace-nowrap max-sm:px-3"
      >
        매치 결과 입력
        {writingBy !== undefined ? (
          <span className="ml-2 rounded-sm bg-accent-primary/20 px-1.5 py-px text-[11px] font-bold text-accent-primary">
            {writingBy ?? "팀원"} 적는 중
          </span>
        ) : pendingCount > 0 ? (
          <span className="ml-2 rounded-sm bg-white/10 px-1.5 py-px text-[11px] font-bold text-text-secondary">
            수기 {pendingCount}
          </span>
        ) : null}
      </Button>
      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title={editing ? "입력한 매치 고치기" : "방금 끝난 매치 결과 입력"}
        size="md"
      >
        <div>
          {allTeams && teams.length > 1 ? (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {teams.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setTeamId(option.id)}
                  aria-pressed={option.id === team.id}
                  className={`h-8 whitespace-nowrap rounded-md px-2.5 text-xs font-extrabold ${
                    option.id === team.id
                      ? "bg-accent-primary text-accent-on"
                      : "bg-bg-tertiary text-text-secondary"
                  }`}
                >
                  {option.name}
                </button>
              ))}
            </div>
          ) : (
            <p className="mb-3 truncate text-xs font-bold text-text-secondary">
              {team.name}
            </p>
          )}
          {/* 순위는 적지 않는다 — 점수를 바꾸는 건 치킨뿐이라 버튼 하나만 둔다 */}
          <button
            type="button"
            onClick={() => setPlacement(draft.placement === 1 ? null : 1)}
            aria-pressed={draft.placement === 1}
            className={`${pill} ${
              draft.placement === 1
                ? "border-accent-primary bg-accent-primary text-accent-on"
                : pillOff
            }`}
          >
            치킨
          </button>

          {/* 한 줄에 한 명 — 이름, 킬, (킬딜내기면 딜), 죽음 */}
          <ul className="mt-3 divide-y divide-white/5">
            {rows.map((row) => {
              const penalty = penaltyOf(row.userId);
              return (
                <li key={row.userId} className="flex items-center gap-2 py-2">
                  <p className="min-w-0 flex-1 truncate text-sm font-bold text-text-primary">
                    <span
                      className={
                        row.userId === meId ? "text-accent-primary" : ""
                      }
                    >
                      {row.name}
                    </span>
                    {/* 사람별 감점이 있는 사람만 작게 */}
                    {penalty !== undefined && penalty !== 0 && (
                      <span className="ml-1.5 text-[11px] font-normal text-text-tertiary">
                        데스 −{Math.abs(penalty)}
                      </span>
                    )}
                  </p>
                  <div className="flex flex-none items-center gap-1.5">
                    <div className="flex h-9 overflow-hidden rounded-lg border border-white/15 bg-bg-tertiary">
                      <button
                        type="button"
                        aria-label={`${row.name} 킬 줄이기`}
                        disabled={row.kills <= 0}
                        onClick={() =>
                          setPlayer(row.userId, {
                            kills: Math.max(0, row.kills - 1),
                          })
                        }
                        className="w-9 bg-white/5 text-lg font-bold text-text-secondary disabled:opacity-40"
                      >
                        −
                      </button>
                      <span
                        className={`flex w-9 items-center justify-center text-base font-black tabular-nums ${
                          row.kills ? "text-text-primary" : "text-text-tertiary"
                        }`}
                        aria-label={`${row.name} 킬`}
                      >
                        {row.kills}
                      </span>
                      <button
                        type="button"
                        aria-label={`${row.name} 킬 늘리기`}
                        disabled={row.kills >= 99}
                        onClick={() =>
                          setPlayer(row.userId, { kills: row.kills + 1 })
                        }
                        className="w-9 bg-white/5 text-lg font-bold text-text-secondary disabled:opacity-40"
                      >
                        +
                      </button>
                    </div>
                    {withDamage && (
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={KILL_MATCH_DRAFT_DAMAGE_MAX}
                        placeholder="딜"
                        aria-label={`${row.name} 딜`}
                        value={row.damage ? String(row.damage) : ""}
                        onChange={(event) => {
                          // 숫자만 받고 상한을 넘기지 않는다. 비우면 0
                          const n = Math.floor(Number(event.target.value));
                          setPlayer(row.userId, {
                            damage: Number.isFinite(n)
                              ? Math.max(
                                  0,
                                  Math.min(KILL_MATCH_DRAFT_DAMAGE_MAX, n),
                                )
                              : 0,
                          });
                        }}
                        className="h-9 w-16 rounded-lg border border-white/15 bg-bg-tertiary px-1 text-center text-sm font-bold tabular-nums text-text-primary placeholder:font-normal placeholder:text-text-tertiary"
                      />
                    )}
                    <button
                      type="button"
                      aria-pressed={row.died}
                      onClick={() => setPlayer(row.userId, { died: !row.died })}
                      className={`${pill} ${
                        row.died
                          ? "border-accent-danger bg-accent-danger text-white"
                          : pillOff
                      }`}
                    >
                      죽음
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="mt-3 flex items-center gap-3">
            <p className="min-w-0 flex-1 truncate text-xs text-text-tertiary">
              <b className="mr-2 text-xl font-black tabular-nums text-text-primary">
                {signed(total.points)}
              </b>
              {total.kills}킬 · {total.deaths}사망
              {withDamage && ` · 딜 +${total.damagePoints}`}
            </p>
            {editing && (
              <button
                type="button"
                onClick={remove}
                disabled={busy}
                className="whitespace-nowrap text-xs font-bold text-accent-danger disabled:opacity-50"
              >
                지우기
              </button>
            )}
            {(editing || inProgress) && (
              <button
                type="button"
                onClick={cancel}
                disabled={busy}
                className="whitespace-nowrap text-xs font-bold text-text-secondary disabled:opacity-50"
              >
                {editing ? "취소" : "비우기"}
              </button>
            )}
            <Button
              type="button"
              onClick={submit}
              disabled={busy}
              className="h-9 whitespace-nowrap px-6"
            >
              {editing ? "다시 입력" : "입력"}
            </Button>
          </div>

          {/* 올려 둔 수기 판 — PUBG 기록이 오면 사라진다 */}
          {!editing && uploaded.length > 0 && (
            <ul className="mt-3 space-y-1.5 border-t border-white/5 pt-3">
              <li className="text-[11px] text-text-tertiary">
                입력한 매치 · PUBG 기록 대기
              </li>
              {uploaded.map((round) => {
                const result = round.results[0];
                const meta = uploads[String(round.roundNumber)];
                return (
                  <li
                    key={round.roundNumber}
                    className="flex items-center gap-3 text-sm"
                  >
                    <span className="min-w-0 flex-1 truncate tabular-nums text-text-secondary">
                      {result.placement === 1 ? "치킨 · " : ""}
                      {result.kills}킬 · {result.deaths}
                      사망
                      <b className="ml-2 font-black text-text-primary">
                        {signed(result.points)}
                      </b>
                      {meta?.by && (
                        <span className="ml-2 text-[11px] text-text-tertiary">
                          {meta.by}
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => startEdit(round.roundNumber)}
                      className="whitespace-nowrap text-xs font-bold text-text-secondary underline-offset-2 hover:underline disabled:opacity-50"
                    >
                      고치기
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Modal>
    </>
  );
}
