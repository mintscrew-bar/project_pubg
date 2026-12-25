import type { Prisma } from "@nexus/database";

/**
 * 스크림이 방 없이도 읽히게 하는 스냅샷.
 *
 * 전적·랭킹은 예전에 방 → 팀 → 팀원으로 사람을 찾았다. 그래서 끝난 방에서 모두 나가
 * 방이 지워지면 전적이 같이 사라졌다(2026-12-25 실제 테스트에서 발생). 이제 방 정보와
 * 명단을 스크림 쪽에 적어 두고, 읽는 쪽은 이 값만 본다.
 */
type Tx = Prisma.TransactionClient;

/**
 * 방·팀의 지금 상태를 스크림에 옮겨 적는다. 시작·확정·방 삭제 직전에 부른다.
 *
 * 명단은 팀원이 한 명이라도 남아 있을 때만 새로 쓴다. 모두 빠져나간 뒤에 부르면
 * 빈 명단으로 덮어써 전적이 주인을 잃는다.
 */
export async function syncScrimSnapshot(tx: Tx, scrimId: string) {
  const scrim = await tx.scrim.findUnique({
    where: { id: scrimId },
    select: {
      id: true,
      room: {
        select: {
          id: true,
          name: true,
          isPrivate: true,
          maxParticipants: true,
          pubgPlatform: true,
          pubgGameMode: true,
          killMatchWinRule: true,
          host: { select: { id: true, username: true } },
          teams: {
            select: {
              id: true,
              name: true,
              captainId: true,
              members: { select: { userId: true } },
            },
          },
        },
      },
    },
  });
  const room = scrim?.room;
  if (!scrim || !room) return;

  await tx.scrim.update({
    where: { id: scrim.id },
    data: {
      roomIdSnapshot: room.id,
      roomName: room.name,
      roomHostId: room.host.id,
      roomHostName: room.host.username,
      roomIsPrivate: room.isPrivate,
      roomMaxParticipants: room.maxParticipants,
      pubgPlatform: room.pubgPlatform,
      pubgGameMode: room.pubgGameMode,
      killMatchWinRule: room.killMatchWinRule,
    },
  });

  const members = room.teams.flatMap((team) =>
    team.members.map((member) => ({
      scrimId: scrim.id,
      teamId: team.id,
      teamName: team.name,
      userId: member.userId,
      isCaptain: team.captainId === member.userId,
    })),
  );
  if (members.length === 0) return;
  await tx.scrimMember.deleteMany({ where: { scrimId: scrim.id } });
  await tx.scrimMember.createMany({ data: members, skipDuplicates: true });
}

/**
 * 방이 지워지거나 새 판을 위해 비워질 때, 그 방의 스크림을 정리한다.
 *
 * - 확정한 스크림: 스냅샷을 맞추고 방에서 떼어 전적으로 남긴다.
 * - 확정하지 않은 스크림: 지운다(거짓·미완성 기록을 전적에 남기지 않는다).
 *
 * 팀을 지우기 **전에** 불러야 한다. 팀이 지워지면 결과의 teamId 가 null 이 되어
 * 팀별 합계를 낼 수 없으므로, 먼저 teamIdSnapshot 에 옮겨 적는다.
 *
 * @returns 전적으로 남긴 스크림 ID, 없으면 null
 */
export async function detachScrimFromRoom(tx: Tx, roomId: string) {
  const scrim = await tx.scrim.findUnique({
    where: { roomId },
    select: { id: true, status: true },
  });
  if (!scrim) return null;
  if (scrim.status !== "COMPLETED") {
    await tx.scrim.delete({ where: { id: scrim.id } });
    return null;
  }
  await syncScrimSnapshot(tx, scrim.id);
  await tx.$executeRaw`
    UPDATE "scrim_team_results" r SET "teamIdSnapshot" = r."teamId"
    FROM "scrim_rounds" sr
    WHERE sr."id" = r."roundId" AND sr."scrimId" = ${scrim.id} AND r."teamId" IS NOT NULL`;
  await tx.scrim.update({ where: { id: scrim.id }, data: { roomId: null } });
  return scrim.id;
}

/** 결과가 어느 팀 것인지 — 팀이 지워진 뒤에는 옮겨 적은 값으로 읽는다 */
export function resultTeamId(result: {
  teamId: string | null;
  teamIdSnapshot?: string | null;
}) {
  return result.teamId ?? result.teamIdSnapshot ?? null;
}
