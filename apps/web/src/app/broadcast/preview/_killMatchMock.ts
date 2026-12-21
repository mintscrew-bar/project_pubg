/**
 * 방송 「꾸미기」 미리보기용 킬내기 가짜 데이터.
 * 4팀 × 4명, 목표 30점 · 제한 90분. 보는 사람은 검정팀(2위) 스트리머.
 */
import type {
  KillMatchSnapshot,
  PubgMode,
} from "../[token]/_components/KillMatchScenes";

const TEAM_NAMES = ["노랑팀", "검정팀", "고구마치즈", "아주아주긴닉네임사람팀"];
const MEMBERS = [
  ["하루마룬", "두빈", "콜라", "민트"],
  ["신더", "난보", "니다", "리싱"],
  ["고구마", "감자", "버터", "치즈"],
  ["아주아주긴닉네임사람", "짧은이", "중간이", "막내"],
];

export const KILL_MATCH_MOCK_TEAMS = TEAM_NAMES.map((name, t) => ({
  id: `km-team-${t}`,
  name,
  members: MEMBERS[t].map((username, m) => ({
    userId: `km-user-${t}-${m}`,
    username,
  })),
}));

// [킬, 사망, 어시, 딜]
const PLAYER_STATS = [
  [
    [14, 3, 2, 1770],
    [10, 2, 4, 1320],
    [6, 2, 3, 870],
    [3, 2, 6, 420],
  ],
  [
    [9, 2, 1, 1470],
    [6, 1, 2, 1020],
    [4, 2, 3, 720],
    [2, 2, 4, 420],
  ],
  [
    [5, 2, 1, 870],
    [2, 1, 3, 420],
    [1, 1, 4, 270],
    [3, 2, 2, 570],
  ],
  [],
];

/** 팀별 [총점, 킬, 사망, 치킨, 매치 수] */
const TEAM_TOTALS = [
  [24, 33, 9, 2, 4],
  [16, 21, 7, 2, 3],
  [-7, 11, 6, 0, 3],
  [-20, 7, 9, 0, 2],
];

/**
 * status — PENDING 이면 대기실(스크림 시작 전), IN_PROGRESS·COMPLETED 는 진행·결과.
 * mode   — 배틀로얄이면 사망 감점 없이 순위 점수 규칙, 3매치 중 2매치 진행.
 */
export function killMatchMock(
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED",
  mode: PubgMode = "KILL_MATCH",
): KillMatchSnapshot {
  const br = mode === "BATTLE_ROYALE";
  const rule = br
    ? { winRule: "ROUNDS", targetPoints: null, durationMinutes: null }
    : { winRule: "TARGET_OR_TIME", targetPoints: 30, durationMinutes: 90 };
  // 대기실 명단 — 한 명은 배그 계정 미연동
  const players = MEMBERS.flatMap((names, t) =>
    names.map((username, m) => ({
      userId: `km-user-${t}-${m}`,
      username,
      pubgName: m === 3 && t === 2 ? null : `${username}_pubg`,
      teamId: `km-team-${t}`,
      isReady: (t + m) % 3 !== 0,
      isCaptain: m === 0,
    })),
  );
  if (status === "PENDING") {
    return { mode, players, rule, viewerTeamId: "km-team-1", scrim: null };
  }

  const now = Date.now();
  const startsAt = new Date(now - 66 * 60_000).toISOString();
  const cutoffAt = new Date(now + 23 * 60_000 + 41_000).toISOString();
  // 최근 매치 몇 개 — 끝난 시각순
  const finished = (min: number) =>
    new Date(now - (66 - min) * 60_000).toISOString();
  const rounds = [
    { team: 3, placement: 9, kills: 4, deaths: 4, points: -8, at: 56 },
    { team: 2, placement: 8, kills: 2, deaths: 2, points: -4, at: 60 },
    { team: 0, placement: 1, kills: 11, deaths: 2, points: 13, at: 62 },
    { team: 1, placement: 3, kills: 9, deaths: 2, points: 3, at: 64 },
  ].map((r, i) => ({
    id: `km-round-${i}`,
    roundNumber: i + 1,
    status: "COMPLETED",
    results: [
      {
        teamId: `km-team-${r.team}`,
        teamName: TEAM_NAMES[r.team],
        placement: r.placement,
        kills: r.kills,
        deaths: r.deaths,
        points: br ? Math.abs(r.points) : r.points,
        finishedAt: finished(r.at),
      },
    ],
  }));
  // 배틀로얄은 2매치만 끝났다(3매치 중)
  const brRounds = rounds.slice(0, 2);
  const totals = br
    ? [
        [29, 17, 6, 1, 2],
        [24, 15, 7, 1, 2],
        [13, 8, 8, 0, 2],
        [6, 4, 8, 0, 2],
      ]
    : status === "COMPLETED"
      ? TEAM_TOTALS.map((t, i) => (i === 0 ? [36, 39, 9, 3, 5] : t))
      : TEAM_TOTALS;

  return {
    mode,
    players,
    rule,
    viewerTeamId: "km-team-1",
    scrim: {
      status,
      totalRounds: br ? 3 : undefined,
      startsAt,
      cutoffAt: br ? null : cutoffAt,
      lastCollectedAt: new Date(now - 40_000).toISOString(),
      collectionError: null,
      targetPoints: br ? null : 30,
      targetWinner:
        status === "COMPLETED" && !br
          ? {
              teamId: "km-team-0",
              teamName: TEAM_NAMES[0],
              reachedAt: finished(62),
            }
          : null,
      pointRule: br
        ? { placementPoints: [10, 6, 5, 4, 3, 2, 1, 1], killPoints: 1 }
        : { placementPoints: [8], killPoints: 1, deathPoints: -3 },
      rounds: br ? brRounds : rounds,
      leaderboard: totals.map(([points, kills, deaths, wins, matches], t) => ({
        teamId: `km-team-${t}`,
        teamName: TEAM_NAMES[t],
        roundPoints: Array.from({ length: matches }, () => 0),
        totalPoints: points,
        totalKills: kills,
        totalDeaths: deaths,
        placementSum: 0,
        bestPlacement: wins ? 1 : 5,
        wins,
      })),
      teamPlayers: PLAYER_STATS.map((stats, t) => ({
        teamId: `km-team-${t}`,
        players: stats.map(([kills, deaths, assists, damage], m) => ({
          playerId: `km-p-${t}-${m}`,
          playerName: `${MEMBERS[t][m]}_pubg`,
          userId: `km-user-${t}-${m}`,
          kills,
          deaths,
          assists,
          damage,
          points: br ? kills : kills - 3 * deaths,
        })),
      })),
    },
  };
}
