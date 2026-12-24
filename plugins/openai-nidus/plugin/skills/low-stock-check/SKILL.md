---
name: low-stock-check
description: Find inventory stock items in Nidus at or below their reorder points, grouped by location with current quantities on hand.
---

# Nidus Low-Stock Check

Use this workflow when the user asks what supplies or hardware stock need reordering in Nidus.

## Steps

1. Call `search_stock` with `lowStockOnly: true` (and `location` or `query` if the user narrowed the scope).
2. If the user wants broader context across sites, call `list_locations` first so you can reference exact location names.
3. Group low-stock items by **location**, showing:
   - SKU, item name, category, quantity on hand, reorder point, and suggested shortfall (`reorderPoint - onHand`, minimum 1).
4. Highlight items at `0` on hand first.
5. Only call `move_stock` if the user explicitly asks to record a receipt, transfer, issue, or adjustment, and always confirm item, quantity, movement type, and locations before executing a write.
