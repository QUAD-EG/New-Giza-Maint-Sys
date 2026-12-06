---
name: writing-plans
description: Turn a spec into small, ordered, testable tasks with exact files and names.
source: distilled from the superpowers plugin (no license stated in its SKILL.md)
---
# Writing plans
- Start from the spec. Map each requirement to a task; list any gap.
- Map files first: path to create or modify, and one responsibility per file.
- Keep tasks small. Each ends with an independently testable result.
- Each task lists: files, interfaces (exact names and signatures), the test that proves it, and the command with its expected output.
- Copy values exactly from the spec. Never write "TBD", "handle edge cases", or "add validation" without saying what.
- Order by dependency. Mark what can run in parallel.
- Check that names and types match across tasks.
- Keep the plan shorter than the code it describes.
- Mark irreversible or costly steps for approval.
