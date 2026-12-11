# Phase 4, group (c): NBG, Ministry of Finance and other publishers — design

Status: draft for the owner, 2026-12-10. Parent design (approved 2026-12-09):
`docs/superpowers/specs/2026-12-09-automatic-data-updates-design.md` §5.5 and §6. Brief:
`/mnt/project-files/data-auto-update/phase4-brief.md` (owner's "Yes continue", 2026-12-10 09:29 Tbilisi).

## Intent

When NBG, Geostat (FDI) or the Ministry of Finance publish a new file, the daily update run (Phase 3) must be
able to rebuild the site's CSVs with no code edits, and say exactly what changed. This group covers the
datasets whose sources are not Geostat category pages: money, external-flows, expenditure-types,
tax-breaks-refunds and debt.

## What the first check found (2026-12-10)

`data:check-sources` per dataset, then the existing recipes re-run on the new files in a scratch copy:

| Dataset | Changed files | Effect on what the site shows |
|---|---|---|
| money | 12 NBG workbooks | None. Every 1995–2025 value is identical; the files only gained Oct/Nov 2026 months, which the yearly site does not show. |
| external-flows: reserves | `templatesection-ieng.xlsx` | The dated latest-amount point moves from 30 Sep 2026 (8,166.9 m USD) to 30 Nov 2026 (8,045.6 m USD). |
| external-flows: foreign debt | none | Still 30 Jun 2026. |
| external-flows: FDI | 3 Geostat workbooks | None for annual values; the quarters file gained 2026 quarters (not served). |
| external-flows: money transfers | `money-transfers-by-countries-eng.xlsx` | 27 annual sums differ below one millionth of a dollar (NBG re-saved the workbook; the stored doubles changed in their last digits). Nothing visible. |
| expenditure-types, tax-breaks-refunds, debt | none | — |

Checker notes: the NBG `api-category-*.json` listings answered `[]` (known flakiness, archived as
evidence only, not data); `FDI_Eng_regions.xlsx` is ambiguous on the Geostat page (two uploads); the NBG
BPM6 methodology PDF link is 404. None blocks a recipe.

## Goals

1. Catch-up: archive the changed files and rebuild; the one visible change is the Reserves latest point.
2. Every recipe in scope runs on a newer file with no code edit (§ Rules).
3. Proof per recipe: (a) re-run on its current file gives byte-identical CSVs; (b) a test with one extra
   year passes.
4. Each methodology doc gains a short "How this updates" section pointing to
   `data/methodology/update-schedule.csv`.

Non-goals: no new series, pages or charts; no change to how values are shown; no change to the checker.
Anti-goals: a recipe that silently drops an official row, or that adds a year from incomplete months.

## Scope per dataset (our call)

- **money** (`data:prepare-money`): Python package + TS promoter, year-proofed. `auto_prepare`.
- **external-flows** (current account, FDI, money transfers, external position): both Python packages
  (`External/2026-10-10`, `External/nbg-external-position`) and their four TS promoters, year-proofed.
  `auto_prepare`.
- **expenditure-types**: TS recipe reads its years from the workbook header. `auto_prepare`. A new year
  arrives under a new file name (`general2002<year>.xlsx`) on a page that loads its file list by script, so
  the checker cannot see it; the register note says so and the run reports it as "check the MoF page in
  spring". Finding the new link automatically is left to Phase 3.
- **tax-breaks-refunds**: the Treasury refunds reader takes its years from the chart (a new whole year is
  added when the chart shows it); the Ministry workbook reader takes its years from the header row. Stays
  `notify_only`, because each year's Ministry report is a new PDF/Excel pair under a new name that a person
  picks.
- **debt**: stays `notify_only` and unchanged: its inputs are PDF bulletins, and AGENTS.md forbids automated
  production document extraction. Only the "How this updates" section is added.

## Rules for a year-agnostic recipe (applied to each recipe above)

- **Years come from the file.** NBG stock series: a year is served when its 31 December month-end (row or
  column) exists in every workbook the indicator uses; rates: the plain-year rows; FSI: the December
  columns; policy rate: years up to the last complete December. FDI: Geostat's plain (non-asterisked) year
  headers. Money transfers: whole years only (12 months), as today. The last served year is the latest
  such year common to an indicator's inputs; the first year stays fixed and is checked as before.
- **Reserves and foreign debt latest point.** The year-end series run to the last 31 December in the file;
  if the file's latest period is later than that December, it is the one dated latest-amount point, filed
  under the following year, exactly as today. When a new December arrives, that year becomes a year-end
  value and the point moves to the new year only if a later month exists.
- **Counts are computed**, never pinned (`1547`, `254`, `28 files`, coverage tables).
- **Retrieval metadata comes from the archive record**, not code. The research packages keep their source
  lists (ids, titles, URLs) in code, but `retrieved_at`, `sha256` and `bytes` are read from the package's
  committed `source-manifest` (updated by the shared archive-refresh tool built by the society thread),
  and every file is still checked against them. The frozen whole-manifest hash and the pinned Geostat
  "Last update" dates are replaced by reading the footer and recording it.
- **Review dates** use the shared `keepReviewDates` helper (economy thread): a row keeps its previous
  `last_reviewed_at` unless its data changed, so a re-run on an unchanged file is byte-identical.
- **Integrity checks stay**: sums to totals and lari plus foreign currency, every value re-read from its
  cell, calculated values recomputed, first year unchanged, no official row removed (the shared change
  report `data:change-report` stops on a removed row). Anchors pinned to a past year (e.g. M3 in 2025) stay
  as guards; if NBG revises one, the recipe stops and the run reports it as a revision to confirm. Anchors
  on the moving latest point are dropped (the cell re-read already covers them).
- **Tests and docs that pin the last year** are found with `git grep` and moved to read the year from
  the data where they test behaviour, or left pinned where they test a known historical value.

## Proof

- (a) On each recipe: `prepare.py --check` and `npm run data:prepare-* -- --check` (or `data:validate`) pass
  on the committed files with no CSV change, before and after the catch-up.
- (b) An extra-year test per package: Python tests add a 31 December 2026 row/column (and for FDI a plain
  2026 header) to the in-memory sheet and assert 2026 is served with the same checks; TS validation tests
  feed facts with one more year and assert they pass, and one with a missing middle year and assert it fails.

## Delivery

One branch (`claude/project-thread-o9pcc5`), commits per recipe. Before any push: screenshots of the
Reserves page and the Money and banks / External flows pages, plus the change report, shown to the owner.
Release slot through the coordinator, one release at a time; shared files (`update-schedule.csv`,
`source-updates.md`, last-year tests) are redone after merging main if another group merges first.

## Calls made here (owner can overrule)

- Debt and the Ministry tax-breaks report stay notify-only (PDF / new file each year).
- The 27 sub-millionth money-transfer differences are released as they are (they are NBG's own stored
  numbers); the change report lists them.
- Historic anchors stay as a stop on revisions.
