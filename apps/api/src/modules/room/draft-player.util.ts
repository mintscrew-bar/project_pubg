/**
 * 팀 편성 화면(스네이크 드래프트·경매)이 함께 쓰는 선수 정보 변환.
 *
 * 롤로 시작한 코드라 선수 카드가 늘 라이엇 계정(티어·라인)을 읽었다. 배그 방에서는
 * 롤 계정이 없으면 전원 "UNRANKED"·"FLEX" 로 뜨고, 롤 계정이 있는 사람은 배그
 * 방인데도 롤 티어·라인이 떴다. 게임에 따라 읽는 계정을 여기서 한 번에 가른다.
 */
import type { Role } from "@nexus/database";
import {
  calculateCaptainScore,
  calculateTierScore,
} from "../common/tier-score.util";

/**
 * 편성 점수가 없는 배그 선수의 점수.
 *
 * 0 으로 두면 점수를 아직 못 받은 사람이 전부 맨 뒤(주장 후보 꼴찌)로 밀린다.
 * 산정 전인 사람은 "보통"으로 본다. 경매·스네이크·주장 보충이 같은 값을 쓴다.
 */
export const NEUTRAL_PUBG_SCORE = 50;

/** 선수 정보를 만드는 데 필요한 유저 모양. 계정 목록은 대표 계정만 담겨 온다. */
export interface DraftUserLike {
  id?: string;
  username?: string | null;
  avatar?: string | null;
  riotAccounts?: Array<{
    balanceScores?: unknown;
    balanceScoreVersion?: string | null;
    tier?: string | null;
    rank?: string | null;
    lp?: number | null;
    mainRole?: Role | string | null;
    subRole?: Role | string | null;
  }> | null;
  pubgAccounts?: Array<{
    playerName?: string | null;
    nexusTier?: string | null;
    nexusScore?: number | null;
  }> | null;
}

const isPubg = (gameTitle?: string | null) => gameTitle === "PUBG";

/**
 * 주장 선정·매물 순서에 쓰는 실력 점수.
 * 롤은 티어+LP 통합 점수, 배그는 NEXUS 편성 점수다.
 */
export function draftStrengthScore(
  user: DraftUserLike | null | undefined,
  gameTitle?: string | null,
): number {
  if (isPubg(gameTitle)) {
    return user?.pubgAccounts?.[0]?.nexusScore ?? NEUTRAL_PUBG_SCORE;
  }
  return calculateCaptainScore(user?.riotAccounts?.[0] ?? null);
}

/**
 * 실력 높은 순으로 정렬한다. 점수가 같으면 먼저 들어온 사람이 앞이다 —
 * DB 순서에 맡기면 같은 점수끼리 매번 순서가 바뀐다.
 */
export function sortByDraftStrength<
  T extends { joinedAt?: Date | string | null; user?: DraftUserLike | null },
>(participants: T[], gameTitle?: string | null): T[] {
  return [...participants].sort((a, b) => {
    const diff =
      draftStrengthScore(b.user, gameTitle) -
      draftStrengthScore(a.user, gameTitle);
    if (diff !== 0) return diff;
    const aJoined = a.joinedAt ? new Date(a.joinedAt).getTime() : 0;
    const bJoined = b.joinedAt ? new Date(b.joinedAt).getTime() : 0;
    return aJoined - bJoined;
  });
}

/**
 * 주장 팀원 행에 넣을 배정 라인.
 * 배그는 라인이 없다 — 롤 계정의 주 라인을 넣으면 드래프트 판에 TOP 같은 아이콘이 뜬다.
 */
export function captainAssignedRole(
  user: DraftUserLike | null | undefined,
  gameTitle?: string | null,
): Role | null {
  if (isPubg(gameTitle)) return null;
  return (user?.riotAccounts?.[0]?.mainRole as Role | null | undefined) ?? null;
}

/**
 * 선수 카드 한 장. 롤은 티어·라인, 배그는 인게임 닉네임·편성 등급을 싣는다.
 * 배그는 롤 필드를 비워(`tier: null`) 화면이 롤 티어 배지를 그리지 않게 한다.
 */
export function mapDraftPlayer(
  user: DraftUserLike | null | undefined,
  gameTitle?: string | null,
  assignedRole?: string | null,
) {
  const base = {
    id: user?.id,
    username: user?.username ?? "Unknown",
    avatar: user?.avatar ?? null,
  };

  if (isPubg(gameTitle)) {
    const pubg = user?.pubgAccounts?.[0];
    return {
      ...base,
      tier: null,
      rank: null,
      mainRole: null,
      subRole: null,
      position: null,
      /** 인게임 닉네임 — 배그는 이걸로 서로를 알아본다. */
      pubgName: pubg?.playerName ?? null,
      /** NEXUS 편성 등급. 없으면 "산정 전"이다. */
      nexusTier: pubg?.nexusTier ?? null,
      mmr: pubg?.nexusScore ?? NEUTRAL_PUBG_SCORE,
    };
  }

  const acc = user?.riotAccounts?.[0];
  return {
    ...base,
    tier: acc?.tier ?? "UNRANKED",
    rank: acc?.rank ?? null,
    lp: acc?.lp ?? null,
    mainRole: acc?.mainRole ?? null,
    subRole: acc?.subRole ?? null,
    position: assignedRole ?? acc?.mainRole ?? "FLEX",
    mmr: calculateTierScore(
      acc?.tier || "UNRANKED",
      acc?.rank || "",
      acc?.lp || 0,
    ),
  };
}
