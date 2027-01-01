import type { FriendStatus } from "@/stores/presence-store";

/** 친구 줄 상태 — 글과 색 갈래 */
export type FriendTone =
  "game" | "draft" | "room" | "online" | "away" | "offline";

/**
 * 친구 줄 한 줄 상태 — 롤 활동(친구 앱이 알림) > 넥서스 방 > 접속 상태.
 * 「게임 중 · 사설방 12분」「밴픽 중」「방 참가 중 · 클랜 정기전」「온라인」「자리비움」「오프라인」.
 * 롤 활동은 사이트 접속이 끊겨도(앱 트레이) 보인다 — 서버가 3분 넘게 소식 없으면 지운다.
 */
export function friendActivity(
  status: FriendStatus | undefined,
  now = Date.now(),
): { text: string; tone: FriendTone } {
  const lol = status?.lolActivity;
  if (lol?.kind === "inGame") {
    const minutes = Math.max(
      1,
      Math.floor((now - Date.parse(lol.since)) / 60_000),
    );
    return {
      text: `게임 중 · ${lol.custom ? "사설방 " : ""}${minutes}분`,
      tone: "game",
    };
  }
  if (lol?.kind === "champSelect") {
    return { text: lol.custom ? "밴픽 중 · 사설방" : "밴픽 중", tone: "draft" };
  }
  const online = status?.status === "ONLINE" || status?.status === "AWAY";
  if (online && status?.currentRoomId) {
    return {
      text: `방 참가 중 · ${status.currentRoomName ?? "게임"}`,
      tone: "room",
    };
  }
  if (status?.status === "ONLINE") return { text: "온라인", tone: "online" };
  if (status?.status === "AWAY") return { text: "자리비움", tone: "away" };
  return { text: "오프라인", tone: "offline" };
}

const RANK: Record<FriendTone, number> = {
  game: 0,
  draft: 1,
  room: 2,
  online: 3,
  away: 4,
  offline: 5,
};

/** 폴더 안 정렬 — 게임 중 → 밴픽 중 → 방 → 온라인 → 자리비움 → 오프라인 */
export function friendRank(status: FriendStatus | undefined): number {
  return RANK[friendActivity(status).tone];
}

/** 상태 색 — 게임 중 빨강 · 밴픽 중 보라 · 방 노랑 · 온라인 초록 · 자리비움 노랑 · 오프라인 회색
 * (친구창·앱 클랜 홈 멤버 칸 공통) */
export const TONE_DOT: Record<FriendTone, string> = {
  game: "bg-accent-danger",
  draft: "bg-accent-primary",
  room: "bg-accent-gold",
  online: "bg-accent-success",
  away: "bg-accent-gold",
  offline: "bg-text-tertiary/40",
};
export const TONE_TEXT: Record<FriendTone, string> = {
  game: "text-accent-danger",
  draft: "text-accent-primary",
  room: "text-accent-gold",
  online: "text-accent-success",
  away: "text-accent-gold",
  offline: "text-text-tertiary",
};
