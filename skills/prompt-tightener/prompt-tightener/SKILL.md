---
name: prompt-tightener
description: Keep prompts short, stable, and non-repetitive. Measure before and after.
source: distilled from the prompt-tightener plugin (no license stated in its SKILL.md)
---
# Prompt tightener: rules for our prompt builder
- Stable content first (role rules, skill notes, output contract); variable data last, so the model's prompt cache can reuse the prefix.
- Say what to do and why in one clause. No shouting (IMPORTANT, MUST, NEVER in caps), no "please", no persona openers.
- Each instruction appears once. Remove repeated sentences and duplicate output contracts.
- Keep template variables, JSON keys, and output tags exactly as the parser expects.
- Send data as compact JSON (no indentation). Truncate long text at a line or sentence boundary and mark it with "...".
- State the output shape once, with the exact keys.
- Use one short example only when the format is hard to describe in words.
- Measure character counts per role before and after. Test on real inputs before replacing a prompt.
