# Phase 4 group (c) — year-agnostic NBG / MoF recipes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** money, external-flows, expenditure-types and tax-breaks-refunds rebuild from a newer official file with no code edit, and the catch-up of 2026-12-10 is applied.

**Architecture:** Each research package (`docs/Raw Data/...`, Python stdlib + one Node verifier) reads its last year from the workbooks instead of a constant, and its retrieval metadata from its committed source manifest. Each TS promoter (`apps/web/lib/data/...`) derives year ranges from the research rows, keeps the past-year checks, and stamps `last_reviewed_at` through `keepReviewDates` (`apps/web/lib/data/reviewDates.ts`, already on the branch as e833baf3).

**Tech Stack:** Python 3 stdlib (unittest), Node ESM verifiers, TypeScript (vitest), decimal.js, SheetJS.

**Spec:** `docs/superpowers/specs/2026-12-10-phase4-nbg-mof-recipes-design.md` (parent: `docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md` §5.5).

## Global Constraints

- A year is served only when complete: NBG stocks need a 31 December month-end (row or column; LPR HH's first-of-month December headings count, as today); FSI needs a 31 December column; rates need a plain-year row; FDI needs a plain numeric (non-asterisked) year header; money transfers need 12 months.
- First years stay as today (e.g. M3 1995, loans 2002, FDI sector 2016); a first year that moves is an error.
- Integrity checks stay: sums/identities, every value re-read from its cell, calculated values recomputed, published = rounded stored value, historic anchors (fixed past years). Anchors on the moving latest point (external position `2026`) are removed.
- No pinned counts (`1547`, `254`, `28`), no pinned vintage dates, no frozen whole-manifest hash. Retrieval time/URL come from the package manifest; every file is still checked against sha256 + bytes there.
- `last_reviewed_at`: rows stamped with `reviewDateToday()` then passed through `keepReviewDates(previousCsv, headers, rows, { keyColumns })`; the validation JSON's `reviewedAt` = max of the rows' dates.
- Proof per recipe: committed files re-run byte-identical (`--check` modes); a test with one extra year passes.
- No push, PR or full `npm run check` before Duru's OK (project rule).

## Review Focus

1. A December row present in one workbook but not another (NBG updates files on different days) → the indicator stops at the last year common to its inputs; never a half-filled year. Test in Task 1.
2. A partial year in money transfers (e.g. 11 months of 2026) → not served; `test_no_2026_or_partial_year_enters_annual_files` must keep passing with the derived last year. Task 4.
3. NBG renames the money-transfer sheet `2012-2026 (eng) ` to `2012-2027 (eng) ` → found by its `2012-` prefix; reviewed identities still match. Task 4.
4. The external-position file's latest period is itself a 31 December → that year is a year-end value and there is no separate latest point. Task 3.
5. Re-running a recipe on an unchanged file on a later day → byte-identical CSV and report (review dates kept). Every TS task's `--check` run covers it; one explicit test in Task 2.

---

### Task 1: Money research package reads its years from the workbooks

**Files:**
- Modify: `docs/Raw Data/Money/nbg-money-banks-annual/prepare.py` (`COVERAGE`, `CURRENT_YEARS`, `RETRIEVED_DATE`, `SOURCES` retrieval times, `validate` year loops, `manifest`, report `loan_detail_workbooks_retrieved_at`)
- Modify: `docs/Raw Data/Money/nbg-money-banks-annual/verify_independent.mjs` (its year table)
- Modify: `docs/Raw Data/Money/nbg-money-banks-annual/test_validation.py` (`COUNTS`)

**Interfaces:**
- Produces: `prepare.FIRST_YEARS: dict[str, int]` (today's first years), `prepare.last_year(indicator_id) -> int`, `prepare.COVERAGE` computed lazily from both; `prepare.manifest()` reads `retrieved_at`/URLs from the committed `source-manifest.json` by `source_id`.

- [ ] **Step 1: Write failing tests** in `test_validation.py`:
  - `test_coverage_ends_at_last_common_december`: every indicator's last year == 2025 on the committed files (no constant used in the assertion: compute the max 31-Dec year of each sheet the indicator reads).
  - `test_extra_december_adds_a_year`: monkeypatch `prepare.sheet` so the M2.1 sheet gains a copy of its 2025-12-31 row dated 2026-12-31; assert `money.m3`'s last year becomes 2026 and `deposits.total` (other workbook) stays 2025.
  - `test_counts_follow_coverage`: replace pinned `COUNTS` with `last - first + 1` per indicator from `prepare.COVERAGE`, keeping today's first years.
- [ ] **Step 2: Run** `cd "docs/Raw Data/Money/nbg-money-banks-annual" && python3 -m unittest test_validation -v` → the two new tests FAIL.
- [ ] **Step 3: Implement.** First years stay as literal `FIRST_YEARS`; each extractor computes the last year from the dates it reads (`december_rows`, `december_columns`, plain-year rows, FSI December columns, policy rate: last December covered by the decision table's latest enforcement row and the other files). Calculated pairs (lari+FX, shares, deposits by people/companies) use the intersection of their inputs' years. `validate` loops use `COVERAGE` ranges instead of `2026`/`range(…, 2026)`. Retrieval: `SOURCES` keeps (id, title, url, local file, content type); `retrieved_at` comes from the existing manifest record (error if missing); `RETRIEVED_DATE`/`loan_detail_workbooks_retrieved_at` in the report become the max retrieved date of the respective sources.
- [ ] **Step 4: Year-proof `verify_independent.mjs`**: derive each indicator's last year from the workbook dates the same way, independently; keep first years.
- [ ] **Step 5: Run** `python3 prepare.py --check && node verify_independent.mjs && python3 -m unittest test_validation -v` → all pass, no generated file changes (`git status` clean for the package except the edited code).
- [ ] **Step 6: Commit** `feat(data): money research package reads its years from NBG's workbooks`.

### Task 2: Money promoter derives its coverage and keeps review dates

**Files:**
- Modify: `apps/web/lib/data/moneyBanks/prepareMoneyBanks.ts` (`REVIEWED_AT`, `LOANS_DETAIL_REVIEWED_AT`, `report.primary_observation_count !== 1547`)
- Modify: `apps/web/lib/data/moneyBanks/validation.ts` (`FIRST_MAP_YEARS` second elements, `YEARS`, `range(1995, 2025)` loops)
- Modify: `apps/web/package.json` `data:prepare-money` → `python3 '../../docs/Raw Data/Money/nbg-money-banks-annual/prepare.py' && node '…/verify_independent.mjs' && tsx scripts/prepare-money-banks.ts --write`
- Test: `apps/web/tests/data/moneyBanks/moneyBanks.test.ts`

**Interfaces:**
- Consumes: research CSV/report from Task 1; `keepReviewDates`, `reviewDateToday` from `lib/data/reviewDates.ts`.
- Produces: `expectedMoneyBanksKeys(facts: readonly MoneyBanksFact[]): Set<string>` (last year per indicator = max year present for it; first years fixed); `validateMoneyBanksFacts(facts)` unchanged signature.

- [ ] **Step 1: Failing tests:** `accepts one more complete year` (clone every indicator's 2025 fact as 2026 with values that keep the identities → passes); `rejects a missing middle year` (drop `money.m3:2010` → throws `Incomplete`); `rejects a moved first year` (drop `money.m3:1995` → throws); `re-run keeps review dates` (write mode into a temp copy twice with `DATA_REVIEWED_AT` set to two different dates → identical bytes).
- [ ] **Step 2: Run** `npx vitest run tests/data/moneyBanks` → new tests FAIL.
- [ ] **Step 3: Implement:** coverage last year read from facts per indicator, and every family's identity loops run over that family's derived range; report count check becomes `=== rows.length`; facts stamped `reviewDateToday()` then `keepReviewDates(previous, MONEY_BANKS_CSV_HEADERS, rows, { keyColumns: ["year", "indicator_id"] })`; acceptance `reviewedAt` = max row date. Remove `REVIEWED_AT`/`reviewedAtFor` exports if no other caller (`git grep` first).
- [ ] **Step 4: Run** `npx vitest run tests/data/moneyBanks && npm run data:check-money` → PASS, `git diff data/` empty.
- [ ] **Step 5: Commit** `feat(data): money promoter takes its years from the research package`.

### Task 3: External position (Foreign debt, Reserves) follows the file's latest period

**Files:**
- Modify: `docs/Raw Data/External/nbg-external-position/prepare.py` (`DEBT_YEARS`, `RESERVES_YEARS`, `LATEST_YEAR`, `LATEST_PERIOD`, `ANCHORS` 2026 entries, `RETRIEVED_DATE`, `SOURCES` times, `pick_dates`)
- Modify: `…/nbg-external-position/verify_independent.mjs`, `…/test_validation.py`
- Modify: `apps/web/lib/data/externalPosition/validation.ts` (`LATEST_YEAR`, `LATEST_PERIOD`, `DEBT_YEARS`, `RESERVES_YEARS`, 2026 anchors), `prepareExternalPosition.ts` (`254`, `REVIEWED_AT`), `types.ts` comment
- Modify: `apps/web/package.json` `data:prepare-external-position` (python + node verifier first)
- Test: `apps/web/tests/data/externalPosition/externalPosition.test.ts`

**Interfaces:**
- Produces: `pick_dates(dated, first, what) -> dict[int, key]`: every 31 December from `first` to the last one present; plus, when the latest date is later than that December, `{last_december_year + 1: latest}`.
- Produces (TS): `expectedExternalPositionKeys(facts)`; period-end rule: `period_end === \`${year}-12-31\`` except the family's single latest point, which must be the family's max year and a later date than the previous 31 December.

- [ ] **Step 1: Failing tests (Python):** `test_latest_point_follows_file` (current files → reserves latest `2026-09-30` on committed archive); `test_december_latest_has_no_extra_point` (monkeypatched dates whose max is 2026-12-31 → 2026 is year-end, no 2027 key); `test_new_month_moves_point` (add a 2026-10-31 column → point = 2026-10-31).
- [ ] **Step 2: Failing tests (TS):** `accepts a later latest point`, `accepts a December latest year with no point`, `rejects two latest points in one family`.
- [ ] **Step 3: Run both** → FAIL.
- [ ] **Step 4: Implement** as in Interfaces; drop the two 2026 anchors; counts computed; manifest metadata from the committed manifest; facts via `keepReviewDates` with keys `["year","indicator_id"]` (period_end is compared data, so a moved point counts as changed).
- [ ] **Step 5: Run** `python3 prepare.py --check && node verify_independent.mjs && python3 -m unittest test_validation` and `npx vitest run tests/data/externalPosition && npm run data:check-external-position` → PASS, no data diff.
- [ ] **Step 6: Commit** `feat(data): foreign debt and reserves take their latest point from NBG's file`.

### Task 4: External-flows research package (BoP, FDI, money transfers) without a pinned last year

**Files:**
- Modify: `docs/Raw Data/External/2026-10-10/sources.py` (`FROZEN_MANIFEST_SHA256`, `LAST_COMPLETE_YEAR`, `VINTAGE`, `load_verified_sources` count `28`, `annual_year`, `geostat_vintage`)
- Modify: `…/readers.py` (`header_years` "ending in 2025", FDI `1996-…` and BPM6 `2000-…` coverage checks, positions `2015-…`, `REMC_SHEETS`, REMM sheet `'1999-2026 E'`, `VINTAGE[name]` uses)
- Modify: `…/prepare.py`, `…/verify_independent.py`, `…/test_prepare.py`

**Interfaces:**
- Produces: `sources.annual_year(cell) -> int | None` (any plain numeric year ≥ 1990; asterisked text stays excluded); `sources.vintage(root, sources, filename) -> str` (Geostat: read the "Last update" footer, `DD.MM.YYYY` → ISO; NBG: the manifest record's `vintage` field, set from the NBG API `updateDate` when the file is archived — today's values move into the manifest once); `readers.remc_sheets(workbook_sheet_names) -> dict[str, int]` (sheet → first year, matched by `^(\d{4})-(\d{4})` prefix; last year = the sheet's last 12-month year).
- `LAST_COMPLETE_YEAR` is replaced by the last complete year read per table; BoP and FDI annual tables must end on the same year as each other (one `last_complete_year(sources)` computed from the BoP short sheet and checked against FDI totals); money transfers end at their own last 12-month year.

- [ ] **Step 1: Failing tests** in `test_prepare.py`: `test_extra_plain_year_header_is_read` (monkeypatched BoP header with a numeric 2026 column copying 2025 → 2026 rows appear in `bop-annual`); `test_renamed_remc_sheet_is_found` (sheet name `2012-2027 (eng) ` → same rows); `test_geostat_vintage_read_from_footer`. Update `test_changed_vintage_is_rejected` → `test_vintage_recorded_from_footer`; keep `test_no_2026_or_partial_year_enters_annual_files` and `test_omitted_year_is_rejected`.
- [ ] **Step 2: Run** `python3 -m unittest test_prepare -v` → new tests FAIL.
- [ ] **Step 3: Implement** per Interfaces. `full-source-manifest.json` gains a `vintage` field on the NBG records (values from today's `VINTAGE`); the frozen hash and the 28 count go; each record is still verified (path inside `official/`, sha256, bytes, ZIP integrity).
- [ ] **Step 4: Run** `python3 prepare.py --check && python3 verify_independent.py && python3 -m unittest test_prepare` → PASS, outputs unchanged.
- [ ] **Step 5: Commit** `feat(data): external-flows research package reads its years and vintages from the files`.

### Task 5: Current account, FDI and money-transfer promoters derive their years

**Files:**
- Modify: `apps/web/lib/data/externalFlows/types.ts` (`MONEY_TRANSFER_YEARS`, `FOREIGN_INVESTMENT_YEARS`, `CURRENT_ACCOUNT_YEARS` → first years only), the three `prepare*.ts`, `validation.ts`, `currentAccountValidation.ts`, `foreignInvestmentValidation.ts`
- Modify: `apps/web/package.json` (`data:prepare-current-account`, `-foreign-investment`, `-money-transfers`: research step first)
- Test: `apps/web/tests/data/externalFlows/{prepareCurrentAccount,prepareForeignInvestment,prepareMoneyTransfers,currentAccountValidation,foreignInvestmentValidation,validation}.test.ts`, `fixtures.ts`

**Interfaces:**
- Produces: validators take the last year from the facts (`max(year)`), keep fixed first years; promoters read every research row (no `year > …last` filter — the research package already holds complete years only) and stamp review dates via `keepReviewDates` (keys: current account `["series_id","year","flow"]`, FDI `["entity_id","year"]`, transfers `["entity_id","year","measure"]`).
- Any other importer of the removed `.last` fields (`git grep "_YEARS.last"`) reads the last year from the facts instead.

- [ ] **Step 1: Failing tests:** each validator `accepts one more year` (fixture extended by one year keeping identities) and `rejects a gap year`.
- [ ] **Step 2: Run** `npx vitest run tests/data/externalFlows` → new FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run tests/data/externalFlows && npm run data:check-current-account && npm run data:check-foreign-investment && npm run data:check-money-transfers` → PASS, no data diff.
- [ ] **Step 5: Commit** `feat(data): external-flows promoters take their years from the research package`.

### Task 6: Spending by type reads its years from the workbook header

**Files:**
- Modify: `apps/web/lib/data/expenditureTypes/prepareExpenditureTypes.ts` (manifest `annualYears`, `firstAnnualColumn`, `lastAnnualColumn`, `reviewedAt` use), `docs/Raw Data/Budget/expenditure-types/source-manifest.json` (drop `annualYears`, `lastAnnualColumn`; keep `firstAnnualColumn` and add `firstYear: 2002`)
- Test: `apps/web/tests/data/expenditureTypes/prepareExpenditureTypes.test.ts`

**Interfaces:**
- Produces: `openSource` returns `years: number[]` = every 4-digit header from `firstAnnualColumn` rightwards, contiguous, starting at `firstYear`; GDP share for a year without GDP stays an error (`Missing GDP for <year>`), so a new MoF year waits for GDP — documented.

- [ ] **Step 1: Failing test** `reads one more year column` (in-memory workbook built from the archived one with a 2026 column copying 2025 and a GDP row for 2026 → 2026 facts appear) and `rejects a first year other than 2002`.
- [ ] **Step 2: Run** `npx vitest run tests/data/expenditureTypes` → FAIL.
- [ ] **Step 3: Implement**, with `keepReviewDates` keys `["series_id","year","measure"]`; the validation JSON's `reviewedAt` = max row date. `EXPENDITURE_TYPES_SOURCE_ID` stays (an identifier, not a label).
- [ ] **Step 4: Run** tests + `npm run data:check-expenditure-types` → PASS, no data diff.
- [ ] **Step 5: Commit** `feat(data): spending by type reads its years from the Ministry's workbook`.

### Task 7: Tax breaks and refunds read their years from the files

**Files:**
- Modify: `apps/web/lib/data/taxBreaksRefunds/prepareTaxBreaksRefunds.ts`, `validation.ts` (`TAX_BREAK_YEARS`, `TAX_REFUND_YEARS`), `docs/Raw Data/Revenue/tax-breaks-refunds/source-manifest.json` (`ministry.years` → `ministry.firstYear: 2018`; `treasury.fullYears` → removed, `servedFromYear` stays)
- Test: `apps/web/tests/data/taxBreaksRefunds/prepareTaxBreaksRefunds.test.ts`

**Interfaces:**
- Produces: Ministry years = contiguous numeric headers on `yearRow` from `firstYearColumn`; Treasury years = every 4-digit category before the final `MM.YYYY` year-to-date column; validators take ranges from the facts with fixed first years (2018 breaks, 2008 refunds).

- [ ] **Step 1: Failing tests** `treasury chart with one more whole year adds it` (XML fixture with `2026` before `MM.2027`), `year-to-date column is never served`, `ministry header with one more year adds it`.
- [ ] **Step 2–4:** run → FAIL, implement (review dates via `keepReviewDates`, keys `["year","indicator_id"]`), run tests + `npm run data:check-tax-breaks-refunds` → PASS, no data diff.
- [ ] **Step 5: Commit** `feat(data): tax breaks and refunds read their years from the files`.

### Task 8: Catch-up, register, docs

**Files:**
- Archive: the 17 changed files of 2026-12-10 (12 money, reserves, 3 FDI, REMC) via the society thread's `data:apply-source-updates` if it is on the branch, else by hand (file, source-archives row: URL, byte_size, sha256, retrieved_at; package manifest record).
- Modify: `data/imports/external-position-annual.csv`, `money-transfers-annual.csv` and reports (regenerated); `data/methodology/update-schedule.csv` (notes for the five rows; recipe commands unchanged), `docs/data-methodology/{money-banks-annual,external-flows-annual,expenditure-types,tax-breaks-refunds,government-debt-annual}.md` ("How this updates"), `docs/data-methodology/source-updates.md` (group c line); tests pinning `2026-09-30` / `8166.9` (`git grep -n "2026-09-30\|8166.9\|8,166.9" apps/web/tests`).
- Report: `data/reports/updates/2026-12-10-group-c.md` from `npm run data:change-report -- --base origin/main` (from the automate thread's commit 06d63627 once it is on main or cherry-picked), else a key-by-key compare script.

- [ ] **Step 1:** Archive files; run `npm run data:prepare-money`, `-external-position`, `-current-account`, `-foreign-investment`, `-money-transfers`.
- [ ] **Step 2:** Change report: expect only reserves 2026 point (4 rows: fx, gold, sdr, total, period 2026-09-30 → 2026-11-30) and 27 money-transfer sub-micro-dollar differences; no removed rows. Anything else → stop and investigate.
- [ ] **Step 3:** Move pinned tests; `npx vitest run` on the touched test folders + `tests/methodology` + `tests/factQuery/reference.test.ts`.
- [ ] **Step 4:** Docs and register.
- [ ] **Step 5: Commit** `data: NBG reserves to end-November 2026 and archive refresh (Phase 4 group c)`.

### Task 9: Done-check and review

- [ ] Final whole-branch review (fresh reviewer).
- [ ] `npm run data:validate`, `npm run build` with `NEXT_PUBLIC_SITE_URL=https://fiscal.ge`, browser specs for Reserves / Money and banks / External flows pages, screenshots of the affected pages.
- [ ] Show Duru; wait for OK; then `npm run check`, push, PR, release slot from the coordinator.
