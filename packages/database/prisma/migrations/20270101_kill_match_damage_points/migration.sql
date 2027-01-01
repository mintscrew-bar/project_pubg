-- 킬딜내기 — 방에서 켜면 딜 100당 1점을 점수에 더한다. 기존 방은 꺼진 상태로 둔다.
ALTER TABLE "rooms" ADD COLUMN IF NOT EXISTS "killMatchDamagePoints" BOOLEAN NOT NULL DEFAULT false;
