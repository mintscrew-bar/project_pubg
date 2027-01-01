// Shared utilities and types for match pages

import { getTierIcon } from "@/lib/tier-icon";
import { CHAMPION_ID_TO_KEY } from "@/lib/ddragon-champion-ids";

// ─── Types ───────────────────────────────────────────

export interface SummonerData {
  puuid: string;
  gameName: string;
  tagLine: string;
  summonerLevel: number;
  profileIconId: number;
  tier?: string;
  rank?: string;
  leaguePoints?: number;
  wins?: number;
  losses?: number;
  // 자유랭크 시즌 정보 (UNRANKED 면 tier="UNRANKED")
  flex?: {
    tier: string;
    rank: string;
    lp: number;
    wins: number;
    losses: number;
  };
}

export interface MatchParticipant {
  id: string;
  matchId: string;
  userId: string;
  championId: number;
  championName: string;
  position: string;
  kills: number;
  deaths: number;
  assists: number;
  totalMinionsKilled: number;
  neutralMinionsKilled: number;
  goldEarned: number;
  totalDamageDealtToChampions: number;
  win: boolean;
  createdAt: string;
  match: {
    id: string;
    teamA: { id: string; name: string };
    teamB: { id: string; name: string };
    winner: { id: string; name: string };
    completedAt: string;
  };
  team: {
    id: string;
    name: string;
    color: string;
  };
}

export interface ChampionStats {
  championId: number;
  championName: string;
  games: number;
  wins: number;
  losses: number;
  kills: number;
  deaths: number;
  assists: number;
  cs?: number;
}

export interface RiotAccount {
  id: string;
  gameName: string;
  tagLine: string;
  puuid: string;
  tier?: string;
  rank?: string;
  lp?: number; // 백엔드가 'lp' 필드로 반환 (이전: leaguePoints → 수정)
  wins?: number;
  losses?: number;
  isPrimary: boolean;
}

export interface NexusMatchHistory {
  matchId: string;
  match: {
    id: string;
    /** 연결된 Riot 매치 ID. 전적 수집 전이면 null */
    riotMatchId: string | null;
    teamA: { id: string; name: string } | null;
    teamB: { id: string; name: string } | null;
    winner: { id: string; name: string } | null;
    completedAt: string;
    /** 경기 시간(초). 수집 전이면 null */
    gameDuration?: number | null;
  };
  participant: {
    championId: number;
    championName: string;
    position: string;
    kills: number;
    deaths: number;
    assists: number;
    win: boolean;
    kda: number;
    damage?: number; // 내전 딜량 — 백엔드 totalDamageDealtToChampions (#23)
    // 일반 전적 줄과 같은 정보 (2026-11 추가 — 옛 응답에는 없을 수 있다)
    summoner1Id?: number;
    summoner2Id?: number;
    keystone?: number | null;
    subStyle?: number | null;
    items?: number[];
    trinket?: number;
    champLevel?: number | null;
    cs?: number;
    gold?: number | null;
    vision?: number | null;
    killParticipation?: number | null;
  };
  // 참가자의 팀이 미배정(teamId=null)인 경우 null 가능
  team: {
    id: string;
    name: string;
    color: string;
  } | null;
}

/**
 * 프로필 내전 기록 목록 한 줄 (`includeUncollected=true` 응답).
 * Riot 전적이 수집되지 않아 결과만 있는 판은 `participant` 가 null 이다.
 * `result`·`assignedRole` 은 결과 입력 시점의 로스터 기준(승패 집계·랭킹과 같은 근거).
 */
export interface NexusMatchHistoryEntry extends Omit<
  NexusMatchHistory,
  "participant"
> {
  participant: NexusMatchHistory["participant"] | null;
  result: "WIN" | "LOSS" | null;
  assignedRole: string | null;
}

// ─── Queue Tabs ──────────────────────────────────────

export interface QueueTab {
  key: string;
  label: string;
  queueId?: number;
}

