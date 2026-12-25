import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

/** 평가 항목 — 기존 칭찬 태그(매너·콜·캐리·팀워크·멘탈)와 같은 다섯 가지 */
export const STREAMER_REVIEW_ITEMS = [
  "manner",
  "shotcall",
  "carry",
  "teamwork",
  "mental",
] as const;
export type StreamerReviewItem = (typeof STREAMER_REVIEW_ITEMS)[number];
export type StreamerReviewScores = Record<StreamerReviewItem, number>;

const round1 = (value: number) => Math.round(value * 10) / 10;

/** 평가 묶음 → 항목별 평균과 전체 평균. 평가가 없으면 null */
export function summarizeReviews(reviews: StreamerReviewScores[]) {
  if (reviews.length === 0) return null;
  const items = {} as StreamerReviewScores;
  for (const key of STREAMER_REVIEW_ITEMS) {
    items[key] = round1(
      reviews.reduce((sum, review) => sum + review[key], 0) / reviews.length,
    );
  }
  const average = round1(
    reviews.reduce(
      (sum, review) =>
        sum +
        STREAMER_REVIEW_ITEMS.reduce((s, key) => s + review[key], 0) /
          STREAMER_REVIEW_ITEMS.length,
      0,
    ) / reviews.length,
  );
  return { count: reviews.length, average, items };
}

/**
 * 스트리머 평가.
 *
 * 같은 내전(완료된 스크림)에 참가한 사람만, 내전 하나에 한 번 남길 수 있다.
 * 등급 점수에는 들어가지 않는다 — 운영자가 등급을 고치거나 팀을 짤 때 참고하는 자료다.
 */
@Injectable()
export class StreamerReviewService {
  constructor(private readonly prisma: PrismaService) {}

  /** 평가자와 스트리머가 함께 참가한 완료된 내전(최근순) */
  private async sharedScrims(authorId: string, streamerId: string) {
    const mine = await this.prisma.scrimMember.findMany({
      where: {
        userId: authorId,
        scrim: {
          status: "COMPLETED",
          members: { some: { userId: streamerId } },
        },
      },
      // 스크림에는 완료 시각이 따로 없어 마지막으로 바뀐 시각(완료 처리)을 쓴다
      orderBy: { scrim: { updatedAt: "desc" } },
      take: 30,
      select: {
        teamId: true,
        scrim: {
          select: {
            id: true,
            roomName: true,
            updatedAt: true,
            room: { select: { name: true } },
            members: {
              where: { userId: streamerId },
              select: { teamId: true },
            },
          },
        },
      },
    });
    return mine.map((member) => ({
      scrimId: member.scrim.id,
      name: member.scrim.room?.name ?? member.scrim.roomName ?? "지워진 방",
      playedAt: member.scrim.updatedAt,
      sameTeam: member.scrim.members[0]?.teamId === member.teamId,
    }));
  }

  /** 평가 탭 — 요약, 목록, 그리고 보는 사람이 평가할 수 있는 내전 */
  async list(streamerId: string, viewerId?: string) {
    const reviews = await this.prisma.streamerReview.findMany({
      where: { streamerId },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        author: { select: { id: true, username: true, avatar: true } },
      },
    });

    // 자기 자신은 평가할 수 없다. 이미 평가한 내전은 고르는 목록에서 뺀다
    let reviewable: Awaited<ReturnType<typeof this.sharedScrims>> = [];
    if (viewerId && viewerId !== streamerId) {
      const done = new Set(
        reviews
          .filter((review) => review.authorId === viewerId)
          .map((review) => review.scrimId),
      );
      reviewable = (await this.sharedScrims(viewerId, streamerId)).filter(
        (scrim) => !done.has(scrim.scrimId),
      );
    }

    return {
      summary: summarizeReviews(reviews),
      reviews: reviews.map((review) => ({
        id: review.id,
        author: review.author,
        scrimName: review.scrimName,
        playedAt: review.playedAt,
        sameTeam: review.sameTeam,
        scores: Object.fromEntries(
          STREAMER_REVIEW_ITEMS.map((key) => [key, review[key]]),
        ) as StreamerReviewScores,
        comment: review.comment,
        createdAt: review.createdAt,
        mine: review.authorId === viewerId,
      })),
      reviewable,
    };
  }

  async create(
    authorId: string,
    streamerId: string,
    input: { scrimId: string; scores: StreamerReviewScores; comment?: string },
  ) {
    if (authorId === streamerId)
      throw new BadRequestException("자기 자신은 평가할 수 없어요.");
    for (const key of STREAMER_REVIEW_ITEMS) {
      const value = input.scores?.[key];
      if (!Number.isInteger(value) || value < 1 || value > 5)
        throw new BadRequestException("모든 항목에 1~5점을 매겨 주세요.");
    }
    const shared = await this.sharedScrims(authorId, streamerId);
    const scrim = shared.find((item) => item.scrimId === input.scrimId);
    if (!scrim)
      throw new ForbiddenException(
        "이 스트리머와 같이 참가한 내전만 평가할 수 있어요.",
      );
    const exists = await this.prisma.streamerReview.findUnique({
      where: {
        authorId_streamerId_scrimId: {
          authorId,
          streamerId,
          scrimId: input.scrimId,
        },
      },
      select: { id: true },
    });
    if (exists) throw new ConflictException("이 내전은 이미 평가했어요.");

    return this.prisma.streamerReview.create({
      data: {
        streamerId,
        authorId,
        scrimId: scrim.scrimId,
        scrimName: scrim.name,
        playedAt: scrim.playedAt,
        sameTeam: scrim.sameTeam,
        ...input.scores,
        comment: input.comment?.trim().slice(0, 100) || null,
      },
    });
  }

  /** 삭제 — 쓴 사람 본인과 운영자만 */
  async remove(userId: string, reviewId: string) {
    const review = await this.prisma.streamerReview.findUnique({
      where: { id: reviewId },
      select: { authorId: true },
    });
    if (!review) throw new NotFoundException("평가를 찾을 수 없어요.");
    if (review.authorId !== userId) {
      // 토큰에 실린 값이 아니라 지금 DB 의 권한으로 본다
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { role: true },
      });
      if (user?.role !== "ADMIN" && user?.role !== "MODERATOR")
        throw new ForbiddenException("본인이 쓴 평가만 지울 수 있어요.");
    }
    await this.prisma.streamerReview.delete({ where: { id: reviewId } });
    return { deleted: true };
  }

  /** 여러 사람의 평가 요약 — 운영자 등급 평가 화면의 참고 칸 */
  async summariesOf(userIds: string[]) {
    if (userIds.length === 0)
      return new Map<string, ReturnType<typeof summarizeReviews>>();
    const reviews = await this.prisma.streamerReview.findMany({
      where: { streamerId: { in: userIds } },
      select: {
        streamerId: true,
        manner: true,
        shotcall: true,
        carry: true,
        teamwork: true,
        mental: true,
      },
    });
    const grouped = new Map<string, StreamerReviewScores[]>();
    for (const review of reviews) {
      const list = grouped.get(review.streamerId) ?? [];
      list.push(review);
      grouped.set(review.streamerId, list);
    }
    return new Map(
      [...grouped.entries()].map(([id, list]) => [id, summarizeReviews(list)]),
    );
  }
}
