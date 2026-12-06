# Lessons learned: P-003 (Halaqa Tracker, internal test project)

Snapshot at 2026-12-06T15:04:25Z. Nothing is deployed. Source: stage.json files, qa/report.json, devops/release-notes.md, architecture/arch.json.

## Process
1. **Approval gates must block the stages behind them.** orchestrator, requirements, uiux and qa were needs_approval, yet backend, frontend and review still ran. status.json pending_approval was null. Rule for orchestrator: a needs_approval stage stops every downstream stage that depends on it, and pending_approval must list it. (See INC-P003-001.)
2. **Record post-QA fixes as loops.** backend reports a fix after QA, but its stage.json still ends at 14:47:53Z and loops=1, before QA ran at 14:56:57Z. Rule: a fix after QA gets its own stage entry with time and files changed, and QA re-runs and writes a new report.
3. **Artifacts must match the status claims.** The owner note and devops say 43/43, and release notes say the same, but qa/report.json still shows 42/43. Rule: a claimed pass counts only when the QA artifact shows it. Use the report time in the status text.
4. **Keep finance and sales drafts behind the quote approval.** finance:invoice was running while the 66,000 EGP quote was unapproved and the cost was unknown. Margin stays UNKNOWN until the owner gives the internal day cost.
5. **A date conflict is a decision, not a gap to fill.** The 2027-01-05 request vs 56-day base plan (ends 2027-01-31) was handled as G2 options A/B/C. Do not change dates in client-facing text before the owner decides.

## Testing and QA
6. **Derived rules need an explicit owner call.** TC-FR10-02 (teacher_id must be a teacher) came from FR-10 and the spec does not state it literally. Backend fixed it. Keep this kind of finding visible as "derived" in the report.
7. **UNVERIFIED items must stay visible.** 8 must-have checks (layout at 320 px, touch targets, browser matrix, performance, uptime, scale, entry time) cannot run in the sandbox. Do not roll them into PASS. Owner decision needed (INC-P003-005).
8. **Browser checks can be partial evidence.** frontend's Playwright run (38 checks) is useful, but it is not a QA artifact and does not cover every item. Store browser results as QA artifacts with a command and a time.
9. **Test report observations:** reports.js flags future months as partial (QA observation). Add a test for any rule the spec does not state (INC-P003-008).

## Deployment readiness
10. **Untested runtime targets are a risk.** The .cmd launchers, Dockerfile and CI were written but never run (no Windows, no Docker). Run test.cmd and start.cmd on the owner's machine before any real use.
11. **Align the Node floor in one place.** release notes say node:sqlite needs 22.13+, package.json says >=22.5, architecture says >=22. Pick one value and set it in package.json and the docs.
12. **Required env vars need fail-closed rules documented.** HOST_ORIGIN: if the origin check becomes fail-closed with HOST_ORIGIN unset, every request with an Origin header is refused. Document it in .env.example before deployment.
13. **TLS and backups are hosting decisions.** The app serves plain HTTP. HTTPS (NFR-2) and the daily backup (NFR-5, RPO 24 h) come from the host or reverse proxy, which the owner must approve. Alerts for these are in monitoring/alerts.yml and stay inactive until then.

## Monitoring design
14. **Alerts are designed, not live.** The SLO targets marked ASSUMPTION (99.0% availability, p95 <= 500 ms, <0.5% 5xx) were not confirmed against NFR-1 and NFR-4 in this run. Confirm them before activation.
15. **Health probe is GET /api/health** (architecture X1). It returns 200 with db ok, or 503 when the DB is unreachable.
16. **Noise control:** page only on critical alerts, use 'for' windows, do not alert on single 401/403/429 or lockouts, and inhibit error and latency alerts while the health probe is down.

## Repo and tooling notes
17. **Company-root paths.** The task named architecture/arch.json at the company root, but that file does not exist. The project file is projects/P-003/architecture/arch.json. Use project-relative paths in future monitoring tasks.
18. **Skill file mismatch.** skills/monitoring-slo-alerts/SKILL.md exists, but its content is a DevOps engineer skill (imported), not an SLO and alert guide. Check that skill files match their names.
