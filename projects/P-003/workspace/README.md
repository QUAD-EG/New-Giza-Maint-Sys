# Halaqa Tracker (P-003)

A small web app for teachers and a director to record daily memorization (hifz) and attendance for halaqat,
and for guardians to see a student's 30-day progress. Node.js standard library only (no npm packages),
SQLite database in one file, plain HTML/CSS/JS frontend in Arabic (RTL).

## Requirements

- Node.js **22.13 or newer** (uses the built-in `node:sqlite` module). `package.json` says `>=22.5`, but
  `node:sqlite` needs 22.13+ without a flag, so use 22.13+.
- Windows: no PowerShell is needed. Use the `.cmd` files in this folder.
- Production: HTTPS is terminated by a reverse proxy or hosting platform in front of the app (not by Node).

## Quick start on Windows

1. Install Node.js 22.13+ from nodejs.org (make sure `node` works in a new cmd window).
2. Double-click `start.cmd`. On the first run it creates `data\.secret` with a random `SESSION_SECRET`.
   The file is gitignored; keep it safe, and do not delete it (changing it signs everyone out).
3. Open `http://localhost:3000` in a browser.

The first time, create the director account (once):

```
set SEED_DIRECTOR_USER=your_username
set SEED_DIRECTOR_PASSWORD=at_least_10_characters
seed.cmd
```

Then sign in as that director and create halaqat, teachers, students and guardians from the admin screens.

## Files

| File | What it does |
| --- | --- |
| `start.cmd` | Starts the server on `PORT` (default 3000). Creates `data\.secret` on first run if `SESSION_SECRET` is not set. |
| `test.cmd` | Runs all tests (`node --test "tests/**/*.test.js"`). |
| `seed.cmd` | Creates the first director from `SEED_DIRECTOR_USER` and `SEED_DIRECTOR_PASSWORD`. Safe to re-run. |
| `backup.cmd` | Writes `backups\app-YYYY-MM-DD.db` (consistent copy via `VACUUM INTO`), keeps the newest 30. |
| `.env.example` | Names of all settings. Names only, no values. |
| `Dockerfile` | Container image for hosting. |
| `.github/workflows/ci.yml` | CI: tests on Ubuntu and Windows, Docker build (no push). |

## Configuration (environment variables)

| Name | Default | Notes |
| --- | --- | --- |
| `SESSION_SECRET` | from `data\.secret` (created by `start.cmd`) | Required, at least 32 characters. Must be set in containers and on servers. |
| `PORT` | `3000` | HTTP port. |
| `DB_PATH` | `data/app.db` | SQLite file. |
| `BACKUP_DIR` | `backups` | Where `backup.cmd` writes copies. |
| `TZ_NAME` | `Africa/Cairo` | Used for "today" and record dates. |
| `COOKIE_SECURE` | `0` | Set to `1` when served over HTTPS (cookie gets the `Secure` flag). |
| `HOST_ORIGIN` | empty | Public origin, for example `https://halaqa.example.com`. Requests from other origins are rejected when set. |
| `TRUST_PROXY` | `0` | Set to `1` only when a trusted reverse proxy sets client IP headers. |
| `SEED_DIRECTOR_USER` / `SEED_DIRECTOR_PASSWORD` | none | Only for `seed.cmd`. Never commit them. |

## Tests

`test.cmd` (or `npm test` on any OS). Tests use temporary databases and do not touch `data\`.

## Backups

Run `backup.cmd` once a day. To schedule it on Windows: Task Scheduler, Create Task, trigger daily,
action "Start a program", program `cmd.exe`, arguments `/c "C:\path\to\workspace\backup.cmd"`, and tick
"Run whether user is logged on or not". To restore, stop the server, copy a backup file over `data\app.db`,
and start the server again.

## Docker

```
docker build -t halaqa-tracker .
docker run -p 3000:3000 -e SESSION_SECRET=<at least 32 characters> -v halaqa-data:/app/data halaqa-tracker
```

The container runs as the non-root `node` user. Keep `/app/data` on a persistent volume.

## Known limitations

- The app has no TLS of its own. Put it behind HTTPS (reverse proxy or hosting platform) before real use.
- Hosting, domain, and the backup schedule are not chosen yet; nothing has been deployed.
- Backup file names use the UTC date, while record dates use Africa/Cairo.
