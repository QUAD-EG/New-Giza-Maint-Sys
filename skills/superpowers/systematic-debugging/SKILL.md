---
name: systematic-debugging
description: Find the root cause before changing code. Reproduce, isolate, one hypothesis at a time.
source: distilled from the superpowers systematic-debugging and engineering debug skills (no license stated)
---
# Systematic debugging
- Read the full error and stack trace. Quote file, line, and error text exactly.
- Reproduce first. If it does not reproduce reliably, gather more data; do not guess.
- Check what changed recently: diffs, dependencies, config, environment.
- Trace the bad value backward to where it starts. Fix the source, not the symptom.
- Compare with similar working code in the same codebase; list every difference.
- State one hypothesis: "X causes Y because Z". Test it with the smallest possible change.
- One fix at a time. No bundled refactors.
- Add a failing test that reproduces the bug before the fix; confirm it passes after.
- After 3 failed fixes, stop and question the design instead of trying a fourth.
- Report: symptom, root cause, fix, regression test.
