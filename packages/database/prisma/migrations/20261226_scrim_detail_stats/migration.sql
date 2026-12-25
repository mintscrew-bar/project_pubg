-- 전적 화면의 세부 스탯. (2026-12-25)
--
-- 판마다 맵·길이·팀 수를, 사람마다 헤드샷·최장 킬·부활·회복·부스트·이동·킬 순위를 둔다.
-- 이전에 수집한 판은 값을 모르므로 NULL 로 둔다 — 0으로 채우면 "없음"과 "모름"이 섞인다.
ALTER TABLE "scrim_rounds" ADD COLUMN IF NOT EXISTS "mapName" TEXT;
ALTER TABLE "scrim_rounds" ADD COLUMN IF NOT EXISTS "durationSec" INTEGER;
ALTER TABLE "scrim_rounds" ADD COLUMN IF NOT EXISTS "teamCount" INTEGER;

ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "headshotKills" INTEGER;
ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "longestKill" DOUBLE PRECISION;
ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "revives" INTEGER;
ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "heals" INTEGER;
ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "boosts" INTEGER;
ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "moveDistance" DOUBLE PRECISION;
ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "killPlace" INTEGER;
