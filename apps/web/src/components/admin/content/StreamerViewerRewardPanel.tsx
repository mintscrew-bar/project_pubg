"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Radio, Search } from "lucide-react";
import { Button, Card, CardContent } from "@/components/ui";
import {
  adminMedalApi,
  streamerApi,
  type StreamerViewerRewardInput,
  type StreamerViewerRewardPreview,
} from "@/lib/api-client";
import { getApiErrorMessage } from "@/lib/utils";
import { MEDAL_LABEL } from "@/components/cosmetics/catalog";
import type { AddToast } from "../shared";
import type { useConfirm } from "../ConfirmDialog";

const inputCls =
  "mt-1 w-full rounded-lg bg-bg-tertiary px-3 py-2 text-sm text-text-primary focus:outline-none";

/**
 * 오늘 방송 회차 날짜 (YYYY-MM-DD) — KST 새벽 6시 전은 전날 방송으로 본다.
 * 서버·스트리머 페이지와 같은 기준이라 「오늘 방송」을 고르면 그 숫자와 맞는다.
 */
const todaySession = () =>
  new Date(Date.now() + (9 - 6) * 60 * 60 * 1000).toISOString().slice(0, 10);

/** 기간으로 만든 기본 이름표 — 같은 기간에 두 번째로 줄 땐 바꿔 쓴다 */
const keyFor = (from: string, to: string) =>
  from === to ? `viewer-${from}` : `viewer-${from}-to-${to.slice(5)}`;

/**
 * 스트리머 시청자 지급 (2026-12-05) — 스트리머가 방장으로 연 방송 내전에 뛴 시청자에게
 * 기본 메달 + 뛴 판 수에 비례한 메달을 한 번에 준다.
 *
 * 대상은 스트리머 페이지「내전 참가자 통계」와 같은 기준이다(끝난 내전의 로스터,
 * 스트리머 본인·테스트 봇·정지된 사람 제외). 관전만 한 사람은 기록이 없어 빠진다.
 * 미리보기 명단에서 체크를 풀면 그 사람은 이번 지급에서 빠진다.
 * 이름표가 원장 키에 들어가서 같은 이름표로 다시 보내도 이미 받은 사람은 건너뛴다.
 */
