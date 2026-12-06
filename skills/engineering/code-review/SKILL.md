---
name: code-review
description: Review a diff for correctness, security, performance, and maintainability.
source: distilled from the engineering code-review skill (no license stated)
---
# Code review
- Correctness: edge cases (empty, null, zero, overflow), off-by-one, error propagation, races, type mismatches.
- Security: injection (SQL, shell, HTML), missing authorization checks, hardcoded secrets, unsafe deserialization, path traversal, SSRF.
- Performance: N+1 queries, unbounded loops or queries, quadratic work on hot paths, resource leaks.
- Maintainability: unclear names, duplication, functions with several jobs, no test for new logic.
- Report each finding as: file, line, issue, severity (critical, high, medium, low), concrete fix.
- Any critical or high security finding means REQUEST_CHANGES.
- Name what is good in one line. Do not pad.
- Do not rewrite the feature during review; give the fix.
