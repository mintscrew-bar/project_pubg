/**
 * 배그 자동 밸런스 — 팀 합계만 맞추는 분할.
 *
 * 롤은 라인별 점수가 있어 "누구를 어느 라인에"까지 풀지만, 배그에는 포지션이 없어
 * NEXUS 편성 점수의 팀 합계만 고르게 하면 된다.
 *
 * 전에는 점수 내림차순 뱀 분배 한 가지라 결과가 늘 같았다. 그래서
 *   - "다시 돌리기"를 눌러도 같은 편성이 나왔고
 *   - 방장이 고정한 사람도 무시됐다.
 * 여기서는 무작위 시작점에서 교환 탐색을 여러 번 돌려 **최선에 가까운 편성들**을
 * 모은 뒤 그중 하나를 고른다. 고정한 사람은 그 팀에서 움직이지 않는다.
 */

/** 편성 점수가 없는 사람에게 쓸 값을 정한다 — 참가자 평균, 아무도 없으면 50 */
export const NEUTRAL_PUBG_BALANCE_SCORE = 50;

export function fillMissingPubgScores(
  entries: { userId: string; score: number | null | undefined }[],
): Map<string, number> {
  const known = entries.filter(
    (e): e is { userId: string; score: number } =>
      typeof e.score === "number" && Number.isFinite(e.score),
  );
  // 0으로 두면 점수 없는 사람이 한 팀에 몰리고, 100이면 반대가 된다.
  // 참가자 평균이면 어느 쪽으로도 치우치지 않는다.
  const fallback =
    known.length > 0
      ? known.reduce((sum, e) => sum + e.score, 0) / known.length
      : NEUTRAL_PUBG_BALANCE_SCORE;
  return new Map(
    entries.map((e) => [
      e.userId,
      typeof e.score === "number" && Number.isFinite(e.score)
        ? e.score
        : fallback,
    ]),
  );
}

export interface PubgBalanceInput {
  /** userId → 편성 점수 (빈 값은 fillMissingPubgScores 로 미리 채운다) */
  scores: Map<string, number>;
  teamCount: number;
  teamSize: number;
  /** 고정: userId → 팀 인덱스 */
  pins?: Map<string, number>;
  /** 직전 편성(팀 인덱스 순). 다시 돌릴 때 같은 결과를 피하는 데 쓴다. */
  previous?: string[][];
  /** 0 이상 1 미만 난수. 테스트에서 고정값을 넣는다. */
  random?: () => number;
  /** 시작점 수. 많을수록 최선에 가깝다. */
  restarts?: number;
  /** 최선 대비 이만큼(점) 차이까지는 같은 품질로 보고 후보에 넣는다 */
  tolerance?: number;
}

export interface PubgBalanceResult {
  /** 팀 인덱스 순 userId 목록 */
  teams: string[][];
  /** 팀 합계 (팀 인덱스 순) */
  totals: number[];
  /** 가장 높은 팀과 낮은 팀의 합계 차 */
  spread: number;
}

const sumOf = (ids: string[], scores: Map<string, number>) =>
  ids.reduce((sum, id) => sum + (scores.get(id) ?? 0), 0);

/** 팀 안 순서·팀 순서와 무관하게 같은 편성을 같은 키로 본다 */
const partitionKey = (teams: string[][]) =>
  teams
    .map((t) => [...t].sort().join(","))
    .sort()
    .join("|");

