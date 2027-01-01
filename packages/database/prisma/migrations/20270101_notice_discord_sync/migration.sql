-- 사이트 공지 ↔ 디스코드 #공지 연동. (2027-01-01)
--
-- 공식 서버의 공지 채널을 서버 연동 줄에 적어 두고, 글마다 짝인 디스코드 메시지를
-- 적어 둔다. 한쪽에서 고치거나 지우면 이 짝을 보고 반대쪽도 맞춘다.
ALTER TABLE "discord_guild_links" ADD COLUMN IF NOT EXISTS "noticeChannelId" TEXT;
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "discordChannelId" TEXT;
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "discordMessageId" TEXT;
CREATE INDEX IF NOT EXISTS "posts_discordMessageId_idx" ON "posts"("discordMessageId");
