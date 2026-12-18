-- Run ONCE (already applied to the live database on 18 Dec 2026). Adds columns only; nothing is changed or deleted.
-- status: NULL or 'published' = live, 'draft', 'scheduled', 'archived'
ALTER TABLE posts ADD COLUMN status TEXT;
ALTER TABLE posts ADD COLUMN publish_at INTEGER;
ALTER TABLE posts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN breaking INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN updated_at INTEGER;
