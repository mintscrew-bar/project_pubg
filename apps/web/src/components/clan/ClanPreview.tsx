"use client";

import { enabledGames } from "@nexus/types";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, MessageSquare } from "lucide-react";
import { clanApi } from "@/lib/api-client";
import { Avatar, Button } from "@/components/ui";
import {
  ClanEmblem,
  ClanTag,
  DEFAULT_CLAN_ACCENT,
} from "@/components/domain/ClanEmblem";
import { TIER_KO } from "@/components/desktop-shell/records/parts";
import { getRoleLabel } from "@/lib/role-icon";
import type { Clan as ClanDetail } from "@/app/clans/[id]/_ClanDetailClient";
import { cn } from "@/lib/utils";

/** 둘러보기 목록 한 줄의 클랜(목록 API 모양) */
export interface ClanSummary {
  id: string;
  name: string;
  tag: string;
  description: string | null;
  logo: string | null;
  banner: string | null;
  accentColor: string | null;
  recruitRoles: string[];
  lastActiveAt: string | null;
  isRecruiting: boolean;
  maxMembers: number;
  minTier: string | null;
  discord: string | null;
  _count: { members: number };
}

// 최소 티어·모집 라인·라이엇 계정은 롤 클랜에만 있는 정보다 — 롤을 꺼 둔 사이트에서는 그리지 않는다.
const LOL_ENABLED = enabledGames().some((game) => game.title === "LOL");

const ROLE_ORDER = { OWNER: 0, OFFICER: 1, MEMBER: 2 } as const;

const tierText = (tier?: string | null, rank?: string | null) => {
  if (!tier || tier === "UNRANKED") return "언랭";
  const high = ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(tier);
  return `${TIER_KO[tier] ?? tier}${high || !rank ? "" : ` ${rank}`}`;
};

/**
 * 둘러보기 오른쪽 미리보기(시안 B3, 2026-12-10) — 배너 · 엠블럼·이름 · 소개 · 숫자 셋 ·
 * 멤버(두 열) · 구하는 라인 · 가입. 멤버는 고른 클랜만 상세를 받아 온다(클랜 화면과 같은 캐시).
 * 배너는 대개 16:9 라 400px 폭에 190px 로 깔면 거의 다 보인다.
 */
