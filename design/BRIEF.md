# Snaphunt — Design Brief

_Automatisch generiert von `design/brief.mjs`. Nicht von Hand editieren — neu generieren._

## Was Snaphunt ist

Location-basierte Foto-Jagd als mobile PWA. Jäger jagen Gejagte, sehen aber nur
deren hochgeladene Fotos, nicht ihre Position. Spielfeld wird auf einer Karte
gezeichnet, eine optionale Zone schrumpft gegen Ende (Fortnite-Stil). Gespielt
draußen, am Handy, oft bei schlechtem Licht und in Bewegung.

## Aktuelle Designsprache

"Tactical Urban Thriller / Midnight Operations" — dunkles UI, Neon-Akzente,
Mono-Typo für HUD-Elemente, viel Glow. Jäger = Rot, Gejagter = Grün, Cyan für
Navigation/neutral. Mobile-first, einhändig bedienbar, Lesbarkeit im Freien zählt.

## Design-Tokens (aus `frontend/src/app.css`)

**Core Palette — Midnight Operations**

| Token | Wert |
|---|---|
| `--bg` | `#0a0a0f` |
| `--bg-elevated` | `#12121a` |
| `--bg-card` | `rgba(18, 18, 26, 0.85)` |
| `--bg-input` | `rgba(255, 255, 255, 0.06)` |
| `--bg-glass` | `rgba(12, 12, 18, 0.75)` |

**Accent Colors — Neon Intel**

| Token | Wert |
|---|---|
| `--accent` | `#ff2d55` |
| `--accent-glow` | `rgba(255, 45, 85, 0.4)` |
| `--accent-dim` | `rgba(255, 45, 85, 0.15)` |
| `--hunter` | `#ff2d55` |
| `--hunter-glow` | `rgba(255, 45, 85, 0.5)` |
| `--hunted` | `#00e599` |
| `--hunted-glow` | `rgba(0, 229, 153, 0.5)` |
| `--cyan` | `#00d4ff` |
| `--cyan-glow` | `rgba(0, 212, 255, 0.4)` |
| `--amber` | `#ffb800` |
| `--amber-glow` | `rgba(255, 184, 0, 0.4)` |

**Text Hierarchy — optimized for outdoor readability**

| Token | Wert |
|---|---|
| `--text` | `#e8e8ed` |
| `--text-secondary` | `rgba(232, 232, 237, 0.8)` |
| `--text-muted` | `rgba(232, 232, 237, 0.55)` |

**Borders & Surfaces**

| Token | Wert |
|---|---|
| `--border` | `rgba(255, 255, 255, 0.08)` |
| `--border-glow` | `rgba(255, 255, 255, 0.15)` |
| `--radius` | `10px` |
| `--radius-sm` | `6px` |
| `--radius-lg` | `16px` |

**Typography**

| Token | Wert |
|---|---|
| `--font-ui` | `'Inter', -apple-system, BlinkMacSystemFont, sans-serif` |
| `--font-mono` | `'JetBrains Mono', 'SF Mono', monospace` |

**Tactical Glows**

| Token | Wert |
|---|---|
| `--glow-hunter` | `0 0 20px rgba(255, 45, 85, 0.3), 0 0 60px rgba(255, 45, 85, 0.1)` |
| `--glow-hunted` | `0 0 20px rgba(0, 229, 153, 0.3), 0 0 60px rgba(0, 229, 153, 0.1)` |
| `--glow-cyan` | `0 0 20px rgba(0, 212, 255, 0.3), 0 0 60px rgba(0, 212, 255, 0.1)` |

## Screens

Jeder Screen unten mit Snapshot. Snapshots kommen aus `design/capture.mjs`
(Viewport 390×844, @2x, de-DE).

### Gate
Passwort + Einwilligung, bevor man die App sieht

[`snapshots/01-gate.png`](snapshots/01-gate.png)

### Home
Einstieg: Spiel erstellen oder per Code beitreten

[`snapshots/02-home.png`](snapshots/02-home.png)

### Create
Spiel anlegen — Dauer-Dial, Name, Rolle

[`snapshots/03-create.png`](snapshots/03-create.png)

### Lobby
Spielerliste, Spielfeld zeichnen, schrumpfende Zone togglen, Start

[`snapshots/04-lobby.png`](snapshots/04-lobby.png)

### Starting
Vollbild-Karte, Weg zur Startposition, "Ich bin da"

[`snapshots/05-starting.png`](snapshots/05-starting.png)

### Game (Jäger)
Karte, HUD, Foto-Feed, Fangen + Ping

[`snapshots/06-game-hunter.png`](snapshots/06-game-hunter.png)

### Game (Gejagter)
Karte, HUD, Foto-Upload, HP/Zonen-Status

[`snapshots/07-game-hunted.png`](snapshots/07-game-hunted.png)

### Finished
Ergebnis: Hero-Karte mit Tracks, Stats-Grid, Timeline

[`snapshots/08-finished.png`](snapshots/08-finished.png)


## Komponenten (Quellcode)

- `frontend/src/lib/components/AreaDrawer.svelte`
- `frontend/src/lib/components/GameMap.svelte`
- `frontend/src/lib/components/PhotoFeed.svelte`
- `frontend/src/lib/components/PhotoUpload.svelte`
- `frontend/src/lib/components/ResultsMap.svelte`

Globale Styles: `frontend/src/app.css` · Screen-Markup + die meisten Styles:
`frontend/src/routes/+page.svelte` · Karten-Rendering: `GameMap.svelte`.

## Auftrag an den Design-Pass

Ziel ist ein überarbeitetes, eigenständiges Design — kein generischer AI-Look.
Output bitte als echte Artefakte, nicht als Bilder zum Interpretieren:

1. `design/PROPOSAL.md` — was sich ändert und warum, Screen für Screen.
2. Konkrete Code-Änderungen: überarbeitete Tokens in `app.css`, angepasste
   Komponenten und Screen-Styles in `+page.svelte`.
3. Mobile-first bleibt Pflicht, Außen-Lesbarkeit bleibt Pflicht, die
   Rollenfarben-Logik (Jäger rot / Gejagter grün) bleibt erhalten.

Constraints: keine Emojis und keine Em-Dashes in UI-Strings. Leaflet bleibt die
Kartenbibliothek (MapLibre ist erst für Snaphunt 2.0 geplant).
