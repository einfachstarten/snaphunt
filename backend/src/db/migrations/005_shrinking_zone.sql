-- Shrinking zone (Fortnite-style) — optional per-game feature.
ALTER TABLE games ADD COLUMN IF NOT EXISTS zone_shrink_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE games ADD COLUMN IF NOT EXISTS zone_shrink_center  GEOMETRY(Point, 4326);
ALTER TABLE games ADD COLUMN IF NOT EXISTS current_zone        GEOMETRY(Polygon, 4326);

-- current_zone is the authoritative zone for the damage check. Backfill running
-- games so the damage check (which switches from play_area to current_zone) keeps
-- working — ST_Contains(NULL, ...) would otherwise drop every player from the query.
UPDATE games SET current_zone = play_area WHERE current_zone IS NULL AND play_area IS NOT NULL;
