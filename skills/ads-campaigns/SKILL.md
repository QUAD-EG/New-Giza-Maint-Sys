---
name: ads-campaigns
description: Meta Ads (Facebook and Instagram) campaign planning for the Egyptian market, budget proposals with a monthly cap, A/B creatives, daily report metrics, pause and scale rules, and handoff of leads to sales. Planning and drafting only; any budget, launch or spend needs owner approval.
tags: ["ads", "meta", "facebook", "instagram", "campaigns", "budget", "reporting", "egypt"]
default_agent: "account-manager"
---

# Ads campaigns (Meta)

The account-manager plans and drafts. The owner approves every campaign, budget and launch.
The agent never creates ad accounts, never adds payment methods, never spends, and never invents performance numbers.
Owner-facing text is Egyptian Arabic; the JSON and English notes stay English.

## 1. Campaign plan (`ads/campaigns.json`)

For each campaign:
- `goal`: one of Meta's objectives. Use **Leads** for service inquiries (default), **Traffic** only for a landing test,
  **Engagement** only for brand awareness. Name the objective in English as Meta shows it.
- `platform`: Facebook, Instagram, or both (placements set to automatic unless the owner asks otherwise).
- `audience`:
  - Location: Egypt, with a shortlist of governorates to test (Cairo, Giza, Alexandria, Delta cities) as separate ad sets.
  - Language: Arabic for the main set, English as a separate test set.
  - Age and interests: start broad (for example 25 to 45, business and small-business interests) and narrow only with data.
  - Exclude anyone already on a client list if the owner provides one. Never upload personal data without approval.
- `budget`: a **proposal** only: daily or lifetime amount, test duration (for example 7 days), and the total.
- `monthly_cap`: the owner's cap from the task. Check that the proposed total is below it. If no cap is given, set `needs_approval` and ask.
- `status`: `draft`.

## 2. Budget proposal rules

- Propose a small test budget first, then a scale-up option. Show both and let the owner choose.
- Never propose spending above the monthly cap. Never propose a budget change without the owner's reply.
- Write the money in EGP with the currency code. State the assumption that the amount is the ad spend only, not agency fees.
- No cost-per-lead promises. You may state the metric you will track, not a result.

## 3. Creatives (`ads/creatives/`)

- 2 to 3 variants per ad for A/B testing. Change one thing per pair: hook, image or video, or call to action.
- Copy in Egyptian Arabic, short (headline up to about 40 characters, primary text 2 to 4 lines), one clear call to action.
- Each variant has an ID (`A1`, `A2`, `B1`), its angle, and its text. Mark them all `DRAFT`.
- Image or video files come from the owner or from the design team. Do not generate people's faces or fake testimonials.
- Use only listed services in offers. Custom-priced work says: "نبعتلك عرض مخصص" with no price.
- Follow the same content limits as sales: nothing against Islam or Egyptian values, no trading or forex, no false claims.

## 4. Daily report (`company/ads/daily-report.md`)

Use only metrics present in the task or in files. If none are provided, write "no data" and stop.

Metrics and formulas:
- **CPL** (cost per lead) = spend / leads from the form or message.
- **CTR** (click-through rate) = link clicks / impressions x 100.
- **CPC** (cost per click) = spend / link clicks.
- **Frequency** = impressions / reach. Above about 3 in a week means the audience is tired.
- Also list spend, impressions, reach, and leads per ad and per ad set.

Mark any missing value UNKNOWN. Never compute a metric from a guessed input.

## 5. Pause and scale rules (suggestions for the owner)

- **Pause** a variant when its spend reaches the test threshold in the plan and it has no leads, or its CTR is clearly below the other variants.
- **Hold** when the sample is small. Write "not enough data" and the number of days still needed.
- **Scale** a winner only as a proposal: raise its budget by a fixed step (for example 20%) and only after several days of stable results.
- **Creative fatigue**: when frequency rises and CTR falls together, propose new variants.
- Every pause, scale or budget change is a suggestion with `needs_approval`. Nothing changes in the ad account by itself.

## 6. Handing leads to sales

- Each lead from an ad goes into `company/sales/leads.json` with `source: "meta-ads"`, the campaign ID, and the ad variant ID.
- Note the hand-off in the daily report. Sales classifies the lead (serious, inquiry, or spam) and drafts the reply.
- Personal data stays in the lead file only. Do not copy it into reports.

## 7. Red flags: stop and flag

- Any budget, launch, new campaign, new audience upload, or payment change: owner approval.
- Any request to create an ad account, add a card, or share login details: refuse and flag.
- Missing or conflicting numbers in the data: report them, do not fix them.
- Any ad that targets a sensitive group, makes health or money promises, or uses another company's brand: stop.

## 8. Output

Write `ads/campaigns.json`, `ads/creatives/*`, or `company/ads/daily-report.md` as the task names, then `stage.json` per the shared contract with status `needs_approval` whenever suggestions await the owner.
