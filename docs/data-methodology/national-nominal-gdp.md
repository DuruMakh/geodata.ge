# National nominal GDP denominator, 1996–2025

Status: reviewed annual denominator for the national revenue and expenditure multi-year explorers.

## Public use

`% მშპ-ში` is calculated independently for every series and year:

```text
share_of_gdp = national budget amount in GEL / same-year nominal GDP at current prices in GEL
```

The denominator never depends on which series are selected. The derived total is divided by GDP in the same way and is therefore not forced to 100%. When a same-year denominator is absent, the share is missing rather than estimated. This rule applies to the national revenue and expenditure multi-year explorers only. Municipality measures and single-year composition remain shares of their applicable budget total. No separate GDP explorer route is created.

## Official sources and coverage

Both originals are National Statistics Office of Georgia (Geostat) workbooks from the [Gross Domestic Product page](https://www.geostat.ge/index.php/en/modules/categories/23/gross-domestic-product-gdp):

| Canonical years | Accounting standard | Preserved workbook | Reviewed bytes | SHA-256 |
| --- | --- | --- | ---: | --- |
| 1996–2009 | SNA 1993 (closed series: Geostat no longer lists this file; the archived copy is kept) | `docs/Raw Data/GDP/national-nominal-gdp/official/GDP-at-current-prices.xlsx` | 94,214 | `1F9BEFDCA89F3A635F66ABB14892386A9947BF7294045E4442832AA53E63DC8E` |
| 2010–2025 | SNA 2008 | `docs/Raw Data/GDP/national-nominal-gdp/official/03_GDP-at-Current-Prices.xlsx` | 50,331 | `D0597798DF246E6E99C7EDD070393AA199514F2DFE39A356CF1E38C0D3BDE842` |

The SNA 1993 workbook publishes 1996–2018 and the SNA 2008 workbook publishes 2010–2025. All overlapping 2010–2018 observations remain in `data/staging/national-gdp-source-facts-1996-2025.csv` for review. The canonical series deliberately selects SNA 1993 through 2009 and the revised SNA 2008 series from 2010 onward, producing exactly one observation for every year from 1996 to the last annual column of the SNA 2008 workbook (2025 at the November 2026 revision). The workbook also carries quarter columns (`I 26*`, `II 26*`); they are not read, so a year enters the series only when Geostat publishes its full-year column.

The data file names keep the span they were first reviewed for (`national-gdp-annual-1996-2025.csv` and its two companions). They are identifiers that the budget, debt and spending-type pipelines and the public source locators quote; the years in them are not coverage, and they do not change when the series grows.

## Extraction and units

The deterministic preparation script reads the `(=) GDP at market prices` row from each reviewed workbook. The canonical `valuation` is therefore `market_prices`; “current prices” describes the nominal price basis rather than the valuation. The script rounds the source to the published one-decimal million-GEL precision, then multiplies by 1,000,000 to obtain GEL. It does not interpolate, forecast, or back-cast values.

A year is `preliminary` when Geostat marks its year header with an asterisk, and `final_as_published` otherwise; the status is read from the workbook, not from a year in the script. At the November 2026 revision (workbook last updated 13 November 2026) Geostat dropped the asterisk from 2025, so every canonical row is now `final_as_published`; the workbook's note announces the next revision for 15 November 2027. The canonical CSV preserves the accounting standard, status, workbook sheet and cell, source unit, transformation, and review date beside every value.

## Reproduction and validation

From `apps/web`:

```bash
npm run data:prepare-national-gdp
npm run data:check-national-gdp
```

### Refresh order

The national nominal GDP denominator is one of three artifacts fed by the same Geostat nominal GDP, so they are refreshed together, in one change, in this order:

1. `data/imports/national-gdp-annual-1996-2025.csv` — the budget and debt denominator, rounded to 0.1 mln GEL.
2. `data/imports/gdp-overview-annual.csv` — the full-precision series behind the GDP page.
3. `data/imports/economic-sectors-annual.csv` — `economy.gdp_total`, compared with the overview at five decimal places of one GEL.

`npm run data:check-nominal-gdp-consistency` (part of `npm run data:validate`) is the gate: it compares the three artifacts at five decimal places of one GEL, preserves the national series' reviewed 0.1 mln GEL rounding, and verifies the two archived copies of `03_GDP-at-Current-Prices.xlsx`. A refresh that updates only one artifact fails there.

Preliminary years are read from the asterisk on Geostat's year headers (the GDP overview and this recipe) or declared as `preliminaryYears` in the sector manifest (the sector recipe). The validators assert the invariant: preliminary years are the newest years, the canonical status equals the workbook's, and every series from one publisher ends in the same year. The only literals left in the prepare scripts are the first years (1996 and 2010), which are the "first year unchanged" check and the accounting-standard handoff.

The preparation command regenerates:

- `data/staging/national-gdp-source-facts-1996-2025.csv` — both source series, including overlap;
- `data/imports/national-gdp-annual-1996-2025.csv` — the canonical series, one row per year (30 rows at the 2026 revision);
- `data/reports/national-gdp-annual-1996-2025-validation.json` — source hashes, byte counts, counts, coverage, and overlap;
- the year columns of `docs/Raw Data/GDP/national-nominal-gdp/source-manifest.csv`, which follow the workbooks.

The check command regenerates all three artifacts in memory and requires an exact byte-for-byte match with the committed files. It also validates unique source-year keys, complete source coverage, the 2010 accounting-standard handoff, the exact overlap, and that each canonical status is the workbook's.

`npm run data:validate` additionally requires one positive, unique, source-registered denominator for every served national budget year. `npm run data:import` mirrors the canonical rows transactionally into `NationalGdpFact`, reads them back through the database serving path, and compares every field against the reviewed CSV before commit.

National Excel workbooks retain the full GEL amount and add `მშპ-ის წილი (%)` plus the validated GDP source workbook hyperlink only when the visitor selects `% მშპ-ში`; they do not expose denominator, accounting-standard, publication-status, or source-metadata columns. The reviewed canonical GDP CSV remains an internal data artifact and retains its validation fields and UTF-8 BOM for direct Excel opening.

## How this updates

Geostat publishes preliminary annual GDP on 20 March (expenditure side 31 March) and revises it quarterly, with the final figure in the autumn (`data/methodology/update-schedule.csv`, row `gdp`); the 2026 revision was announced for 16 November and the next for 15 November 2027.

1. Load the new `03_GDP-at-Current-Prices.xlsx` with `npm run data:apply-source-updates -- --report <report.json> --dataset gdp --dataset economic-sectors --dataset social-protection` (the three topics archive the same file), then copy it over `docs/Raw Data/GDP/national-nominal-gdp/official/03_GDP-at-Current-Prices.xlsx` — `npm run data:check-nominal-gdp-consistency` requires the two archived copies to be identical. The apply step also updates this package's `source-manifest.csv` hash, size, URL and retrieval date.
2. Run `npm run data:prepare-national-gdp`, then `npm run data:prepare-gdp-overview`, then the sector recipe (the refresh order above). Years, statuses, the manifest's year columns and review dates move by themselves: a row keeps its `last_reviewed_at` unless its data changed, so a re-run on unchanged files writes the same bytes.
3. A person still reviews the change report (a revised past year is expected at every autumn revision), the reviewed editorial copy in `lib/i18n/messages/{ka,en}/gdp.json` (`tests/i18n/gdpSummaryFigures.test.ts` names every figure that moved), and the dependent denominators (spending by type, government debt) that re-run on the new GDP.
