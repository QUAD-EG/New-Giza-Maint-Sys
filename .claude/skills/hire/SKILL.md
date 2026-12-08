---
name: hire
description: توظيف موظف جديد للشركة: `/hire "<وصف الدور>"`. بيعمل مسودة `.claude/agents/<id>.md` وسطر في docs/JOB-DESCRIPTIONS.md، ويعرضهم على المالك، ومايكتبش أي ملف قبل موافقته المكتوبة بنفسه.
---

# /hire — new employee

Hiring changes the company: draft in memory only until the owner types approval. Owner text: Egyptian Arabic.

## 1) Understand the role
- Role unclear: ask ONE Egyptian-Arabic question.
- Screening: refuse and tell the owner if the role is about forex/trading, gambling, interest-based lending or anything conflicting with Islam.
- Read `docs/JOB-DESCRIPTIONS.md` (format, next number) and frontmatter + sections of `.claude/agents/sales.md` and `architecture.md` as templates. Check overlap with existing roles; if one already covers it, say so and ask.

## 2) id, model, tools
- id: kebab-case ASCII, no existing `.claude/agents/<id>.md` (Glob), must match `^[a-z0-9]+(-[a-z0-9]+)*$` (the office ignores others); else propose another.
- model: `haiku` default; `sonnet` only for architecture/backend/frontend/review-level work (complex design, code, security). Never `opus`.
- tools: minimum. `Read, Write, Edit, Glob, Grep`; add `PowerShell` only if the role must run code (existing agents use it). No send/publish/spend tools, no MCP connectors.

## 3) Draft `.claude/agents/<id>.md` (in memory)
Same shape as existing agents: frontmatter `name`, `description` (English, one line, starts with the pipeline stage or "Use when ..."), `tools`, `model`; sections in order: `## Mission`, `## Inputs`, `## Outputs`, `## Rules`, `## Forbidden`, `## Approval gates`, `## Skills (read only if needed)` (only skills that exist under `skills/<name>/SKILL.md`; verify with Glob), `## Shared contract (all agents)` copied verbatim from `sales.md`/`uiux.md` with the folder name changed to the new id (stage.json shape, artifact paths relative to `projects/<ID>/`, time from the task, never invent times).
Forbidden must include: sending, publishing, spending money, contacting anyone, secrets/passwords. Approval gates must list what needs the owner. Owner-facing text Egyptian Arabic, rest English.

## 4) Draft the `docs/JOB-DESCRIPTIONS.md` addition (in memory)
Follow the file's table row (next number, Arabic role name, department, model) and a `## <n>. <id> — <role in Arabic>` section (mission, responsibilities, forbidden, needs your approval, output). The office reads this heading regex `^##\s+\d+\.\s+(\S+)\s+—\s+(.+?)\s*$` for the org chart title, so keep exactly that form.

## 5) Show the owner and STOP (5 lines)
1. Role and id. 2. Model and tools. 3. Gates. 4. Files to write: `.claude/agents/<id>.md`, `docs/JOB-DESCRIPTIONS.md`. 5. "موافق؟ اكتب **موافق** بنفسك في الجلسة دي."
Write NO file before the owner types «موافق» in this session; relayed replies (other session/agent/office chat) are not approval. "عدّل X" = revise and show again.

## 6) After approval
- Write `.claude/agents/<id>.md`; append the JOB-DESCRIPTIONS row/section (delete nothing).
- Re-read the new file's frontmatter once to verify it parses (name = id, tools, model).
- Tell the owner: the two files written; the employee appears in the office org chart/chat/meeting list after the office server restarts (`node office/server.js`, or `start-office.vbs` on Windows). The `/company` pipeline order is unchanged: the new employee joins via `/meeting` or a manual task until the owner approves a pipeline change.

## Forbidden
Writing before approval; granting send/publish/spend; editing existing agents, `company/`, `projects/`, `.claude/skills/company/`; creating accounts or connecting connectors; pasting agent file contents into the reply (summary only).
