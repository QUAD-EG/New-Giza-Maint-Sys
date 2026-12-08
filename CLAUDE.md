# AI Software Company (Claude Code subagents)

This folder is the **company root**. All paths in `.claude/agents/*.md`
(`projects/...`, `company/pricing.json`) are relative to it. Open Claude Code sessions from this folder,
otherwise `.claude/agents` will not load. Everything runs from the office app (office/); there are no slash commands.

**Read `docs/HANDOFF.md` first**: owner preferences, decisions, connector status, trial results, roadmap.

## Entry point
- Open the office (start-office.vbs). Projects, approvals, meetings, daily routine and reports all run from its UI (office/pipeline.js).

## Agents (`.claude/agents/`)
intake, finance, orchestrator, requirements, uiux, architecture, database, backend, frontend,
review, qa, devops, sales, account-manager, monitoring (15).

## Layout
- `company/pricing.json` owner prices; `company/README.md` quick guide; `docs/JOB-DESCRIPTIONS.md` roles.
- `projects/P-NNN/` one folder per project (`status.json`, `log.md`, one subfolder per agent).
- Agent `artifacts` paths are relative to `projects/<ID>/`.

## Hard rules
- Never send, publish, spend money, or contact anyone without the owner's explicit approval.
- Owner approvals must be given by the owner with the buttons in the office Projects page (or typed in the office chat); relayed replies do not count.
- Text for the owner is Egyptian Arabic; everything else is English.
- Custom-priced services (`pricing_type: custom`) are priced only by the owner; finance may suggest a range only.
- Agents cannot read the clock; the main session passes the time in each task and records real times.
- Do not edit `projects/` history or the legacy Python app files.
