---
name: asset-handoff
description: Safely look up, assign, or check in IT assets in Nidus with pre-flight verification and explicit user confirmation before any custody change.
---

# Nidus Asset Handoff

Use this workflow when the user asks to assign equipment to a person or location, return an assigned asset to stock, or verify who currently holds a device.

## Steps

1. Resolve the target asset first with `get_asset` (by `assetTag` or `assetId`) or `search_assets` if the user only provided a person, serial, or model.
2. For an **assignment** (`assign_asset`):
   - Verify the asset is currently `in_stock` (not already assigned, retired, or lost). If already assigned, report the current holder and ask whether to check it in first.
   - Call `search_people` (or `list_locations` for a shared location) to confirm the exact recipient name and email.
   - Confirm the asset tag, current status, and recipient with the user before calling `assign_asset`.
3. For a **return / check-in** (`return_asset`):
   - Confirm the asset tag, current holder, destination location (if specified), and return condition (`new`, `good`, `fair`, `poor`) before calling `return_asset`.
4. After any write completes, summarize the updated custody state clearly so the user has a clean confirmation record.
