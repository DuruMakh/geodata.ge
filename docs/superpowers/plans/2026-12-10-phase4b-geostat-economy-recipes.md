# Phase 4 (b): Geostat economy recipes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Catch the eight Geostat economy topics up to Geostat's current files and make their recipes run on a new year's file with no code edits.

**Architecture:** Each topic keeps its own recipe (TypeScript promoter `apps/web/lib/data/<topic>/prepare*.ts`, and for business, housing, energy-food and trade a Python package under `docs/Raw Data/`). Each hard-coded year, count, column letter, edition string and media id is replaced by a value read from the official file or from the topic's `data/methodology/source-archives/<topic>.csv` row. Review dates go through the shared `keepReviewDates` helper.

**Tech Stack:** TypeScript (tsx, vitest, SheetJS `xlsx`, decimal.js, csv-parse), Python 3 standard library (packages; `openpyxl` only in throwaway checks).

**Spec:** `docs/superpowers/specs/2026-12-10-phase4b-geostat-economy-recipes-design.md` (parent: `docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md` §5.4–5.5).

## Global Constraints

- Every integrity check a recipe has today stays: sums to totals, every value re-read from its cell, first year unchanged, no official row removed, hash verification of archived files. A check may change *what it compares against* (file instead of constant), never be dropped or loosened.
- No hard-coded last year, year list, observation count, column letter tied to a year, or edition date/string in recipe code. The first year may stay pinned (it is a "first year unchanged" check).
- `last_reviewed_at` on rows: stamp with `reviewDateToday()`, then pass rows through `keepReviewDates(previousCsv, headers, rows)` (`apps/web/lib/data/reviewDates.ts`). Report/acceptance JSON `reviewedAt` = the latest `last_reviewed_at` among the written rows (not the run date), so a re-run is byte-identical.
- Python packages read each source's URL and retrieval time from the topic's `source-archives` row (match by `repository_source_path`), not from code; they regenerate their own `source-manifest.*`. The `year` coverage column of source-archives rows is rewritten by the recipe from what it read.
- New files replace old ones at the same repository path. No public download path changes. Trade's folder `2026-10-07` keeps its name.
- Preliminary status comes from the file (`*` on a year header, or the file's preliminary note), never from a year in code.
- Download from Geostat politely: one request at a time, ≥1 s apart. Current URLs are in `/tmp/check-b/report.json` (re-run `npm run data:check-sources -- --out /tmp/check-b --dataset <id>` if missing). Archive refresh: `npm run data:apply-source-updates -- --report <report.json> --dataset <id>` once the society thread's patch is applied; until then update the source-archives row by hand (URL, byte_size, sha256, retrieved_at, retrieved_at_basis).
- Change report: `npm run data:change-report -- --base origin/main --out <file>` once its commit (06d63627, branch `claude/project-thread-87heft`) is on this branch; it exits 1 on a removed row, which is a stop. Until then, key-by-key comparison with the shared helper's key inference is acceptable for a task's own check.
- Tests that pin a latest year, count or top item for a touched dataset (`git grep` the old value under `apps/web/tests`) move with the data; values that did not change must not be re-pinned.
- Feedback while editing: `npx vitest run <file>` and `python3 -I <package>/test_validation.py` (or the package's test file) only. No `npm run check`, build or browser suite (owner's review-before-push rule; the done-check runs once, after the owner's OK).
- Commit messages end with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01RA8V4cGmzrno3UKqEYJ3XG`. No push.

## Review Focus

1. A new file whose newest year is preliminary (`2026*`) next to a final year: the year is served with preliminary status, and last year's preliminary status clears when Geostat drops the `*`.
2. A file that gains a partial current year (2026 quarters/months in goods trade, business, housing): the yearly CSV gains nothing for that year until Geostat publishes the full-year figure.
3. A revision that changes a past value: the row's `last_reviewed_at` moves, unchanged rows keep theirs, and the change report lists it.
4. A row or series Geostat drops from the new file: the recipe stops with a message naming it; it is not silently removed from the CSV.
5. Re-running a recipe on a different day without new files: byte-identical CSVs and JSON (proved with `DATA_REVIEWED_AT` set to a later date).

Each topic task carries a test for 1 (where the topic has preliminary years), 2 (where the file has sub-annual columns), 3 and 5; 4 is covered by the existing "no official row removed" checks, which each task must keep passing.

---

## Common steps (every topic task follows these; listed once here)

- **C1 Archive:** download the topic's changed files to their `repository_source_path`; update source-archives rows (or run the apply tool); for renamed files (`not_listed`), find the new name on the category page, confirm the same sheet layout/labels, archive it under the same repository path and record the new official file name and URL in the row.
- **C2 Year-proof the recipe** (topic-specific list in the task).
- **C3 Extra-year fixture test:** in the topic's existing test file, a test named `"<topic> runs on a file with one more year, with no code edit"`: build a temporary repository root (copy only the paths the recipe reads), write a copy of the official workbook with one more annual year column (copy the last annual column, header year +1, values ×1.1, keeping any totals = sum of parts), update the copy's hash/size where the recipe verifies them, run the recipe's prepare function on that root, and assert: rows exist for the new year, every earlier year's values equal today's CSV, the observation count grew by exactly the number of series.
- **C4 Re-run test:** a test named `"<topic> re-run on unchanged files is byte-identical"`: run the prepare function twice with `DATA_REVIEWED_AT` set to two different dates against the same root; outputs equal byte for byte.
- **C5 Run for real:** `npm run data:prepare-<topic>` (and `python3 -I prepare.py` for packages; then `--check`). Then run it again with `DATA_REVIEWED_AT=2027-01-20`: `git status` shows no further change.
- **C6 Change report:** write it to `/mnt/project-files/data-auto-update/catchup-economy/<topic>-changes.md`. A removed row stops the task (report back, do not commit the data).
- **C7 Docs:** the topic's `docs/data-methodology/<doc>.md` gets a section `## How this updates` (3–6 lines: publisher release timing from `update-schedule.csv`, the recipe commands, what moves automatically, what still needs a person). Update coverage text in that doc if the years changed.
- **C8 Tests pinning values:** fix tests that pin an old latest year / count for this topic; run the topic's test files.
- **C9 Commit** (code + archive + CSVs + docs for the topic in one or two commits).

---

### Task 1: National GDP and GDP overview (`gdp`)

**Files:** `apps/web/lib/data/nationalGdp/prepareNationalGdp.ts`, `apps/web/lib/data/gdpOverview/prepareGdpOverview.ts`, `docs/Raw Data/GDP/national-nominal-gdp/*`, `docs/Raw Data/Economy/gdp-overview/*`, `data/imports/national-gdp-*`, `data/imports/gdp-overview-annual.csv`, `docs/data-methodology/national-nominal-gdp.md`, `gdp-overview.md`, tests in `apps/web/tests/data/nationalGdp/`, `gdpOverview/`.

**Interfaces:** Produces the updated `gdp-overview-annual.csv` that Task 2 reads (`prepareEconomicSectors` reconciles against it). Run Task 1 before Task 2.

Hard-codes to remove: `REVIEWED_AT` and `reviewed` constants; file names with `1996-2025` (`national-gdp-source-facts-1996-2025.csv`, `national-gdp-annual-1996-2025.csv`, its validation JSON) — keep the file names as they are only if renaming would change a public download path; otherwise derive from coverage and update every reader (`git grep` the old name); `EXPECTED_SOURCE_YEARS` last year, `EXPECTED_CANONICAL_YEARS` length; `row.year === 2025 ? "preliminary"` (status from the file's `*`); `preliminary_years` in the manifest (read from the file).
- `geostat_nominal_legacy.xlsx` (SNA 1993, 1996–2009) is `not_listed`: it is a closed series. Keep the archived copy; mark the register/archive note "closed series, no longer listed by Geostat"; the checker should report it as `not_checked` (add it to the checker's closed-file rule only if that rule exists; otherwise note it in the methodology doc).
- World Bank JSON changed: re-fetch both, keep the existing parsing; list their changes in C6.

### Task 2: Economy by sector (`economic-sectors`)

**Files:** `apps/web/lib/data/economicSectors/prepareEconomicSectors.ts`, `docs/Raw Data/Economy/economic-sectors/source-manifest.json` (+ `source-review.md`), `data/imports/economic-sectors*.csv`, `docs/data-methodology/economic-sectors.md`, `apps/web/tests/data/economicSectors/*`.

Hard-codes: manifest `annualYears`, `firstAnnualColumn`, `lastAnnualColumn`, `preliminaryYears` (read from row 2 headers; remove them from the manifest); `source.releasedAt !== "2026-06-19"` and the two note strings ("Revised data will be published on November 16, 2026.", "Last update: 19.06.2026") → read the "Last update: DD.MM.YYYY" note from the file and require it to equal the manifest's `releasedAt` (which the archive refresh sets); keep the check that all three sources agree on years, preliminary years and release.

### Task 3: GDP by expenditure (`gdp-expenditure`)

**Files:** `apps/web/lib/data/gdpExpenditure/prepareGdpExpenditure.ts`, `docs/Raw Data/Economy/gdp-expenditure/source-manifest.json`, `data/imports/gdp-expenditure*.csv`, `docs/data-methodology/gdp-expenditure.md`, `apps/web/tests/data/gdpExpenditure/*`.

Hard-codes: same family as Task 2 (manifest year lists/columns/release strings); the `notServed` text names "2026 columns" → make it say "quarterly and current-year columns".

### Task 4: Regional economies (`regional-economies`) — year-proof only (files unchanged)

**Files:** `apps/web/lib/data/regionalEconomies/prepareRegionalEconomies.ts`, `docs/Raw Data/Economy/regional-economies/source-manifest.json`, `docs/data-methodology/regional-economies.md`, `apps/web/tests/data/regionalEconomies/*`.

Hard-codes: `coverage: { firstYear: 2010, lastYear: 2024 }` → from the file; the reviewed regional-minus-national differences table (lines ~18–24) is evidence for specific years: keep it, and make the check apply only to years it lists while new years must reconcile within `regionalAccountingToleranceGel`; `reviewedAt` from manifest → review-date rule. Note the dependency: regional GDP reconciles against national sector values, so it must run after Task 2.

### Task 5: Business (`business`)

**Files:** `docs/Raw Data/Business/geostat-business-annual/prepare.py`, `test_validation.py`, `verify_independent.mjs`, generated files there, `apps/web/lib/data/business/prepareBusiness.ts`, `data/imports/business-*.csv`, `docs/data-methodology/business-annual.md`, `apps/web/tests/data/business/business.test.ts`.

Hard-codes: `SOURCES` media ids/URLs/retrieval times and `RETRIEVED_DATE` → from `data/methodology/source-archives/business.csv`; `OBSERVATIONS = 4643` in the TS promoter → compare with the package's `primary_observation_count` and `independent.observations` (they must agree with each other and with the rows read); `REVIEWED_AT` → review-date rule. Annual blocks only: 2026 quarterly rows stay unserved (Review Focus 2). Demography files renamed (`0501EN05xx_` prefix per register note): C1 rename handling. Gender file `0502EN0112_BS_Gender_ENG.xlsx` not listed: same.

### Task 6: Housing and construction (`housing`)

**Files:** `docs/Raw Data/Housing/geostat-housing-annual/*`, `apps/web/lib/data/housing/prepareHousing.ts`, `data/imports/housing-*.csv`, `docs/data-methodology/housing-annual.md`, `apps/web/tests/data/housing/housing.test.ts`.

Hard-codes: as Task 5 (`SOURCES`, `RETRIEVED_DATE`, `OBSERVATIONS = 3222`, `REVIEWED_AT`); zip member names that carry years (`… 2019-2026 ENG.xls`, `… 2006-2025 ENG.xls`) → find members by their code prefix (`0503EN020102b`, `0503EN020104a`, …) and record the actual member name; quarterly/monthly indices (RPPI, CCI) feed annual values only for complete years.

### Task 7: Energy and food (`energy-food`)

**Files:** `docs/Raw Data/EnergyFood/geostat-energy-food-annual/*`, `apps/web/lib/data/energyFood/prepareEnergyFood.ts`, `data/imports/energy-food-*.csv`, `docs/data-methodology/energy-food-annual.md`, `apps/web/tests/data/energyFood/energyFood.test.ts`.

Hard-codes: `YEARS = range(2013, 2025)`, `BALANCE_PAGES`, the per-year media list → move to a package data file `balance-years.csv` (`year,category_page_en,category_page_ka,aggregated_file,electricity_file`) that the recipe reads; years come from that file. `LOSSES_LABELS` range end → open-ended (`year >= 2013`) except the 2016–2018 rename; source titles naming "2013-2024" / "2014-2025" → from coverage; `REVIEWED_AT`, `FARMING_REVIEWED_AT`, `RETRIEVED_AT` → review-date rule and source-archives. `Energy-efficiency_ENG.XLS` not listed: C1 rename handling. No file changed, so C5's real run must give byte-identical CSVs.

### Task 8: Trade goods (`trade`: overview, partners, products, domestic, composition)

**Files:** `docs/Raw Data/Trade/geostat-external-trade/2026-10-07/*` (Python package: `prepare.py`, `model.py`, `read_*.py`, `validation.py`, `verify_independent.py`, `test_prepare.py`, generated outputs), `apps/web/lib/data/trade{Overview,Partners,Products,Domestic,Composition}/prepare*.ts`, `data/imports/trade-*.csv`, `docs/data-methodology/trade-annual.md`, tests under `apps/web/tests/data/trade*/`.

Hard-codes: every `"1995-2025"`, `"2014-2025"`, `"2000-2025"`, `"2020-2025"` source-block / sheet / file-name string; `years.at(-1) !== 2025`; `Array.from({ length: 31 }, … 1995 + i)`; `Number(issue.year) <= 2025`; composition's `expectedColumn = year < 2024 ? … : year === 2024 ? "AA" : "AB"` (→ `XLSX.utils.encode_col`); generated file names with year ranges (`goods-products-annual/<cls>1-2000-2025.csv`, `source-observations/<id>-02-2000-2025.csv`) → the package writes them without the end year, or the promoter finds them by prefix; `REVIEWED_AT`/`REVIEWED` constants. The last annual year is the last header without `*` (2026* is partial; Review Focus 2); on 20 January Geostat's preliminary full-year 2026 will still carry a marker: read the file's note to tell "partial year" from "preliminary full year", and serve the preliminary full year with preliminary status (Review Focus 1). Composition shares services holds with Task 9: keep the hold-inventory check but derive its year list from the services file.

### Task 9: Trade services (`trade` services, 2025 is new)

**Files:** `apps/web/lib/data/tradeServices/prepareTradeServices.ts`, its research inputs in the trade package (`read_regions_services.py`, services outputs), `data/imports/trade-services*.csv`, tests under `apps/web/tests/data/tradeServices/`, `trade-annual.md`.

Hard-codes: `source_block !== "2020-2024"`, `year_columns` `["2020",…,"2024"]`, `source-observations/<id>-01-2020-2024.csv`, `String.fromCharCode(67 + year - 2020)` (fine for one more year, but use `encode_col`), `for (const year of [2020, …, 2024])`, `years: [2020, …, 2024]`, `countryControlObservations: 40` (→ computed), the outside-scope holds pinned to `["2022", "2024"]` (→ re-derive and list any new hold in the change report; a new hold is shown to the owner, not silently accepted). Real catch-up: services 2025 appears on the site.

### Task 10: Shared files and final consistency

**Files:** `data/methodology/update-schedule.csv` (notes for the eight rows: "recipe year-agnostic since 2026-12"), `docs/data-methodology/source-updates.md` (one paragraph: which recipes are year-agnostic, link to this plan), `apps/web/lib/methodology/sourceInventory.ts` (no hard-coded vintage for these topics), `/mnt/project-files/data-auto-update/catchup-economy/summary.md` (plain-English summary of all changes for the owner).

- [ ] Run every touched topic's unit tests together: `npx vitest run tests/data/{nationalGdp,gdpOverview,economicSectors,gdpExpenditure,regionalEconomies,business,housing,energyFood,tradeOverview,tradePartners,tradeProducts,tradeDomestic,tradeServices,tradeComposition} tests/data/reviewDates.test.ts` → all pass.
- [ ] `npm run data:validate` → passes (data-only gate; allowed before the owner's OK because it changes nothing).
- [ ] Build locally and take screenshots of the affected pages (GDP, sectors, expenditure, business, housing, trade overview/partners/services) for the owner, in `/mnt/project-files/data-auto-update/catchup-economy/`.
- [ ] Commit.
