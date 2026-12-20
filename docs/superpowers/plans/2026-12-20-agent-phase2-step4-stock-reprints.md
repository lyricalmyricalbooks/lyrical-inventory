# Phase Two · Step 4: Improve Stock and Reprint Decisions — Implementation Plan

**Goal:** Deliver location-and-date stock projections, scenario comparisons (`typical` / `seasonal` / `event`), option comparisons (reduce pack, retrieve copies, order reprint), source-linked quantities, packing-list invalidation on last-copy sales, dated historical fair replay vs legacy threshold, and persistent open stock case lifecycle.

**Architecture:** Pure, DOM-/Firebase-free `src/agent/stock-plan.js` reuses `deriveStockBreakdown`, `deriveOnHandRaw`, `getBookCurrencyCode`, and `roundCents`. `src/agent/desk.js` renders option comparisons and validates packing-list fingerprints right before opening the Fair Kit packing modal.

**Spec:** User-supplied roadmap ("lyricalmyrical Inventory · Phase two", Workstream 4: "Improve stock and reprint decisions").
