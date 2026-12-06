---
name: accessibility-review
description: WCAG 2.1 AA checks for UI: contrast, keyboard, labels, focus, names, touch targets.
source: distilled from the design accessibility-review skill (no license stated)
---
# Accessibility review (WCAG 2.1 AA)
- Body text contrast at least 4.5:1; large text and UI controls at least 3:1.
- Every control works by keyboard, with a visible focus indicator and a logical tab order. Dialogs trap no focus.
- Every input has a visible label. Errors are named in text next to the field.
- Meaningful images get alt text; decorative images get empty alt.
- Semantic HTML first (button, a, label, table with headers). Use ARIA only when HTML cannot express it.
- Touch targets at least 44 x 44 CSS px.
- No auto-playing media. Time limits offer an extension.
- Respect reduced motion. Content still works at 200% zoom.
- Report each issue: element, WCAG criterion, severity, exact fix.
