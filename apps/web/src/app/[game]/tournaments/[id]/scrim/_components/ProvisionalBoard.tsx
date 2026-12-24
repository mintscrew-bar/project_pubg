"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  calculateProvisionalPoints,
  type KillMatchDraft,
  type KillMatchDraftState,
  type PubgPointRule,
} from "@nexus/types";
import { scrimApi } from "@/lib/api-client";
import { connectScrimSocket } from "@/lib/socket-client";
import { useToast } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";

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
 *  - 평소에는 한 줄로 접혀 있다. 펼쳐 둔 채로 두면 현황이 화면 밖으로 밀린다.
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
  coop = false,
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
  /** 벽킬내기 — 수기 점수가 어림값이라는 안내를 붙인다 */
  coop?: boolean;
  /** 매치 기록 표에서 수기 칸을 눌렀을 때 — 그 판을 고치기로 연다 */
  editRequest?: { roundNumber: number; nonce: number } | null;
  onSaved: () => Promise<unknown> | void;
}) {
  const { addToast } = useToast();
  const [open, setOpen] = useState(false);
  const [teamId, setTeamId] = useState(myTeamId ?? teams[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  // 순위 칸은 글자를 치는 동안 서버 값으로 되돌아가면 안 되므로 따로 쥔다
  const [rankText, setRankText] = useState<string | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const visible = useCallback(
    (id: string) => isHost || id === myTeamId,
    [isHost, myTeamId],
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

  const team = teams.find((t) => t.id === teamId) ?? teams[0];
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
            ...(isHost && team.id !== myTeamId ? { teamId: team.id } : {}),
            ...data,
          })
          .catch((err) => fail(err, "저장하지 못했습니다."));
      }, 250),
    );
  };

  const setPlayer = (
    userId: string,
    next: { kills?: number; died?: boolean },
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
    if (!team || draft.placement === null) return;
    setBusy(true);
    try {
      await flush();
      await scrimApi.submitProvisionalDraft(
        roomId,
        isHost && team.id !== myTeamId ? team.id : undefined,
      );
      addToast(
        editing
          ? "수기 결과를 고쳤습니다."
          : "수기 결과를 올렸습니다. PUBG 기록이 오면 그 값으로 바뀝니다.",
        "success",
      );
      setRankText(null);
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
        isHost && team.id !== myTeamId ? team.id : undefined,
      );
      setDrafts((prev) => ({ ...prev, [team.id]: cleared }));
      setRankText(null);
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
        setRankText(null);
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
        isHost && team.id !== myTeamId ? team.id : undefined,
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

  const rankValue =
    rankText ?? (draft.placement !== null ? String(draft.placement) : "");
  const penaltyOf = (userId: string) => pointRule.deathPointsByUser?.[userId];
  const pill =
    "flex h-9 items-center justify-center whitespace-nowrap rounded-lg border px-3 text-[13px] font-bold transition-colors";
  const pillOff = "border-white/15 bg-bg-tertiary text-text-secondary";

  return (
    <section className="m-keep-border rounded-lg border border-bg-tertiary bg-bg-secondary p-3 sm:p-4">
      {/* 머리줄 — 접혀 있을 때는 이 줄만 보인다 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="whitespace-nowrap text-sm font-bold text-text-primary">
          {editing ? "올린 판 고치는 중" : "방금 끝난 판 올리기"}
        </p>
        {!open && (
          <p className="min-w-0 flex-1 break-keep text-xs text-text-tertiary">
            {inProgress
              ? `${draft.updatedBy ?? "팀원"}님이 적는 중이에요 · ${total.kills}킬 · ${total.deaths}사망`
              : "PUBG 기록은 10~15분 뒤에 들어와요. 먼저 적으면 점수에 바로 올라요."}
          </p>
        )}
        {open && isHost && teams.length > 1 && (
          <div className="order-last flex w-full flex-wrap gap-1.5 sm:order-none sm:w-auto sm:min-w-0 sm:flex-1">
            {teams.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => {
                  setTeamId(option.id);
                  setRankText(null);
                }}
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
        )}
        {open && !(isHost && teams.length > 1) && (
          <p className="min-w-0 flex-1 truncate text-xs text-text-tertiary">
            {team.name}
          </p>
        )}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="ml-auto whitespace-nowrap"
        >
          {open ? "접기" : inProgress ? "이어서 적기" : "적기"}
        </Button>
      </div>

      {open && (
        <div className="mt-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              팀 순위
              <input
                inputMode="numeric"
                value={rankValue}
                onChange={(event) => {
                  const text = event.target.value
                    .replace(/\D/g, "")
                    .slice(0, 3);
                  setRankText(text);
                  const value = Number(text);
                  if (!text) setPlacement(null);
                  else if (value >= 1 && value <= 100) setPlacement(value);
                }}
                onBlur={() => setRankText(null)}
                placeholder="#"
                className="input h-9 w-14 text-center font-extrabold tabular-nums"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                setRankText(null);
                setPlacement(draft.placement === 1 ? null : 1);
              }}
              aria-pressed={draft.placement === 1}
              className={`${pill} ${
                draft.placement === 1
                  ? "border-accent-primary bg-accent-primary text-accent-on"
                  : pillOff
              }`}
            >
              치킨
            </button>
            <p className="w-full break-keep text-xs text-text-tertiary sm:w-auto sm:min-w-0 sm:flex-1">
              킬은 − / + 로, 죽은 사람만 「죽음」을 누르세요. 팀원 화면에 바로
              보여요.
            </p>
          </div>

          {/* 넓은 화면은 팀원을 한 줄에 나란히, 폰은 한 줄에 한 명 */}
          <ul className="mt-3 grid gap-2 lg:grid-cols-4">
            {rows.map((row) => {
              const penalty = penaltyOf(row.userId);
              return (
                <li
                  key={row.userId}
                  className={`flex items-center gap-2 rounded-lg bg-black/25 p-2 lg:block lg:p-2.5 ${
                    row.userId === meId ? "ring-1 ring-accent-primary" : ""
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-extrabold text-text-primary">
                      {row.name}
                      {row.userId === meId && (
                        <span className="ml-1.5 rounded-sm bg-white/10 px-1 py-px align-[1px] text-[10px] font-bold text-text-secondary">
                          나
                        </span>
                      )}
                    </p>
                    <p className="truncate text-[11px] text-text-tertiary lg:min-h-[1rem]">
                      {penalty !== undefined
                        ? penalty === 0
                          ? "데스 감점 없음"
                          : `데스 −${Math.abs(penalty)}`
                        : ""}
                      {row.by && row.touched
                        ? `${penalty !== undefined ? " · " : ""}${row.by} 입력`
                        : penalty === undefined
                          ? row.touched
                            ? ""
                            : "아직 안 적음"
                          : ""}
                    </p>
                  </div>
                  <div className="flex flex-none items-center gap-1.5 lg:mt-2">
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
                    <button
                      type="button"
                      aria-pressed={row.died}
                      onClick={() => setPlayer(row.userId, { died: !row.died })}
                      className={`${pill} lg:flex-1 ${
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

          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="whitespace-nowrap text-sm text-text-secondary">
              킬 {total.kills}
              {total.deaths > 0 && (
                <span className="text-accent-danger">
                  {" "}
                  · 사망 {total.deaths}명 {signed(total.deathPoints)}
                </span>
              )}
              {draft.placement !== null && ` · #${draft.placement}`}
              <b className="ml-2 text-lg font-black tabular-nums text-text-primary">
                {draft.placement !== null ? signed(total.points) : "–"}
              </b>
              <span className="ml-1 text-[11px] text-text-tertiary">
                어림 점수
              </span>
            </p>
            <p className="w-full break-keep text-[11px] text-text-tertiary sm:w-auto sm:min-w-0 sm:flex-1">
              {draft.placement === null
                ? "순위를 적으면 올릴 수 있어요."
                : coop
                  ? "PUBG 기록이 오면 탑텐 면제·사녹 치킨까지 반영해 바뀌어요."
                  : "PUBG 기록이 오면 그 값으로 바뀌어요."}
            </p>
            <div className="flex w-full gap-2 sm:w-auto">
              {editing && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={remove}
                  disabled={busy}
                  className="h-9 whitespace-nowrap"
                >
                  이 판 지우기
                </Button>
              )}
              {(editing || inProgress) && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={cancel}
                  disabled={busy}
                  className="h-9 whitespace-nowrap"
                >
                  {editing ? "고치기 취소" : "비우기"}
                </Button>
              )}
              <Button
                type="button"
                onClick={submit}
                disabled={busy || draft.placement === null}
                className="h-9 flex-1 whitespace-nowrap sm:flex-none"
              >
                {editing ? "다시 올리기" : "올리기"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* 올려 둔 수기 판 — PUBG 기록이 오면 사라진다 */}
      {!editing && uploaded.length > 0 && (
        <ul className="mt-3 space-y-1.5 border-t border-white/5 pt-3">
          {uploaded.map((round) => {
            const result = round.results[0];
            const meta = uploads[String(round.roundNumber)];
            return (
              <li
                key={round.roundNumber}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
              >
                <span className="rounded-sm bg-white/10 px-1.5 py-px text-[10px] font-bold text-text-secondary">
                  수기
                </span>
                <span className="whitespace-nowrap tabular-nums text-text-secondary">
                  #{result.placement} · {result.kills}킬 · {result.deaths}사망
                  <b className="ml-2 font-black text-text-primary">
                    {signed(result.points)}
                  </b>
                </span>
                <span className="min-w-0 flex-1 truncate text-[11px] text-text-tertiary">
                  {meta?.by
                    ? `${meta.edited ? "수정됨" : "올림"} · ${meta.by} · `
                    : ""}
                  PUBG 기록 대기
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => startEdit(round.roundNumber)}
                  className="whitespace-nowrap"
                >
                  고치기
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
