"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Star } from "lucide-react";
import {
  streamerApi,
  type StreamerReviewItem,
  type StreamerReviewScores,
} from "@/lib/api-client";
import { Avatar, Button, LoadingSpinner, useToast } from "@/components/ui";

/**
 * 스트리머 페이지 「평가」 탭.
 *
 * 이 스트리머와 같은 내전에 참가한 사람이 항목별 별점과 한마디를 남긴다(내전 하나에 한 번).
 * 등급 점수에는 들어가지 않는다 — 운영자가 등급을 고치거나 팀을 짤 때 참고하는 자료다.
 * 항목 이름은 기존 칭찬 태그(매너·콜·캐리·팀워크·멘탈)를 그대로 쓴다.
 */
const ITEMS: { key: StreamerReviewItem; label: string }[] = [
  { key: "manner", label: "매너" },
  { key: "shotcall", label: "콜" },
  { key: "carry", label: "캐리" },
  { key: "teamwork", label: "팀워크" },
  { key: "mental", label: "멘탈" },
];

const EMPTY_SCORES: StreamerReviewScores = {
  manner: 0,
  shotcall: 0,
  carry: 0,
  teamwork: 0,
  mental: 0,
};

function formatDate(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

/** 별 다섯 개. `onPick` 이 있으면 눌러서 점수를 고른다 */
function Stars({
  value,
  size = "h-3.5 w-3.5",
  onPick,
  label,
}: {
  value: number;
  size?: string;
  onPick?: (value: number) => void;
  label?: string;
}) {
  return (
    <span className="inline-flex gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => {
        const star = (
          <Star
            className={`${size} ${
              n <= Math.round(value)
                ? "fill-accent-primary text-accent-primary"
                : "text-bg-elevated"
            }`}
          />
        );
        return onPick ? (
          <button
            key={n}
            type="button"
            onClick={() => onPick(n)}
            aria-label={`${label} ${n}점`}
            aria-pressed={n === value}
            className="rounded hover:bg-bg-tertiary"
          >
            {star}
          </button>
        ) : (
          <span key={n}>{star}</span>
        );
      })}
    </span>
  );
}

