"use client";

import { useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, Settings } from "lucide-react";
import { clanApi, presenceApi } from "@/lib/api-client";
import { useAuthStore } from "@/stores/auth-store";
import { useFriendStore } from "@/stores/friend-store";
import { useLobbyStore } from "@/stores/lobby-store";
import type { FriendStatus } from "@/stores/presence-store";
import { useToast } from "@/components/ui/Toast";
import { Avatar } from "@/components/ui";
import { ConfirmModal } from "@/components/ui/Modal";
import {
  ClanEmblem,
  DEFAULT_CLAN_ACCENT,
} from "@/components/domain/ClanEmblem";
import { UserName } from "@/components/cosmetics/UserName";
import {
  friendActivity,
  friendRank,
  TONE_DOT,
  TONE_TEXT,
} from "@/components/domain/friend-activity";
import { JoinRoomModal } from "@/components/domain/FriendsPanel";
import {
  AnnouncementSection,
  type Clan,
  type ClanMember,
} from "@/app/clans/[id]/_ClanDetailClient";
import { TIER_KO } from "@/components/desktop-shell/records/parts";
import { cn, getRelativeTime } from "@/lib/utils";
import { ClanViewTabs } from "@/components/clan/ClanViewTabs";

const ClanChat = dynamic(
  () => import("@/components/domain/ClanChat").then((m) => m.ClanChat),
  { ssr: false },
);

interface RankingRow {
  userId: string;
  totalGames: number;
  wins: number;
  losses: number;
  winRate: number;
  clanRank: number | null;
  user: { id: string; username: string; avatar: string | null };
}
interface ClanStatsData {
  totalGames: number;
  totalWins: number;
  totalLosses: number;
  winRate: number;
  memberRankings: RankingRow[];
}

const ROLE_ORDER = { OWNER: 0, OFFICER: 1, MEMBER: 2 } as const;

/** 대표 롤 계정 티어 → 「에메랄드 II」. 마스터 이상은 단계 없음 */
function tierLabel(m: ClanMember) {
  const acc = m.user.riotAccounts?.[0];
  if (!acc?.tier || acc.tier === "UNRANKED") return null;
  const high = ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(acc.tier);
  return `${TIER_KO[acc.tier] ?? acc.tier}${high || !acc.rank ? "" : ` ${acc.rank}`}`;
}

/** 작은 숫자 칸 — 클랜 카드·클랜 내전 칸 */
function Mini({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-lg bg-bg-tertiary px-3 py-2">
      <p className="truncate text-[11px] font-bold text-text-muted">{label}</p>
      <p
        className={cn(
          "truncate text-lg font-extrabold tabular-nums",
          accent ? "text-accent-primary" : "text-text-primary",
        )}
      >
        {value}
      </p>
      {sub && <p className="truncate text-[11px] text-text-muted">{sub}</p>}
    </div>
  );
}

/**
 * 앱 클랜 탭 — 내 클랜 홈(시안 A3, 2026-12-10).
 * 맨 위: [내 클랜 | 둘러보기] 탭(ClanViewTabs)
 * 왼쪽: 배너 클랜 카드(엠블럼·이름·숫자 셋·버튼) + 멤버(접속 상태 순)
 * 가운데: 클랜 채팅(위아래 꽉)
 * 오른쪽: 클랜 내전 · 공지 · 내전 순위
 * 배너는 대개 16:9 라 넓은 띠로 깔면 위아래가 잘려, 340px 폭 카드 위에 둔다.
 * 앱 본문은 늘 1208×680(1280×720 CSS px, 친구창은 겹쳐 열림) — 양옆 340 · 채팅 ~490.
 * 사이트 내 클랜 홈은 정보 두 칸뿐이라 1600×900 에서 아래 절반이 비었다.
 */
