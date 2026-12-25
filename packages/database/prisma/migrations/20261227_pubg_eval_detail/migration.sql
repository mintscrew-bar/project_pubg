-- 등급 세부 평가. (2026-12-25)
--
-- 감점 항목의 재료(팀킬·사망 유형)와 킬 순위를 비율로 바꿀 참가자 수를 저장하고,
-- 계정에는 세부 평가 결과와 운영자 보정을 둔다.
ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "teamKills" INTEGER;
ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "deathType" TEXT;
ALTER TABLE "scrim_rounds" ADD COLUMN IF NOT EXISTS "participantCount" INTEGER;

ALTER TABLE "pubg_accounts" ADD COLUMN IF NOT EXISTS "balanceDetail" JSONB;
ALTER TABLE "pubg_accounts" ADD COLUMN IF NOT EXISTS "balanceAdjustments" JSONB;
ALTER TABLE "pubg_accounts" ADD COLUMN IF NOT EXISTS "balanceAdjustNote" TEXT;
ALTER TABLE "pubg_accounts" ADD COLUMN IF NOT EXISTS "balanceAdjustedById" TEXT;
ALTER TABLE "pubg_accounts" ADD COLUMN IF NOT EXISTS "balanceAdjustedAt" TIMESTAMP(3);
