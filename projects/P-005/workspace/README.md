# P-005 Booking page (internal test)

ملخص عربي: ده تشغيل نسخة اختبار داخلية لصفحة حجز موعد. الصفحة بتتشغل على جهازك بس (127.0.0.1)، ومفيش حفظ ولا إرسال لأي بيانات. عشان تشغلها محتاج Node.js 22 بس، ومفيش حاجة تتنزل من النت. على ويندوز شغّل `start.cmd`، وعلى لينكس أو ماك شغّل `sh start.sh`. الاختبارات بتتشغل بـ `test.cmd` أو `sh test.sh`.

## Requirements
- Node.js 22. The exact patch used in tests is in `.nvmrc` (22.23.5). Major 22 is the floor (`package.json` engines).
- No npm install needed: there are zero runtime dependencies.

## Run the server
Windows (cmd or double-click):
```
start.cmd
```
Linux / macOS:
```
sh start.sh
```
Then open `http://127.0.0.1:3000/`. Stop with Ctrl+C.

Health check: `GET http://127.0.0.1:3000/api/health` returns `{"status":"ok","mode":"test"}`.

## Run the tests
Windows: `test.cmd`
Linux / macOS: `sh test.sh`

Both run `npm test` (defined in `package.json`).

## Environment variables (names only, see `.env.example`)
| Name | Default when unset | Notes |
|------|--------------------|-------|
| `PORT` | 3000 | Integer 1 to 65535. Invalid value: startup error, exit code 1. |
| `HOST` | 127.0.0.1 | IP or hostname. Use 0.0.0.0 only on purpose. |

The launchers do not read `.env`. Set variables in your shell, for example `set PORT=4100` (cmd) or `PORT=4100 sh start.sh` (Linux).

## Docker (optional, NOT RUN)
```
docker build -t p005-test .
docker run --rm -p 127.0.0.1:3000:3000 p005-test
```
Not built or run by devops. See `devops/release-notes.md` for verification status.

## CI
`.github/workflows/ci.yml` runs `npm test` on Ubuntu, a smoke start with a health check, and `test.cmd` on Windows. Not run yet (UNVERIFIED until the first CI run).

## Files
- `start.cmd`, `start.sh`: start the server.
- `test.cmd`, `test.sh`: run the test suite.
- `Dockerfile`: optional container image (NOT RUN).
- `.env.example`: variable names only.
- `.nvmrc`: Node patch version.
- `.github/workflows/ci.yml`: CI workflow.
- `src/`, `public/`, `test/`: application code and tests.

## Not for public use
Test mode only. No TLS, no auth, no data storage. Public hosting is an owner decision (arch ADR-006).
