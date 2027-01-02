-- 자동 공지로 이미 내보낸 공지 항목 장부. 같은 항목이 두 번 공지되지 않게 한다.
CREATE TABLE IF NOT EXISTS "notice_entry_publications" (
    "entryId" TEXT NOT NULL,
    "postId" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notice_entry_publications_pkey" PRIMARY KEY ("entryId")
);
