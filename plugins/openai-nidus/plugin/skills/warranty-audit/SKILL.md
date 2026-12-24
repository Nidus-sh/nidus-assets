---
name: warranty-audit
description: Audit IT assets in Nidus whose warranties are expired or expiring soon, grouped by location and category with replacement cost exposure.
---

# Nidus Warranty Audit

Use this workflow when the user asks about expiring warranties, out-of-warranty hardware, or upcoming replacement exposure in Nidus.

## Steps

1. Determine the lookahead window (default to the next 90 days from today if the user did not specify one).
2. Call `search_assets` with `warrantyAfter` / `warrantyBefore` (ISO `YYYY-MM-DD`) and any requested `category`, `location`, or `status` filters.
3. If the user asks about already-expired devices, call `search_assets` with `warrantyBefore` set to today's date.
4. Present a concise report grouped by **location** and **category**:
   - Asset tag, name/model, assigned holder (call out assigned active devices first), location, warranty expiration date, and purchase cost when available.
   - Summary totals: total matching assets, assigned vs. in-stock split, and summed purchase cost per currency.
5. Never modify records during an audit unless the user explicitly asks to update an asset or open a repair/contract.