export const QUEUE_TABS: QueueTab[] = [
  { key: "all", label: "전체" },
  { key: "solo", label: "솔로 랭크", queueId: 420 },
  { key: "flex", label: "자유 랭크", queueId: 440 },
  { key: "normal", label: "일반 게임", queueId: 400 },
  { key: "aram", label: "칼바람 나락", queueId: 450 },
  // Riot 은 이제 사용자 설정 게임을 queueId 3130 으로 준다(gameType 은 그대로 CUSTOM_GAME).
  // 예전 값인 0 으로 걸러 달라고 하면 빈 목록이 와서 "내전" 탭이 늘 비어 있었다
  // (2026-12-05 운영 확인: 같은 소환사가 queue=0 → 0판, queue=3130 → 사용자 설정 7판).
  { key: "custom", label: "게임", queueId: 3130 },
];

// ─── Helper Functions ────────────────────────────────

// 하드코딩 제거 — 버전은 백엔드 /api/stats/ddragon-version 에서 동적으로 조회
// getProfileIconUrl 호출 시 version 파라미터로 전달한다

export function getChampionIcon(championName: string): string {
  return `/icons/champions/${championName}.png`;
}

// 숫자 ID → 챔피언 키 표는 scripts/update-ddragon-assets.mjs 가 Data Dragon 에서 생성한다.
// 손으로 관리하던 시절엔 신규 챔피언(예: Locke 805)이 빠져 선호 챔피언이 "?" 로 떴다.

export function getChampionIconById(championId: number): string {
  const key = CHAMPION_ID_TO_KEY[championId];
  if (key) return `/icons/champions/${key}.png`;
  return `/icons/champions/${championId}.png`;
}

export function getProfileIconUrl(iconId: number, version: string): string {
  return `https://ddragon.leagueoflegends.com/cdn/${version}/img/profileicon/${iconId}.png`;
}

export function getTierImage(tier?: string): string | null {
  return getTierIcon(tier);
}

export function getItemIcon(itemId: number): string {
  return `/icons/items/${itemId}.png`;
}

/** 라이엇 사용자 지정 게임(사설방) 여부 */
export function isCustomGame(queueId: number, gameType?: string): boolean {
  return queueId === 0 || gameType?.toUpperCase() === "CUSTOM_GAME";
}

/**
 * 큐 이름을 반환한다.
 *
 * 사용자 지정 게임이라고 해서 모두 Nexus 내전은 아니다. 친구들끼리 만든 사설방도
 * CUSTOM_GAME이므로, Nexus 매치와 riotMatchId로 연결이 확인된 경기만 "내전"으로
 * 표시하고 나머지는 라이엇 공식 용어인 "사용자 지정"으로 둔다.
 *
 * @param isNexusMatch riotMatchId가 Nexus 내전 기록과 매칭되었는지 여부
 */
export function getQueueTypeName(
  queueId: number,
  gameType?: string,
  isNexusMatch = false,
): string {
  if (isCustomGame(queueId, gameType)) {
    return isNexusMatch ? "게임" : "사용자 지정";
  }

  const queueTypes: Record<number, string> = {
    420: "솔로 랭크",
    440: "자유 랭크",
    450: "칼바람 나락",
    400: "일반 게임",
    430: "일반 게임",
    900: "URF",
    1020: "단일 챔피언",
    1700: "아레나",
  };
  return queueTypes[queueId] || "기타 게임";
}

