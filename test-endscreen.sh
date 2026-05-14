#!/bin/bash
# Seeds a finished game with fake GPS tracks for testing the end-of-game screen
BASE="http://localhost:3010"

echo "=== Seeding test game for end screen ==="

# 1. Create game (master = hunter)
RESP=$(curl -s -c /tmp/sh_master.jar "$BASE/api/games" \
  -H 'Content-Type: application/json' \
  -d '{"name":"EndScreen-Test","display_name":"Hunter1","role":"hunter"}')

GAME_ID=$(echo "$RESP" | jq -r '.game.id')
JOIN_CODE=$(echo "$RESP" | jq -r '.game.join_code')
MASTER_ID=$(echo "$RESP" | jq -r '.player.id')

echo "Game:    $GAME_ID"
echo "Code:    $JOIN_CODE"
echo "Master:  $MASTER_ID"

if [ "$GAME_ID" = "null" ] || [ -z "$GAME_ID" ]; then
  echo "FEHLER bei Game-Erstellung:"; echo "$RESP" | jq .; exit 1
fi

# 2. Join as hunted player
RESP2=$(curl -s -c /tmp/sh_hunted.jar "$BASE/api/auth/join" \
  -H 'Content-Type: application/json' \
  -d "{\"join_code\":\"$JOIN_CODE\",\"display_name\":\"Fluchtling\",\"role\":\"hunted\"}")
HUNTED_ID=$(echo "$RESP2" | jq -r '.player.id')
echo "Hunted:  $HUNTED_ID"

# 3. Set play area
curl -s -b /tmp/sh_master.jar "$BASE/api/games/$GAME_ID/area" \
  -X PATCH -H 'Content-Type: application/json' \
  -d '{"type":"circle","center":{"lat":48.4373,"lng":15.5814},"radius_m":500}' > /dev/null

# 4. Start + Force-start
curl -s -b /tmp/sh_master.jar "$BASE/api/games/$GAME_ID/start" -X POST > /dev/null
sleep 1
curl -s -b /tmp/sh_master.jar "$BASE/api/players/force-start" -X POST > /dev/null
sleep 1

echo "Inserting GPS tracks..."

# 5. Seed DB: GPS tracks, photo rounds, finish game
docker compose -f ~/snaphunt/docker-compose.yml exec -T postgres psql -U snaphunt -d snaphunt <<SQL
-- Hunter track: patrol north-east with zigzag
INSERT INTO location_log (player_id, position, recorded_at)
SELECT '${MASTER_ID}'::uuid,
       ST_SetSRID(ST_MakePoint(
         15.5814 + (i * 0.00008) + (sin(i * 0.5) * 0.0001),
         48.4373 + (i * 0.00005) + (cos(i * 0.4) * 0.00008)
       ), 4326),
       now() - interval '30 minutes' + (i || ' minutes')::interval
FROM generate_series(0, 28) AS i;

-- Hunted track: evasive south-west with curves
INSERT INTO location_log (player_id, position, recorded_at)
SELECT '${HUNTED_ID}'::uuid,
       ST_SetSRID(ST_MakePoint(
         15.5814 - (i * 0.00006) + (sin(i * 0.3) * 0.00025),
         48.4373 - (i * 0.00003) + (cos(i * 0.25) * 0.0002)
       ), 4326),
       now() - interval '30 minutes' + (i || ' minutes')::interval
FROM generate_series(0, 28) AS i;

-- Photo rounds for the hunted
INSERT INTO photo_rounds (game_id, round_number, opens_at, deadline)
SELECT '${GAME_ID}'::uuid, i,
       now() - interval '30 minutes' + ((i * 2) || ' minutes')::interval,
       now() - interval '30 minutes' + ((i * 2) || ' minutes')::interval + interval '30 seconds'
FROM generate_series(1, 12) AS i;

-- Finish: hunted wins (time ran out)
UPDATE games SET
  status = 'finished',
  winner_role = 'hunted',
  started_at = now() - interval '30 minutes',
  ended_at = now()
WHERE id = '${GAME_ID}'::uuid;
SQL

echo ""
echo "=== Fertig! ==="
echo ""
echo "Im Browser testen:"
echo "  1. Öffne https://snaphunt.einfachstarten.jetzt"
echo "  2. Join Code: $JOIN_CODE"
echo "  3. Du landest direkt auf dem End-Screen"
echo ""
echo "Results-API prüfen:"
curl -s "http://localhost:3010/api/games/$GAME_ID/results" | jq '{
  winner: .game.winner_role,
  players: [.players[] | {name: .display_name, role: .role, distance_m: .distance_m, has_track: (.track != null)}]
}'
