import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { resultTeamId } from "../scrim/scrim-snapshot.util";
import { TEST_BOT_USER_WHERE } from "../common/test-bot.util";
import {
  aggregatePubgRanking,
  sortPubgRanking,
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

  async getRanking(page = 1, limit = 50, q?: string) {
    const scrims = await this.loadScrims();
    // 순위 번호는 검색과 무관하게 전체 랭킹 기준이다 — 거르기 전에 매긴다.
    let ranked = sortPubgRanking(
      aggregatePubgRanking(scrims).filter((row) => row.scrims >= MIN_SCRIMS),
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
      /** 화면에서 "몇 판부터 오르는지" 설명하는 데 쓴다. */
      minScrims: MIN_SCRIMS,
    };
  }

  /** 결과가 들어간 배그 스크림을 팀 합계·팀원과 함께 읽는다. */
  private async loadScrims(): Promise<ScrimForRanking[]> {
    const scrims = await this.prisma.scrim.findMany({
      // 관리자가 봇을 채워 돌린 시험 판은 랭킹에 넣지 않는다(사용자 결정 2026-12-21).
      // 본인 전적 화면에는 그대로 보여 수집이 잘 되는지 확인할 수 있다.
      where: {
        members: { none: { user: TEST_BOT_USER_WHERE } },
      },
      select: {
        id: true,
        // 벽킬내기(COOP)는 순위 경쟁이 아니라 우승 집계에서 뺀다
        pubgGameMode: true,
        killMatchWinRule: true,
        // 방이 지워져도 남는 명단 — 누가 어느 팀이었는지
        members: { select: { teamId: true, userId: true } },
        rounds: {
          // 진행 중 킬내기의 수기 입력(PUBG 확인 전)은 랭킹에 넣지 않는다.
          // resultSource 는 비어 있을 수 있어 NULL 도 명시적으로 남긴다
          where: {
            OR: [
              { resultSource: null },
              { resultSource: { not: "PROVISIONAL" } },
            ],
          },
          select: {
            results: {
              select: {
                teamId: true,
                teamIdSnapshot: true,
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
      // 라운드별 결과를 팀 단위로 합친다.
      const totals = new Map<
        string,
        { teamId: string; points: number; kills: number; deaths: number }
      >();
      for (const round of scrim.rounds) {
        for (const result of round.results) {
          // 팀이 지워졌으면 옮겨 적어 둔 팀 ID 로 읽는다
          const teamId = resultTeamId(result);
          if (!teamId) continue;
          const current = totals.get(teamId) ?? {
            teamId,
            points: 0,
            kills: 0,
            deaths: 0,
          };
          current.points += result.points;
          current.kills += result.kills;
          current.deaths += result.deaths;
          totals.set(teamId, current);
        }
      }

      const membersByTeam = new Map<string, string[]>();
      for (const member of scrim.members) {
        const list = membersByTeam.get(member.teamId) ?? [];
        list.push(member.userId);
        membersByTeam.set(member.teamId, list);
      }

      return {
        scrimId: scrim.id,
        coop:
          scrim.pubgGameMode === "KILL_MATCH" &&
          scrim.killMatchWinRule === "COOP",
        teams: [...totals.values()],
        membersByTeam,
      };
    });
  }
}
