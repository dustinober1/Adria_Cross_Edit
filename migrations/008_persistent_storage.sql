-- Migration: 008_persistent_storage.sql
-- Render's container disk is wiped on every deploy, so blog posts written in the
-- admin panel and uploaded photos are stored in the database.

-- Posts created or edited in the admin panel. A row overrides the committed
-- blog/<slug>.html file with the same slug; status 'deleted' hides that file.
CREATE TABLE IF NOT EXISTS blog_posts (
    slug TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    content TEXT NOT NULL,
    image TEXT,
    status TEXT NOT NULL DEFAULT 'published',
    published_on TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP
);

-- Intake photos and Clothing Matcher images.
CREATE TABLE IF NOT EXISTS stored_files (
    id SERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    original_name TEXT,
    mime_type TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    data BYTEA NOT NULL,
    owner_user_id INTEGER,
    owner_session_id TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_stored_files_kind ON stored_files(kind);

-- Clothing Matcher client verification codes now expire.
ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_expires_at TIMESTAMP;

-- Expired anonymous Clothing Matcher items and their images are cleaned up by the server.
CREATE INDEX IF NOT EXISTS idx_stored_files_session ON stored_files(owner_session_id);
