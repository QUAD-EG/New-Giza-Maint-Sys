---
name: deploy-checklist
description: Pre-deploy checks, rollout steps, and rollback triggers, written before shipping.
source: distilled from the engineering deploy-checklist skill (no license stated)
---
# Deploy checklist
- Before: tests green in CI on this exact commit; review approved; migrations tried on a copy; feature flags set; rollback plan written.
- Migrations: backward compatible first (add before remove); back up data before any destructive step.
- Deploy: staging first, smoke tests, then production (canary if available).
- After: watch error rate and latency for 15 minutes; check the key user flows.
- Write rollback triggers before deploying: error rate above X%, latency above X ms, a critical flow fails.
- No deploy was run by this runtime: write UNVERIFIED. Never claim it shipped.
- Name the owner and the notification list.
