# Release notes: P-005 booking page, version 0.1.0 (internal test)

## ملخص عربي
- الإصدار 0.1.0 نسخة اختبار داخلية فقط. ما اتنشرش على أي سيرفر، ومفيش نشر ولا rollback اتعمل.
- الملفات جاهزة: مشغّلات تشغيل واختبار لويندوز ولينكس بدون PowerShell، وCI، وDockerfile، وREADME.
- اتعمل فحص للملفات بالقراءة بس. مفيش أي اختبار أو تشغيل اتعمل في البيئة دي، فكل حاجة تشغيلية لسه NOT RUN.
- محتاج قرارك في: الاستضافة العامة وTLS (D-1)، وصيغة رقم الهاتف في النتيجة (F-3)، ونص الرسائل العربي (D-2).

---

## Version
- Version: 0.1.0 (`workspace/package.json`), name `p-005-booking-page`, private, no runtime dependencies.
- Mode: test (internal). Nothing is stored or sent (arch ADR-002, FR-9, NFR-4).

## What is included
- `src/server.js`, `src/config.js`: node:http static server, `GET /api/health`, JSON error shape (arch API-1 to API-6).
- `public/index.html`, `public/styles.css`, `public/app.js`, `public/validate.js`: RTL Arabic booking-request page, CC-1 validation.
- `test/`: `config.test.js`, `server.test.js`, `validate.test.js`, `fixtures/booking.json` (fake, `test_data: true`).
- Launchers: `start.cmd`, `test.cmd` (Windows), `start.sh`, `test.sh` (Linux/macOS). No PowerShell needed.
- `.nvmrc` (22.23.5), `.env.example` (names only), `Dockerfile` (optional), `.github/workflows/ci.yml`, `README.md`.

## How to run
Windows (cmd):
```
cd workspace
start.cmd
test.cmd
```
Linux / macOS:
```
cd workspace
sh start.sh
sh test.sh
```
Open `http://127.0.0.1:3000/`. Health: `GET /api/health` returns `{"status":"ok","mode":"test"}`.
Docker (optional, NOT RUN): `docker build -t p005-test .` then `docker run --rm -p 127.0.0.1:3000:3000 p005-test`.

## Environment variables
| Name | Required | When unset | Invalid value |
|------|----------|------------|---------------|
| PORT | no | 3000 | Startup error, message without the value, exit code 1 |
| HOST | no | 127.0.0.1 | Startup error, exit code 1 |

No secrets. No variable is read from a file: launchers do not load `.env`.

## Runtime version floor
- One floor: Node.js major 22. `package.json` engines.node = "22"; arch.json runtime_version = "22" (ADR-007).
- Exact patch in `workspace/.nvmrc` = 22.23.5. Source: main-session task ("exact Node version actually used in tests"). devops did not run Node, so this patch is UNVERIFIED by devops.
- `package.json` was NOT changed by devops (owned by backend).

## Rollback steps (local test only, no approval needed for local stop)
1. Stop the running server (Ctrl+C, or stop the container if Docker is used).
2. Restore the previous `workspace/` version from the project copy or version control.
3. Run `test.cmd` or `sh test.sh` to confirm the previous version passes.
4. No data rollback: no data is stored (ADR-002).
- Any real deployment or rollback to a shared or public host: needs_approval from the owner. None was performed.

## Hosting, TLS, backup (owner decisions)
- D-1: public or shared hosting and TLS. Not chosen (ADR-006). TLS is required off localhost (arch security.transport).
- Backup: not applicable, no data is stored.
- Paid or third-party host: needs owner approval.

## Known issues
1. Phone value in the result is open (F-3). arch AA-4 says normalised (separators removed). `public/validate.js` comment and the design say trimmed as entered. `test/validate.test.js` has a `todo` test expecting `+201000000000`. The todo does not fail the suite, so this stays open.
2. `public/validate.js` lines 56-57 comment refers to `stage.json approval_reason`. This is a stale comment, not a behaviour issue. Frontend to clean up.
3. Name rule rejects apostrophes and symbols (fixture `invalid-name-chars-apostrophe`). Owner to confirm (R-2, A-6).
4. RTL display of phone digits is UNVERIFIED until a browser check (R-1, AC-4.2).
5. Arabic message wording not approved (D-2, AA-8). Numeric NFR defaults not confirmed (D-3). Mobile layout not designed (D-4).
6. `.sh` launchers: devops could not set the executable bit (no shell). Use `sh start.sh` / `sh test.sh`, or run `chmod +x` once.
7. `test` script in `package.json` lists the three test files explicitly. A new test file must be added there.
8. `.github/workflows/ci.yml` assumes `workspace/` is the repository root or that GitHub reads this `.github` folder (UNVERIFIED).
9. Dockerfile base tag `node:22.23.5-alpine` is UNVERIFIED (tag existence not checked). The image sets `HOST=0.0.0.0` so the port is reachable; publish it on loopback only.
10. QA input `projects/P-005/qa/report.json` was not found. No QA counts are quoted here. QA has not signed off in the files available to devops.

## Verified vs not verified

Verified (read-only review, no execution):
- Files read: `architecture/arch.json`, `workspace/package.json`, `.nvmrc` (was `22`, now `22.23.5`), `src/server.js`, `src/config.js`, `test/server.test.js`, `test/config.test.js`, `test/validate.test.js`, `test/fixtures/booking.json`, `public/index.html`, `public/validate.js`, `public/app.js`, `public/styles.css`.
- Test files named in `package.json` `test` script exist: config, server, validate.
- Fixture exists, `test_data: true` on file and on every case.
- `index.html` loads `/validate.js` before `/app.js` and has no inline script or style attributes.
- Route list in `src/server.js` matches arch API-1 to API-5.

Not verified (NOT RUN):
- `npm test` / `node --test` (no shell in this environment).
- `start.cmd`, `test.cmd`, `start.sh`, `test.sh`: not executed. Windows behaviour not seen.
- Server start and `GET /api/health`: not run.
- Docker build and run: NOT RUN.
- GitHub Actions CI: NOT RUN.
- Node 22.23.5 availability and use in tests: not verified by devops.
- QA results: no `qa/report.json` available.
- Browser checks (RTL, a11y, network capture): not run.
