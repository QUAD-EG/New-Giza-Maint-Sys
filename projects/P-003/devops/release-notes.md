# Release notes: Halaqa Tracker P-003

Status: prepared for review. Nothing has been deployed, published or released.

## Version
0.1.0 (from `workspace/package.json`). Not yet tagged.

## Changes in this release
- Staff login (teacher, director) with username and password; guardian login with mobile and a one-time code.
- Daily record per student and date: attendance, new and review memorization entries with Mushaf surah/ayah
  ranges, and a three-level rating (text plus symbol, not color only). Saves are idempotent (whole-record upsert).
- Teacher: halaqa daily roster and student form (edits allowed on the same Cairo date only).
- Guardian: linked students and their 30-day progress.
- Director: halaqat, teachers, students, guardians (code issue, rotate, disable) and monthly reports.
- Security: scrypt hashing, server-side sessions with 30-minute idle expiry, login lockout, role guards,
  CSP and other security headers, audit log kept 90 days.
- Operations: `start.cmd`, `test.cmd`, `seed.cmd`, `backup.cmd` (Windows, no PowerShell), Dockerfile, CI workflow,
  README and `.env.example`.
- Test status at preparation: `npm test` 43 pass, 0 fail (run on 2026-12-06 in the workspace).

## How to run
Windows: install Node.js 22.13+, double-click `workspace/start.cmd`. A random `SESSION_SECRET` is created in
`data\.secret` on first run. Create the first director once with `seed.cmd` (set `SEED_DIRECTOR_USER` and
`SEED_DIRECTOR_PASSWORD` in the cmd window first). Details in `workspace/README.md`.

Container: `docker build -t halaqa-tracker .`, then run with `SESSION_SECRET` and a volume on `/app/data`.

## Backup and rollback
- Backup: run `backup.cmd` daily (Task Scheduler). Copies go to `backups\app-YYYY-MM-DD.db`, newest 30 kept.
- Rollback of the app: stop the server, go back to the previous build or image, start it again. The database
  is not changed by a rollback unless a migration was applied; this release has one initial migration only.
- Rollback of data: stop the server, copy a backup file over `data\app.db`, start the server again.
- Any real deployment or rollback on a hosted environment needs the owner's approval first.

## Known issues and risks
- No TLS in the app. HTTPS must come from a reverse proxy or host (NFR-2). Set `COOKIE_SECURE=1` then.
- Hosting provider, domain and backup schedule are not chosen. Nothing is deployed.
- `package.json` says `node >=22.5`, but `node:sqlite` works without a flag only from 22.13. Docs say 22.13+.
  Owner or backend should align `engines` in a later change.
- Backup file names use the UTC date; record dates use Africa/Cairo.
- The `.cmd` files, Dockerfile and CI workflow were written and reviewed by hand in this sandbox (Linux, no
  Windows, no Docker). They have not been executed on Windows or built. Run `test.cmd` and `start.cmd` on the
  owner's machine once before real use.
- `qa/report.json` still shows 42/43. QA reports 43/43 after the backend fix; the current `npm test` run
  shows 43/43.
