"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { GAMES } from "@nexus/types";
import { desktopApi, roomApi } from "@/lib/api-client";
import { useAuthStore } from "@/stores/auth-store";
import { useRouter } from "next/navigation";
import { DesktopRoomCard } from "@/components/desktop-shell/DesktopRoomCard";

const lobbyHref = (room: { id: string; gameTitle?: string | null }) =>
  `/${GAMES[(room.gameTitle ?? "LOL") as "LOL" | "PUBG"].slug}/tournaments/${room.id}/lobby`;

/**
 * 앱 홈 「들어갈 수 있는 내전」(시안 C1 왼쪽 위, 2026-12-10) — 방 카드 네 장(두 줄 두 장씩).
 * 예전엔 오른쪽 좁은 칸에 두 장이라 방 이름이 「토요 4…」처럼 잘렸다. 두 장 이하면 한 줄이 칸을 채운다.
 * 참가 중인 방이 있으면 첫 카드가 그 방(방으로 가기), 나머지는 자리가 남은 모집 방.
 */
export function RoomCardsBlock() {
  const loggedIn = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);
  const router = useRouter();
  const { data: home } = useQuery({
    queryKey: ["desktop", "home"],
    queryFn: desktopApi.home,
    enabled: loggedIn,
    refetchInterval: 30_000,
  });
  // limit 은 서버가 10~50 만 받는다(RoomQueryDto) — 6 을 보내면 400 이라 방이 늘 비어 보였다
  const { data } = useQuery({
    queryKey: ["desktop", "recruiting-rooms"],
    queryFn: () =>
      roomApi.getRooms({ gameTitle: "LOL", status: "WAITING", limit: 10 }),
    refetchInterval: 30_000,
  });
  const active = home?.activeRoom ?? null;
  const open = ((data?.items ?? []) as any[]).filter(
    (r) => r.id !== active?.id,
  );
  const cards = [
    ...(active ? [{ ...active, joined: true }] : []),
    ...open,
  ].slice(0, 4);

  return (
    <section
      data-home-rooms
      className="flex h-[320px] shrink-0 flex-col rounded-lg bg-bg-tertiary px-4 py-3.5"
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-[13px] font-extrabold text-text-secondary">
          들어갈 수 있는 게임
        </h2>
        <div className="flex items-center gap-3">
          <Link
            href="/lol/tournaments"
            className="rounded-md bg-bg-elevated px-3 py-1.5 text-xs font-bold text-text-primary hover:bg-bg-secondary"
          >
            방 만들기
          </Link>
          <Link
            href="/lol/tournaments"
            className="text-xs font-bold text-accent-primary"
          >
            전체 →
          </Link>
        </div>
      </div>
      {cards.length === 0 ? (
        <p className="py-2 text-[13px] text-text-muted">
          지금 모집 중인 게임이 없어요. 방을 열어 친구를 불러 보세요.
        </p>
      ) : (
        // 내전 탭과 같은 카드 — 배지(참가 중·스트리머 모드·방송 중·비공개·Discord·방식)·들어가기 규칙이 같다
        <div className="grid min-h-0 flex-1 auto-rows-fr grid-cols-2 gap-3">
          {cards.map((room) => (
            <DesktopRoomCard
              key={room.id}
              room={room}
              currentUserId={userId}
              onClick={() => router.push(lobbyHref(room))}
              className="min-h-0 bg-bg-secondary"
            />
          ))}
        </div>
      )}
    </section>
  );
}