// 룬 스타일 ID(8000~8400)와 키스톤/보조 룬 ID에 대한 아이콘/이름 매핑
const PERK_NAMES: Record<number, string> = {
  // 룬 트리
  8000: "정밀",
  8100: "지배",
  8200: "마법",
  8300: "영감",
  8400: "결의",
  // 정밀 키스톤
  8005: "집중 공격",
  8008: "치명적 속도",
  8010: "정복자",
  8021: "기민한 발놀림",
  // 지배 키스톤
  8112: "감전",
  8128: "어둠의 수확",
  8141: "포식자",
  9923: "칼날비",
  // 마법 키스톤
  8214: "콩콩이 소환",
  8229: "신비로운 유성",
  8230: "난입",
  // 영감 키스톤
  8351: "빙결 강화",
  8360: "봉인 풀린 주문서",
  8369: "선제공격",
  // 결의 키스톤
  8437: "착취의 손아귀",
  8439: "여진",
  8465: "수호자",
  // 보조 룬
  8009: "정신 집중",
  8014: "최종 일격",
  8017: "깎아내림",
  8105: "집요한 사냥꾼",
  8106: "독창적인 사냥꾼",
  8126: "기습 공격",
  8135: "피 갈망의 사냥꾼",
  8137: "안구 수집",
  8139: "피의 맛",
  8140: "유령 뇨로",
  8143: "결정적인 일격",
  8210: "허무화 구슬",
  8224: "마나 흐름 띠",
  8226: "절대 집중",
  8232: "물 위 걷기",
  8233: "절대 집중",
  8234: "작열",
  8236: "폭풍의 모임",
  8237: "초월",
  8242: "구름 망토",
  8275: "신속함",
  8299: "선제공격",
  8304: "마법의 신발",
  8306: "헥스테크 섬광",
  8313: "완벽한 타이밍",
  8316: "선물 시장",
  8321: "우주 통찰",
  8345: "비스킷 배달",
  8347: "시간 왜곡 강장제",
  8352: "미니언 해체기",
  8401: "방패 강타",
  8410: "근접 속도",
  8429: "초과성장",
  8444: "재기의 바람",
  8446: "철거",
  8451: "초과성장",
  8453: "부활",
  8463: "굴하지 않음",
  8473: "적응",
  9101: "생명력 흡수",
  9103: "거인 처치",
  9104: "전설: 민첩성",
  9105: "전설: 빠르기",
  9111: "승리",
};

export function getPerkIcon(perkId: number): string {
  return `/icons/perks/${perkId}.png`;
}

export function getPerkName(perkId: number): string {
  return PERK_NAMES[perkId] ?? String(perkId);
}

// 소환사 주문 ID → Data Dragon 아이콘 파일명.
// 파일명은 Data Dragon 16.15.1 기준이며 public/icons/spells 에 있는 파일과 1:1로 대응한다.
// (packages/types의 SUMMONER_SPELL_MAPPINGS와 동일한 ID 체계를 쓴다)
const SUMMONER_SPELL_ICONS: Record<number, string> = {
  1: "SummonerBoost",
  3: "SummonerExhaust",
  4: "SummonerFlash",
  6: "SummonerHaste",
  7: "SummonerHeal",
  11: "SummonerSmite",
  12: "SummonerTeleport",
  13: "SummonerMana",
  14: "SummonerDot",
  21: "SummonerBarrier",
  30: "SummonerPoroRecall",
  31: "SummonerPoroThrow",
  32: "SummonerSnowball",
  39: "SummonerSnowURFSnowball_Mark", // 눈보라 URF 표식
  54: "Summoner_UltBookPlaceholder", // 궁 주문서 자리 채움
  55: "Summoner_UltBookSmitePlaceholder", // 궁 주문서 자리 채움(강타)
  2201: "SummonerCherryHold", // 아레나 전용 이동기
  2202: "SummonerCherryFlash", // 아레나 전용 점멸
};

export function getSummonerSpellIcon(spellId: number): string {
  const spellName = SUMMONER_SPELL_ICONS[spellId] || "SummonerFlash";
  return `/icons/spells/${spellName}.png`;
}

export function calculateTimeAgo(timestamp: number): string {
  const now = Date.now();
  const hoursAgo = Math.floor((now - timestamp) / (1000 * 60 * 60));
  const daysAgo = Math.floor(hoursAgo / 24);
  if (daysAgo > 0) return `${daysAgo}일 전`;
  if (hoursAgo > 0) return `${hoursAgo}시간 전`;
  return "방금 전";
}

export function formatKDA(
  kills: number,
  deaths: number,
  assists: number,
): string {
  if (deaths === 0) return "Perfect";
  return ((kills + assists) / deaths).toFixed(2);
}
