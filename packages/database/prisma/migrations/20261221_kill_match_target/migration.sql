-- 킬내기 승부 방식 — 목표 점수 선착 / 시간제 / 둘 다 (2026-12-21 사용자 결정).
--
-- 커뮤니티 킬내기는 목표 점수를 먼저 채운 팀이 이기는 방식이 주류다.
-- 지금까지는 제한시간이 끝났을 때 점수로만 갈랐다. 방장이 셋 중 하나를 고른다.
CREATE TYPE "KillMatchWinRule" AS ENUM ('TARGET_OR_TIME', 'TIME', 'TARGET');

ALTER TABLE "rooms"
  ADD COLUMN "killMatchWinRule" "KillMatchWinRule" NOT NULL DEFAULT 'TARGET_OR_TIME',
  ADD COLUMN "killMatchTargetPoints" INTEGER NOT NULL DEFAULT 20;

-- 시작할 때 목표 점수를 굳혀 둔다(시간제만이면 NULL). 진행 중에 방 설정이 바뀌어도 판정이 흔들리지 않게.
ALTER TABLE "scrims" ADD COLUMN "targetPoints" INTEGER;

-- 그 팀이 그 판을 끝낸 시각(경기 시작 + 팀원 중 가장 오래 산 시간).
-- 누가 목표에 먼저 닿았는지 가르는 기준이다. 직접 입력한 결과에는 없다.
ALTER TABLE "scrim_team_results" ADD COLUMN "finishedAt" TIMESTAMP(3);
