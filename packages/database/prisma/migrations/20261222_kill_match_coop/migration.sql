-- 벽킬내기(협동 킬내기) 승부 방식. (2026-12-22)
--
-- 상대 팀 없이 모든 스쿼드가 한편이 되어 점수를 합산하고, 제한시간 안에 목표에 닿으면 성공.
-- 점수 세부 규칙(맵별 치킨·사람별 사망 감점·탑텐 면제)은 scrims.pointRule(JSON)에 들어가므로
-- 여기서는 승부 방식 값만 늘린다.
ALTER TYPE "KillMatchWinRule" ADD VALUE IF NOT EXISTS 'COOP';

-- 죽었지만 감점하지 않은 사망(개인 생존 10명 안). 예전 기록은 모두 감점 대상이었으므로 false.
ALTER TABLE "scrim_player_results" ADD COLUMN IF NOT EXISTS "deathExempt" BOOLEAN NOT NULL DEFAULT false;
