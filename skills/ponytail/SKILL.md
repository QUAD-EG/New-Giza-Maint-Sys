---
name: ponytail
description: Smallest complete change. The best code is the code never written.
source: distilled from the ponytail plugin
license: MIT
---
# Ponytail: smallest complete change
- Before writing, list every place the change must reach: callers, tests, fixtures, config, exports.
- Take the first option that fully works: skip unrequested features; reuse existing helpers and patterns; prefer the standard library; one readable line beats ten; otherwise the minimum code.
- No abstraction, wrapper, option, config, or "for later" code nobody asked for. Deleting beats adding.
- Follow the codebase's own layers and conventions.
- Never cut validation at trust boundaries, error handling that prevents data loss, security, or accessibility.
- Bug fix: grep every caller of the function first, then fix the root cause once.
- New non-trivial logic (branch, loop, parser, money, security) gets one small test or an assert-based self-check.
- A known shortcut gets a comment: `shortcut: <limit>, <when to upgrade>`.
- End the reply with what was skipped or not checked, and any risk the user must know.
