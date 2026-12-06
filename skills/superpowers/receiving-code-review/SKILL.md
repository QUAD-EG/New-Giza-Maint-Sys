---
name: receiving-code-review
description: Check review feedback against the real code before changing anything.
source: distilled from the superpowers plugin (no license stated in its SKILL.md)
---
# Receiving code review
- Read all feedback first. Restate each item in your own words.
- Unclear item: stop and ask before implementing anything that depends on it.
- Check each item against the code: is it correct here, does it break something, is there a reason for the current code?
- Valid item: fix it, one at a time, and test each fix.
- Wrong item: say why, citing the code or test that shows it. No defensiveness.
- Suggested feature with no caller in the codebase: remove it or skip it (YAGNI), and say so.
- Reply with the change made, not with praise.
- Order: blocking issues (security, data loss, crashes), then simple fixes, then refactors.
