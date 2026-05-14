-- Player lifecycle: status state machine, online tracking, preserve data on leave
-- Players are NEVER deleted, only status-transitioned.

-- Player status + online tracking
ALTER TABLE players ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active'
  CHECK (status IN ('active','disconnected','left','eliminated'));
ALTER TABLE players ADD COLUMN IF NOT EXISTS left_at TIMESTAMPTZ;
ALTER TABLE players ADD COLUMN IF NOT EXISTS is_online BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_players_status ON players(game_id, status);

-- FK CASCADE → SET NULL (preserve data when player row is hypothetically deleted)
ALTER TABLE photos DROP CONSTRAINT IF EXISTS photos_player_id_fkey;
ALTER TABLE photos ADD CONSTRAINT photos_player_id_fkey
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE SET NULL;

ALTER TABLE photo_misses DROP CONSTRAINT IF EXISTS photo_misses_player_id_fkey;
ALTER TABLE photo_misses ADD CONSTRAINT photo_misses_player_id_fkey
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE SET NULL;

ALTER TABLE captures DROP CONSTRAINT IF EXISTS captures_hunter_id_fkey;
ALTER TABLE captures ADD CONSTRAINT captures_hunter_id_fkey
  FOREIGN KEY (hunter_id) REFERENCES players(id) ON DELETE SET NULL;

ALTER TABLE captures DROP CONSTRAINT IF EXISTS captures_hunted_id_fkey;
ALTER TABLE captures ADD CONSTRAINT captures_hunted_id_fkey
  FOREIGN KEY (hunted_id) REFERENCES players(id) ON DELETE SET NULL;

ALTER TABLE ping_events DROP CONSTRAINT IF EXISTS ping_events_hunter_id_fkey;
ALTER TABLE ping_events ADD CONSTRAINT ping_events_hunter_id_fkey
  FOREIGN KEY (hunter_id) REFERENCES players(id) ON DELETE SET NULL;

ALTER TABLE location_log DROP CONSTRAINT IF EXISTS location_log_player_id_fkey;
ALTER TABLE location_log ADD CONSTRAINT location_log_player_id_fkey
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE SET NULL;
