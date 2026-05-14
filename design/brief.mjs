/**
 * Snaphunt — Design Brief Generator
 *
 * Assembles design/BRIEF.md from the live source: pulls the design tokens out of
 * app.css, lists the screens (with their snapshot file) and the components. This is
 * the text half of the handoff package — the snapshots from capture.mjs are the
 * visual half.
 *
 * Run:  node design/brief.mjs   (run capture.mjs first so snapshot links resolve)
 * Out:  design/BRIEF.md
 */
import fs from 'node:fs';
import path from 'node:path';

const CSS = 'frontend/src/app.css';
const COMPONENTS_DIR = 'frontend/src/lib/components';
const OUT = path.join('design', 'BRIEF.md');

// Screens are driven by the `screen` store; capture.mjs names files to match.
const SCREENS = [
  ['01-gate', 'Gate', 'Passwort + Einwilligung, bevor man die App sieht'],
  ['02-home', 'Home', 'Einstieg: Spiel erstellen oder per Code beitreten'],
  ['03-create', 'Create', 'Spiel anlegen — Dauer-Dial, Name, Rolle'],
  ['04-lobby', 'Lobby', 'Spielerliste, Spielfeld zeichnen, schrumpfende Zone togglen, Start'],
  ['05-starting', 'Starting', 'Vollbild-Karte, Weg zur Startposition, "Ich bin da"'],
  ['06-game-hunter', 'Game (Jäger)', 'Karte, HUD, Foto-Feed, Fangen + Ping'],
  ['07-game-hunted', 'Game (Gejagter)', 'Karte, HUD, Foto-Upload, HP/Zonen-Status'],
  ['08-finished', 'Finished', 'Ergebnis: Hero-Karte mit Tracks, Stats-Grid, Timeline'],
];

function extractTokens() {
  const css = fs.readFileSync(CSS, 'utf-8');
  const root = /:root\s*\{([\s\S]*?)\}/.exec(css);
  if (!root) return [];
  const out = [];
  let group = 'Tokens';
  for (const raw of root[1].split('\n')) {
    const line = raw.trim();
    const comment = /^\/\*\s*(.*?)\s*\*\/$/.exec(line);
    if (comment) { group = comment[1]; continue; }
    const tok = /^(--[\w-]+):\s*(.+);$/.exec(line);
    if (tok) out.push({ group, name: tok[1], value: tok[2] });
  }
  return out;
}

function tokenTable() {
  const tokens = extractTokens();
  let md = '';
  let group = null;
  for (const t of tokens) {
    if (t.group !== group) {
      group = t.group;
      md += `\n**${group}**\n\n| Token | Wert |\n|---|---|\n`;
    }
    md += `| \`${t.name}\` | \`${t.value}\` |\n`;
  }
  return md.trim();
}

function componentList() {
  if (!fs.existsSync(COMPONENTS_DIR)) return '_keine_';
  return fs.readdirSync(COMPONENTS_DIR)
    .filter((f) => f.endsWith('.svelte'))
    .map((f) => `- \`${COMPONENTS_DIR}/${f}\``)
    .join('\n');
}

function screenList() {
  return SCREENS.map(([file, name, desc]) => {
    const snap = path.join('snapshots', `${file}.png`);
    const exists = fs.existsSync(path.join('design', snap));
    const link = exists ? `[\`${snap}\`](${snap})` : `\`${snap}\` _(noch nicht gerendert — capture.mjs laufen lassen)_`;
    return `### ${name}\n${desc}\n\n${link}\n`;
  }).join('\n');
}

const md = `# Snaphunt — Design Brief

_Automatisch generiert von \`design/brief.mjs\`. Nicht von Hand editieren — neu generieren._

## Was Snaphunt ist

Location-basierte Foto-Jagd als mobile PWA. Jäger jagen Gejagte, sehen aber nur
deren hochgeladene Fotos, nicht ihre Position. Spielfeld wird auf einer Karte
gezeichnet, eine optionale Zone schrumpft gegen Ende (Fortnite-Stil). Gespielt
draußen, am Handy, oft bei schlechtem Licht und in Bewegung.

## Aktuelle Designsprache

"Tactical Urban Thriller / Midnight Operations" — dunkles UI, Neon-Akzente,
Mono-Typo für HUD-Elemente, viel Glow. Jäger = Rot, Gejagter = Grün, Cyan für
Navigation/neutral. Mobile-first, einhändig bedienbar, Lesbarkeit im Freien zählt.

## Design-Tokens (aus \`${CSS}\`)

${tokenTable()}

## Screens

Jeder Screen unten mit Snapshot. Snapshots kommen aus \`design/capture.mjs\`
(Viewport 390×844, @2x, de-DE).

${screenList()}

## Komponenten (Quellcode)

${componentList()}

Globale Styles: \`frontend/src/app.css\` · Screen-Markup + die meisten Styles:
\`frontend/src/routes/+page.svelte\` · Karten-Rendering: \`GameMap.svelte\`.

## Auftrag an den Design-Pass

Ziel ist ein überarbeitetes, eigenständiges Design — kein generischer AI-Look.
Output bitte als echte Artefakte, nicht als Bilder zum Interpretieren:

1. \`design/PROPOSAL.md\` — was sich ändert und warum, Screen für Screen.
2. Konkrete Code-Änderungen: überarbeitete Tokens in \`app.css\`, angepasste
   Komponenten und Screen-Styles in \`+page.svelte\`.
3. Mobile-first bleibt Pflicht, Außen-Lesbarkeit bleibt Pflicht, die
   Rollenfarben-Logik (Jäger rot / Gejagter grün) bleibt erhalten.

Constraints: keine Emojis und keine Em-Dashes in UI-Strings. Leaflet bleibt die
Kartenbibliothek (MapLibre ist erst für Snaphunt 2.0 geplant).
`;

fs.writeFileSync(OUT, md);
console.log(`wrote ${OUT} (${extractTokens().length} tokens, ${SCREENS.length} screens)`);
