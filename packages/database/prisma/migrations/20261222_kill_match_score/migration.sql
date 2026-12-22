-- 킬내기 점수(킬·치킨·사녹 치킨)를 방에서 고른다. 비어 있으면 승부 방식 기본값
ALTER TABLE "rooms" ADD COLUMN IF NOT EXISTS "killMatchKillPoints" INTEGER;
ALTER TABLE "rooms" ADD COLUMN IF NOT EXISTS "killMatchChickenPoints" INTEGER;
ALTER TABLE "rooms" ADD COLUMN IF NOT EXISTS "killMatchSanhokChickenPoints" INTEGER;
