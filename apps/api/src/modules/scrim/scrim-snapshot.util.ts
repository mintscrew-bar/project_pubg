/**
 * 스크림 기록 보존 도우미.
 *
 * 방의 팀(Team)은 로비로 돌아가거나 방이 지워지면 사라진다. 전에는 개인 전적이
 * 팀 소속(TeamMember)을 거쳐 스크림을 찾았고, 스크림 자체도 방과 함께 지워졌다
 * (onDelete: Cascade) — 방을 닫으면 그 방의 배그 기록이 통째로 없어졌다.
 *
 * 이제 스크림 시작 때 팀·선수를 스냅샷(ScrimTeam·ScrimPlayer)으로 남기고,
 * 결과 행에도 스냅샷 팀(scrimTeamId)을 붙인다. 전적·랭킹은 스냅샷만 읽는다.
 */
import { Prisma, ScrimStatus } from "@nexus/database";

type Tx = Prisma.TransactionClient;

/** 아직 끝나지 않은 스크림 — 방마다 동시에 하나만 있을 수 있다 */
export const ACTIVE_SCRIM_STATUSES: ScrimStatus[] = [
  ScrimStatus.PENDING,
  ScrimStatus.IN_PROGRESS,
];

/**
 * 방의 "현재" 스크림 조건 — 중단된 것을 뺀 가장 최근 것.
 * 확정된 스크림도 결과 화면을 보여줘야 하므로 포함한다.
 */
export const currentScrimQuery = (roomId: string) => ({
  where: { roomId, status: { not: ScrimStatus.CANCELLED } },
  orderBy: { createdAt: "desc" as const },
});

/**
 * 지금 방의 팀 구성을 스크림 스냅샷으로 남긴다. 팀 순서는 생성 순서(createdAt).
 * 이미 스냅샷이 있으면 아무것도 하지 않는다(예전 스크림 백필에서도 쓴다).
 */
export async function snapshotScrimTeams(
  tx: Tx,
  scrimId: string,
  roomId: string,
): Promise<void> {
  const existing = await tx.scrimTeam.count({ where: { scrimId } });
  if (existing > 0) return;

  const teams = await tx.team.findMany({
    where: { roomId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      color: true,
      members: {
        orderBy: { joinedAt: "asc" },
        select: {
          userId: true,
          user: {
            select: {
              username: true,
              pubgAccounts: {
                where: { isPrimary: true },
                take: 1,
                select: { playerName: true },
              },
            },
          },
        },
      },
    },
  });

  for (let slot = 0; slot < teams.length; slot++) {
    const team = teams[slot];
    await tx.scrimTeam.create({
      data: {
        scrimId,
        teamId: team.id,
        name: team.name,
        color: team.color,
        slot,
        players: {
          create: team.members.map((member) => ({
            scrimId,
            userId: member.userId,
            username: member.user?.username ?? "알 수 없음",
            pubgName: member.user?.pubgAccounts[0]?.playerName ?? null,
          })),
        },
      },
    });
  }
}

/** 원래 Team id → 스냅샷 팀 id. 결과 행에 scrimTeamId 를 붙일 때 쓴다. */
export async function scrimTeamIdMap(
  tx: Tx,
  scrimId: string,
): Promise<Map<string, string>> {
  const teams = await tx.scrimTeam.findMany({
    where: { scrimId },
    select: { id: true, teamId: true },
  });
  return new Map(
    teams
      .filter((t): t is { id: string; teamId: string } => !!t.teamId)
      .map((t) => [t.teamId, t.id]),
  );
}

/**
 * 진행 중인 스크림을 중단 처리한다 (방장 중단·방 삭제).
 * 중단된 스크림은 전적·랭킹에 넣지 않는다. 지우지 않는 건 운영 기록 때문이다.
 */
export async function cancelActiveScrims(tx: Tx, roomId: string) {
  return tx.scrim.updateMany({
    where: { roomId, status: { in: ACTIVE_SCRIM_STATUSES } },
    data: { status: ScrimStatus.CANCELLED, cancelledAt: new Date() },
  });
}
