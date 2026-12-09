---
name: python-fastapi
description: Checklist for Python FastAPI backends (typed, tested, SQLite or PostgreSQL). Use when arch.json.stack picks the web-py profile.
tags: ["python", "fastapi", "pydantic", "pytest", "backend"]
---
# Python + FastAPI backend

## Setup
- [ ] One Python version floor (e.g. 3.11) stated in README, Dockerfile and CI; pinned `requirements.txt` (or pyproject).
- [ ] Layout: `app/` (main.py, routers/, schemas.py, db.py, settings.py), `tests/`.
- [ ] Settings from env vars via pydantic-settings or `os.environ`, validated at startup; `.env.example` names only.
- [ ] Use a venv; never install globally.

## API
- [ ] Pydantic v2 models for every request and response; `response_model` on each route; `Field` constraints (length, ranges).
- [ ] Dependencies for auth and DB session; role checks on every protected route.
- [ ] Exception handlers map errors to the contract's shapes and status codes.
- [ ] `GET /api/health` returns 200 without auth.
- [ ] Parameterised SQL only (SQLAlchemy or sqlite3 placeholders); hash passwords (argon2/bcrypt).

## Tests
- [ ] `pytest` with `TestClient`; temp database per test; no network.
- [ ] Cases for every endpoint, every error status and each derived rule.
- [ ] Run `python -m pytest -q` for real; add `python -m mypy app` only if the stack lists mypy. Cannot run = UNVERIFIED.

## Ship
- [ ] `uvicorn app.main:app` entry in `.cmd` + `.sh` launchers and a Dockerfile; nothing needs PowerShell.
