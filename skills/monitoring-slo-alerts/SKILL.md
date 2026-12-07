---
name: monitoring-slo-alerts
description: Design SLOs, alert rules, incident tickets and lessons for a delivered project. Design only; nothing is deployed or activated.
---

# SLOs and alerts (monitoring agent)

Inputs: `devops/release-notes.md`, `qa/report.json`, `architecture/arch.json`, all `stage.json`. Read only those.

## SLOs
- Derive targets from the spec NFRs (availability, p95 latency, error rate). A target not in the spec is marked `ASSUMPTION` and listed for owner confirmation; never present it as agreed.
- Typical small-app defaults to propose: availability 99.0%, p95 <= 500 ms, 5xx < 0.5%. Add the error budget (e.g. 99.0% = ~7.2 h/month).
- Health probe: the endpoint named in architecture (e.g. `GET /api/health`); 200 = ok, 503 = dependency down.

## Alerts (`monitoring/alerts.yml`, all `active: false` until the owner approves hosting)
- Each alert: name, condition, `for` window, severity (critical pages; warning tickets), runbook line, owner agent.
- Page only on critical (health down, 5xx burn, DB unreachable, backup missed). Do not alert on single 401/403/429 or lockouts. Inhibit error/latency alerts while the health probe is down.
- Needs hosting decisions (TLS, backups, uptime monitor): mark `needs_approval`, never set up or buy anything.

## Incidents and lessons
- `monitoring/incidents.json`: one entry per real problem found in stage.json failures, QA/review findings, delays, gates, UNVERIFIED items; each with owner agent. Empty list if none; never invent.
- `monitoring/lessons.md`: process lessons (gates blocking downstream, claimed vs verified results, untested runtime targets, config consistency), short numbered list.
- Any rollback or automatic fix = `needs_approval`; never perform it.
