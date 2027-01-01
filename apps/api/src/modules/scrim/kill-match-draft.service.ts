import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  DEFAULT_PUBG_POINT_RULE,
  calculateProvisionalPoints,
  KILL_MATCH_DRAFT_DAMAGE_MAX,
  isValidPointRule,
  type KillMatchDraft,
  type KillMatchDraftPlayer,
  type KillMatchDraftState,
} from "@nexus/types";
import { ScrimRoundStatus, ScrimStatus } from "@nexus/database";
import { PrismaService } from "../prisma/prisma.service";
import { RedisService } from "../redis/redis.service";
import { PROVISIONAL_SOURCE } from "./kill-match-collector.service";
import { ProvisionalDraftPatchDto } from "./dto";

/** 작성 중인 판을 붙잡아 두는 시간 — 킬내기 한 번(최대 몇 시간)을 넘기면 버린다 */
const DRAFT_TTL_SEC = 3 * 60 * 60;
/** 올린 사람 표시를 붙잡아 두는 시간 */
const UPLOAD_META_TTL_SEC = 24 * 60 * 60;

/**
 * 킬내기 수기 결과를 팀이 **같이** 적는 판.
 *
 * 예전에는 한 사람이 팀 킬·사망 합계를 머릿속으로 더해 적었다. 팀장이 팀원에게
 * 일일이 물어야 했고, 두 사람이 같은 판을 따로 올리면 막혔다(사용자 지적 2026-12-24).
 * 지금은 팀마다 「작성 중인 판」 하나를 두고 각자 자기 줄만 누른다.
 *
 *  - 작성 중인 값은 Redis 에만 둔다. 올리기 전에는 점수·방송 화면에 들어가지 않는다
 *    (실수로 누른 값이 방송에 나가면 안 된다).
 *  - 한 칸씩 따로 저장한다(HSET) — 두 사람이 동시에 다른 줄을 고쳐도 서로 덮어쓰지 않는다.
 *  - 올리면 기존 수기 라운드(PROVISIONAL)와 같은 자리에 들어가므로 「PUBG 기록이 오면
 *    바꿔치기」「확정 때 빼기」 규칙은 그대로다. 팀원별 줄은 ScrimPlayerResult 로 남긴다.
 */
