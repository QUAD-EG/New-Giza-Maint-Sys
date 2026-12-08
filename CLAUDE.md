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

## Owner working rules (standing, from project settings)
- The owner does **no manual steps** (no commands, no PowerShell, no pasting). Solve everything yourself; never hand back chores.
- Finish every ask **100%** without returning questions. Ask only for money, publishing/sending, or custom pricing.
- The company app must be **fully self-sufficient on any PC** (laptop or other): every fix must work from the app itself, nothing outside it.
- After every change, a **separate fresh test agent** (not the code's author) must test the changed part end to end; fix what it finds.
- After any test on the laptop, **close the app** (window close ends server, port, tunnel, session). Laptop control: browser only.
- Deliver via branch + PR with a short Arabic summary, then **merge PRs yourself** (owner will not; merging our own repo PRs is not publishing to clients/social). Never commit to main directly.
- Models: **Haiku** for routine roles (all agents are currently pinned to haiku); **Sonnet** allowed only for architecture, backend, frontend, review. Never upgrade on your own.
- Save tokens: read `stage.json` summaries, pass paths not contents, keep one active thread, no test/demo projects unless asked.
- Replies to the owner: Egyptian Arabic, short. Code/files/artifacts: English. No trading/forex, nothing against Islam.

## Hard rules
- Never send, publish, spend money, or contact anyone without the owner's explicit approval.
- Owner approvals must be given by the owner with the buttons in the office Projects page (or typed in the office chat); relayed replies do not count.
- Text for the owner is Egyptian Arabic; everything else is English.
- Custom-priced services (`pricing_type: custom`) are priced only by the owner; finance may suggest a range only.
- Agents cannot read the clock; the main session passes the time in each task and records real times.
- Do not edit `projects/` history or the legacy Python app files.
