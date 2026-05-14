CREATE EXTENSION IF NOT EXISTS "postgis";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================
-- GAMES
-- ============================================================
CREATE TABLE games (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            VARCHAR(100) NOT NULL,
    join_code       VARCHAR(8) NOT NULL UNIQUE,
    status          VARCHAR(20) NOT NULL DEFAULT 'lobby'
                    CHECK (status IN ('lobby','starting','active','paused','finished')),

    play_area       GEOMETRY(Polygon, 4326),
    play_area_type  VARCHAR(10) CHECK (play_area_type IN ('circle','polygon')),
    area_center     GEOMETRY(Point, 4326),
    area_radius_m   INTEGER,

    -- Shrinking zone (Fortnite-style). current_zone is the authoritative zone for
    -- the damage check; equals play_area unless zone_shrink_enabled.
    zone_shrink_enabled BOOLEAN NOT NULL DEFAULT false,
    zone_shrink_center  GEOMETRY(Point, 4326),
    current_zone        GEOMETRY(Polygon, 4326),

    round_duration_s    INTEGER NOT NULL DEFAULT 1800,
    photo_interval_s    INTEGER NOT NULL DEFAULT 120,
    photo_window_s      INTEGER NOT NULL DEFAULT 30,
    max_hunters         INTEGER NOT NULL DEFAULT 4,
    max_hunted          INTEGER NOT NULL DEFAULT 2,
    zone_damage_per_s   REAL NOT NULL DEFAULT 1.0,
    ping_count          INTEGER NOT NULL DEFAULT 1,

    created_by      UUID,
    started_at      TIMESTAMPTZ,
    ended_at        TIMESTAMPTZ,
    winner_role     VARCHAR(10) CHECK (winner_role IN ('hunter','hunted')),

    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_games_join_code ON games(join_code);
CREATE INDEX idx_games_status ON games(status);

-- ============================================================
-- PLAYERS
-- ============================================================
CREATE TABLE players (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    game_id         UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    display_name    VARCHAR(50) NOT NULL,
    role            VARCHAR(10) NOT NULL CHECK (role IN ('hunter','hunted')),
    is_master       BOOLEAN NOT NULL DEFAULT false,
    session_token   VARCHAR(64) NOT NULL UNIQUE,

    status          VARCHAR(20) NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','disconnected','left','eliminated')),
    is_online       BOOLEAN NOT NULL DEFAULT false,
    left_at         TIMESTAMPTZ,

    hp              REAL NOT NULL DEFAULT 100.0,
    is_captured     BOOLEAN NOT NULL DEFAULT false,
    is_ready        BOOLEAN NOT NULL DEFAULT false,
    pings_remaining INTEGER NOT NULL DEFAULT 1,

    start_position  GEOMETRY(Point, 4326),
    current_position GEOMETRY(Point, 4326),
    position_updated_at TIMESTAMPTZ,

    last_seen_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_players_game ON players(game_id);
CREATE INDEX idx_players_session ON players(session_token);
CREATE INDEX idx_players_role ON players(game_id, role);
CREATE INDEX idx_players_status ON players(game_id, status);
CREATE INDEX idx_players_position ON players USING GIST(current_position);

-- ============================================================
-- PHOTO ROUNDS
-- ============================================================
CREATE TABLE photo_rounds (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    game_id         UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    round_number    INTEGER NOT NULL,
    opens_at        TIMESTAMPTZ NOT NULL,
    deadline        TIMESTAMPTZ NOT NULL,

    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE(game_id, round_number)
);

CREATE INDEX idx_photo_rounds_game ON photo_rounds(game_id, round_number);

-- ============================================================
-- PHOTOS
-- ============================================================
CREATE TABLE photos (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    round_id        UUID NOT NULL REFERENCES photo_rounds(id) ON DELETE CASCADE,
    player_id       UUID REFERENCES players(id) ON DELETE SET NULL,

    file_path       VARCHAR(500) NOT NULL,
    thumb_path      VARCHAR(500),
    file_size       INTEGER NOT NULL,
    mime_type       VARCHAR(50) NOT NULL,

    taken_at_position GEOMETRY(Point, 4326),

    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE(round_id, player_id)
);

CREATE INDEX idx_photos_round ON photos(round_id);
CREATE INDEX idx_photos_player ON photos(player_id);

-- ============================================================
-- MISSED PHOTOS (triggers position reveal)
-- ============================================================
CREATE TABLE photo_misses (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    round_id        UUID NOT NULL REFERENCES photo_rounds(id) ON DELETE CASCADE,
    player_id       UUID REFERENCES players(id) ON DELETE SET NULL,

    revealed_position GEOMETRY(Point, 4326) NOT NULL,
    reveal_until    TIMESTAMPTZ NOT NULL,

    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE(round_id, player_id)
);

-- ============================================================
-- PING EVENTS
-- ============================================================
CREATE TABLE ping_events (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    game_id         UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    hunter_id       UUID REFERENCES players(id) ON DELETE SET NULL,

    positions       JSONB NOT NULL,

    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_ping_events_game ON ping_events(game_id);

-- ============================================================
-- CAPTURES (honor system)
-- ============================================================
CREATE TABLE captures (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    game_id         UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    hunter_id       UUID REFERENCES players(id) ON DELETE SET NULL,
    hunted_id       UUID REFERENCES players(id) ON DELETE SET NULL,

    hunter_confirmed  BOOLEAN NOT NULL DEFAULT false,
    hunted_confirmed  BOOLEAN NOT NULL DEFAULT false,
    confirmed_at      TIMESTAMPTZ,
    distance_m        REAL,

    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_captures_game ON captures(game_id);
CREATE INDEX idx_captures_hunted ON captures(hunted_id);

-- ============================================================
-- LOCATION HISTORY
-- ============================================================
CREATE TABLE location_log (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    player_id       UUID REFERENCES players(id) ON DELETE SET NULL,
    position        GEOMETRY(Point, 4326) NOT NULL,
    recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_location_log_player ON location_log(player_id, recorded_at);

-- ============================================================
-- GAME EVENTS (audit log)
-- ============================================================
CREATE TABLE game_events (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    game_id         UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    player_id       UUID,
    event_type      VARCHAR(50) NOT NULL,
    payload         JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_game_events_game ON game_events(game_id, created_at);

-- ============================================================
-- HELPERS
-- ============================================================
CREATE OR REPLACE FUNCTION generate_join_code(len INTEGER DEFAULT 6)
RETURNS VARCHAR AS $$
DECLARE
    chars TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    result TEXT := '';
    i INTEGER;
BEGIN
    FOR i IN 1..len LOOP
        result := result || substr(chars, floor(random() * length(chars) + 1)::int, 1);
    END LOOP;
    RETURN result;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_games_updated_at
    BEFORE UPDATE ON games FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER trg_players_updated_at
    BEFORE UPDATE ON players FOR EACH ROW EXECUTE FUNCTION update_updated_at();
