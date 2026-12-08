# QUAD office

On Windows: double-click `start-office.vbs` in the company root. It uses `node-runtime\node.exe` (portable Node, git-ignored; copy it from the maint system folder), starts `office/server.js` hidden and opens the office in an Edge app window (Edge also has the Egyptian voices). Closing the window stops the server. Log: `%TEMP%\quad-office-launcher-8765.log`.
Elsewhere: `node office/server.js`, then open http://127.0.0.1:8765 (local only).

Tabs: pricing (company/pricing.json), 3D office (live status from projects/*/<agent>/stage.json), org chart, team chat, meeting room (browser speech-to-text, ar-EG).
Chat and meeting notes are stored in office/data/ (git-ignored). The office server passes owner chat messages to the agent and posts its summary back.

3D people: models in office/static/models come from the three.js examples (man = Ready Player Me avatar, woman = Michelle, animations from Soldier/Xbot, Mixamo rigs). Fine for this internal tool; check their licences before shipping them in a product for clients.

## Manager chat, meetings, web (this branch)
- Tab "شات المدير" (channel `manager`): plain-language chat. The manager answers on Haiku and may end its reply with an `actions` block; `office/manager.js` validates it and runs only whitelisted actions (create_project, create_meeting, assign_task, set_task_status, post_team, end_meeting). Writes stay in `office/data/` and `projects/`. Forbidden work (trading, gambling, riba, ...) is refused. A new project starts running by itself (see Pipeline below).
- Meetings are group chats (`meet-<id>` channels). Employees reply from one Claude call; "end meeting" makes the manager write minutes (summary, decisions, tasks with owner and date) into the meeting file and `office/data/manager-tasks.json`.
- All chats can use WebSearch/WebFetch (read-only). No Bash/Write; sending, publishing, money and accounts still need Amr's own words.
- Voice input: `static/voice.js` (Web Speech ar-EG, asks for the mic first, shows clear errors). Tests: `node --test office/test/manager.test.js` (Claude run is stubbed).

## Desktop UI and in-app sign-in (2026-12-08)
- The 3D office is always the background. Every section is a floating glass window (drag by the title bar, resize from the corner, "–" or Esc minimizes to the dock). Positions are remembered (localStorage `quad.win.v1`). Code: `static/desk.js`.
- One icon: the first run of `start-office.vbs` puts a "QUAD" shortcut (icon `static/quad.ico`) on the desktop.
- Claude sign-in: dock button "Claude" (green = signed in). `office/auth.js` runs `claude auth status` and `claude auth login`; `BROWSER` points at a shim that only records the sign-in URL, and the app opens it in its own popup window. The CLI's localhost callback finishes the login; pasting a code is the fallback. claude.ai cannot be embedded in an iframe, so the popup is the closest in-app option. No token is read or stored by the office.

## Pipeline runner and skills (2026-12-08)
- `office/pipeline.js` runs the 14 pipeline stages itself, one local `claude -p` per employee (Haiku, write access only inside `projects/<ID>/`; database, backend, frontend, qa and devops also get a Bash shell, never PowerShell, with push/curl/ssh/deploy/global-install denied), keeps `status.json`/`log.md` like the skill, retries a failed stage once, loops review/QA back to the developer (max 2), runs uiux ‖ architecture and sales ‖ account-manager in parallel, honours `skip_stages`, and posts progress to team chat. The server stays alive while a project runs and continues interrupted projects at the next start.
- Gates stop the run: quote, prototype, launch, invoice, anything an employee flags, review/QA still failing after 2 loops. Only the owner answers them: buttons in "في انتظارك"/projects, or his own typed `موافق P-001` / `ارفض P-001` / `عدل P-001: ...` in the manager chat (parsed by the server, never by a model; the manager has no approve action). Every decision is logged. Sending, publishing, money and accounts remain drafts.
- Forbidden work is screened at project creation and again at start.
- `office/skills.js`: manager action `install_skill` downloads one `SKILL.md` from GitHub (https, allowed hosts only) into `.claude/skills/<name>/`. Refuses overwrite, tool/hook permissions in the front matter, risky commands, forbidden topics. Every attempt is logged in `office/data/skill-installs.jsonl` (`GET /api/skills`) and posted to team chat; `remove_skill` removes only skills it installed.
- Tests: `node --test office/test/*.test.js` (Claude run stubbed). Not verified live: a real `claude` CLI run of the agents, that Claude Code finds a Bash on his Windows machine (it needs Git Bash; if missing, qa/devops will report UNVERIFIED), and that Claude Code in a project folder picks up office-installed skills (they are used by Claude sessions and the manager chat, which run from the company root).
