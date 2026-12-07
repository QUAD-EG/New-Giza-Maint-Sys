# Lessons learned: P-005 booking page, v0.1.0 (internal test)

## ملخص عربي
- الاختبار الداخلي ما سجلش حوادث حقيقية. ما فيش نشر ولا rollback.
- أهم درس: الـ backend ما كانش عنده shell، فالاختبارات ما اتشغلتش غير لما الـ main session شغّلتها. أي حاجة "تشغيلية" لحد ما تتشغل تبقى NOT RUN.
- أمر `node --test` بمسار مجلد اتفشل على Node 22. استخدم قايمة ملفات صريحة.
- الـ review loop لقى ملف اختبار ناقص وصلّحه. ملف اختبار جديد لازم يتضاف لسكريبت `test` في `package.json`.
- الخطوات اللي لسه مفتوحة: تشغيل المتصفح، تقرير QA، Docker، CI، وقرار الاستضافة (D-1) قبل تفعيل أي تنبيه.

## English items

1. **Claimed vs verified.** The backend agent had no shell, so its tests were not run until the main session ran them. Treat any "tests pass" claim from an agent without a shell as NOT RUN until a run log exists.
2. **Node test invocation.** `node --test <directory>` fails on Node 22. Pass explicit test file paths (the `test` script already lists them). Verify the test command on the target Node major before writing it into CI or docs.
3. **Review loop caught a missing test file.** The review step found a missing test file and it was fixed in the loop. Lesson: when a test file is added, add it to the `test` script in `package.json` too (release-notes known issue 7). Review should check the test list against the files on disk.
4. **Gates passed by test flag are not owner approval.** `log.md` shows finance and uiux gates recorded as `needs_approval` and marked "passed-by-test". Keep this label in logs and do not count it as an approval in real projects.
5. **Unverified runtime and tooling claims.** Node patch 22.23.5 in `.nvmrc` was not checked by devops. The Dockerfile base tag, `.github/workflows/ci.yml` path assumptions, and `.sh` executable bit were not checked (no shell). Verify each before relying on it.
6. **QA input missing.** `qa/report.json` was not found, so no QA counts are quoted. Monitoring has no QA evidence for this version.
7. **Open product decisions block activation.** Hosting and TLS (D-1), phone format (F-3), Arabic message wording (D-2), SLO numbers (D-3), mobile layout (D-4) are owner decisions. Monitoring alerts stay inactive until D-1 and D-3 are answered.
8. **Known small issues to clean up.** Stale comment in `public/validate.js` (lines 56-57) refers to `stage.json approval_reason`. The phone todo test expects `+201000000000` and does not fail the suite, so it hides an open decision. Track both as tickets for frontend and backend, not as incidents.
9. **Monitoring design is design-only.** SLO targets in `alerts.yml` are ASSUMPTION values, not agreed targets. Re-check them after a real run with traffic.