export function StreamerViewerRewardPanel({
  addToast,
  confirm,
}: {
  addToast: AddToast;
  confirm: ReturnType<typeof useConfirm>["confirm"];
}) {
  const queryClient = useQueryClient();
  const today = todaySession();
  const [form, setForm] = useState({
    streamerId: "",
    from: today,
    to: today,
    key: keyFor(today, today),
    title: "",
    base: "100",
    perMatch: "50",
    matchCap: "10",
    notify: true,
  });
  // 이름표를 손으로 고쳤으면 날짜를 바꿔도 덮어쓰지 않는다
  const [keyTouched, setKeyTouched] = useState(false);
  const [preview, setPreview] = useState<StreamerViewerRewardPreview | null>(
    null,
  );
  // 명단에서 체크를 푼 사람 — 미리보기를 다시 받아도 유지한다(같은 스트리머·기간 안에서)
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  // 설정을 바꾸면 예전 미리보기는 지운다 — 본 숫자와 실제로 나가는 숫자가 어긋나지 않게
  const set = (patch: Partial<typeof form>) => {
    setForm((f) => {
      const next = { ...f, ...patch };
      if (!keyTouched && (patch.from !== undefined || patch.to !== undefined))
        next.key = keyFor(next.from, next.to);
      return next;
    });
    setPreview(null);
    // 대상이 바뀌는 설정(스트리머·기간)이면 체크 해제도 비운다
    if (
      patch.streamerId !== undefined ||
      patch.from !== undefined ||
      patch.to !== undefined
    )
      setExcluded(new Set());
  };

  const streamers = useQuery({
    queryKey: ["admin-medal", "streamers"],
    queryFn: () => streamerApi.list(),
    staleTime: 5 * 60 * 1000,
  });
  // 한 사람이 채널을 여럿 가져도 목록에는 한 번만
  const streamerOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of streamers.data ?? [])
      if (!seen.has(s.userId)) seen.set(s.userId, s.username);
    return [...seen].sort((a, b) => a[1].localeCompare(b[1], "ko"));
  }, [streamers.data]);

  const body = (): StreamerViewerRewardInput => ({
    streamerId: form.streamerId,
    from: form.from,
    to: form.to,
    key: form.key.trim(),
    title: form.title.trim(),
    base: Math.round(Number(form.base) || 0),
    perMatch: Math.round(Number(form.perMatch) || 0),
    matchCap: Math.round(Number(form.matchCap) || 0),
    notify: form.notify,
    excludeUserIds: [...excluded],
  });

  const check = useMutation({
    mutationFn: () => adminMedalApi.streamerRewardPreview(body()),
    onSuccess: setPreview,
    onError: (e) =>
      addToast(getApiErrorMessage(e, "미리보기를 못 했어요."), "error"),
  });
  const run = useMutation({
    mutationFn: () => adminMedalApi.streamerRewardRun(body()),
    onSuccess: (r) => {
      addToast(
        `${r.granted.toLocaleString()}명에게 ${r.total.toLocaleString()} ${MEDAL_LABEL}을 보냈어요` +
          (r.skipped ? ` (이미 받은 ${r.skipped}명 건너뜀)` : "") +
          (r.failed
            ? ` · 실패 ${r.failed}명 — 같은 설정으로 다시 누르세요`
            : ""),
        r.failed ? "error" : "success",
      );
      setPreview(null);
      void queryClient.invalidateQueries({ queryKey: ["admin-medal"] });
      void queryClient.invalidateQueries({ queryKey: ["medals"] });
    },
    onError: (e) =>
      addToast(getApiErrorMessage(e, "보내지 못했어요."), "error"),
  });

  // 체크를 풀고 다시 넣을 때마다 서버에 묻지 않고 화면에서 바로 합계를 다시 낸다
  const payable = useMemo(
    () =>
      (preview?.recipients ?? []).filter(
        (r) => !r.alreadyGranted && !excluded.has(r.userId),
      ),
    [preview, excluded],
  );
  const payableTotal = payable.reduce((sum, r) => sum + r.amount, 0);

  const toggle = (userId: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });

  const b = body();
  const ready = Boolean(
    b.streamerId &&
    b.from &&
    b.to &&
    b.key &&
    b.title &&
    (b.base > 0 || b.perMatch > 0),
  );

  return (
    <Card>
      <CardContent className="space-y-3 p-3 sm:p-4">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-bold text-text-primary">
            <Radio className="h-4 w-4 text-amber-300" />
            스트리머 시청자 지급
          </h3>
          <p className="mt-1 text-xs text-text-tertiary">
            고른 기간에 스트리머가 연 방송 게임에 <b>뛴 시청자</b>에게{" "}
            <b>기본 + 뛴 판 수 × 판당</b>만큼 줍니다. 스트리머 페이지「게임
            참가자 통계」와 같은 기준이에요(스트리머 본인·테스트 봇·정지된 사람
            제외, 비공개 방 판 포함).
          </p>
          <p className="mt-1 text-xs text-text-tertiary">
            날짜는 방송 회차 기준이라 <b>새벽 6시 전에 끝난 판은 전날</b>로
            칩니다. 관전만 한 사람은 기록이 없어 대상에 들지 않아요.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="text-xs text-text-muted">스트리머</span>
            <select
              value={form.streamerId}
              onChange={(e) => set({ streamerId: e.target.value })}
              className={inputCls}
            >
              <option value="">
                {streamers.isLoading ? "불러오는 중…" : "고르세요"}
              </option>
              {streamerOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs text-text-muted">방송 시작일</span>
            <input
              type="date"
              value={form.from}
              max={today}
              onChange={(e) => set({ from: e.target.value })}
              className={`${inputCls} tabular-nums`}
            />
          </label>
          <label className="block">
            <span className="text-xs text-text-muted">방송 끝일 (포함)</span>
            <input
              type="date"
              value={form.to}
              max={today}
              onChange={(e) => set({ to: e.target.value })}
              className={`${inputCls} tabular-nums`}
            />
          </label>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="block">
            <span className="text-xs text-text-muted">
              받는 사람에게 보일 제목
            </span>
            <input
              value={form.title}
              onChange={(e) => set({ title: e.target.value })}
              maxLength={60}
              placeholder="예: 12월 첫 주 시청자 참여 감사 보상"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className="text-xs text-text-muted">
              이름표 (같은 스트리머·이름표는 한 사람에게 한 번만)
            </span>
            <input
              value={form.key}
              onChange={(e) => {
                setKeyTouched(true);
                set({ key: e.target.value.toLowerCase() });
              }}
              maxLength={40}
              className={`${inputCls} font-mono`}
            />
          </label>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {(
            [
              ["base", "기본 (모두에게)"],
              ["perMatch", "뛴 1판당"],
              ["matchCap", "판 수 상한"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="block">
              <span className="whitespace-nowrap text-xs text-text-muted">
                {label}
              </span>
              <input
                type="number"
                min={0}
                value={form[k]}
                onChange={(e) => set({ [k]: e.target.value })}
                className={`${inputCls} tabular-nums`}
              />
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2 text-xs text-text-secondary">
          <input
            type="checkbox"
            checked={form.notify}
            onChange={(e) => set({ notify: e.target.checked })}
          />
          받은 사람에게 알림 보내기
        </label>

        {preview && (
          <div className="space-y-2 rounded-lg bg-bg-tertiary/50 p-3 text-xs">
            <p className="text-sm text-text-primary">
              <b>{payable.length.toLocaleString()}명</b>에게 총{" "}
              <b className="text-amber-300">
                {payableTotal.toLocaleString()} {MEDAL_LABEL}
              </b>
              <span className="ml-2 text-xs text-text-muted">
                {preview.streamer.username} 방송 게임{" "}
                {preview.matches.toLocaleString()}판 · 뛴 시청자{" "}
                {preview.users.toLocaleString()}명
                {excluded.size > 0 && ` · 체크 해제 ${excluded.size}명`}
              </span>
            </p>
            {preview.matches === 0 && (
              <p className="text-amber-300">
                이 기간에 끝난 방송 게임이 없어요 — 스트리머와 날짜를 확인해
                주세요.
              </p>
            )}
            {preview.alreadyGranted > 0 && (
              <p className="text-amber-300">
                이 이름표로 이미 {preview.alreadyGranted}명이 받았어요 — 그
                사람들은 건너뜁니다. 같은 기간에 한 번 더 주려면 이름표를
                바꾸세요.
              </p>
            )}
            <ViewerList
              recipients={preview.recipients}
              excluded={excluded}
              onToggle={toggle}
              matchCap={Number(form.matchCap) || 0}
            />
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!ready || check.isPending}
            onClick={() => check.mutate()}
          >
            미리보기
          </Button>
          <Button
            size="sm"
            disabled={!preview || payable.length === 0 || run.isPending}
            onClick={async () => {
              if (
                !preview ||
                !(await confirm({
                  title: "스트리머 시청자 지급",
                  message: (
                    <>
                      {preview.streamer.username} 방송 시청자{" "}
                      {payable.length.toLocaleString()}명에게 총{" "}
                      {payableTotal.toLocaleString()} {MEDAL_LABEL}을 보냅니다.
                      원장에 남고 되돌리려면 한 사람씩 회수해야 해요.
                    </>
                  ),
                  confirmLabel: "보내기",
                }))
              )
                return;
              run.mutate();
            }}
          >
            {run.isPending ? "보내는 중…" : "보내기"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

type Viewer = StreamerViewerRewardPreview["recipients"][number];

/**
 * 받는 사람 명단 — 체크를 풀면 이번 지급에서 뺀다. 이미 받은 사람은 체크할 수 없다.
 * 한 스트리머 시청자는 많아야 수백 명이라 전부 받아 화면에서 검색한다.
 */
function ViewerList({
  recipients,
  excluded,
  onToggle,
  matchCap,
}: {
  recipients: Viewer[];
  excluded: Set<string>;
  onToggle: (userId: string) => void;
  matchCap: number;
}) {
  const [query, setQuery] = useState("");
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? recipients.filter((r) => r.username.toLowerCase().includes(q))
      : recipients;
  }, [recipients, query]);

  return (
    <div className="space-y-2">
      <label className="relative block w-40">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="닉네임 찾기"
          className="w-full rounded-md bg-bg-secondary py-1 pl-7 pr-2 text-xs text-text-primary focus:outline-none"
        />
      </label>

      <div className="max-h-80 overflow-y-auto rounded-md bg-bg-secondary">
        <table className="w-full table-fixed text-xs">
          <thead className="sticky top-0 bg-bg-secondary text-text-muted">
            <tr>
              <th
                className="w-7 px-1 py-1.5 sm:w-8 sm:px-2"
                aria-label="지급"
              />
              <th className="whitespace-nowrap px-1.5 py-1.5 text-left font-normal sm:px-2">
                닉네임
              </th>
              <th className="w-12 px-1.5 py-1.5 text-right font-normal sm:w-16 sm:px-2">
                판
              </th>
              <th className="w-10 whitespace-nowrap px-1.5 py-1.5 text-right font-normal sm:w-16 sm:px-2">
                방송
              </th>
              <th className="w-12 whitespace-nowrap px-1.5 py-1.5 text-right font-normal sm:w-20 sm:px-2">
                받는 양
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const off = r.alreadyGranted || excluded.has(r.userId);
              return (
                <tr
                  key={r.userId}
                  className={`border-t border-bg-tertiary/60 ${off ? "opacity-50" : ""}`}
                >
                  <td className="px-1 py-1 text-center sm:px-2">
                    <input
                      type="checkbox"
                      checked={!off}
                      disabled={r.alreadyGranted}
                      onChange={() => onToggle(r.userId)}
                      aria-label={`${r.username} 지급`}
                    />
                  </td>
                  <td className="max-w-0 truncate px-1.5 py-1 text-text-secondary sm:px-2">
                    {r.username}
                    {r.alreadyGranted && (
                      <span className="ml-1 whitespace-nowrap text-text-muted">
                        (받음)
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-1.5 py-1 text-right tabular-nums text-text-secondary sm:px-2">
                    {r.matches}
                    {r.matches > matchCap && (
                      <span className="text-text-muted">→{matchCap}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-1.5 py-1 text-right tabular-nums text-text-secondary sm:px-2">
                    {r.sessions}일
                  </td>
                  <td className="whitespace-nowrap px-1.5 py-1 text-right font-semibold tabular-nums text-text-primary sm:px-2">
                    {r.amount.toLocaleString()}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={5}
                  className="px-3 py-4 text-center text-text-muted"
                >
                  맞는 사람이 없어요.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-text-muted">
        {rows.length.toLocaleString()}명 표시 · 전체{" "}
        {recipients.length.toLocaleString()}명
      </p>
    </div>
  );
}
