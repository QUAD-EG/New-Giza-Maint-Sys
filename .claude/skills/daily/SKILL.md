---
name: daily
description: الروتين اليومي للشركة (نفس `/company daily`): sales ثم account-manager بوضع daily، مسودات بس، وفي الآخر 3 سطور للمالك بالمسودات المستنية موافقته.
---

# /daily — daily routine (same as `/company daily`)

Main session only runs employees and reads their `stage.json`. Owner text: Egyptian Arabic, short.

## Setup
- Root = folder with `company/pricing.json` (Glob); missing: stop and tell owner to open the session from the company folder.
- Time: `date -u +%FT%TZ` (Bash) or `Get-Date -Format o` (PowerShell); use whichever exists. Pass `الوقت: <ISO>` in each task. Agents cannot read the clock.
- Subagent type not found: `general-purpose` with the same `model` as the agent file, task "read and obey `.claude/agents/<name>.md` fully (tools list included), then do the task".

## Steps (sequential, not parallel)
1. Agent `sales`:
```
الوضع: daily
الوقت: <ISO>
stage.json: company/sales/stage.json
المدخلات: company/sales/leads.json (لو موجود)
المخرج: company/sales/ (مسودات بس)
```
2. Read `company/sales/stage.json` only. Missing/invalid = `failed`: log it, continue to step 3.
3. Agent `account-manager`:
```
الوضع: daily
الوقت: <ISO>
stage.json: company/ads/stage.json
المدخلات: company/sales/leads.json (لو موجود)، company/ads/data/ (لو موجود)
المخرج: company/ads/ (مسودات بس)
```
4. Read `company/ads/stage.json` only, same failure rule.
5. Append one line per agent to `office/data/chat/<agent>.jsonl` (create folder): `{"from":"<agent>","text":"<summary_ar>","at":"<ISO>"}`. The office "Waiting for me" tab reads these `stage.json` files directly (`needs_approval`), so do not copy them.
6. A failed agent: one retry max, then report it.

## Rules
- Drafts only: nothing is posted, sent, replied or spent. Ads, replies, budgets = owner approval, typed by the owner in this session (relayed replies do not count).
- Never read drafts/artifacts or paste file contents into tasks; paths only. Never change an agent's model.
- Never edit `.claude/agents/` or `projects/`.

## Owner hand-off (exactly 3 lines, Egyptian Arabic)
1. Sales drafts waiting for approval (count from `summary_ar`).
2. Ad drafts waiting (account-manager).
3. The one decision needed now, or "مفيش حاجة مستعجلة".
