# QUAD office

On Windows: double-click `start-office.vbs` in the company root. It uses `node-runtime\node.exe` (portable Node, git-ignored; copy it from the maint system folder), starts `office/server.js` hidden and opens the office in an Edge app window (Edge also has the Egyptian voices). Closing the window stops the server. Log: `%TEMP%\quad-office-launcher-8765.log`.
Elsewhere: `node office/server.js` (or the older `python3 office/server.py`), then open http://127.0.0.1:8765 (local only).

Tabs: pricing (company/pricing.json), 3D office (live status from projects/*/<agent>/stage.json), org chart, team chat, meeting room (browser speech-to-text, ar-EG).
Chat and meeting notes are stored in office/data/ (git-ignored). /company passes owner chat messages to the agent and posts its summary back.

3D people: models in office/static/models come from the three.js examples (man = Ready Player Me avatar, woman = Michelle, animations from Soldier/Xbot, Mixamo rigs). Fine for this internal tool; check their licences before shipping them in a product for clients.
