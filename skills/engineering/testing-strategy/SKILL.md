---
name: testing-strategy
description: Choose test types by risk: many unit tests, some integration tests, few end-to-end tests.
source: distilled from the engineering testing-strategy skill (no license stated)
---
# Testing strategy
- Pyramid: many fast unit tests, some integration tests, few end-to-end tests.
- Test business-critical paths, error handling, edge cases, security boundaries, and data integrity.
- Skip trivial getters, framework code, and one-off scripts.
- API: unit-test the logic; integration-test the HTTP layer (status codes, JSON shape, errors).
- Data: test validation, transformations, and that a re-run is safe.
- Frontend: test state transitions (loading, empty, error, success) and keyboard use.
- Each test: one behavior, a clear name, real inputs, one specific expected value.
- Output: test plan with what to test, test type, target, example cases, and the coverage gaps.
