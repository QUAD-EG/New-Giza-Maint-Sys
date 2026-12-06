# P-003 — Quran school memorization tracker (internal end-to-end test)

Internal test run requested by the owner (2026-12-06): no real client; nothing sent, published or spent. Gates are recorded as "internal test: continue per owner instruction" instead of client approval. Code agents run as general-purpose with Bash (Linux sandbox, no PowerShell) and the same model as their .claude/agents file.

2026-12-06T14:33:21Z | intake | done | brief ready, assumptions A1-A9 (internal test)
2026-12-06T14:33:55Z | finance:quote | done | needs_approval: 66,000 EGP (web-app-medium + RTL 10%); cost UNKNOWN. GATE: internal test, continued per owner instruction (not a client approval)
2026-12-06T14:34:45Z | orchestrator | done | needs_approval: 56-day plan ends 2027-01-31 vs 1-month ask. Internal test choice: option A (accept 2027-01-31), not a client decision
2026-12-06T14:35:42Z | requirements | done | spec: 9 stories, 14 FR, 10 NFR; open questions OQ-1..7 (internal test: continued)
2026-12-06T14:38:12Z | architecture | done | Node22 stdlib + node:sqlite, 33 endpoints, 10 ADRs
2026-12-06T14:38:12Z | uiux | done | needs_approval: prototype + UX-1..5. Internal test: proposed defaults accepted, continued
2026-12-06T14:39:16Z | database | done | 13 tables migration; idempotency check left to backend
2026-12-06T14:39:16Z | note | fallback | backend/frontend/qa/devops run as general-purpose (same model) with Bash: Linux sandbox has no PowerShell
2026-12-06T14:47:53Z | backend | done | all endpoints, 19/19 tests pass, migration idempotent
2026-12-06T14:55:50Z | frontend | done | public/ UI built; 38/38 Playwright smoke checks pass; npm test 19/19
2026-12-06T14:56:57Z | note | renamed | project id changed P-002 -> P-003 (P-002 is the dental clinic on the owner's PC)
2026-12-06T14:56:57Z | review | done | APPROVE: no critical/high, 4 low + 1 info (backend)
2026-12-06T15:00:47Z | qa | done | 43 tests: 42 pass, 1 fail (halaqa teacher_id accepts director) -> backend fix; 8 NFR items UNVERIFIED (no real users/browsers matrix)
2026-12-06T15:01:31Z | backend | done | QA fix loop 1: teacher_id must be role teacher; updateUser in tx; npm test 43/43
2026-12-06T15:03:26Z | devops | done | .cmd launchers (no PowerShell), Dockerfile, CI, README, release notes; npm test 43/43; not tested on Windows yet
2026-12-06T15:04:25Z | sales | needs_approval | 3 post drafts + 2 offers; NOT posted. Waits owner (social posting)
2026-12-06T15:04:25Z | account-manager | needs_approval | Meta campaign draft, budget A 2,100 / B 3,500 EGP; NOT spent. Waits owner (money)
2026-12-06T15:06:10Z | finance:invoice | needs_approval | invoice DRAFT 66,000 EGP, not sent; quote still unapproved
2026-12-06T15:06:10Z | monitoring | done | alerts (inactive), 10 incidents incl. gates passed in internal test, lessons.md
2026-12-06T15:07:22Z | qa | done | re-run after backend fix: 43/43 pass; 8 NFR items still UNVERIFIED
2026-12-06T15:35:04Z | owner-pc | verified | Windows (Node 26): npm test 43/43; seed.cmd + start.cmd run without PowerShell; /api/health ok; director login works in browser
