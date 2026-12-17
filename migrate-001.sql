-- Run ONCE on the existing database (Cloudflare dashboard -> D1 -> signal-news-db -> Console,
-- or: npx wrangler d1 execute signal-news-db --remote --file=backend/migrate-001.sql)
-- Adds columns and a table only. No existing post, follower or image is changed or deleted.
-- Run it BEFORE deploying the new code. The old code keeps working after it runs.
ALTER TABLE posts ADD COLUMN video_url TEXT;
ALTER TABLE posts ADD COLUMN section TEXT;

CREATE TABLE IF NOT EXISTS stories (
  id TEXT PRIMARY KEY,
  image_url TEXT NOT NULL,
  caption TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stories_created ON stories (created_at);
