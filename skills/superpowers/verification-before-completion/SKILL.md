---
name: verification-before-completion
description: No success claim without fresh command output in the same reply.
source: distilled from the superpowers plugin (no license stated in its SKILL.md)
---
# Verification before completion
- Evidence before claims. "Should", "probably", "looks right" are not evidence.
- Name the command that proves the claim, run it, read the full output and the exit code.
- Tests pass: state the count and 0 failures from a run made now.
- Build passes: exit code 0 from a build run now. A linter run is not a build.
- Bug fixed: the original symptom no longer occurs in a run.
- Subagent or agent says "success": check the actual files or diff before trusting it.
- No command was run: write UNVERIFIED and name the command that would verify it.
- Check each requirement on the list; report gaps as gaps.
- Never write "Done" or "All good" before the evidence line.
