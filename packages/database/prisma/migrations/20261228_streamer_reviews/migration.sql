-- 스트리머 평가. (2026-12-26)
--
-- 같은 내전에 참가한 사람이 항목별 별점과 한마디를 남긴다. 등급 점수에는 들어가지 않고
-- 운영자가 등급을 고치거나 팀을 짤 때 참고한다.
CREATE TABLE IF NOT EXISTS "streamer_reviews" (
  "id" TEXT NOT NULL,
  "streamerId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "scrimId" TEXT NOT NULL,
  "scrimName" TEXT NOT NULL,
  "playedAt" TIMESTAMP(3),
  "sameTeam" BOOLEAN NOT NULL DEFAULT false,
  "manner" INTEGER NOT NULL,
  "shotcall" INTEGER NOT NULL,
  "carry" INTEGER NOT NULL,
  "teamwork" INTEGER NOT NULL,
  "mental" INTEGER NOT NULL,
  "comment" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "streamer_reviews_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "streamer_reviews_authorId_streamerId_scrimId_key"
  ON "streamer_reviews"("authorId", "streamerId", "scrimId");
CREATE INDEX IF NOT EXISTS "streamer_reviews_streamerId_createdAt_idx"
  ON "streamer_reviews"("streamerId", "createdAt");

DO $$ BEGIN
  ALTER TABLE "streamer_reviews" ADD CONSTRAINT "streamer_reviews_streamerId_fkey"
    FOREIGN KEY ("streamerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "streamer_reviews" ADD CONSTRAINT "streamer_reviews_authorId_fkey"
    FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
