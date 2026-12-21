-- 배그 공식 시즌 통계 스냅샷. (2026-12-21)
--
-- 평균 딜량·KDA·평균 생존 시간은 개인별로 저장된 값이 없어 공식 시즌 통계에서 가져온다.
-- PUBG API 는 분당 10회라 화면을 열 때마다 부를 수 없으므로, 받아 온 합계를 계정에 저장해 두고
-- 호버 프로필·프로필·전적은 이 값만 읽는다.
ALTER TABLE "pubg_accounts"
  ADD COLUMN "seasonStats" JSONB,
  ADD COLUMN "seasonStatsSyncedAt" TIMESTAMP(3);
