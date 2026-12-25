-- DropIndex (redundant non-unique index on role_cards.key alongside @unique role_cards_key_key)
DROP INDEX IF EXISTS "role_cards_key_idx";

-- RedefineTables (W0-02: upgrade bilibili_videos aid / owner_mid / last_rpid to 64-bit BIGINT to prevent Int32 overflow)
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_bilibili_videos" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "bvid" TEXT NOT NULL,
    "aid" BIGINT,
    "title" TEXT,
    "owner_mid" BIGINT,
    "poll_enabled" BOOLEAN NOT NULL DEFAULT false,
    "last_polled_at" DATETIME,
    "last_poll_status" TEXT,
    "last_poll_error" TEXT,
    "last_rpid" BIGINT NOT NULL DEFAULT 0,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_bilibili_videos" ("aid", "bvid", "created_at", "id", "last_poll_error", "last_poll_status", "last_polled_at", "last_rpid", "owner_mid", "poll_enabled", "title", "updated_at") SELECT "aid", "bvid", "created_at", "id", "last_poll_error", "last_poll_status", "last_polled_at", "last_rpid", "owner_mid", "poll_enabled", "title", "updated_at" FROM "bilibili_videos";
DROP TABLE "bilibili_videos";
ALTER TABLE "new_bilibili_videos" RENAME TO "bilibili_videos";
CREATE UNIQUE INDEX "bilibili_videos_bvid_key" ON "bilibili_videos"("bvid");
CREATE INDEX "bilibili_videos_poll_enabled_last_polled_at_idx" ON "bilibili_videos"("poll_enabled", "last_polled_at");
CREATE INDEX "bilibili_videos_last_polled_at_idx" ON "bilibili_videos"("last_polled_at");
CREATE INDEX "bilibili_videos_updated_at_idx" ON "bilibili_videos"("updated_at");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex (W0-07: land missing PERF-001 / PERF-002 and hot-path time-window indexes; historical RedefineIndex statements intentionally pruned per legacy-d46aa5c2)
CREATE INDEX IF NOT EXISTS "comments_created_at_idx" ON "comments"("created_at");
CREATE INDEX IF NOT EXISTS "observability_events_error_subclass_created_at_idx" ON "observability_events"("error_subclass", "created_at");
CREATE INDEX IF NOT EXISTS "observability_events_event_type_created_at_idx" ON "observability_events"("event_type", "created_at");
CREATE INDEX IF NOT EXISTS "publish_logs_source_status_published_at_idx" ON "publish_logs"("source", "status", "published_at");
