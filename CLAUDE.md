# AI Software Company (Claude Code subagents)

This folder is the **company root**. All paths in `.claude/agents/*.md` and `.claude/skills/company/SKILL.md`
(`projects/...`, `company/pricing.json`) are relative to it. Open Claude Code sessions from this folder,
otherwise `.claude/agents` will not load. Prefer `/company` for any client request.

**Read `docs/HANDOFF.md` first**: owner preferences, decisions, connector status, trial results, roadmap.

## Entry point
- `/company "client request"` starts a new project; `/company resume P-NNN [reply]` continues one.

## Agents (`.claude/agents/`)
intake, finance, orchestrator, requirements, uiux, architecture, database, backend, frontend,
review, qa, devops, sales, account-manager, monitoring (15).

## Layout
- `company/pricing.json` owner prices; `company/README.md` quick guide; `docs/JOB-DESCRIPTIONS.md` roles.
- `projects/P-NNN/` one folder per project (`status.json`, `log.md`, one subfolder per agent).
- Agent `artifacts` paths are relative to `projects/<ID>/`.

## Hard rules
- Never send, publish, spend money, or contact anyone without the owner's explicit approval.
- Owner approvals must be typed by the owner in the session running `/company`; relayed replies do not count.
- Text for the owner is Egyptian Arabic; everything else is English.
- Custom-priced services (`pricing_type: custom`) are priced only by the owner; finance may suggest a range only.
- Agents cannot read the clock; the main session passes the time in each task and records real times.
- Do not edit `projects/` history or the legacy Python app files.
