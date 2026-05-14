-- Real accounts (Phase 1): username + PIN login on top of the existing
-- users / player_stats / players.user_id scaffolding from migration 002.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username      VARCHAR(30);
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_token VARCHAR(64);

-- Case-insensitive unique login handle. username is stored as-typed; this index
-- enforces uniqueness on lower(username).
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users (lower(username));
CREATE INDEX IF NOT EXISTS idx_users_session ON users (session_token);
