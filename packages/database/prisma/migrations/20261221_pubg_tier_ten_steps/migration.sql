-- 배그 편성 등급을 5단계에서 10단계(1~9티어 + 배린이)로 늘린다. (2026-12-21)
--
-- 1) 본인 신고 확인 절차용 칸: 신고 점수가 자동 산정과 2단계 이상 벌어지면
--    운영자가 확인하기 전까지 여기에만 둔다.
ALTER TABLE "pubg_accounts"
  ADD COLUMN "claimedScore" INTEGER,
  ADD COLUMN "claimStatus" TEXT,
  ADD COLUMN "claimedAt" TIMESTAMP(3);

-- 2) 저장된 등급을 새 눈금(92/84/76/68/60/50/40/30/20, 그 아래 배린이="10")으로 다시 매긴다.
--    운영자가 손으로 정한 등급(ADMIN)은 점수에서 나온 값이 아니므로 건드리지 않는다.
UPDATE "pubg_accounts"
SET "nexusTier" = CASE
  WHEN "nexusScore" >= 92 THEN '1'
  WHEN "nexusScore" >= 84 THEN '2'
  WHEN "nexusScore" >= 76 THEN '3'
  WHEN "nexusScore" >= 68 THEN '4'
  WHEN "nexusScore" >= 60 THEN '5'
  WHEN "nexusScore" >= 50 THEN '6'
  WHEN "nexusScore" >= 40 THEN '7'
  WHEN "nexusScore" >= 30 THEN '8'
  WHEN "nexusScore" >= 20 THEN '9'
  ELSE '10'
END
WHERE "nexusScore" IS NOT NULL
  AND "nexusTierSource" <> 'ADMIN';