export function balancePubgTeams(input: PubgBalanceInput): PubgBalanceResult {
  const {
    scores,
    teamCount,
    teamSize,
    pins = new Map<string, number>(),
    previous,
    random = Math.random,
    restarts = 160,
    tolerance = 2,
  } = input;

  const userIds = [...scores.keys()];
  if (userIds.length > teamCount * teamSize) {
    throw new Error("참가자가 팀 자리보다 많습니다.");
  }

  // 고정 인원 배치. 팀 인덱스가 범위를 벗어나거나 팀이 이미 찼으면 고정을 무시한다.
  const pinnedTeams: string[][] = Array.from({ length: teamCount }, () => []);
  const pinnedSet = new Set<string>();
  for (const [userId, teamIndex] of pins) {
    if (!scores.has(userId)) continue;
    if (teamIndex < 0 || teamIndex >= teamCount) continue;
    if (pinnedTeams[teamIndex].length >= teamSize) continue;
    pinnedTeams[teamIndex].push(userId);
    pinnedSet.add(userId);
  }
  const free = userIds.filter((id) => !pinnedSet.has(id));

  const shuffle = <T>(items: T[]) => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  const solveOnce = (): string[][] => {
    const teams = pinnedTeams.map((t) => [...t]);
    const totals = teams.map((t) => sumOf(t, scores));

    // 1) 무작위 순서로 하나씩, 자리가 남은 팀 중 합계가 가장 낮은 팀에 넣는다.
    //    순서를 섞어 매번 다른 출발점이 나온다.
    for (const id of shuffle(free)) {
      let target = -1;
      for (let i = 0; i < teamCount; i++) {
        if (teams[i].length >= teamSize) continue;
        if (target === -1 || totals[i] < totals[target]) target = i;
      }
      teams[target].push(id);
      totals[target] += scores.get(id) ?? 0;
    }

    // 2) 서로 다른 팀의 고정되지 않은 두 사람을 맞바꿔 나아지면 바꾼다. 더 나아지지 않을 때까지.
    //    판단 기준은 두 팀 합계의 제곱합 — 전체 합이 일정하므로 이걸 줄이면 합계가 고르게 된다.
    let improved = true;
    let guard = 0;
    while (improved && guard++ < 200) {
      improved = false;
      for (let a = 0; a < teamCount; a++) {
        for (let b = a + 1; b < teamCount; b++) {
          for (let i = 0; i < teams[a].length; i++) {
            const x = teams[a][i];
            if (pinnedSet.has(x)) continue;
            for (let j = 0; j < teams[b].length; j++) {
              const y = teams[b][j];
              if (pinnedSet.has(y)) continue;
              const diff = (scores.get(x) ?? 0) - (scores.get(y) ?? 0);
              if (diff === 0) continue;
              const nextA = totals[a] - diff;
              const nextB = totals[b] + diff;
              const before = totals[a] ** 2 + totals[b] ** 2;
              const after = nextA ** 2 + nextB ** 2;
              if (after < before - 1e-9) {
                teams[a][i] = y;
                teams[b][j] = x;
                totals[a] = nextA;
                totals[b] = nextB;
                improved = true;
                // 바꾼 뒤에는 x 가 이미 b 팀으로 갔다. 이 반복을 계속 돌면 옮겨 간 x 를
                // 또 옮겨 한 사람이 두 팀(또는 한 팀에 두 번)에 들어간다 — 실제로 그랬다.
                // 다음 사람(i+1)으로 넘어가 새로 읽는다.
                break;
              }
            }
          }
        }
      }
    }
    return teams;
  };

  // 여러 출발점에서 풀고 서로 다른 편성만 모은다.
  const candidates = new Map<string, { teams: string[][]; spread: number }>();
  for (let r = 0; r < Math.max(1, restarts); r++) {
    const teams = solveOnce();
    const totals = teams.map((t) => sumOf(t, scores));
    const spread = Math.max(...totals) - Math.min(...totals);
    const key = partitionKey(teams);
    if (!candidates.has(key)) candidates.set(key, { teams, spread });
  }

  const best = Math.min(...[...candidates.values()].map((c) => c.spread));
  let pool = [...candidates.values()].filter(
    (c) => c.spread <= best + tolerance + 1e-9,
  );
  // 다시 돌렸는데 똑같은 편성이 나오면 버튼이 고장 난 것처럼 보인다 — 다른 게 있으면 그걸 고른다.
  if (previous && pool.length > 1) {
    const previousKey = partitionKey(previous);
    const others = pool.filter((c) => partitionKey(c.teams) !== previousKey);
    if (others.length > 0) pool = others;
  }

  const chosen = pool[Math.floor(random() * pool.length)];
  // 팀 안은 점수 높은 순으로 — 첫 사람이 팀장이 된다.
  const teams = chosen.teams.map((t) =>
    [...t].sort((x, y) => (scores.get(y) ?? 0) - (scores.get(x) ?? 0)),
  );
  const totals = teams.map((t) => Math.round(sumOf(t, scores) * 10) / 10);
  return {
    teams,
    totals,
    spread: Math.round((Math.max(...totals) - Math.min(...totals)) * 10) / 10,
  };
}
