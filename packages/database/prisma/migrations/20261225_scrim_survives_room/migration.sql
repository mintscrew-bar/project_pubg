-- 방이 지워져도 배그 전적(스크림)이 남게 한다. (2026-12-25)
--
-- 예전에는 scrims.roomId 가 방에 CASCADE 로 묶여 있어, 끝난 방에서 모두 나가 방이
-- 지워지면 전적·랭킹이 통째로 사라졌다. 이제 방이 지워지면 roomId 만 비우고,
-- 방 정보와 명단은 스크림 쪽에 적어 둔 값으로 읽는다.

ALTER TABLE "scrims" ALTER COLUMN "roomId" DROP NOT NULL;
ALTER TABLE "scrims" DROP CONSTRAINT IF EXISTS "scrims_roomId_fkey";
ALTER TABLE "scrims" ADD CONSTRAINT "scrims_roomId_fkey"
  FOREIGN KEY ("roomId") REFERENCES "rooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "scrims" ADD COLUMN IF NOT EXISTS "roomIdSnapshot" TEXT;
ALTER TABLE "scrims" ADD COLUMN IF NOT EXISTS "roomName" TEXT;
ALTER TABLE "scrims" ADD COLUMN IF NOT EXISTS "roomHostId" TEXT;
ALTER TABLE "scrims" ADD COLUMN IF NOT EXISTS "roomHostName" TEXT;
ALTER TABLE "scrims" ADD COLUMN IF NOT EXISTS "roomIsPrivate" BOOLEAN;
ALTER TABLE "scrims" ADD COLUMN IF NOT EXISTS "roomMaxParticipants" INTEGER;
ALTER TABLE "scrims" ADD COLUMN IF NOT EXISTS "pubgPlatform" "PubgPlatform";
ALTER TABLE "scrims" ADD COLUMN IF NOT EXISTS "pubgGameMode" "PubgGameMode";
ALTER TABLE "scrims" ADD COLUMN IF NOT EXISTS "killMatchWinRule" "KillMatchWinRule";

ALTER TABLE "scrim_team_results" ADD COLUMN IF NOT EXISTS "teamIdSnapshot" TEXT;

CREATE TABLE IF NOT EXISTS "scrim_members" (
  "id" TEXT NOT NULL,
  "scrimId" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "teamName" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "isCaptain" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "scrim_members_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "scrim_members_scrimId_fkey" FOREIGN KEY ("scrimId") REFERENCES "scrims"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "scrim_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "scrim_members_scrimId_userId_key" ON "scrim_members"("scrimId", "userId");
CREATE INDEX IF NOT EXISTS "scrim_members_userId_idx" ON "scrim_members"("userId");

-- 이미 있는 스크림은 지금 방·팀에서 옮겨 적는다.
UPDATE "scrims" s SET
  "roomIdSnapshot" = r."id",
  "roomName" = r."name",
  "roomHostId" = r."hostId",
  "roomHostName" = (SELECT u."username" FROM "users" u WHERE u."id" = r."hostId"),
  "roomIsPrivate" = r."isPrivate",
  "roomMaxParticipants" = r."maxParticipants",
  "pubgPlatform" = r."pubgPlatform",
  "pubgGameMode" = r."pubgGameMode",
  "killMatchWinRule" = r."killMatchWinRule"
FROM "rooms" r
WHERE r."id" = s."roomId" AND s."roomIdSnapshot" IS NULL;

INSERT INTO "scrim_members" ("id", "scrimId", "teamId", "teamName", "userId", "isCaptain")
SELECT 'sm_' || md5(s."id" || tm."userId"), s."id", t."id", t."name", tm."userId", t."captainId" = tm."userId"
FROM "scrims" s
JOIN "teams" t ON t."roomId" = s."roomId"
JOIN "team_members" tm ON tm."teamId" = t."id"
ON CONFLICT ("scrimId", "userId") DO NOTHING;

UPDATE "scrim_team_results" SET "teamIdSnapshot" = "teamId"
WHERE "teamId" IS NOT NULL AND "teamIdSnapshot" IS NULL;
