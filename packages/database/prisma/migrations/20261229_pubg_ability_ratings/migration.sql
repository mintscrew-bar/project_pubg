-- 프로필 6각형 능력치의 「운영」·「소통」. (2026-12-26)
--
-- 킬·딜량·생존·팀 기여는 내전 기록에서 나오지만 운영과 소통은 기록에 없다.
-- 운영자(관리자·부운영자)가 사람마다 0~100 으로 넣는다. 비어 있으면 「평가 없음」.
-- 편성 점수 계산에는 들어가지 않는다 — 6각형에 보여 주기만 한다.
ALTER TABLE "pubg_accounts" ADD COLUMN IF NOT EXISTS "opsRating" INTEGER;
ALTER TABLE "pubg_accounts" ADD COLUMN IF NOT EXISTS "commsRating" INTEGER;
