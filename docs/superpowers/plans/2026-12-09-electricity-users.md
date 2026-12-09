# Largest Electricity Users Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sixth Energy and food page, `/explorer/energy-food/electricity-users` (and its English mirror), showing ESCO's direct buyers of electricity 2019–2025: lines over the years for ticked companies, the end year's top 20 plus Other companies, and a ranking below the chart.

**Architecture:** A new research package parses ESCO's yearly balance PDFs offline (Python, `pdftotext -layout`, the Pension Fund pattern) into a reviewed CSV. A new data module (`lib/data/electricityBuyers/`) checks that package and serves the CSV (no database mirror: since the static-site switch the build reads CSVs, and release 2 deletes the mirror code). The page is its own section list beside `ENERGY_FOOD_SECTIONS`, exactly as `SOCIAL_SECTIONS` sits beside `HEALTH_SECTIONS`, and its component is assembled from Money from abroad's parts.

**Tech Stack:** Next.js 16 static export, strict TypeScript, Vitest, Playwright, Python 3 standard library + poppler `pdftotext` for the offline extract.

**Spec:** `docs/superpowers/specs/2026-12-09-electricity-users-design.md` (approved by Duru 2026-12-09 21:03 Tbilisi; Zestafoni plant and Georgian Manganese stay two lines).

## Global Constraints

- Years on the page: 2019–2025 only. No 2026 (in-year file). Pre-2019 values are not served.
- Unit: GWh (`gwh`, ESCO's million kWh), one decimal as printed; reuse `energyFood.unit.gwh` / `energyFood.unit.gwhLong`.
- Named companies: the **end year's top 20** by value; `Other companies` = ESCO's printed direct-customers total less those 20, per year.
- Default selection: the total only. Total first, tickable, removable.
- Under the heading: one `LatestValueLine` only ("All direct buyers · 2025: 3,429.8 GWh"), one line on a phone.
- No tabs, no industry tags, no monthly values, no drill-down.
- Station own-use rows (`kind: "station"`) count in the total but are never named on the page, in the ranking, the list, the crawl tables or MCP.
- Two ESCO names share an id only for a renamed company confirmed by a public source; Georgian Manganese (`electricity_buyer.georgian_manganese`) and the Zestafoni ferroalloy plant (`electricity_buyer.zestafoni_ferroalloy_plant`) are separate.
- Ids: `electricity_buyer.total`, `electricity_buyer.others` (page-only), `electricity_buyer.<ascii_slug>`.
- Crawl tables and MCP carry **every company in every year** plus the total; Others is page-only and never published.
- Proposed labels: ka title `ელექტროენერგიის უმსხვილესი მომხმარებლები`, en `Largest electricity users`; total `ყველა პირდაპირი მომხმარებელი` / `All direct buyers`; remainder `სხვა კომპანიები` / `Other companies`; source line `წყარო: ესკო · საქართველოს ელექტროენერგიის ბალანსი` / `Source: ESCO · Electricity balance of Georgia`.
- Every changed line serves this page; reuse before adding (AGENTS.md "Reuse First").
- Duru's rule: no push, PR, CI or full gate until Duru has seen screenshots and said yes.

## Review Focus

1. **A company in the end year's top 20 with no row in an earlier year** → a gap in its line, not a zero; Others for that year is still total minus the named rows that exist. Test in Task 4.
2. **End year moved back (range 2019–2021)** → list and ranking become 2021's top 20 (Bitfury's `ბი ეფ დი სი` named, 433.6), and Others is recomputed against those 20. Test in Task 4.
3. **Ties and zero rows at the top-20 boundary** → a company whose end-year value is 0.0 is never named (fewer than 20 named if needed); ties break by label. Test in Task 4.
4. **A hash that selects a company outside the current top 20** (shared link from another end year) → dropped from the selection like Money from abroad does; the page does not crash. Test in Task 4.
5. **An ESCO name that wraps onto two lines or differs only in quotes/spaces between years** → maps to one id; an unmapped name fails the extract, never silently lands in Others. Test in Task 1.

---

### Task 1: ESCO research package (offline extract)

