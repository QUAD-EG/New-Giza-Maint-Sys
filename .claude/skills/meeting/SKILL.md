---
name: meeting
description: اجتماع فريق قصير: `/meeting "<الموضوع>" [agent1 agent2 ...]`. الموظفين بيردوا برأيهم في جولة واحدة بالتوازي، والـ orchestrator بيطلع القرارات والمهام، والمحضر بيتسجل في office/data/meetings/ عشان المكتب 3D يعرضه.
---

# /meeting — short team meeting

Usage: `/meeting "<topic>" [agent ids]`. `orchestrator` always attends as facilitator. Owner text: Egyptian Arabic.

## 1) Attendees
- Given ids: each must exist as `.claude/agents/<id>.md` (Glob); unknown id: tell owner, ask to fix, never guess.
- No ids: pick 3-5 relevant employees from agent frontmatter `description`. Add `orchestrator` if absent.
- Topic mentions a project (P-007): pass the path `projects/P-007/` only; never read artifacts.
- Topic about money/publishing/forex/gambling/riba: allowed as discussion, but outcomes are proposals only.

## 2) Time
`date -u +%FT%TZ` (or `Get-Date -Format o`) for `at`; `date -u +%Y%m%dT%H%M%SZ` for the file stamp `<ts>`.

## 3) Round 1 (parallel, one message, non-orchestrator attendees)
Task per agent (subagent_type = id; if not found: general-purpose, same model, "read `.claude/agents/<id>.md`"):
```
اجتماع: <topic>. الوقت: <ISO>. وضع اجتماع: ما تكتبش ملفات ولا stage.json.
رد بالمصري في 2-4 جمل قصيرة بدون markdown ولا رموز: رأيك من ناحية دورك + خطوة عملية واحدة.
```

## 4) Round 2 (orchestrator, once)
```
اجتماع: <topic>. الوقت: <ISO>. وضع اجتماع: رد بـ JSON بس.
الآراء:
<agent-id>: <opinion>
المطلوب: {"summary":"جملتين بالمصري","decisions":["..."],"actions":[{"agent":"<id>","task":"... خلال يومين"}]}
أي قرار فيه فلوس أو نشر أو إرسال أو حسابات = اقتراح للمالك مش قرار.
```
If the JSON is invalid: `decisions:[]`, `actions:[]`, and tell the owner.

## 5) Save minutes (what the office reads)
Create `office/data/meetings/` if missing; write `office/data/meetings/<ts>.json`:
```json
{"id":"<ts>","title":"<topic>","attendees":["id1","orchestrator"],"at":"<ISO>",
 "transcript":"id1: ...\nid2: ...\norchestrator: ...","decisions":["..."],"actions":[{"agent":"id","task":"..."}]}
```
- `attendees` and every `actions[].agent` = valid agent ids only (the office rejects/ignores others).
- Voice replay: the office reads `transcript` aloud line by line with Egyptian voices, so each line is exactly `<agent-id>: <one spoken sentence group>` (id = `[A-Za-z][\w-]*`), one speaker per line, Arabic text, no markdown, bullets, URLs, emojis or tables, max ~250 chars per line; split long replies into several lines. Order: agents, then orchestrator last (end with the summary).
- Also append to `office/data/chat/team.jsonl`: `{"from":"orchestrator","text":"اجتماع: <topic>. القرارات: <n>. المحضر: <ts>","at":"<ISO>"}`.

## 6) Owner hand-off (5 lines, Egyptian Arabic)
1. Topic + attendees. 2. Top two decisions. 3. Actions (who/what). 4. Items needing owner approval (money/publish/send/accounts) or "مفيش". 5. Minutes: `office/data/meetings/<ts>.json` (replay by voice in the office meeting room).

## Rules
- One parallel round, orchestrator once. Never change models. Pass paths, not contents.
- No messages sent, nothing published or spent; actions are proposals until the owner types approval in this session.
- Never edit `.claude/agents/` or `projects/`. If the owner wants actions executed, they run `/company`.
