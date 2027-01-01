-- 드래프트 지명 방식: 스네이크(기존) / 티어 드래프트(등급 묶음별 지명)
DO $$ BEGIN
  CREATE TYPE "DraftStyle" AS ENUM ('SNAKE', 'TIER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "rooms" ADD COLUMN IF NOT EXISTS "draftStyle" "DraftStyle" NOT NULL DEFAULT 'SNAKE';
