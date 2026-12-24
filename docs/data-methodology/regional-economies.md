# Regional economies

Status: canonical preparation is implemented. This dataset supplies reviewed regional GDP and sector observations for the Regional economies explorer. Public serving, database mirroring and page integration are separate implementation checkpoints.

## Scope

The dataset covers Georgia's 11 Geostat regional units for every year from 2010 through the newest year the Geostat files carry (2025 in the files Geostat published on 2026-12-23; the last year is read from the year headers). Each region has one total regional GDP series and 20 NACE Rev. 2 activity series (A–T). The two public measures are nominal GEL and share of the selected region's GDP. It contains no estimate for a year Geostat has not published, municipality GDP, population, per-capita result, regional real growth, national-share measure or multi-region chart data.

Stable region identities come only from `data/taxonomy/municipal-regions.json`. The reviewed crosswalk maps Geostat's full and shortened source labels, including `Adjara A.R.`, `Racha`, `Samegrelo` and `Samtskhe`, to those IDs without fuzzy matching. Activity identities and bilingual labels come only from `data/taxonomy/economic-sectors.json`.

## Sources and preservation

Geostat is the authoritative publisher. Preparation reads three local, hash-verified originals and never fetches them at build time:

| Role | Reviewed original | SHA-256 | Bytes |
| --- | --- | --- | ---: |
| Regional GDP totals | `regional-GDP-ENG.xlsx` | `49b1abf7ece841c1053bc15dc283aa81aa33e175f707f82a68cfd9a9118b9b1f` | 14,212 |
| Regional GDP by activity | `regional-GDP-by-activities-ENG.xlsx` | `8911e4e9338e41460a9a405be006f35fff0d64d369b3672cdaf84c0d8b2fbe5e` | 103,845 |
| National validation | `03_GDP-at-Current-Prices.xlsx` | `ed6fc347abeb6327a08782832ebf8108d7a27979850fa192346591dfe96ec168` | 50,949 |

The regional-total file is reused from the existing municipal research archive. The national workbook is reused from GDP overview. The activity workbook is preserved under `docs/Raw Data/Economy/regional-economies/sources/`. `source-manifest.json` records the original URLs, file roles, workbook sheets and the reviewed contracts. The retrieval date comes from the topic's source-archives rows; the years, the `Last update` date and the source metadata link come from the workbooks, which must agree with each other (every sheet shows `Last update: 23.12.2026` and ends at 2025 in the archived files; the metadata link may be written with or without `www.`).

## Accounting and calculations

Activity values are gross value added (GVA) at basic prices in million GEL. Total regional GDP is at market prices in million GEL. For each region and year, preparation verifies:

```text
sum of 20 activity GVA values = GDP at basic prices
GDP at basic prices + taxes on products - subsidies on products = GDP at market prices
activity share = activity GVA / the same region and year's market-price GDP * 100
```

Taxes and subsidies are reconciliation controls, not selectable sectors. Therefore, the 20 activity shares are not expected to sum to 100%. Total regional GDP is emitted as 100% in the share measure. The denominator always comes from the complete regional total and never changes with the user's selected activity rows.

Numeric text is read directly from each hash-verified worksheet XML before conversion to decimal arithmetic. Published million-GEL values are multiplied by exactly 1,000,000. Derived percentages use a 50-significant-digit decimal context and are rounded once to 20 decimal places. Published source values are not rounded. Zero remains an observed value; missing, nonfinite or nonpositive GDP denominators fail preparation.

The accounting tolerance is fixed at 0.01 GEL after full-GEL scaling. All 176 region/year accounts reconcile within that tolerance. Each year's 11 regional totals also reconciles both to the total in the regional publication and to the separately archived national GDP workbook.

Until Geostat's 23 December 2026 edition, the national and regional activity publications had seven allocation differences above 0.01 million GEL (sectors A, C and R in 2020; C and F in 2021; K and O in 2022). That edition revised the Tbilisi and Shida Kartli figures for those years so that every year now reconciles, and the reviewed list of differences is empty. In every year, including each year Geostat adds, the regional sectors must add up to the national workbook within the 0.01 GEL accounting tolerance, or preparation stops and names the year and sector; a difference that reappears needs a person's review. Regional amounts and shares always use the regional publication; the application never mixes a regional numerator with a national-sector denominator.

## Outputs and validation

- `data/imports/regional-economies-annual.csv` is the canonical public fact file: 6,930 rows = 11 regions × 15 years × 21 series × 2 measures. It contains 3,465 nominal and 3,465 share observations.
- `data/staging/regional-economies-reconciliation.csv` contains 495 tax, subsidy and net-product-tax control rows. These rows are evidence and are never served as selectable economic activities.
- `data/reports/regional-economies-validation.json` records source hashes, coverage, counts, duplicate/missing checks, accounting results and the cross-publication differences (none since the 23 December 2026 edition).

Both CSV files use UTF-8 with BOM and deterministic ordering. Canonical keys are `(region_id, series_id, measure, year)`. The flat observation fields retain units, valuation, current-price basis, calculation, status, source ID, source locator and review date. The database mirror must preserve the exact decimal text and pass full read-back parity before a transaction can commit.

Run from `apps/web`:

```text
npx vitest run tests/data/regionalEconomies
npm run data:prepare-regional-economies
npm run data:check-regional-economies
```

`--write` rebuilds the three artifacts from local originals. `--check` regenerates them in memory and compares exact bytes without writing. The check is part of `npm run data:validate`. Ordinary builds and runtime pages use reviewed canonical data or its verified database mirror; they do not read source workbooks or contact Geostat.

## How this updates

Geostat publishes regional GDP once a year, late in the year (`data/methodology/update-schedule.csv`, row `regional-economies`), one year behind national GDP. The national sector workbook it reconciles to must be refreshed first (`economic-sectors`).

1. Load the changed files with `npm run data:apply-source-updates -- --report <report.json> --dataset regional-economies`, then run `npm run data:prepare-regional-economies` and `npm run data:check-regional-economies`.
2. The last year, the release date and the review dates follow the files; a row keeps its `last_reviewed_at` unless its data changed, and a re-run on unchanged files writes the same bytes. The run stops, naming the first one, if the new files no longer carry an observation the CSV has, if the sheets disagree on years, release date or metadata link, or if a year does not reconcile to the national workbook.
3. A person still reviews the change report, the methodology page text and the Regional economies page copy, and archives by hand a file Geostat renames. If Geostat marks a regional year preliminary (`2025*`) the recipe stops and names that year: the dataset has no preliminary status, so a person decides how to serve it.
