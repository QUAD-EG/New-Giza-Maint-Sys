---
name: typescript-node-backend
description: Checklist for TypeScript on Node.js backends (Fastify or Express) used by web-app, e-commerce, ERP and SaaS projects. Use when arch.json.stack picks the web-ts profile.
tags: ["typescript", "node", "fastify", "express", "backend", "types"]
---
# TypeScript + Node.js backend (Fastify or Express)

## Setup
- [ ] One Node version floor (`engines` in package.json = arch.json = Dockerfile = CI).
- [ ] `tsconfig.json`: `strict: true`, `noUncheckedIndexedAccess`, `outDir: dist`; `src/` and `tests/` separate.
- [ ] Scripts: `build` (`tsc`), `typecheck` (`tsc --noEmit`), `test`, `start`; `npm test` must run without a build step you forgot.
- [ ] Config only from env vars, validated once at startup (fail fast); `.env.example` has names only.

## API
- [ ] One route file per module; schema validation on every body, query and param (Fastify JSON schema or zod for Express).
- [ ] Error handler returns the contract's error shape and status codes; never leak stack traces.
- [ ] `GET /api/health` returns 200 with no auth and no secrets.
- [ ] Auth middleware on every protected route; passwords hashed (argon2 or scrypt), parameterised queries only.
- [ ] Origin/CORS locked to known origins; rate-limit login.

## Tests
- [ ] Test the app object in-process (`fastify.inject` / supertest), no fixed ports.
- [ ] A test for every contract endpoint, every error status and every derived rule.
- [ ] Report real counts from `npx tsc --noEmit` and `npm test`; if they cannot run, say UNVERIFIED.

## Ship
- [ ] `.cmd` + `.sh` launchers and a Dockerfile (multi-stage: build, then run `dist/`), no PowerShell needed.