**Files:**
- Create: `docs/Raw Data/EnergyFood/esco-direct-buyers/official/energobalans_{2019..2025}_geo.pdf`, `..._eng.pdf` (byte copies from `https://esco.ge/files/data/Balance/`), plus `esco-balance-index.html` (capture of `https://esco.ge/energy-balance/by-year-1`)
- Create: `docs/Raw Data/EnergyFood/esco-direct-buyers/source-manifest.json` (`source_id`, `document`, `url`, `local_file`, `bytes`, `sha256`, `retrieved_on`, `used_for`: `served` for the 7 Georgian PDFs, `labels` for English PDFs, `capture` for the HTML)
- Create: `docs/Raw Data/EnergyFood/esco-direct-buyers/company-map.csv` — reviewed, hand-written: `esco_name,id,kind,evidence` (one row per distinct normalized ESCO Georgian name 2019–2025; `kind` = `company` | `station`; `evidence` = URL for any merge of two names into one id, else empty)
- Create: `docs/Raw Data/EnergyFood/esco-direct-buyers/extract.py`, `test_extract.py`, `README.md`
- Output: `docs/Raw Data/EnergyFood/esco-direct-buyers/esco-direct-buyers-annual.csv`, `validation-report.json`

**Interfaces:**
- Produces CSV header exactly: `year,entity_id,value,unit,source_id,document,page,line` — `entity_id` is `electricity_buyer.total` for ESCO's section-total row, else a `company-map.csv` id; `value` as printed (one decimal, no thousands separator); `unit` = `gwh`; `page` = PDF page; `line` = the ESCO name as printed.
- Produces `validation-report.json`: `{ "passed": true, "failures": [], "rows": N, "years": [2019..2025], "csv_sha256": "<sha of the CSV>" }`.

- [ ] **Step 1:** Download the 14 PDFs and the index page; write `source-manifest.json` with sizes and SHA-256.
- [ ] **Step 2: Write `test_extract.py` (failing)** with these assertions on `extract(directory)`:
  - section totals per year equal `{2019: 2863.5, 2020: 2438.1, 2021: 3554.5, 2022: 3725.9, 2023: 2778.7, 2024: 3142.1, 2025: 3429.8}`
  - company rows per year (including stations) `{2019: 17, 2020: 17, 2021: 47, 2022: 56, 2023: 62, 2024: 67, 2025: 69}`
  - spot values: 2025 `electricity_buyer.zestafoni_ferroalloy_plant` 850.5, 2025 AI Tech Solutions 450.2, 2019 `ბი ეფ დი სი` 534.2, 2020 Georgian Manganese 1011.6, 2021 Zestafoni plant 947.9
  - per year `abs(sum(rows) - total) <= 0.05 * rows`
  - an ESCO name missing from `company-map.csv` raises `ValueError` naming it; a map row with a merge and no `evidence` raises
  - the written CSV's SHA-256 equals `validation-report.json`'s `csv_sha256`
- [ ] **Step 3:** Run `python3 -I "docs/Raw Data/EnergyFood/esco-direct-buyers/test_extract.py"` → fails (no `extract`).
- [ ] **Step 4: Implement `extract.py`** (standard library + `pdftotext -layout` subprocess): find the line starting `პირდაპირი მომხმარებლები`, take its last number as the total, then every following line starting `-` until the first non-`-`, non-page-header line (`გაჩერებული ...`); skip page footers (`© ESCO`) and repeated headers (`დასახელება`). Name = text before the first run of 2+ spaces; value = last number on the line. Normalize names for lookup: strip `"„“”`, collapse spaces, and join a wrapped name whose continuation line has no numbers. Map through `company-map.csv`. Write the CSV (UTF-8 with BOM, sorted by year, entity_id) and the report.
- [ ] **Step 5: Write `company-map.csv`** for every name the extract reports. Before merging `ჰაიდელბერგცემენტი ჯორჯია` (2019–2023) and `ქართული ცემენტი` (2024–) into `electricity_buyer.georgian_cement`, confirm the rename with a web search and put the URL in `evidence`; if not confirmed, two ids. Spelling variants of one name (`ჯეო მეინთენანსი` / `ჯეომეინთენანსი`) share an id without evidence. Mark power-station rows (`... ჰესი`, `... თბოსადგური ...`) `station`.
- [ ] **Step 6:** Run the test → PASS. Run `python3 -I extract.py` and confirm `validation-report.json` `passed: true`.
- [ ] **Step 7:** Write `README.md` (Pension Fund README layout: what is published, files table, what is served from where, quirks from spec §2).
- [ ] **Step 8: Commit** `feat(data): ESCO direct electricity buyers research package 2019-2025`.

