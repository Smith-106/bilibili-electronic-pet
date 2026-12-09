-- DropIndex (ISS-007: comments.canonical_comment_id already has @unique index comments_canonical_comment_id_key)
DROP INDEX IF EXISTS "comments_canonical_comment_id_idx";

-- CreateIndex (ISS-007: hot-path composite indexes for video comment queries and publish status timelines)
CREATE INDEX IF NOT EXISTS "comments_video_id_created_at_idx" ON "comments"("video_id", "created_at");
CREATE INDEX IF NOT EXISTS "publish_logs_status_created_at_idx" ON "publish_logs"("status", "created_at");
