# P-003 sales launch drafts

> Internal test project. Nothing here is published, sent or scheduled. Every item below waits for owner approval.
> Do not name the end client or the product in public posts. The release is not deployed, so no post may say the product is live.
> Listed prices in `company/pricing.json` are marked "مثال — عدّلها" (example). The owner must confirm them before any price appears in a public post.

## Post 1: Problem and fix

status: DRAFT - needs owner approval
platform: Facebook Page + Instagram Business
planned date: 2026-12-06 (after approval only)
format: problem and fix

---
عندك حلقة أو مدرسة أو مركز وبتسجّل الحضور والمتابعة على ورق؟ 📋
الورق بيضيع، والتقارير الشهرية بتاخد وقت، وولي الأمر عايز يعرف ابنه بيتقدم إزاي.
إحنا بنبني تطبيقات ويب بالعربي تشتغل كويس على الموبايل: تسجيل يومي لكل طالب، ومتابعة واضحة، وتقارير للإدارة.
ابعتلنا رسالة وهنحكيلك نبدأ منين.

#تطبيقات_ويب #برمجة_عربي #متابعة_الطلاب #تحول_رقمي

---

## Post 2: Tip

status: DRAFT - needs owner approval
platform: Facebook Page + Instagram Business
planned date: 2026-12-06 (after approval only), or the next planned day
format: tip

---
نصيحة قبل ما تبني أي تطبيق أو موقع: اكتب الأول مين هيستخدمه (مدير، موظف، عميل، ولي أمر) وكل واحد محتاج يشوف إيه.
الوضوح ده بيوفّر وقت وفلوس كتير وقت التنفيذ.
عندك فكرة لتطبيق أو موقع؟ اكتبلنا وهنساعدك تحدد الخطوة الجاية.

#نصايح_تقنية #تطبيقات_ويب #مشاريع_صغيرة

---

## Post 3: Offer (hold until listed prices are confirmed)

status: DRAFT - needs owner approval (prices + offer list)
platform: Facebook Page + Instagram Business
planned date: after owner confirms prices
format: offer
note: no price for custom services. Custom services use the line "نبعتلك عرض مخصص".

---
خدماتنا الثابتة بأسعار واضحة:
- Landing page: من 8,000 جنيه
- Web app صغير: 25,000 جنيه
- Web app متوسط: 60,000 جنيه
- متجر إلكتروني: 40,000 جنيه

الإضافات (زي دعم العربي RTL أو التعديلات بعد الاعتماد) بتتحسب حسب المطلوب.
لأي مشروع تاني، ابعتلنا تفاصيله ونبعتلك عرض مخصص.

#عروض_الويب #تطبيقات_ويب #متجر_إلكتروني

---

# Offer drafts (for the owner; nothing goes to a client before approval)

## Offer A: Web app متوسط with Arabic RTL (based on quote P-003)

status: DRAFT - needs owner approval (quote in finance/quote.json is also needs_approval)
recipient: test lead P003-L001 (internal test, no real client)
channel: none yet (manager sends after approval)

---
أهلاً،
شكراً على تفاصيل المشروع. ده عرض أولي لتطبيق ويب بالعربي لمتابعة الحفظ والمراجعة والحضور:
- الباقة: Web app متوسط: 60,000 جنيه
- دعم العربي RTL: 6,000 جنيه
- الإجمالي: 66,000 جنيه (بدون خصم)
- الدفع: 50% مقدم عند الموافقة على العرض (33,000 جنيه)، و50% عند التسليم (33,000 جنيه)
- العرض صالح لمدة 14 يوم

النطاق اللي داخل العرض: دخول للمحفّظين والمدير وولي الأمر، تسجيل الحفظ والمراجعة والتقييم والحضور، متابعة آخر 30 يوم، وتقرير شهري لكل حلقة، وتشغيل كويس على الموبايل.
مش داخل العرض: رسائل SMS أو إشعارات، مدفوعات، شهادات، تطبيق موبايل منفصل، استيراد بيانات قديمة.

المدة: المعتاد لهذه الباقة حوالي 8 أسابيع. أي موعد أسرع من كده هنأكده مع المدير بعد مراجعة النطاق.
لو تحب نبدأ، نكمّل التفاصيل ونحدد موعد المقابلة الجاية.

---

## Offer B: internal option for the owner only (not for the client)

status: DRAFT - INTERNAL ONLY, needs owner decision
reason: the client wrote "خلال شهر" (about 30 days). The usual duration is 56 days. The rush option is +30% of the project price, based on `rush-delivery` in pricing.json. It is not in the quote.
calc (assumed base 60,000 + RTL 10% of base + rush 30% of base): 60,000 + 6,000 + 18,000 = 84,000 EGP
rule: a shorter timeline or a promise of a shorter timeline needs the owner's approval (discount_rules). Do not offer it to the client without approval.
Question for the owner: is "خلال شهر" calendar time or working days? Answer decides whether rush applies.

## Pricing rules applied

- Start point: listed price. No discount in the quote (discount_total 0). Discount rules unused.
- min_price (45,000) is not shown to anyone.
- Internal cost and margin: UNKNOWN (`internal_cost_per_day` is null). Not shown here.
