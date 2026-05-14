-- ============================================================
-- USERS (prepared for future user system)
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name    VARCHAR(50) NOT NULL,
    pin_hash        VARCHAR(128),

    games_played    INTEGER NOT NULL DEFAULT 0,
    games_won       INTEGER NOT NULL DEFAULT 0,
    total_distance_m INTEGER NOT NULL DEFAULT 0,
    total_captures  INTEGER NOT NULL DEFAULT 0,
    total_photos    INTEGER NOT NULL DEFAULT 0,
    total_play_time_s INTEGER NOT NULL DEFAULT 0,

    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ============================================================
-- PLAYER STATS (persisted per player per game at game end)
-- ============================================================
CREATE TABLE IF NOT EXISTS player_stats (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    game_id         UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    player_id       UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    user_id         UUID REFERENCES users(id) ON DELETE SET NULL,

    display_name    VARCHAR(50) NOT NULL,
    role            VARCHAR(10) NOT NULL,
    result          VARCHAR(20) NOT NULL CHECK (result IN ('survived','captured','eliminated','left')),
    won             BOOLEAN NOT NULL DEFAULT false,

    distance_m      INTEGER NOT NULL DEFAULT 0,
    steps           INTEGER NOT NULL DEFAULT 0,
    kcal            INTEGER NOT NULL DEFAULT 0,
    avg_speed_kmh   REAL NOT NULL DEFAULT 0,
    duration_s      INTEGER NOT NULL DEFAULT 0,

    hp_remaining    REAL NOT NULL DEFAULT 0,
    photo_count     INTEGER NOT NULL DEFAULT 0,
    photo_misses    INTEGER NOT NULL DEFAULT 0,
    pings_used      INTEGER NOT NULL DEFAULT 0,
    captures_made   INTEGER NOT NULL DEFAULT 0,

    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE(game_id, player_id)
);

CREATE INDEX idx_player_stats_game ON player_stats(game_id);
CREATE INDEX idx_player_stats_user ON player_stats(user_id);

-- Optional: link players to users (nullable, for future)
ALTER TABLE players ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE SET NULL;
