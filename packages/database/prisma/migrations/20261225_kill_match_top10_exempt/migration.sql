-- 벽킬내기 탑텐 면제(개인 생존 10명 안에서 죽으면 감점 없음)를 방에서 켜고 끈다. 기본은 켜짐
ALTER TABLE "rooms" ADD COLUMN IF NOT EXISTS "killMatchTop10Exempt" BOOLEAN NOT NULL DEFAULT true;
