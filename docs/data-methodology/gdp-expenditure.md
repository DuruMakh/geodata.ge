# GDP by expenditure

Status: served at `/explorer/economy/expenditure` (Economy hub). Design: `docs/superpowers/specs/2026-10-20-gdp-expenditure-design.md`.

## Scope and sources

Geostat's National Accounts tables 08 (GDP by categories of use, current prices, million GEL), 09 (real growth by categories of use, previous year = 100) and 10 (the same categories at constant 2019 prices), reloaded on 2026-12-10 from Geostat's 13 November 2026 revision ("Last update: 13.11.2026" in each file; the first capture was the release of 28 September 2026). The originals, their URLs, SHA-256 hashes, byte sizes and the reviewed row mapping are in `docs/Raw Data/Economy/gdp-expenditure/source-manifest.json`; labels and headings in `data/taxonomy/gdp-expenditure.json`.

Coverage: amounts and shares 2010–2025, real growth 2011–2025, annual columns only. The years, the preliminary years (an asterisk on the year header, such as `2025*`) and the release date are read from the files, not from the manifest. The 13 November 2026 revision made 2025 final, so no year is preliminary now. Quarterly and current-year columns (such as `I 26*`) are not read.

Series (`economy.gdp_total` plus `gdp_use.*`): total consumption, households, non-profits serving households (NPISH), government with its individual and collective services, total investment (gross capital formation), buildings and equipment (gross fixed capital formation), change in inventories, total exports with goods and services, total imports with goods and services.

- Households and NPISH are separate at current prices, but Geostat publishes their real growth only together. `gdp_use.households_npish` carries that growth; it has no amount, and the two parts have no growth. Nothing is summed by Fiscal.ge.
- Change in inventories has amounts (negative in 2017 and 2021) but no growth rate (Geostat: `x`, not applicable).
- Net acquisition of valuables (P.53) is `…` in every year and is not served.
- Imports are stored as positive amounts, as Geostat prints them. GDP = consumption + investment + exports − imports, so shares of GDP do not add up to 100.

## Calculations

- Amounts: the cell's XML text × 1,000,000 with 50-digit decimal arithmetic (full GEL), no rounding.
- Share of GDP: amount ÷ same-year GDP (row B.1*g of table 08) × 100, rounded once to 20 decimal places; preliminary if either input is. This is a Fiscal.ge calculation.
- Real growth: published index − 100.

## Checks (preparation fails otherwise)

- Every original's hash and size before any parsing; sheet name, SNA codes and row labels; that the three files start at their reviewed first year (2010, and 2011 for growth), run to the same last year without a gap, mark the same newest years preliminary and carry the same "Last update" date; and, against the CSV being replaced, that no published observation has disappeared.
- Each year, within 0.01 GEL: consumption + investment + exports − imports = GDP; the table's closing GDP row = GDP; households + NPISH + government = consumption; individual + collective = government; fixed capital + inventories = investment; goods + services = exports and = imports; GDP = the Sectors page's `economy.gdp_total` (`data/imports/economic-sectors-annual.csv`). The largest difference in this release is 0.00002 GEL; GDP is digit-for-digit identical to Sectors.
- Each growth rate against the constant-price table's year-on-year change, within 0.0000000001 percentage points.
- The valuables row (tables 08, 09) and the inventories growth row (tables 09, 10) contain no numbers.
- Served rows: known ids, one row per series, measure and year, complete coverage per series and measure, share pairs recomputed exactly, preliminary years the newest suffix (`lib/data/gdpExpenditure/validation.ts`).

## Outputs and reproduction

- `data/imports/gdp-expenditure-annual.csv` (722 rows: 256 amounts, 256 shares, 210 growth rates), UTF-8 with BOM, the Sectors columns.
- `data/reports/gdp-expenditure-validation.json`: hashes, counts, per-year identity differences and all growth checks.

From `apps/web`: `npm run data:prepare-gdp-expenditure` writes both; `npm run data:check-gdp-expenditure` (part of `data:validate`) regenerates them in memory and fails on any byte difference.

A row's `last_reviewed_at` is the review date (today, or `DATA_REVIEWED_AT`) only when its data changed or it is new; an unchanged row keeps its date, so a re-run on unchanged files writes the same bytes. The report's `reviewedAt` is the latest of those dates and `capturedOn` the latest retrieval date in `data/methodology/source-archives/gdp-expenditure.csv`. The GDP total must equal the Sectors page's, so refresh economic-sectors first.

## Serving

The mirror table `GdpExpenditureFact` holds the same 722 rows and is compared field by field inside the import transaction. The page's data is served through `query_indicators` and `/downloads/data/topics/economy-expenditure.csv`.

## How this updates

Geostat publishes preliminary GDP by expenditure on 31 March and revises it quarterly, the final figure following in November (`data/methodology/update-schedule.csv`, row `gdp-expenditure`).

1. Load the changed files with `npm run data:apply-source-updates -- --report <report.json> --dataset gdp-expenditure` (it also edits the archive rows and the manifest's URL, size and hash). Refresh `economic-sectors` first, then run `npm run data:prepare-gdp-expenditure` and `npm run data:check-gdp-expenditure`.
2. Years, preliminary status, the release date and review dates follow the files. Tests for a year added, an asterisk added or dropped, a revised year, a dropped column and a re-run cover this without code edits. The recipe stops with a message when the files disagree or no longer carry a published observation.
3. A person still reviews the change report and the methodology page text, and archives by hand a file Geostat renames.
