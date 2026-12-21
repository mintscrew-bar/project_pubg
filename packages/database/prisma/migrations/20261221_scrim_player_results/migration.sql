-- 스크림·킬내기 라운드의 개인 기록. (2026-12-21)
--
-- 지금까지는 팀 합계만 남겨서 "그 팀에서 누가 몇 킬을 했는지"를 보여줄 수 없었다.
-- 자동 수집이 PUBG 매치 상세에서 팀 합계를 낼 때 개인 값도 함께 저장한다.
-- (직접 입력한 라운드에는 개인 기록이 없다.)
CREATE TABLE "scrim_player_results" (
  "id" TEXT NOT NULL,
  "roundId" TEXT NOT NULL,
  "teamId" TEXT,
  "userId" TEXT,
  "playerId" TEXT NOT NULL,
  "playerName" TEXT NOT NULL,
  "kills" INTEGER NOT NULL DEFAULT 0,
  "assists" INTEGER NOT NULL DEFAULT 0,
  "knocks" INTEGER NOT NULL DEFAULT 0,
  "damage" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "died" BOOLEAN NOT NULL DEFAULT false,
  "survivedSec" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "scrim_player_results_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "scrim_player_results_roundId_playerId_key"
  ON "scrim_player_results"("roundId", "playerId");
CREATE INDEX "scrim_player_results_roundId_idx" ON "scrim_player_results"("roundId");
CREATE INDEX "scrim_player_results_userId_idx" ON "scrim_player_results"("userId");

ALTER TABLE "scrim_player_results"
  ADD CONSTRAINT "scrim_player_results_roundId_fkey"
  FOREIGN KEY ("roundId") REFERENCES "scrim_rounds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
