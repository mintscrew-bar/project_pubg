import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import {
  aggregatePubgRanking,
  filterScrimsByMode,
  sortPubgRanking,
  type PubgRankingMode,
  type ScrimForRanking,
} from "./pubg-ranking.util";

/** 랭킹에 오르는 최소 참가 횟수. */
const MIN_SCRIMS = 1;

/**
 * 배그 랭킹.
 *
 * 롤 랭킹처럼 미리 계산해 둔 표(`UserRanking`)를 쓰지 않고 요청마다 센다.
 * 배그 내전 기록은 아직 0건이고, 스크림 하나에 팀 25개가 최대라 전부 훑어도
 * 가벼운 조회다. 기록이 쌓여 이 방식이 무거워지면 그때 표로 뺀다 —
 * 표본이 0인 지금 캐시 무효화까지 만드는 건 이르다.
 */
@Injectable()
export class PubgRankingService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * mode — 킬내기와 배틀로얄은 점수표가 달라(사망 감점·치킨 보너스 vs 순위 점수)
   * 누적 포인트를 섞으면 많이 뛴 모드 쪽 사람이 무조건 위로 간다. 모드마다 따로 센다.
   * 기본은 이 사이트의 주력인 킬내기.
   */
  async getRanking(
    page = 1,
    limit = 50,
    q?: string,
    mode: PubgRankingMode = "KILL_MATCH",
  ) {
    const scrims = filterScrimsByMode(await this.loadScrims(), mode);
    // 순위 번호는 검색과 무관하게 전체 랭킹 기준이다 — 거르기 전에 매긴다.
    let ranked = sortPubgRanking(
      aggregatePubgRanking(scrims).filter((row) => row.scrims >= MIN_SCRIMS),
      mode,
    ).map((row, index) => ({ row, rank: index + 1 }));

    // 검색어가 있으면 사이트 닉네임 또는 PUBG 닉네임 부분 일치(대소문자 무시)로 거른다.
    // 대상은 이미 랭킹에 오른 사람으로 한정해 전체 유저를 훑지 않는다.
    const search = q?.trim();
    if (search) {
      const matched = await this.prisma.user.findMany({
        where: {
          id: { in: ranked.map(({ row }) => row.userId) },
          OR: [
            { username: { contains: search, mode: "insensitive" } },
            {
              pubgAccounts: {
                some: {
                  playerName: { contains: search, mode: "insensitive" },
                },
              },
            },
          ],
        },
        select: { id: true },
      });
      const matchedIds = new Set(matched.map((user) => user.id));
      ranked = ranked.filter(({ row }) => matchedIds.has(row.userId));
    }

    const total = ranked.length;
    const start = (page - 1) * limit;
    const slice = ranked.slice(start, start + limit);

    // 이름·아바타는 순위에 오른 사람만 붙인다. 전체를 조인하면 참가자 전원을
    // 읽게 된다.
    const users = await this.prisma.user.findMany({
      where: { id: { in: slice.map(({ row }) => row.userId) } },
      select: {
        id: true,
        username: true,
        avatar: true,
        pubgAccounts: {
          where: { isPrimary: true },
          take: 1,
          select: { playerName: true, nexusTier: true },
        },
      },
    });
    const byId = new Map(users.map((user) => [user.id, user]));

    return {
      rankings: slice.map(({ row, rank }) => ({
        ...row,
        rank,
        user: byId.get(row.userId) ?? null,
      })),
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      mode,
      /** 화면에서 "몇 판부터 오르는지" 설명하는 데 쓴다. */
      minScrims: MIN_SCRIMS,
    };
  }

  /**
   * 확정된 배그 스크림을 팀 합계·팀원과 함께 읽는다.
   *
   * - 진행 중·중단된 스크림은 넣지 않는다. 전에는 상태를 보지 않아 방장이 중간에
   *   그만둔 판도 랭킹에 들어갔다.
   * - 팀원은 시작 때 남긴 스냅샷에서 읽는다. 방 팀을 읽으면 방이 지워지거나 로비로
   *   돌아간 뒤 기록이 사라졌다.
   * - 결과가 없는 팀도 0점으로 넣는다. 빠지면 "2팀 중 1위"가 "1팀 중 1위"가 된다.
   */
  private async loadScrims(): Promise<ScrimForRanking[]> {
    const scrims = await this.prisma.scrim.findMany({
      where: { status: "COMPLETED" },
      select: {
        id: true,
        gameMode: true,
        teams: {
          select: { id: true, players: { select: { userId: true } } },
        },
        rounds: {
          select: {
            results: {
              select: {
                scrimTeamId: true,
                points: true,
                kills: true,
                deaths: true,
              },
            },
          },
        },
      },
    });

    return scrims.map((scrim) => {
      const totals = new Map<
        string,
        { teamId: string; points: number; kills: number; deaths: number }
      >(
        scrim.teams.map((team) => [
          team.id,
          { teamId: team.id, points: 0, kills: 0, deaths: 0 },
        ]),
      );
      for (const round of scrim.rounds) {
        for (const result of round.results) {
          // 스냅샷 팀이 없는 결과는 사람에게 이어붙일 수 없다.
          const current = result.scrimTeamId
            ? totals.get(result.scrimTeamId)
            : undefined;
          if (!current) continue;
          current.points += result.points;
          current.kills += result.kills;
          current.deaths += result.deaths;
        }
      }

      return {
        scrimId: scrim.id,
        mode: scrim.gameMode ?? "BATTLE_ROYALE",
        teams: [...totals.values()],
        membersByTeam: new Map(
          scrim.teams.map((team) => [
            team.id,
            team.players
              .map((player) => player.userId)
              .filter((id): id is string => !!id),
          ]),
        ),
      };
    });
  }
}