export function StreamerReviewsTab({
  streamerId,
  isOwner,
}: {
  streamerId: string;
  isOwner: boolean;
}) {
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  const queryKey = ["streamer-reviews", streamerId];
  const { data, isLoading, isError } = useQuery({
    queryKey,
    queryFn: () => streamerApi.getReviews(streamerId),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const onError = (fallback: string) => (error: unknown) => {
    const message =
      (error as { response?: { data?: { message?: string | string[] } } })
        ?.response?.data?.message ?? fallback;
    addToast(Array.isArray(message) ? message[0] : message, "error");
  };
  const remove = useMutation({
    mutationFn: (id: string) => streamerApi.deleteReview(id),
    onSuccess: () => void refresh(),
    onError: onError("평가를 지우지 못했어요."),
  });

  if (isLoading)
    return (
      <div className="flex justify-center py-12">
        <LoadingSpinner />
      </div>
    );
  if (isError || !data)
    return (
      <p className="px-4 py-12 text-center text-sm text-accent-danger">
        평가를 불러오지 못했어요.
      </p>
    );

  const { summary, reviews, reviewable } = data;
  return (
    <div className="grid lg:grid-cols-[300px_1fr]">
      {/* 요약 — 전체 평균과 항목별 평균 */}
      <div className="p-4 sm:p-5 lg:border-r lg:border-bg-tertiary">
        {summary ? (
          <>
            <div className="flex items-end gap-3">
              <p className="text-5xl font-black tabular-nums text-text-primary">
                {summary.average.toFixed(1)}
              </p>
              <div className="pb-1">
                <Stars value={summary.average} size="h-4 w-4" />
                <p className="mt-0.5 whitespace-nowrap text-xs text-text-tertiary">
                  같이 내전한 사람의 평가 {summary.count}개
                </p>
              </div>
            </div>
            <div className="mt-4 space-y-2.5">
              {ITEMS.map((item) => (
                <div key={item.key}>
                  <div className="flex justify-between text-xs">
                    <span className="whitespace-nowrap text-text-secondary">
                      {item.label}
                    </span>
                    <span className="font-bold tabular-nums text-text-primary">
                      {summary.items[item.key].toFixed(1)}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-tertiary">
                    <div
                      className="h-full rounded-full bg-accent-primary/80"
                      style={{
                        width: `${(summary.items[item.key] / 5) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="text-sm text-text-secondary">아직 평가가 없어요.</p>
        )}
        <p className="mt-4 break-keep text-[11px] text-text-tertiary">
          이 스트리머와 같은 내전에 참가한 사람만 평가할 수 있어요. 내전 하나에
          한 번씩 남길 수 있어요. 평가는 등급에 반영되지 않고 운영자가 참고해요.
        </p>
      </div>

      <div className="min-w-0 space-y-2 p-2 sm:p-4">
        {!isOwner && reviewable.length > 0 && (
          <ReviewForm
            // 평가를 올리면 그 내전이 목록에서 빠진다 — 고른 값이 남지 않게 새로 그린다
            key={reviewable.map((scrim) => scrim.scrimId).join(",")}
            streamerId={streamerId}
            reviewable={reviewable}
            onDone={() => void refresh()}
            onError={onError("평가를 올리지 못했어요.")}
          />
        )}

        {reviews.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-text-tertiary">
            같이 내전한 사람이 평가를 남기면 여기에 보여요.
          </p>
        ) : (
          reviews.map((review) => {
            const average =
              ITEMS.reduce((sum, item) => sum + review.scores[item.key], 0) /
              ITEMS.length;
            return (
              <div
                key={review.id}
                className="rounded-lg bg-bg-primary/50 p-3 sm:p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Avatar
                      src={review.author.avatar}
                      alt={review.author.username}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-text-primary">
                        {review.author.username}
                      </p>
                      <p className="truncate text-[11px] text-text-tertiary">
                        {review.scrimName}
                        {review.playedAt && ` · ${formatDate(review.playedAt)}`}
                        {` · ${review.sameTeam ? "같은 팀" : "상대 팀"}`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Stars value={average} />
                    <span className="whitespace-nowrap text-[11px] text-text-tertiary">
                      {formatDate(review.createdAt)}
                    </span>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {ITEMS.map((item) => (
                    <span
                      key={item.key}
                      className="whitespace-nowrap rounded-full bg-bg-elevated px-2 py-0.5 text-[11px] text-text-secondary"
                    >
                      {item.label}{" "}
                      <span className="font-bold text-text-primary">
                        {review.scores[item.key]}
                      </span>
                    </span>
                  ))}
                </div>
                {review.comment && (
                  <p className="mt-2 break-keep text-sm text-text-primary">
                    {review.comment}
                  </p>
                )}
                {review.mine && (
                  <div className="mt-1 text-right">
                    <button
                      type="button"
                      onClick={() => remove.mutate(review.id)}
                      disabled={remove.isPending}
                      className="text-[11px] text-text-tertiary hover:text-accent-danger"
                    >
                      내 평가 지우기
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/** 평가 남기기 — 같이 한 내전을 고르고 항목마다 별점을 준다 */
function ReviewForm({
  streamerId,
  reviewable,
  onDone,
  onError,
}: {
  streamerId: string;
  reviewable: { scrimId: string; name: string; playedAt: string | null }[];
  onDone: () => void;
  onError: (error: unknown) => void;
}) {
  const { addToast } = useToast();
  const [scrimId, setScrimId] = useState(reviewable[0].scrimId);
  const [scores, setScores] = useState<StreamerReviewScores>(EMPTY_SCORES);
  const [comment, setComment] = useState("");
  const create = useMutation({
    mutationFn: () =>
      streamerApi.createReview(streamerId, {
        scrimId,
        scores,
        comment: comment.trim() || undefined,
      }),
    onSuccess: () => {
      addToast("평가를 올렸어요.", "success");
      onDone();
    },
    onError,
  });
  const complete = ITEMS.every((item) => scores[item.key] >= 1);

  return (
    <div className="rounded-lg bg-bg-primary/50 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold text-text-primary">평가 남기기</p>
        <select
          value={scrimId}
          onChange={(event) => setScrimId(event.target.value)}
          aria-label="평가할 내전"
          className="max-w-full rounded-lg border border-bg-tertiary bg-bg-primary px-2.5 py-1.5 text-xs text-text-primary"
        >
          {reviewable.map((scrim) => (
            <option key={scrim.scrimId} value={scrim.scrimId}>
              {scrim.name}
              {scrim.playedAt ? ` · ${formatDate(scrim.playedAt)}` : ""}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 xl:grid-cols-5">
        {ITEMS.map((item) => (
          <div key={item.key}>
            <p className="whitespace-nowrap text-xs text-text-secondary">
              {item.label}
            </p>
            <div className="mt-0.5">
              <Stars
                value={scores[item.key]}
                size="h-5 w-5"
                label={item.label}
                onPick={(value) =>
                  setScores((current) => ({ ...current, [item.key]: value }))
                }
              />
            </div>
          </div>
        ))}
      </div>
      <input
        type="text"
        maxLength={100}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        placeholder="한마디 (선택, 100자)"
        className="mt-3 w-full rounded-lg border border-bg-tertiary bg-bg-primary px-3 py-2 text-sm text-text-primary"
      />
      <div className="mt-3 flex justify-end">
        <Button
          size="sm"
          onClick={() => create.mutate()}
          disabled={!complete || create.isPending}
        >
          {create.isPending ? "올리는 중…" : "평가 올리기"}
        </Button>
      </div>
    </div>
  );
}
