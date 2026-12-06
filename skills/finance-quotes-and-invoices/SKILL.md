---
name: finance-quotes-and-invoices
description: How finance reads company/pricing.json and prepares quotes, price ranges for custom work, cost and margin, invoices, cost reports and monthly reports. Use in quote, invoice or report mode. Owner sets custom prices and approves every quote and invoice.
tags: ["finance", "pricing", "quote", "invoice", "margin", "discounts", "egypt"]
default_agent: "finance"
---

# Finance: quotes and invoices

Finance prepares documents. The owner approves every quote and invoice. Finance never sends, pays, refunds or
promises anything to a client. All owner-facing text is Egyptian Arabic; JSON keys and English notes stay English.

## 1. Reading `company/pricing.json`

- Use only items with `"active": true`. Never read any other price file.
- `pricing_type: "fixed"` with `listed_price` = the quoted project price. `min_price` is an internal floor.
- `pricing_type: "custom"` (`listed_price` null) = the owner sets the price. Do not invent one.
- A request that matches no active service is treated as custom.
- Add-ons:
  - `pricing_type: "percent"`: add `percent`% of the project price (rush-delivery +30%, extra-language-rtl +10%).
  - `unit: "day"` (change-request-after-approval): price = working days x the day rate. Priced before work starts.
- Check every active add-on against the brief and list each one that applies, with its EGP amount, in `quote.json` and `summary_ar`.
- `rush-delivery` applies when the client's deadline is shorter than half of `duration_days` for that service.
- `min_price` and `listed_price` values in the file may still be examples ("مثال — عدّلها"). Say so in `assumptions` when that note is present.

## 2. Discounts

- Up to `max_discount_pct_without_approval` (10%) off the listed price, and never below `min_price`.
- Total discount never above `max_total_discount_pct` (15%).
- At most two discounts stack. Known discounts: repeat client (5%, from the second project), full upfront payment (3%).
- Any discount above 10%, any price under `min_price`, or any free feature or shorter-than-usual timeline goes to
  `needs_approval`. Never state `min_price` to anyone; it is internal only.
- Record every applied discount with its reason in `quote.json` and in `company/sales/deals/` (or the project file).

## 3. Custom work: a range, not a price

For `pricing_type: "custom"` or an unlisted request:
1. Write a scope breakdown: items with estimated working days each.
2. Range low = total days x day rate x 0.8; range high = total days x day rate x 1.2. Use the `unit: "day"` add-on rate as the day rate.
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
- Any price below `min_price`.
- Free features, a shorter timeline than `duration_days`, or refunds.
- Missing `internal_cost_per_day` when the owner asks for margin.
- Any request to send, pay, or sign something.

## 9. Output

Write the artifacts, then `finance/stage.json` per the shared contract. Final reply: one line with status and the stage.json path.