@Injectable()
export class KillMatchDraftService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  private draftKey(scrimId: string, teamId: string) {
    return `km:draft:${scrimId}:${teamId}`;
  }

  private metaKey(scrimId: string) {
    return `km:provmeta:${scrimId}`;
  }

  /** 진행 중인 시간제 킬내기와 내 권한 — 수기 입력의 공통 문턱 */
  private async context(userId: string, roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        scrim: true,
        teams: {
          select: {
            id: true,
            name: true,
            members: {
              select: { userId: true, user: { select: { username: true } } },
            },
          },
        },
      },
    });
    if (!room) throw new NotFoundException("방을 찾을 수 없습니다.");
    const scrim = room.scrim;
    if (!scrim?.cutoffAt || scrim.status !== ScrimStatus.IN_PROGRESS) {
      throw new BadRequestException(
        "진행 중인 킬내기에서만 입력할 수 있습니다.",
      );
    }
    const isHost = room.hostId === userId;
    const myTeam = room.teams.find((team) =>
      team.members.some((member) => member.userId === userId),
    );
    if (!isHost && !myTeam) {
      throw new ForbiddenException("이 방의 팀원만 입력할 수 있습니다.");
    }
    // 모든 팀을 만질 수 있는 사람 = 스쿼드에 들어가지 않고 관전하는 방장
    // (2027-01-01 사용자 결정). 스쿼드에서 같이 뛰는 방장은 팀원과 똑같이 자기 팀만.
    const allTeams = isHost && !myTeam;
    return { room, scrim, isHost, myTeam, allTeams };
  }

  /** 고칠 팀 — 스쿼드에 든 사람은 자기 팀만, 관전하는 방장은 어느 팀이든 */
  private pickTeam(
    ctx: Awaited<ReturnType<KillMatchDraftService["context"]>>,
    teamId?: string,
  ) {
    const id = teamId ?? ctx.myTeam?.id;
    if (!id) throw new BadRequestException("팀을 골라주세요.");
    if (!ctx.allTeams && id !== ctx.myTeam?.id) {
      throw new ForbiddenException("자기 팀 결과만 입력할 수 있습니다.");
    }
    const team = ctx.room.teams.find((t) => t.id === id);
    if (!team) throw new NotFoundException("팀을 찾을 수 없습니다.");
    return team;
  }

  private async username(userId: string, teams: { members: any[] }[]) {
    for (const team of teams) {
      const member = team.members.find((m) => m.userId === userId);
      if (member?.user?.username) return member.user.username as string;
    }
    // 팀에 없는 방장
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { username: true },
    });
    return user?.username ?? null;
  }

  /** Redis 해시 → 작성 중인 판. 그 팀 팀원이 아닌 줄은 버린다(팀이 바뀐 뒤 남은 값) */
  private parseDraft(
    teamId: string,
    memberIds: string[],
    hash: Record<string, string>,
  ): KillMatchDraft {
    const players: Record<string, KillMatchDraftPlayer> = {};
    for (const id of memberIds) {
      const raw = hash[`p:${id}`];
      if (!raw) continue;
      try {
        const row = JSON.parse(raw);
        players[id] = {
          kills: Math.max(0, Math.min(99, Number(row.kills) || 0)),
          died: !!row.died,
          // 딜은 적은 사람만 있다 — 없는 줄은 비워 둔다
          ...(Number(row.damage) > 0
            ? {
                damage: Math.min(
                  KILL_MATCH_DRAFT_DAMAGE_MAX,
                  Math.floor(Number(row.damage)),
                ),
              }
            : {}),
          by: typeof row.by === "string" ? row.by : null,
        };
      } catch {
        // 깨진 줄은 없는 것으로 본다
      }
    }
    const placement = Number(hash.placement);
    const round = Number(hash.round);
    return {
      teamId,
      // 수기는 순위를 적지 않는다 — 치킨(1)인지만 받는다. 예전에 적어 둔 2위
      // 이하 값이 남아 있어도 치킨 아님으로 읽는다.
      placement: placement === 1 ? 1 : null,
      players,
      editingRound: Number.isInteger(round) && round >= 1 ? round : null,
      updatedBy: hash.by || null,
    };
  }

  private async readDraft(
    scrimId: string,
    team: { id: string; members: { userId: string }[] },
  ) {
    const hash = await this.redis.hgetall(this.draftKey(scrimId, team.id));
    return this.parseDraft(
      team.id,
      team.members.map((m) => m.userId),
      hash ?? {},
    );
  }

  /** 화면이 처음 받아 가는 상태 — 스쿼드에 든 사람은 자기 팀, 관전하는 방장은 모든 팀 */
  async getState(userId: string, roomId: string): Promise<KillMatchDraftState> {
    const ctx = await this.context(userId, roomId);
    const teams = ctx.allTeams
      ? ctx.room.teams
      : ctx.myTeam
        ? [ctx.myTeam]
        : [];
    const drafts: Record<string, KillMatchDraft> = {};
    for (const team of teams) {
      drafts[team.id] = await this.readDraft(ctx.scrim.id, team);
    }
    const uploads: KillMatchDraftState["uploads"] = {};
    const meta = (await this.redis.hgetall(this.metaKey(ctx.scrim.id))) ?? {};
    for (const [round, raw] of Object.entries(meta)) {
      try {
        const row = JSON.parse(raw);
        uploads[round] = {
          by: typeof row.by === "string" ? row.by : null,
          edited: !!row.edited,
        };
      } catch {
        // 깨진 값은 건너뛴다
      }
    }
    return { drafts, uploads };
  }

  /** 한 칸 고치기 — 치킨 여부 또는 팀원 한 줄 */
  async patch(
    userId: string,
    roomId: string,
    dto: ProvisionalDraftPatchDto,
  ): Promise<KillMatchDraft> {
    const ctx = await this.context(userId, roomId);
    const team = this.pickTeam(ctx, dto.teamId);
    const key = this.draftKey(ctx.scrim.id, team.id);
    const by = await this.username(userId, ctx.room.teams);

    if (dto.clearPlacement) {
      await this.redis.hdel(key, "placement");
    } else if (dto.placement !== undefined) {
      await this.redis.hset(key, "placement", String(dto.placement));
    }
    if (dto.playerUserId) {
      if (!team.members.some((m) => m.userId === dto.playerUserId)) {
        throw new BadRequestException("이 팀 팀원이 아닙니다.");
      }
      // 보내지 않은 쪽(킬·사망·딜 가운데 안 보낸 것)은 지금 값을 지킨다
      const field = `p:${dto.playerUserId}`;
      let current: { kills?: number; died?: boolean; damage?: number } = {};
      try {
        current = JSON.parse((await this.redis.hget(key, field)) ?? "{}");
      } catch {
        current = {};
      }
      await this.redis.hset(
        key,
        field,
        JSON.stringify({
          kills: dto.kills ?? current.kills ?? 0,
          died: dto.died ?? current.died ?? false,
          damage: dto.damage ?? current.damage ?? 0,
          by,
        }),
      );
    }
    await this.redis.hset(key, "by", by ?? "");
    await this.redis.expire(key, DRAFT_TTL_SEC);
    return this.readDraft(ctx.scrim.id, team);
  }

  /** 작성 중인 판 비우기(취소) */
  async clear(
    userId: string,
    roomId: string,
    teamId?: string,
  ): Promise<KillMatchDraft> {
    const ctx = await this.context(userId, roomId);
    const team = this.pickTeam(ctx, teamId);
    await this.redis.del(this.draftKey(ctx.scrim.id, team.id));
    return this.readDraft(ctx.scrim.id, team);
  }

  /**
   * 이미 올린 수기 판을 다시 연다 — 올렸던 값을 작성 중인 판에 채운다.
   * 다시 올리면 그 라운드를 고쳐 쓴다(판이 하나 더 생기지 않는다).
   */
  async startEdit(
    userId: string,
    roomId: string,
    roundNumber: number,
  ): Promise<KillMatchDraft> {
    const ctx = await this.context(userId, roomId);
    const round = await this.prisma.scrimRound.findUnique({
      where: {
        scrimId_roundNumber: { scrimId: ctx.scrim.id, roundNumber },
      },
      include: {
        results: { select: { teamId: true, placement: true, kills: true } },
        playerResults: {
          select: { userId: true, kills: true, died: true, damage: true },
        },
      },
    });
    if (!round || round.resultSource !== PROVISIONAL_SOURCE) {
      throw new NotFoundException(
        "고칠 수기 결과가 없습니다. PUBG 기록으로 이미 바뀌었을 수 있어요.",
      );
    }
    const result = round.results[0];
    const team = this.pickTeam(ctx, result?.teamId ?? undefined);
    const key = this.draftKey(ctx.scrim.id, team.id);
    const by = await this.username(userId, ctx.room.teams);
    await this.redis.del(key);
    // 치킨이었던 판만 치킨 버튼을 켠 채로 연다
    if (result.placement === 1) await this.redis.hset(key, "placement", "1");
    await this.redis.hset(key, "round", String(roundNumber));
    await this.redis.hset(key, "by", by ?? "");
    const rows = round.playerResults.filter((p) => p.userId);
    if (rows.length) {
      for (const row of rows) {
        await this.redis.hset(
          key,
          `p:${row.userId}`,
          JSON.stringify({
            kills: row.kills,
            died: row.died,
            damage: Math.round(row.damage),
            by: null,
          }),
        );
      }
    } else if (team.members[0]) {
      // 예전 방식(팀 합계만)으로 올린 판 — 누구 킬인지 모르니 첫 줄에 합계를 둔다
      await this.redis.hset(
        key,
        `p:${team.members[0].userId}`,
        JSON.stringify({ kills: result.kills, died: false, by: null }),
      );
    }
    await this.redis.expire(key, DRAFT_TTL_SEC);
    return this.readDraft(ctx.scrim.id, team);
  }

  /**
   * 올리기 — 작성 중인 판을 수기 라운드로 만든다(고치는 중이면 그 라운드를 고쳐 쓴다).
   *
   * 두 사람이 동시에 눌러도 판이 두 개 생기지 않게 팀마다 잠근다.
   * @returns 판을 올린 팀 ID (화면 갱신·방송용)
   */
  async submit(userId: string, roomId: string, teamId?: string) {
    const ctx = await this.context(userId, roomId);
    const team = this.pickTeam(ctx, teamId);
    const key = this.draftKey(ctx.scrim.id, team.id);
    const lockKey = `${key}:lock`;
    const token = await this.redis.acquireLock(lockKey, 10_000);
    if (!token) {
      throw new ConflictException("다른 팀원이 방금 올렸습니다.");
    }
    try {
      const draft = await this.readDraft(ctx.scrim.id, team);
      // 순위는 받지 않는다(2026-12-25 사용자 결정) — 점수를 바꾸는 건 치킨뿐이라
      // 치킨 버튼만 둔다. 치킨이 아니면 「순위 모름」인 0 으로 남긴다.
      // 진짜 순위는 PUBG 기록이 이 판을 대신할 때 들어온다.
      const placement = draft.placement === 1 ? 1 : 0;
      const rule = isValidPointRule(ctx.scrim.pointRule)
        ? ctx.scrim.pointRule
        : DEFAULT_PUBG_POINT_RULE;
      // 아무도 안 건드린 팀원은 0킬·생존으로 올린다
      const rows = team.members.map((member) => ({
        userId: member.userId,
        username: member.user?.username ?? "",
        kills: draft.players[member.userId]?.kills ?? 0,
        died: draft.players[member.userId]?.died ?? false,
        // 킬딜내기가 꺼진 방은 딜을 받지 않는다(남아 있던 값이 있어도 버린다)
        damage: rule.damagePerPoint
          ? (draft.players[member.userId]?.damage ?? 0)
          : 0,
      }));
      const total = calculateProvisionalPoints(placement, rows, rule);
      // 팀원 기록 장에서 PUBG 기록과 같은 사람으로 합쳐지게 대표 계정 ID 를 쓴다
      const accounts = await this.prisma.pubgAccount.findMany({
        where: {
          userId: { in: rows.map((r) => r.userId) },
          isPrimary: true,
        },
        select: { userId: true, playerId: true, playerName: true },
      });
      const accountOf = new Map(accounts.map((a) => [a.userId, a]));
      const teamResult = {
        teamId: team.id,
        teamName: team.name,
        placement,
        kills: total.kills,
        deaths: total.deaths,
        damage: total.damage,
        points: total.points,
        // finishedAt 은 비워 둔다 — 목표 선착·동점 판정에서 빠지게
      };
      const playerResults = rows.map((row) => ({
        teamId: team.id,
        userId: row.userId,
        playerId: accountOf.get(row.userId)?.playerId ?? `manual:${row.userId}`,
        playerName: accountOf.get(row.userId)?.playerName ?? row.username,
        kills: row.kills,
        died: row.died,
        damage: row.damage,
      }));

      const roundNumber = await this.prisma.$transaction(async (tx) => {
        if (draft.editingRound !== null) {
          const round = await tx.scrimRound.findUnique({
            where: {
              scrimId_roundNumber: {
                scrimId: ctx.scrim.id,
                roundNumber: draft.editingRound,
              },
            },
            include: { results: { select: { teamId: true } } },
          });
          if (
            !round ||
            round.resultSource !== PROVISIONAL_SOURCE ||
            round.results[0]?.teamId !== team.id
          ) {
            return null;
          }
          await tx.scrimTeamResult.deleteMany({ where: { roundId: round.id } });
          await tx.scrimPlayerResult.deleteMany({
            where: { roundId: round.id },
          });
          await tx.scrimTeamResult.create({
            data: { ...teamResult, roundId: round.id },
          });
          await tx.scrimPlayerResult.createMany({
            data: playerResults.map((p) => ({ ...p, roundId: round.id })),
          });
          return round.roundNumber;
        }
        const last = await tx.scrimRound.aggregate({
          where: { scrimId: ctx.scrim.id },
          _max: { roundNumber: true },
        });
        const created = await tx.scrimRound.create({
          data: {
            scrimId: ctx.scrim.id,
            roundNumber: (last._max.roundNumber ?? 0) + 1,
            endedAt: new Date(),
            status: ScrimRoundStatus.COMPLETED,
            resultSource: PROVISIONAL_SOURCE,
            results: { create: [teamResult] },
            playerResults: { create: playerResults },
          },
        });
        return created.roundNumber;
      });

      // 고치려던 판이 그새 PUBG 기록으로 바뀌었다 — 고칠 필요가 없어졌다
      await this.redis.del(key);
      if (roundNumber === null) {
        throw new ConflictException(
          "이 판은 이미 PUBG 기록으로 바뀌었어요. 고치지 않아도 됩니다.",
        );
      }
      const by = await this.username(userId, ctx.room.teams);
      const metaKey = this.metaKey(ctx.scrim.id);
      await this.redis.hset(
        metaKey,
        String(roundNumber),
        JSON.stringify({ by, edited: draft.editingRound !== null }),
      );
      await this.redis.expire(metaKey, UPLOAD_META_TTL_SEC);
      return {
        teamId: team.id,
        roundNumber,
        draft: await this.readDraft(ctx.scrim.id, team),
        upload: { by, edited: draft.editingRound !== null },
      };
    } finally {
      await this.redis.releaseLock(lockKey, token);
    }
  }
}
