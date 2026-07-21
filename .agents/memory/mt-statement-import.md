---
name: MT Statement Import Engine
description: Prompt 36 — offline MT4/MT5 statement parser; key decisions, schema, and file locations.
---

## Rule
All MT statement parsing is 100% browser-side (DOMParser for HTML, SheetJS/xlsx for XLS/XLSX). No backend calls.

**Why:** User's design requirement for offline-first privacy. TraderMind never contacts MetaTrader, brokers, or external services.

**How to apply:** Any future enhancement to statement parsing must stay in `mtStatementService.ts` and must not add API calls.

## Schema (DB version 17)
- New fields on `Trade` are optional (`field?: type | null`) for backward compatibility with pre-v17 records.
- New table: `importBatches` (stores import history, indexed by `importedAt, format`).
- DB upgrade migration sets all new Trade fields to `null`/`false` on existing records.

## MT-specific parsing notes
- MT4 date format: `"YYYY.MM.DD HH:MM:SS"` — `parseMTDate()` handles this; `new Date()` alone fails.
- MT5 has duplicate column names ("Price" for open + close, "Time" for open + close) — `buildColMap()` tracks all indices per key; `getCol(cells, map, keys, occurrence)` picks by occurrence index.
- Duplicate detection: multi-signal (ticket match, or symbol+direction+entryPrice±0.01%+openTime±1min, or symbol+direction+price+P&L).
- Cross-file duplicates within a single batch are also detected via a `seenKeys` Set.

## Key files
- `artifacts/tradermind/src/services/mtStatementService.ts` — full parser + import logic
- `artifacts/tradermind/src/pages/StatementImport.tsx` — wizard UI (Upload→Preview→Options→Done + History tab)
- `artifacts/tradermind/src/db/database.ts` — Trade interface + ImportBatch interface + v17 upgrade

## Route & Nav
- Route: `/statement-import` added to `App.tsx`
- Sidebar: "ایمپورت Statement MT" under the "داده‌ها" group in `Sidebar.tsx`

## tradeService.createTrade defaults
Added null defaults for all 10 new MT fields in `tradeService.ts` so existing callers don't break.
