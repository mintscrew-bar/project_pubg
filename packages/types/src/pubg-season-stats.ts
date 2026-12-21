/**
 * 배그 공식 시즌 통계 스냅샷.
 *
 * PUBG API 의 시즌 통계는 한 번 호출에 그 시즌 전체 경기의 **합계**를 모드별로 준다.
 * 모드(솔로·듀오·스쿼드, 1·3인칭)를 모두 더해 계정에 저장하고, 평균은 화면에서
 * 이 합계로 계산한다 — 평균을 저장하면 나중에 다른 표본과 합칠 수 없다.
 *
 * 공식 **일반** 경기 기준이다. 랭크 경기(별도 조회)와 내전(커스텀 매치)은 여기에 들어가지 않는다.
 */
export interface PubgSeasonStats {
  seasonId: string;
  /** 치른 판 수. 0 이면 이번 시즌 기록이 없다 */
  rounds: number;
  wins: number;
  top10s: number;
  kills: number;
  assists: number;
  /** 기절시킨 횟수 (dBNOs) */
  knocks: number;
  headshotKills: number;
  /** 가한 피해 합계 */
  damage: number;
  /** 생존 시간 합계(초) */
  timeSurvived: number;
  /** 가장 먼 킬 거리(m) */
  longestKill: number;
  /** 한 판 최다 킬 */
  mostKills: number;
}

export interface PubgSeasonAverages {
  rounds: number;
  /** 판당 평균 딜량 */
  avgDamage: number;
  /** (킬 + 어시스트) / 사망. 배그 API 에는 사망 수가 없어 "치킨이 아닌 판"을 사망으로 센다 */
  kda: number;
  /** 판당 평균 킬 */
  avgKills: number;
  /** 판당 평균 생존 시간(초) */
  avgSurvivalSec: number;
  /** 치킨 비율(%) */
  winRate: number;
  /** 탑10 비율(%) */
  top10Rate: number;
  /** 킬 중 헤드샷 비율(%). 킬이 없으면 null */
  headshotRate: number | null;
  longestKill: number;
  mostKills: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** 합계에서 평균을 낸다. 판 수가 없으면 null — 0 으로 적으면 "못한다"로 읽힌다 */
export function pubgSeasonAverages(
  stats: PubgSeasonStats | null | undefined,
): PubgSeasonAverages | null {
  if (!stats || !(stats.rounds > 0)) return null;
  const deaths = Math.max(1, stats.rounds - stats.wins);
  return {
    rounds: stats.rounds,
    avgDamage: Math.round(stats.damage / stats.rounds),
    kda: Math.round(((stats.kills + stats.assists) / deaths) * 100) / 100,
    avgKills: Math.round((stats.kills / stats.rounds) * 100) / 100,
    avgSurvivalSec: Math.round(stats.timeSurvived / stats.rounds),
    winRate: round1((stats.wins / stats.rounds) * 100),
    top10Rate: round1((stats.top10s / stats.rounds) * 100),
    headshotRate:
      stats.kills > 0
        ? round1((stats.headshotKills / stats.kills) * 100)
        : null,
    longestKill: Math.round(stats.longestKill),
    mostKills: stats.mostKills,
  };
}

/** 생존 시간을 "12분 34초"로 적는다 */
export function formatPubgSurvival(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}분 ${String(s).padStart(2, "0")}초` : `${s}초`;
}
