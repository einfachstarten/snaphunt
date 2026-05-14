# Snaphunt — Design-Loop

Der Weg, das Snaphunt-Design an einen Design-Pass zu übergeben und das Ergebnis
wieder zurückzubekommen — ohne dass jemand Screenshots macht oder Dateien
hin- und herschiebt. Alles läuft über Dateien im Repo und über Git-Branches.

## Der Loop

```
capture  →  handoff  →  redesign  →  re-capture  →  review  →  merge + deploy
```

### 1. Capture

```
node design/capture.mjs
node design/brief.mjs
```

`capture.mjs` fährt die laufende App (localhost:3010) über die API durch jeden
Screen und schießt `design/snapshots/*.png`. Die Testspiele heißen `DESIGN-CAP-*`
und werden am Ende wieder gelöscht. `brief.mjs` zieht die Design-Tokens aus
`app.css` und schreibt `design/BRIEF.md`.

Ergebnis: der Ordner `design/` ist das vollständige Übergabe-Paket — Brief,
Snapshots, und der echte Quellcode liegt ja ohnehin daneben im Repo.

Voraussetzung: die App läuft lokal (`docker compose up -d`). Gate-Passwort wird
aus dem Default gelesen, bei Bedarf `SNAPHUNT_GATE_PW` setzen.

### 2. Handoff

Marcus sagt Spark "starte den Design-Loop". Spark spawnt einen Design-Agenten
(Claude mit dem `frontend-design` Skill) in einem eigenen Git-Worktree, damit der
Hauptstand unberührt bleibt. Der Agent bekommt `design/` als Input: `BRIEF.md`,
die Snapshots (Claude liest PNGs direkt) und die Komponenten-Dateien.

### 3. Redesign

Der Agent arbeitet auf Branch `design/refresh-NN` und liefert echte Artefakte:

- `design/PROPOSAL.md` — was sich ändert und warum, Screen für Screen
- konkrete Code-Änderungen an `app.css`, `+page.svelte` und den Komponenten

Kein Figma, keine Bilder zum Interpretieren — alles ist Code, direkt reviewbar.

### 4. Re-Capture + Review

Auf dem Design-Branch nochmal `node design/capture.mjs` laufen lassen → die
Snapshots zeigen jetzt den neuen Stand. Vorher/Nachher liegt damit Seite an Seite,
ohne dass jemand etwas knipsen muss. Spark liest `PROPOSAL.md` plus den
Branch-Diff und legt Marcus beides vor.

### 5. Merge + Deploy

Auf Marcus' OK: Branch mergen, dann der verifizierte Deploy-Weg
(`docker compose build app && docker compose up -d app`, Healthcheck, Logs).

## Dateien

| Datei | Zweck |
|---|---|
| `design/capture.mjs` | Playwright-Harness, schießt alle Screens |
| `design/brief.mjs` | generiert `BRIEF.md` aus den Design-Tokens |
| `design/BRIEF.md` | generiert — Übergabe-Brief |
| `design/snapshots/` | generiert — die Screen-Snapshots |
| `design/PROPOSAL.md` | vom Design-Pass — was sich ändert |

`BRIEF.md` und `snapshots/` werden bei jedem Lauf neu erzeugt; ruhig mitcommiten,
damit das Übergabe-Paket in jedem Checkout (und jedem Worktree) vollständig ist.

Derselbe Harness ist nebenbei eine kostenlose visuelle Regressions-Absicherung.
