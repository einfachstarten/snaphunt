-- Key-value settings table for admin-configurable options
CREATE TABLE IF NOT EXISTS app_settings (
    key         VARCHAR(50) PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Default: game password (empty = no password)
INSERT INTO app_settings (key, value) VALUES ('game_password', 'snaphunt2026')
ON CONFLICT (key) DO NOTHING;