export function ClanPreview({
  clan,
  canJoin,
  joining,
  onJoin,
  onRequest,
}: {
  clan: ClanSummary;
  /** 로그인했고 가입한 클랜이 없을 때만 가입 버튼 */
  canJoin: boolean;
  joining: boolean;
  onJoin: () => void;
  onRequest: () => void;
}) {
  const { data: detail } = useQuery<ClanDetail>({
    queryKey: ["clan-detail", clan.id],
    queryFn: () => clanApi.getClan(clan.id),
    staleTime: 60_000,
  });
  const accent = clan.accentColor || DEFAULT_CLAN_ACCENT;
  const full = clan._count.members >= clan.maxMembers;
  const members = (detail?.members ?? [])
    .slice()
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-bg-tertiary bg-bg-secondary">
      <div
        className="relative h-[190px] w-full shrink-0 bg-bg-tertiary"
        style={
          clan.banner
            ? undefined
            : {
                background: `linear-gradient(135deg, ${accent}55, ${accent}10)`,
              }
        }
      >
        {clan.banner && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={clan.banner}
            alt=""
            className="h-full w-full object-cover"
          />
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-bg-secondary to-transparent" />
      </div>

      <div className="relative -mt-9 shrink-0 px-4">
        <ClanEmblem
          tag={clan.tag}
          logo={clan.logo}
          accentColor={clan.accentColor}
          size={60}
          rounded="rounded-xl"
          className="border-[3px] border-bg-secondary"
        />
        <div className="mt-2 flex min-w-0 items-center gap-2">
          <ClanTag tag={clan.tag} accentColor={clan.accentColor} />
          <h2 className="truncate text-lg font-extrabold text-text-primary">
            {clan.name}
          </h2>
          <RecruitPill recruiting={clan.isRecruiting} full={full} />
        </div>
        <p className="mt-1 line-clamp-2 text-[12.5px] text-text-secondary">
          {clan.description || "클랜 소개가 없습니다."}
        </p>
        <div
          className={cn(
            "mt-3 grid gap-2",
            LOL_ENABLED ? "grid-cols-3" : "grid-cols-2",
          )}
        >
          {[
            ["멤버", `${clan._count.members}/${clan.maxMembers}`],
            ...(LOL_ENABLED
              ? [
                  [
                    "최소 티어",
                    clan.minTier ? `${tierText(clan.minTier)}+` : "제한 없음",
                  ],
                ]
              : []),
            [
              "창설",
              detail
                ? new Date(detail.createdAt).toLocaleDateString("ko-KR", {
                    month: "long",
                    day: "numeric",
                  })
                : "—",
            ],
          ].map(([k, val]) => (
            <div
              key={k}
              className="min-w-0 rounded-lg bg-bg-tertiary px-2.5 py-1.5"
            >
              <p className="truncate text-[11px] font-bold text-text-muted">
                {k}
              </p>
              <p className="truncate text-sm font-extrabold tabular-nums text-text-primary">
                {val}
              </p>
            </div>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3">
        <p className="text-xs font-bold text-text-muted">
          멤버 {clan._count.members}
        </p>
        <div className="mt-1 grid grid-cols-2 gap-x-3">
          {members.map((m) => {
            const acc = m.user.riotAccounts?.[0];
            return (
              <Link
                key={m.id}
                href={`/users/${m.userId}`}
                className="flex min-w-0 items-center gap-2 rounded-md py-1.5 hover:bg-bg-tertiary/50"
              >
                <Avatar
                  src={m.user.avatar}
                  fallback={m.user.username}
                  size="sm"
                />
                <div className="min-w-0">
                  <p className="flex min-w-0 items-center gap-1 text-[12.5px] font-bold text-text-primary">
                    <span className="truncate">{m.user.username}</span>
                    {m.role === "OWNER" && (
                      <span className="shrink-0 rounded bg-accent-gold/15 px-1 text-[10px] font-extrabold text-accent-gold">
                        클랜장
                      </span>
                    )}
                  </p>
                  {LOL_ENABLED && (
                    <p className="truncate text-[11px] text-text-muted">
                      {[
                        getRoleLabel(acc?.mainRole),
                        acc ? tierText(acc.tier, acc.rank) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "롤 계정 없음"}
                    </p>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
        {LOL_ENABLED && (
          <>
            <p className="mt-3 text-xs font-bold text-text-muted">
              구하는 라인
            </p>
            <p className="mt-1 text-xs text-text-secondary">
              {clan.recruitRoles.length
                ? clan.recruitRoles.map((r) => getRoleLabel(r) ?? r).join(" · ")
                : "상관없음"}
            </p>
          </>
        )}
      </div>

      <div className="flex shrink-0 gap-2 p-4">
        {canJoin ? (
          clan.isRecruiting && !full ? (
            <Button className="flex-1" isLoading={joining} onClick={onJoin}>
              가입하기
            </Button>
          ) : (
            <Button
              variant="secondary"
              className="flex-1"
              isLoading={joining}
              disabled={!clan.isRecruiting}
              title={
                !clan.isRecruiting
                  ? "현재 모집 중이 아닙니다"
                  : "정원이 가득 찼습니다"
              }
              onClick={onRequest}
            >
              가입 요청
            </Button>
          )
        ) : (
          <Link
            href={`/clans/${clan.id}`}
            className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-bg-tertiary text-sm font-bold text-text-secondary hover:text-text-primary"
          >
            <ExternalLink className="h-4 w-4" />
            클랜 페이지
          </Link>
        )}
        {/^https?:\/\//.test(clan.discord ?? "") && (
          <a
            href={clan.discord!}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-10 items-center gap-1.5 rounded-lg bg-bg-tertiary px-3 text-sm font-bold text-text-secondary hover:text-text-primary"
          >
            <MessageSquare className="h-4 w-4" />
            디스코드
          </a>
        )}
      </div>
    </section>
  );
}

/** 모집 중 / 모집 마감 / 정원 마감 알약 */
export function RecruitPill({
  recruiting,
  full,
}: {
  recruiting: boolean;
  full: boolean;
}) {
  const open = recruiting && !full;
  return (
    <span
      className={cn(
        "shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold",
        open
          ? "bg-accent-success/15 text-accent-success"
          : "bg-bg-tertiary text-text-muted",
      )}
    >
      {open ? "모집 중" : full ? "정원 마감" : "모집 마감"}
    </span>
  );
}