export function DesktopClanHome({ clanId }: { clanId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  const user = useAuthStore((s) => s.user);
  const friends = useFriendStore((s) => s.friends);
  const inviteFriendToRoom = useFriendStore((s) => s.inviteFriendToRoom);
  const myRoom = useLobbyStore((s) => s.room);
  const [joinTarget, setJoinTarget] = useState<FriendStatus | null>(null);
  const [inviting, setInviting] = useState<string | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);

  // 사이트 클랜 화면과 같은 queryKey — 서로 캐시를 나눈다
  const { data: clan } = useQuery<Clan>({
    queryKey: ["clan-detail", clanId],
    queryFn: () => clanApi.getClan(clanId),
  });
  const { data: stats } = useQuery<ClanStatsData>({
    queryKey: ["clan-stats", clanId],
    queryFn: () => clanApi.getClanStats(clanId),
    staleTime: 60_000,
  });
  const { data: discord } = useQuery({
    queryKey: ["clanDiscordStats", clanId, clan?.discord],
    queryFn: () => clanApi.getDiscordStats(clanId),
    enabled: Boolean(clan?.discord),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  // 클랜원 접속 상태 — 친구창처럼 30초마다
  const { data: statusList } = useQuery<FriendStatus[]>({
    queryKey: ["clanPresence", clanId],
    queryFn: () => presenceApi.getClanMemberStatuses(clanId),
    refetchInterval: 30_000,
    retry: false,
  });

  if (!clan) {
    return (
      <div className="flex h-[calc(100dvh-40px)] items-center justify-center text-sm text-text-muted">
        클랜 정보 불러오는 중...
      </div>
    );
  }

  const statusOf = new Map((statusList ?? []).map((s) => [s.id, s]));
  const me = clan.members.find((m) => m.userId === user?.id);
  const myRole = me?.role ?? null;
  const isOwner = user?.id === clan.ownerId;
  const isOfficer = myRole === "OFFICER";
  const canManage =
    isOwner ||
    (isOfficer &&
      (clan.officerCanManageSettings ||
        clan.officerCanManageMembers ||
        clan.officerCanManageAnnouncements ||
        clan.officerCanManageInvitations));
  const canPost = isOwner || (isOfficer && clan.officerCanManageAnnouncements);
  const friendIds = new Set(
    friends
      .filter((f) => f.status === "ACCEPTED")
      .map((f) => (f.userId === user?.id ? f.friendId : f.userId)),
  );
  const accent = clan.accentColor || DEFAULT_CLAN_ACCENT;

  // 접속 순(게임 중 → 밴픽 → 방 → 온라인 → 자리비움 → 오프라인), 같으면 역할 순
  const members = clan.members.slice().sort((a, b) => {
    const r =
      friendRank(statusOf.get(a.userId)) - friendRank(statusOf.get(b.userId));
    return r !== 0 ? r : ROLE_ORDER[a.role] - ROLE_ORDER[b.role];
  });
  const onlineCount = members.filter(
    (m) => friendActivity(statusOf.get(m.userId)).tone !== "offline",
  ).length;
  const rankings = (stats?.memberRankings ?? [])
    .filter((r) => r.totalGames > 0)
    .sort((a, b) => (a.clanRank ?? 999) - (b.clanRank ?? 999))
    .slice(0, 8);

  const leave = async () => {
    try {
      await clanApi.leaveClan(clanId);
      await queryClient.invalidateQueries({ queryKey: ["clans", "my"] });
      addToast("클랜을 탈퇴했습니다.", "info");
      router.push(`/clans?game=${clan.gameTitle.toLowerCase()}`);
    } catch (e) {
      addToast((e as Error).message || "클랜 탈퇴에 실패했습니다.", "error");
    }
  };

  return (
    <div
      data-desktop-clan
      className="flex h-[calc(100dvh-40px)] min-h-0 flex-col gap-3 p-4"
    >
      <ClanViewTabs active="home" gameTitle={clan.gameTitle} />
      <div className="grid min-h-0 flex-1 grid-cols-[340px_minmax(0,1fr)_340px] gap-4">
        {/* ── 왼쪽: 클랜 카드 + 멤버 ── */}
        <div className="flex min-h-0 flex-col gap-4">
          <section className="overflow-hidden rounded-xl border border-bg-tertiary bg-bg-secondary">
            <div
              className="relative h-[140px] w-full bg-bg-tertiary"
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
                  className="pointer-events-none h-full w-full object-cover"
                />
              )}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-bg-secondary to-transparent" />
            </div>
            <div className="relative -mt-9 px-4 pb-4">
              <ClanEmblem
                tag={clan.tag}
                logo={clan.logo}
                accentColor={clan.accentColor}
                size={64}
                rounded="rounded-xl"
                className="border-[3px] border-bg-secondary"
              />
              <div className="mt-2 flex min-w-0 items-center gap-2">
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 text-xs font-extrabold"
                  style={{ background: `${accent}26`, color: accent }}
                >
                  {clan.tag}
                </span>
                <h1 className="truncate text-xl font-extrabold text-text-primary">
                  {clan.name}
                </h1>
                {clan.isRecruiting && (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-accent-success/15 px-2 py-0.5 text-[11px] font-bold text-accent-success">
                    모집 중
                  </span>
                )}
              </div>
              <p className="mt-1 truncate text-xs text-text-muted">
                {clan.description ? `${clan.description} · ` : ""}클랜장{" "}
                {clan.owner.username}
              </p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                <Mini
                  label="멤버"
                  value={`${clan.members.length}/${clan.maxMembers}`}
                />
                <Mini label="접속" value={String(onlineCount)} />
                <Mini
                  label="게임 승률"
                  value={stats?.totalGames ? `${stats.winRate}%` : "—"}
                  accent={!!stats?.totalGames}
                />
              </div>
              <div className="mt-3 flex gap-2">
                {canManage && (
                  <Link
                    href={`/clans/${clanId}/settings`}
                    className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-bg-tertiary text-xs font-bold text-text-secondary hover:text-text-primary"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    설정·초대
                  </Link>
                )}

                {!isOwner && (
                  <button
                    type="button"
                    onClick={() => setLeaveOpen(true)}
                    className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-bg-tertiary text-xs font-bold text-text-muted hover:text-accent-danger"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    탈퇴
                  </button>
                )}
              </div>
            </div>
          </section>

          <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-bg-tertiary bg-bg-secondary p-4">
            <div className="mb-2 flex items-center">
              <h2 className="text-[15px] font-extrabold text-text-primary">
                멤버
              </h2>
              <span className="ml-auto text-xs text-text-muted">
                접속 {onlineCount} · 전체 {members.length}
              </span>
            </div>
            <div className="-mx-2 min-h-0 flex-1 overflow-y-auto">
              {members.map((m) => {
                const st = statusOf.get(m.userId);
                const act = friendActivity(st);
                const online = act.tone !== "offline";
                const inRoom = online && !!st?.currentRoomId;
                const isMe = m.userId === user?.id;
                // 방 초대는 서버가 친구 사이만 받는다
                const canInvite =
                  !isMe &&
                  online &&
                  !inRoom &&
                  friendIds.has(m.userId) &&
                  myRoom?.status === "WAITING";
                const tier = tierLabel(m);
                return (
                  <div
                    key={m.id}
                    className={cn(
                      "group flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-bg-tertiary/60",
                      !online && "opacity-60",
                    )}
                  >
                    <Link
                      href={`/users/${m.userId}`}
                      className="relative shrink-0"
                    >
                      <Avatar
                        src={m.user.avatar}
                        fallback={m.user.username}
                        size="sm"
                      />
                      <span
                        className={cn(
                          "absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-bg-secondary",
                          TONE_DOT[act.tone],
                        )}
                      />
                    </Link>
                    <div className="min-w-0 flex-1">
                      <p className="flex min-w-0 items-center gap-1.5 text-[13px] font-bold text-text-primary">
                        <span className="truncate">
                          <UserName userId={m.userId}>
                            {m.user.username}
                          </UserName>
                        </span>
                        {m.role !== "MEMBER" && (
                          <span
                            className={cn(
                              "shrink-0 rounded px-1 text-[10px] font-extrabold",
                              m.role === "OWNER"
                                ? "bg-accent-gold/15 text-accent-gold"
                                : "bg-accent-primary/15 text-accent-primary",
                            )}
                          >
                            {m.role === "OWNER" ? "클랜장" : "운영진"}
                          </span>
                        )}
                        {tier && (
                          <span className="shrink-0 text-[11px] font-medium text-text-muted">
                            {tier}
                          </span>
                        )}
                      </p>
                      <p
                        className={cn(
                          "truncate text-[11.5px]",
                          TONE_TEXT[act.tone],
                        )}
                      >
                        {act.tone === "offline" && st?.lastSeenAt
                          ? `오프라인 · ${getRelativeTime(st.lastSeenAt)}`
                          : act.text}
                      </p>
                    </div>
                    {inRoom && !isMe && (
                      <button
                        type="button"
                        onClick={() => setJoinTarget(st!)}
                        className="shrink-0 rounded-md bg-accent-primary/15 px-2 py-1 text-[11px] font-bold text-accent-primary"
                      >
                        같이 들어가기
                      </button>
                    )}
                    {canInvite && (
                      <button
                        type="button"
                        disabled={inviting === m.userId}
                        onClick={async () => {
                          setInviting(m.userId);
                          try {
                            await inviteFriendToRoom(myRoom!.id, m.userId);
                            addToast("게임 초대를 보냈습니다.", "success");
                          } catch {
                            addToast("초대를 보내지 못했습니다.", "error");
                          } finally {
                            setInviting(null);
                          }
                        }}
                        className="shrink-0 rounded-md bg-bg-tertiary px-2 py-1 text-[11px] font-bold text-text-secondary hover:text-text-primary disabled:opacity-50"
                      >
                        {inviting === m.userId ? "보내는 중" : "방에 부르기"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        {/* ── 가운데: 클랜 채팅 ── */}
        <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-bg-tertiary bg-bg-secondary">
          <h2 className="px-4 pb-2 pt-4 text-[15px] font-extrabold text-text-primary">
            클랜 채팅
          </h2>
          <div className="min-h-0 flex-1">
            <ClanChat clanId={clanId} myRole={myRole} />
          </div>
        </section>

        {/* ── 오른쪽: 클랜 내전 · 공지 · 순위 ── */}
        <div className="flex min-h-0 flex-col gap-4">
          <section className="rounded-xl border border-bg-tertiary bg-bg-secondary p-4">
            <h2 className="mb-3 text-[15px] font-extrabold text-text-primary">
              클랜 게임
            </h2>
            <div className="grid grid-cols-2 gap-2">
              <Mini
                label="게임"
                value={stats ? `${stats.totalGames}판` : "—"}
                sub={
                  stats
                    ? `${stats.totalWins}승 ${stats.totalLosses}패`
                    : undefined
                }
              />
              {discord?.available ? (
                <Mini
                  label="디스코드"
                  value={`${discord.onlineCount ?? 0} 접속`}
                  sub={`서버 인원 ${discord.memberCount ?? 0}`}
                />
              ) : (
                <Mini
                  label="창설"
                  value={new Date(clan.createdAt).toLocaleDateString("ko-KR")}
                  sub={`클랜장 ${clan.owner.username}`}
                />
              )}
            </div>
          </section>

          {/* 공지 — 사이트 클랜 화면의 칸을 그대로(글쓰기·삭제 포함). 길면 이 칸만 스크롤 */}
          <div className="max-h-[300px] min-h-0 shrink-0 overflow-y-auto rounded-xl">
            <AnnouncementSection clanId={clanId} canPost={canPost} />
          </div>

          <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-bg-tertiary bg-bg-secondary p-4">
            <div className="mb-2 flex items-center">
              <h2 className="text-[15px] font-extrabold text-text-primary">
                게임 순위
              </h2>
              <span className="ml-auto text-xs text-text-muted">승률</span>
            </div>
            {rankings.length === 0 ? (
              <p className="py-6 text-center text-xs text-text-muted">
                아직 클랜 게임 기록이 없어요
              </p>
            ) : (
              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
                {rankings.map((r, i) => (
                  <div
                    key={r.userId}
                    className="grid grid-cols-[18px_28px_minmax(0,1fr)_76px] items-center gap-2 py-1 text-[12.5px]"
                  >
                    <span className="font-extrabold tabular-nums text-text-muted">
                      {i + 1}
                    </span>
                    <Avatar
                      src={r.user.avatar}
                      fallback={r.user.username}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="truncate font-bold text-text-primary">
                        {r.user.username}
                      </p>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-tertiary">
                        <div
                          className="h-full rounded-full bg-accent-primary"
                          style={{
                            width: `${Math.round((r.wins / r.totalGames) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                    <span className="whitespace-nowrap text-right tabular-nums">
                      <b className="text-text-primary">
                        {Math.round((r.wins / r.totalGames) * 100)}%
                      </b>{" "}
                      <span className="text-text-muted">{r.totalGames}판</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {joinTarget?.currentRoomId && (
        <JoinRoomModal
          roomId={joinTarget.currentRoomId}
          roomName={joinTarget.currentRoomName ?? "클랜원의 방"}
          isPrivate={joinTarget.currentRoomIsPrivate ?? false}
          gameTitle={joinTarget.currentRoomGameTitle ?? undefined}
          onClose={() => setJoinTarget(null)}
        />
      )}
      <ConfirmModal
        isOpen={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        onConfirm={leave}
        title="클랜 탈퇴"
        message={`정말로 "${clan.name}" 클랜을 탈퇴하시겠습니까?`}
        confirmText="탈퇴"
        variant="danger"
      />
    </div>
  );
}
