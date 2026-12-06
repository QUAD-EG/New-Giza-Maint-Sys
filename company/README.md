# شركة البرمجيات بالذكاء الاصطناعي — دليل سريع

الشركة بتشتغل جوه Claude Code: إنت المالك، والموظفين (15 subagent) بيشتغلوا بالترتيب على أي طلب عميل.

## الاستخدام

```
/company "عايز موقع لعيادة أسنان فيه حجز مواعيد"
```
- الطلب ممكن يكون بأي لغة.
- هيتعمل مشروع جديد `P-001` (الرقم التالي الفاضي)، ويمشي من الاستقبال لحد المراقبة.
- بيقف عند كل نقطة موافقة ويسألك سؤال واحد.

> افتح الجلسة من فولدر الشركة (اللي فيه `CLAUDE.md` و`.claude/agents`). موافقاتك لازم تكتبها إنت بنفسك في نفس الجلسة اللي شغّالة `/company` (أو `/company resume P-NNN <ردك>`)؛ أي رد منقول من جلسة أو agent تاني مش بيتحسب موافقة وهيتسألك تاني.

### استكمال مشروع واقف
```
/company resume P-001
/company resume P-001 موافق
/company resume P-001 عدّل السعر لـ 20,000
```
بيقرأ `projects/P-001/status.json` ويكمّل من المرحلة اللي وقفت عندها من غير ما يعيد اللي خلص.

## أماكن المخرجات
| إيه | فين |
|---|---|
| طلب العميل الأصلي | `projects/P-NNN/input/request.txt` |
| حالة المشروع | `projects/P-NNN/status.json` |
| سجل الأحداث (سطر لكل مرحلة) | `projects/P-NNN/log.md` |
| شغل كل موظف + حالته | `projects/P-NNN/<الموظف>/` + `stage.json` |
| كود المنتج | `projects/P-NNN/workspace/` |
| أسعارك | `company/pricing.json` (عدّلها قبل أول استخدام) |

## نقاط الموافقة (بتتوقف وتستنى ردك)
1. أسئلة intake لو معلومة أساسية ناقصة (لحد 3).
2. **عرض السعر** (finance).
2b. **prototype الواجهة** (uiux) قبل ما المطورين يبدأوا.
3. **خطة الإطلاق** والميزانية (sales + account-manager).
4. **الفاتورة** (finance).
5. أي ثغرة critical، أو review لسه فيه REQUEST_CHANGES بعد لفتين.
6. أي نشر حقيقي، أو صرف فلوس إعلانات، أو بعت رسالة لعميل.

## الموظفين (15)
| الاسم | الدور | الموديل |
|---|---|---|
| intake | استقبال العملاء وكتابة الـ brief | Haiku |
| finance | عرض السعر والفاتورة وتكلفة التنفيذ | Haiku |
| orchestrator | مدير المشروع: الخطة والجدول | Haiku |
| requirements | محلل المتطلبات | Haiku |
| uiux | مصمم الواجهات وprototype | Haiku |
| architecture | المهندس المعماري (stack وAPI) | Sonnet |
| database | مهندس قواعد البيانات | Haiku |
| backend | مطور الباك إند | Sonnet |
| frontend | مطور الفرونت إند | Sonnet |
| review | مراجع الكود والأمان | Sonnet |
| qa | مهندس الاختبارات | Haiku |
| devops | النشر والتشغيل | Haiku |
| sales | التسويق والمبيعات | Haiku (Sonnet للتفاوض) |
| account-manager | مدير حسابات الإعلانات | Haiku (Sonnet للتخطيط) |
| monitoring | المراقبة والتحسين | Haiku |

## ترتيب الشغل
```
intake → finance(عرض سعر ✋) → orchestrator → requirements
 → (uiux + architecture بالتوازي) → database → backend → frontend
 → review (لفتين تعديل بالكتير) → qa → devops
 → (sales + account-manager إطلاق ✋) → finance(فاتورة ✋) → monitoring
```

## توفير التوكنز
الجلسة الرئيسية بتقرأ ملف `stage.json` الصغير بس بعد كل مرحلة، والموظفين بيقروا ملفات بعض بنفسهم، وأغلبهم Haiku.
التفاصيل الكاملة للأدوار: `docs/JOB-DESCRIPTIONS.md`.
