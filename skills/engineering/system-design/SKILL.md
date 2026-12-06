---
name: system-design
description: Design components, data, APIs, and failure handling with explicit trade-offs.
source: distilled from the engineering system-design skill (no license stated)
---
# System design
- Requirements first: functional needs, scale and latency targets, availability, constraints.
- Components and data flow: for each component, its job, what it stores, what it calls.
- API contracts: method, path, request, response, error codes, auth.
- Data model: entities, keys, relations; say what must be unique or required.
- Failure handling: timeouts, retries with a limit, idempotency keys, partial failure.
- Scale: name the first bottleneck; caching only with an invalidation rule.
- Name each trade-off and what to revisit as load grows.
- Keep the design as small as the requirements allow.
