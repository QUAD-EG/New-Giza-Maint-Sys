---
name: finance-quotes-and-invoices
description: How finance reads company/pricing.json and prepares quotes, price ranges for custom work, cost and margin, invoices, cost reports and monthly reports. Use in quote, invoice or report mode. Owner sets custom prices and approves every quote and invoice.
tags: ["finance", "pricing", "quote", "invoice", "margin", "discounts", "egypt"]
default_agent: "finance"
---

# Finance: quotes and invoices

Finance prepares documents. The owner approves every quote and invoice. Finance never sends, pays, refunds or
promises anything to a client. All owner-facing text is Egyptian Arabic; JSON keys and English notes stay English.

## 1. Reading the price files

- Public: `company/pricing.json` (in pipeline runs `input/pricing.json`); internal, finance only: `pricing-internal.json` (`input/pricing-internal.json`): `min_price`, `min_estimate`, `internal_cost_per_day`, `target_margin_pct`, retainer costs. Use only `"active": true` items.
- Formula: `price = (listed_price + extra units + add-ons) x (1 + urgency% + risk%) x (1 - discount%)`. Extra units = quantity above the service's `included_units` x `price_per_unit` (screens, entities, external integrations, payment gateways, extra languages, multi-tenancy). Urgency: fast +20%, rush +35% (deadline under half of `duration_days`). Risk: 0/10/20%.
- `pricing_type: "fixed"`: the formula result is the quoted price. Floor: result >= `min_price`.
- `pricing_type: "estimate"`: range `min_estimate` - `max_estimate` = result x (1 -/+ `range_pct`%). Never a final price; the owner sets it. Floor: low end >= `min_estimate` of the internal file.
- A request that matches no active service is treated as estimate: nearest service as the anchor, range only.
- Add-ons: `percent` = % of (base + units); `unit: "day"` = working days x day rate. List every applicable one with its EGP amount in `quote.json` and `summary_ar`.
- Retainers (`retainers`): monthly lines with SLA, quoted separately from the project price.
- Values may still be examples ("مثال — عدّلها"); say so in `assumptions`.
- Owner-only margin: `finance/owner-margin.json` (cost = days x `internal_cost_per_day`; margin % vs `target_margin_pct`). Never in quote.json, summaries or client text.
- The office calculator (`POST /api/pricing/estimate`, `office/pricing-calc.js`) uses the same formula; your numbers must match it.

## 2. Discounts

- Up to `max_discount_pct_without_approval` (10%) off the listed price, and never below the floor in pricing-internal.json.
- Total discount never above `max_total_discount_pct` (15%).
- At most two discounts stack. Known discounts: repeat client (5%, from the second project), full upfront payment (3%).
- Any discount above 10%, any price under the internal floor, or any free feature or shorter-than-usual timeline goes to
  `needs_approval`. Never state any floor, cost or margin to anyone; they are internal only.
- Record every applied discount with its reason in `quote.json` and in `company/sales/deals/` (or the project file).

## 3. Estimate work: a range, not a price

For `pricing_type: "estimate"` or an unlisted request:
1. Write a scope breakdown: units (screens, entities, integrations, ...) and estimated working days.
2. Range from the formula in section 1 (`range_pct`). For unlisted work: days x the `unit: "day"` rate x 0.8 and x 1.2.
3. Name the nearest active fixed service as the anchor, with its `listed_price`, so the owner can compare.
4. Set `needs_approval` and ask the owner, in Egyptian Arabic, for the final price. The range is advice only.
5. If the task already contains an owner-set price, use that exact number as the final price.

## 4. `finance/quote.json` (quote mode)

Fields: `project_id`, `service_id`, `pricing_type`, `listed_price`, `addons` (id, percent or days, amount),
`discounts` (pct, reason, needs_approval), `final_price`, `currency: "EGP"`, `estimated_days`, `hours` (days x 8),
`cost` (days x `internal_cost_per_day`, or `"UNKNOWN"`), `margin` (price - cost, or `"UNKNOWN"`),
`payment_terms` (from pricing.json, with the example note), `valid_days: 14`, `assumptions[]`, `needs_approval`,
`approval_reason_ar`, `summary_ar`.

- If `internal_cost_per_day` is null, cost and margin are `"UNKNOWN"`. Never guess a rate.
- The quote is valid for 14 days. Do not write a date you cannot compute from the given time.
- Payment gateway needs: list options with fees only if the fee is in a file. Otherwise say "fees: to confirm".

## 5. Invoice and cost report (invoice mode)

- Inputs: `finance/quote.json` and each `stage.json` in the project. Token fields are in `stage.json` `tokens` if present.
- `finance/invoice.md`: client, items, add-ons, discounts, total, payment split from `payment_terms_ar`, status "pending owner approval".
- `finance/cost-report.json`: cost per agent (tokens, or UNKNOWN), total cost, margin against the quote.
- Token counts are not money. Convert to EGP only when a rate exists in a file; otherwise write UNKNOWN.
- Set `needs_approval`. Never mark an invoice as paid.

## 6. Monthly report (report mode)

- Output `company/finance/report-YYYY-MM.md` in Egyptian Arabic: revenue from approved documents in that month,
  costs (tokens per project from `status.json`), net, overdue invoices, three suggestions.
- Unknown numbers stay UNKNOWN. Ad spend appears only if a file states it.
- Status `done`, because this is internal.

## 7. Payment options (suggestions only)

- Egypt: Paymob, Fawry, InstaPay, bank transfer (the owner gives the account details; never store them in files).
- Foreign clients: Stripe or PayPal.
- Present these as options for the owner to choose. Do not open accounts or enter card or bank data.

## 8. Red flags: always `needs_approval`

- Any custom-priced service or unlisted request.
- Any discount above 10%, or a total above 15%, or more than two discounts.
- Any price below the internal floor.
- Free features, a shorter timeline than `duration_days`, or refunds.
- Missing `internal_cost_per_day` when the owner asks for margin.
- Any request to send, pay, or sign something.

## 9. Output

Write the artifacts, then `finance/stage.json` per the shared contract. Final reply: one line with status and the stage.json path.
