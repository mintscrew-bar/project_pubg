-- 운영자가 직접 고른 등급 안 상·중·하. 비어 있으면 편성 점수로 정한다.
ALTER TABLE "pubg_accounts" ADD COLUMN IF NOT EXISTS "nexusTierBand" TEXT;