### Task 2: Served dataset (`lib/data/electricityBuyers/`)

**Files:**
- Create: `apps/web/lib/data/electricityBuyers/types.ts`, `prepareElectricityBuyers.ts`, `importElectricityBuyers.ts`, `validation.ts`
- Create: `apps/web/scripts/prepare-electricity-buyers.ts` (copy of `scripts/prepare-energy-food.ts`'s shape)
- Create: `data/taxonomy/electricity-buyers.json` (`[{ id, kind: "total" | "company" | "station", labelKa }]`, total first, then companies by id)
- Create: `data/imports/electricity-buyers-annual.csv`, `data/reports/electricity-buyers-validation.json`
- Modify: `data/localization/en/labels.json` (English name per company id + total; reviewed date 2026-12-09), `apps/web/package.json` (`data:prepare-electricity-buyers`, `data:check-electricity-buyers`), `apps/web/scripts/validate-all.ts` (add `data:check-electricity-buyers`)
- Test: `apps/web/tests/data/electricityBuyers.test.ts`

**Interfaces:**
- Produces in `types.ts`:
  - `ELECTRICITY_BUYERS_TOTAL_ID = "electricity_buyer.total"`
  - `type ElectricityBuyerEntity = { id: string; kind: "total" | "company" | "station"; labelKa: string }`
  - `type ElectricityBuyerFact = { entityId: string; year: number; value: string; sourceId: string; document: string; page: string; line: string; lastReviewedAt: string }`
  - `type ElectricityBuyersData = { entities: ElectricityBuyerEntity[]; facts: ElectricityBuyerFact[] }`
  - `type ClientElectricityBuyersData = { entities: ElectricityBuyerEntity[]; facts: { entityId: string; year: number; value: number }[] }`
- Produces in `importElectricityBuyers.ts`: `loadServedElectricityBuyersData(): Promise<ElectricityBuyersData>` (cached promise, CSV only, acceptance + SHA checks like `loadMoneyTransfersData`), `toClientElectricityBuyersData(data): ClientElectricityBuyersData` (drops `station` entities and their facts; values as numbers).
- Produces in `prepareElectricityBuyers.ts`: `prepareElectricityBuyersData(repositoryRoot: string, mode: "write" | "check"): Promise<void>` — verifies every manifest file's size/SHA (`readVerifiedPackageFile`), the package report (`passed`, no failures, `csv_sha256`), that every CSV `entity_id` is in the taxonomy and every taxonomy id has an English label; writes/checks the canonical CSV (header `entity_id,year,value,unit,basis,source_id,document,page,line,last_reviewed_at`, `basis` = `actual`, reviewed `2026-12-09`) and the acceptance report (`status`, `scope: "annual_electricity_buyers"`, `years`, `observations`, `canonicalSha256`, `catalogueSha256`).
- Produces in `validation.ts`: `validateElectricityBuyersData(data: ElectricityBuyersData): void`.

- [ ] **Step 1: Write failing tests** in `tests/data/electricityBuyers.test.ts`:
  - `loads 2019-2025 with ESCO's totals`: years 2019–2025; total facts equal the Task 1 totals.
  - `client data drops stations`: no `station` entity or fact in `toClientElectricityBuyersData`.
  - `validation rejects`: a duplicate `(entityId, year)`; a negative value; a year outside 2019–2025; a fact whose entity is not in the catalogue; a year whose company sum misses the total by more than `0.05 * rows` — each throws with a message naming the case.
  - `check mode catches a hand edit`: run `prepareElectricityBuyersData(tempCopy, "check")` after changing one value in the temp copy's canonical CSV → rejects.
- [ ] **Step 2:** `npx vitest run tests/data/electricityBuyers.test.ts` → FAIL.
- [ ] **Step 3:** Implement the four files, the taxonomy, English labels and the script; run `npm run data:prepare-electricity-buyers`.
- [ ] **Step 4:** `npx vitest run tests/data/electricityBuyers.test.ts` and `npm run data:check-electricity-buyers` → PASS; `npm run i18n:check` → PASS.
- [ ] **Step 5: Commit** `feat(data): serve ESCO direct electricity buyers`.

### Task 3: Shared end-year top-N helper

Money from abroad, Foreign investment and Trade partners each pick the end year's largest items and a remainder. This page needs the same with 20, so the logic moves out of `moneyTransfers.ts` into one helper; only Money from abroad is switched over here (the other two are named as a follow-up, not changed).

**Files:**
- Create: `apps/web/lib/explorer/endYearTop.ts`
- Modify: `apps/web/lib/explorer/moneyTransfers.ts` (use the helper; output unchanged)
- Test: `apps/web/tests/explorer/endYearTop.test.ts`; guards: `tests/explorer/moneyTransfers.test.ts`, `tests/explorer/moneyFromAbroadRender.test.tsx`, `tests/explorer/moneyTransfersWorkbook.test.ts`, `tests/factQuery/reference.test.ts`

**Interfaces:**
- Produces: `endYearTop<T extends { id: string }>(items: readonly T[], valueAt: (id: string) => number | null, count: number, label: (item: T) => string, locale: string): T[]` — items with a non-null end-year value **greater than 0**, largest first, ties by `label` with `localeCompare(locale)`, at most `count`.
- Produces: `remainderValue(total: number | null, named: readonly (number | null)[]): number | null` — `null` when `total` is null, else `total - sum(non-null named)`.

- [ ] **Step 1: Write failing tests:** ordering and count; ties by label; zero and null excluded; `remainderValue(3429.8, [850.5, null, 20])` ≈ 2559.3; `remainderValue(null, [1])` is null.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Switch `buildMoneyTransfersModel` to `endYearTop(..., TOP_COUNTRIES, ...)` and `remainderValue`. Money from abroad never had a zero country in its top 10; if the `> 0` rule changes any guard test's output, keep Money from abroad's old filter by passing its own predicate instead (add an optional `include?: (value: number) => boolean` param defaulting to `> 0`) rather than editing a guard.
- [ ] **Step 6:** Run the four guard test files → PASS unchanged.
- [ ] **Step 7: Commit** `refactor(explorer): share the end-year top-N pick`.

### Task 4: Page model, state and workbook

**Files:**
- Create: `apps/web/lib/explorer/electricityBuyers.ts` (sections, model), `electricityBuyersState.ts` (hash, coverage, crawl states), `electricityBuyersWorkbook.ts`
- Test: `apps/web/tests/explorer/electricityBuyers.test.ts`

**Interfaces:**
- Consumes: Task 2 types; Task 3 `endYearTop`, `remainderValue`.
- Produces in `electricityBuyers.ts`:
  - `ELECTRICITY_BUYERS_SECTIONS = [{ id: "electricity-users", href: "/explorer/energy-food/electricity-users", labelKey: "common.electricityUsers" }] as const`
  - `ELECTRICITY_BUYERS_TOP = 20`, `OTHER_COMPANIES_ID = "electricity_buyer.others"`
  - `buildElectricityBuyersModel(data: ClientElectricityBuyersData, state: ElectricityBuyersState, presentation: Presentation, top?: number): ElectricityBuyersModel` — same shape as `MoneyTransfersModel` minus `partialMonths`/`partialYears`, values in GWh (`ValueUnit` `{ divisor: 1, decimals: 1, label: energyFood.unit.gwh }`), `ranking`/`other` as `ExternalRankingRow` (`valueUsd` carries GWh, the component's field name), `top = Infinity` lists every company and omits Others.
- Produces in `electricityBuyersState.ts`: `type ElectricityBuyersState = { mode: "line" | "table"; range: PeriodRange; selectedIds: string[] }`, `DEFAULT_ELECTRICITY_BUYERS_STATE` (total only), `electricityBuyersCoverage(data)`, `parseElectricityBuyersHash(hash, data)`, `serializeElectricityBuyersHash(state)` (Money from abroad's keys minus `measure`), `electricityBuyersCrawlStates(data): ElectricityBuyersState[]` → one state: all years, every company id + total selected (the caller builds it with `top = Infinity`).
- Produces in `electricityBuyersWorkbook.ts`: `buildElectricityBuyersWorkbookModel(input: { data; state; sources; siteOrigin; top?: number }, presentation): WorkbookExportModel` (Money from abroad's workbook without the months column; filename base `electricity-users`).

- [ ] **Step 1: Write failing tests** with the real served data (`toClientElectricityBuyersData(await loadServedElectricityBuyersData())`):
  - default model: `series` = total, 20 companies, Others (22 rows); first company Zestafoni plant 850.5, second AI Tech Solutions 450.2, 20th RMG Gold 21.0; ranking sum 3179.3 (±0.05); `other.valueUsd` ≈ 250.5; shares are value / 3429.8.
  - range 2019–2021: top list is 2021's, includes `ბი ეფ დი სი` at 433.6; Others recomputed.
  - (Review Focus 1) AI Tech Solutions' 2019–2024 values are `null`, not 0.
  - (Review Focus 3) a synthetic data set with 21 companies where #21 is 0.0 and two tie at #20 names the tie by label and never the zero.
  - (Review Focus 4) `parseElectricityBuyersHash("#sel=electricity_buyer.total,electricity_buyer.not_a_company&view=line", data)` keeps only the total.
  - crawl model (`top = Infinity`): every client company of 2019–2025 listed, no Others row, station rows absent.
  - workbook: selected rows only, unit row GWh, ESCO source links only for the years shown.
- [ ] **Step 2:** `npx vitest run tests/explorer/electricityBuyers.test.ts` → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(explorer): largest electricity users model`.

### Task 5: Page, routes, messages, navigation and listings

**Files:**
- Create: `apps/web/components/energy-food/electricity-users.tsx` (from `components/external/money-from-abroad.tsx`, keeping its `ChartShareButton`, `ModeTabs`, `RangeStrip` and Excel button: no measure tabs; `LatestValueLine` under the heading; `MoneyFromAbroadSeriesPanel` with `totalId={ELECTRICITY_BUYERS_TOTAL_ID}`; `ExternalRanking` with `unit` GWh, `itemLabel` "Company"; `CrawlTables` from `electricityBuyersCrawlStates` built with `top = Infinity`; source line links `/methodology/energy-food`)
- Create: `apps/web/lib/pages/electricity-users.tsx` (from `lib/pages/energy-food.tsx`: metadata, Dataset and breadcrumb JSON-LD, sources from `loadSourcedWorkbookSources("energy-food", ...)` filtered to the ESCO files)
- Create: `apps/web/app/(ka)/explorer/energy-food/electricity-users/page.tsx`, `apps/web/app/(en)/en/explorer/energy-food/electricity-users/page.tsx`
- Create: `apps/web/lib/explorer/electricityBuyersHubCard.ts` (one `HubCardModel`, index `06`, sparkline of the total, footer like the other Energy and food cards)
- Modify: `apps/web/lib/i18n/messages/{ka,en}/energyFood.json` (`energyFood.page.electricity-users.{title,summary,metaTitle}`, `latest.electricity-users`, `electricityUsers.{total,others,company,share,rankingTitle,shareNote,noRanking,emptySelection,sourceNote}`), `common` messages (`common.electricityUsers`)
- Modify: `apps/web/lib/navigation/navTree.ts` (`sectionRows([...ENERGY_FOOD_SECTIONS, ...ELECTRICITY_BUYERS_SECTIONS], "energy-food")`), `lib/pages/topicHubs.server.ts` (append the card to the Energy and food cards), `lib/seo/sitemap.ts` (one entry, `lastModified` = latest `lastReviewedAt`), `lib/seo/llmsText.ts` (line after Farming: `Largest electricity users — ESCO direct buyers by company, 2019–2025.`), `lib/i18n/inventory.server.ts` (the href)
- Test: `apps/web/tests/explorer/electricityUsersRender.test.tsx`, `apps/web/tests/browser/electricity-users.spec.ts`; update counts in existing tests that enumerate Energy and food pages (`tests/browser/hubs.spec.ts`, topic-hub and sitemap/route tests) only where they count pages

- [ ] **Step 1: Write the failing render test:** heading = title; exactly one line under it containing `3,429.8`; the series list has 22 rows with only the total checked; the ranking has 20 ranked rows then Others; no tab list; a hidden crawl table holds `ბი ეფ დი სი`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement component, page, routes, messages, nav, card, sitemap, llms, inventory. **Step 4:** Run → PASS; `npm run typecheck`; `npm run i18n:check`.
- [ ] **Step 5: Write `tests/browser/electricity-users.spec.ts`** (from `money-from-abroad.spec.ts`): page loads in ka and en; ticking a company draws its line; setting the end year to 2021 changes the first ranking row to the Zestafoni plant (947.9) and lists `ბი ეფ დი სი`; the latest line fits one line at 375px width; Excel download starts.
- [ ] **Step 6:** Build and serve once (CLAUDE.md test loop), run this spec plus `hubs.spec.ts` and `energy-food.spec.ts` → PASS.
- [ ] **Step 7: Commit** `feat(energy-food): largest electricity users page`.

### Task 6: MCP dataset and methodology

**Files:**
- Modify: `apps/web/lib/factQuery/topics/energyFood.ts` (append dataset `energy-food-electricity-users`: entity Georgia, one series per crawl-model row, the total `isTotal: true`, cells from the served facts with `sourceIds`), `lib/factQuery/topics/pages.ts` (`{ datasetId: "energy-food-electricity-users", pagePath: "/explorer/energy-food/electricity-users", family: "energy-food", periodKind: "year" }`)
- Modify: `apps/web/lib/methodology/sourceInventory.ts` (`"energy-food"` gets a second root `docs/Raw Data/EnergyFood/esco-direct-buyers/official`), `lib/methodology/content/energyFood.ts` and `content/en/energyFood.ts` (a section: what ESCO is; direct buyers only, ~23% of national use in 2025; years and why 2019; name rules, the Heidelberg/Georgian Cement merge if made, Georgian Manganese vs Zestafoni plant from 2021; GWh)
- Regenerate: the fact-query snapshot and publications (`npm run data:prepare-fact-query-snapshot`, `data:prepare-fact-query-publications`)
- Test: `tests/factQuery/topics/energyFood.test.ts` (extend), publication/catalogue count tests where they count datasets

- [ ] **Step 1: Failing test:** the adapter returns `energy-food-electricity-users`; it has every company id present in client data and the total; no `electricity_buyer.others` and no station; 2025 total 3429.8; 2019 `ბი ეფ დი სი` 534.2.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement and regenerate. **Step 4:** Run the topic test, `npx vitest run tests/factQuery/reference.test.ts` (must pass **unchanged**; a disagreement is a stop condition: report, don't edit), and `npm run data:check-fact-query-publications` → PASS.
- [ ] **Step 5: Commit** `feat(mcp): serve largest electricity users`.

### Task 7: Docs and Duru's notes

**Files:**
- Modify: `docs/data-methodology/energy-food-annual.md` (ESCO section: source, package, checks, quirks), `Project_Definition.md` §2I ("Approved on 2026-12-09: a sixth card, Largest electricity users (`/electricity-users`), ESCO direct buyers 2019–2025, top 20 + Other companies ..."), `DESIGN.md` §6.7/§6.8 route list and page count (104 → 105), spec status line → "Approved by Duru 2026-12-09"
- Create: `/mnt/project-files/electricity-users/notes-for-duru.md` (every Georgian label and company name to proofread; the rename evidence)

- [ ] **Step 1:** Edit the docs. **Step 2:** `npm run lint` on changed files passes. **Step 3: Commit** `docs: largest electricity users`.

### Task 8: Preview for Duru (no push)

- [ ] **Step 1:** `NEXT_PUBLIC_SITE_URL=https://fiscal.ge npm run build`, serve on 3100.
- [ ] **Step 2:** Screenshots (deviceScaleFactor 2) of the ka page desktop + phone, the en page, the ranking with end year 2021, and the Energy and food section of the Society group page; save to `/mnt/project-files/electricity-users/preview/`.
- [ ] **Step 3:** Stop the server group. Send screenshots to Duru with a card: push the branch for a Vercel preview / change something. Full `npm run check` and the browser suite run only after Duru's yes.
