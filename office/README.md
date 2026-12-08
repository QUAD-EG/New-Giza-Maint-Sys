# QUAD office

On Windows: double-click `start-office.vbs` in the company root. It uses `node-runtime\node.exe` (portable Node, git-ignored; copy it from the maint system folder), starts `office/server.js` hidden and opens the office in an Edge app window (Edge also has the Egyptian voices). Closing the window stops the server. Log: `%TEMP%\quad-office-launcher-8765.log`.
Elsewhere: `node office/server.js`, then open http://127.0.0.1:8765 (local only).

Tabs: pricing (company/pricing.json), 3D office (live status from projects/*/<agent>/stage.json), org chart, team chat, meeting room (browser speech-to-text, ar-EG).
Chat and meeting notes are stored in office/data/ (git-ignored). /company passes owner chat messages to the agent and posts its summary back.

3D people: models in office/static/models come from the three.js examples (man = Ready Player Me avatar, woman = Michelle, animations from Soldier/Xbot, Mixamo rigs). Fine for this internal tool; check their licences before shipping them in a product for clients.

## Manager chat, meetings, web (this branch)
- Tab "شات المدير" (channel `manager`): plain-language chat. The manager answers on Haiku and may end its reply with an `actions` block; `office/manager.js` validates it and runs only whitelisted actions (create_project, create_meeting, assign_task, set_task_status, post_team, end_meeting). Writes stay in `office/data/` and `projects/`. Forbidden work (trading, gambling, riba, ...) is refused. A new project is only registered (`state: queued`); `/company` runs it.
- Meetings are group chats (`meet-<id>` channels). Employees reply from one Claude call; "end meeting" makes the manager write minutes (summary, decisions, tasks with owner and date) into the meeting file and `office/data/manager-tasks.json`.
- All chats can use WebSearch/WebFetch (read-only). No Bash/Write; sending, publishing, money and accounts still need Amr's own words.
- Voice input: `static/voice.js` (Web Speech ar-EG, asks for the mic first, shows clear errors). Tests: `node --test office/test/manager.test.js` (Claude run is stubbed).

## Desktop UI and in-app sign-in (2026-12-08)
- The 3D office is always the background. Every section is a floating glass window (drag by the title bar, resize from the corner, "–" or Esc minimizes to the dock). Positions are remembered (localStorage `quad.win.v1`). Code: `static/desk.js`.
- One icon: the first run of `start-office.vbs` puts a "QUAD" shortcut (icon `static/quad.ico`) on the desktop.
- Claude sign-in: dock button "Claude" (green = signed in). `office/auth.js` runs `claude auth status` and `claude auth login`; `BROWSER` points at a shim that only records the sign-in URL, and the app opens it in its own popup window. The CLI's localhost callback finishes the login; pasting a code is the fallback. claude.ai cannot be embedded in an iframe, so the popup is the closest in-app option. No token is read or stored by the office.
