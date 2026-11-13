# snaphunt

Snaphunt mit Postgres.

| | |
|---|---|
| Subdomain | https://snaphunt.einfachstarten.jetzt |
| Container | snaphunt-app-1, snaphunt-postgres-1 |
| Ports | 127.0.0.1:3010; 127.0.0.1:5432 |
| Deploy | `~/bin/deploy.sh ~/snaphunt` |
| Backup | dump, home |
| Daten (Bind-Mounts) | ~/snaphunt/backend/src/db/schema.sql, ~/snaphunt/uploads |
| Monitor | Snaphunt |
| Secrets | `.env` (Rechte 600, nicht im Git) |

Erzeugt am 2026-11-13 aus den laufenden Containern (Review U5). Gesamtbild: Brain `knowledge/infra-inventar.md`.
