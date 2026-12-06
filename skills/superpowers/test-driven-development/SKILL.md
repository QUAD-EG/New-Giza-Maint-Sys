---
name: test-driven-development
description: Red, green, refactor. No production code without a failing test first.
source: distilled from the superpowers plugin (no license stated in its SKILL.md)
---
# TDD: red, green, refactor
- Write one small test for one behavior. Clear name. Real code; mock only what cannot run here.
- Run it. It must fail for the expected reason (feature missing), not a typo or import error.
- A test that passes at once proves nothing. Fix the test first.
- Write the least code that makes it pass. No extra options, no speculative features.
- Run the project's whole test command, not only your file. Output must be clean (no errors, no warnings).
- Refactor only while green: remove duplication, improve names. Add no behavior.
- Bug fix: write a test that reproduces the bug and fails first, then fix.
- Cover edge cases: empty input, missing fields, wrong types, boundary values, error paths.
- Code written before its test: delete it and start again.
- Report: tests written, what failed first, and the final test output.
