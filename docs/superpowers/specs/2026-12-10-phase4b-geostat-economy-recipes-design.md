# Phase 4 (b): Geostat economy topics — catch-up and recipes that need no hand edits

Date: 2026-12-10 · Thread "Update Geostat economy data automatically" · Parent design:
`2026-12-09-automatic-data-updates-design.md` (§5.4, §5.5, §6 phase 4), approved by the owner on 2026-12-09; the
owner's "Yes continue" (2026-12-10 09:29 Tbilisi) started phase 4. Brief: `/mnt/project-files/data-auto-update/phase4-brief.md`.

## Intent

Bring the eight Geostat economy topics up to what Geostat serves today, and make their recipes run on next year's
files without code edits, before the 2027 release season (External trade 2026 preliminary: 20 January 2027).
Topics: gdp, economic-sectors, gdp-expenditure, regional-economies, business, housing, trade, energy-food.

## What the first check found (2026-12-10, `npm run data:check-sources`)

| Topic | Changed | Not listed | Likely meaning |
|---|---|---|---|
| gdp, economic-sectors, gdp-expenditure | 3 each (shared nominal file) + 2 World Bank | legacy SNA-1993 file | Geostat's announced 16 November 2026 revision of 2010–2025 |
| regional-economies | 0 | 0 | quiet; regional 2025 not out yet |
| business | 8 survey files | 4 demography files renamed (0501EN05xx_), gender file | 2026 quarters added; annual 2025 maybe revised |
| housing | 14 | 3 (zip members renamed) | monthly/quarterly additions; site shows full years |
| trade | 17 | 0 | goods: 2026 months added; **services: 2025 added (new year)** |
| energy-food | 0 | energy efficiency table | renamed or moved |

## Goals

1. Catch-up: archive the current files, re-run the recipes, and list every change to `data/imports` with the shared
   change report (`npm run data:change-report`, built by the "Automate data updates" thread).
2. Year-agnostic recipes (parent §5.5): years read from the file; counts computed from what was read; integrity checks
   kept (sums to totals, every value re-read from its cell, first year unchanged, no official row removed); review
   dates move only on changed rows (shared helper `apps/web/lib/data/reviewDates.ts`).
3. Proof per recipe: (a) a second run on the same files gives byte-identical output; (b) a test feeds the recipe a
   copy of its official file with one more year (the last year column copied, values scaled) and passes.
4. Each topic's methodology doc gets "How this updates", pointing to `data/methodology/update-schedule.csv`.

Non-goals: no new pages, series or charts; no change to what pages show beyond newer figures; no monthly or
quarterly series (the site stays annual); preliminary/final status keeps today's rules.

Anti-goals: a revised figure going live without being listed; dropping an official row; loosening an integrity
check to make a new file pass.

## Approaches

1. **Chosen: year-proof each recipe in place.** Replace each hard-coded year, count, column letter and edition string
   with a value read from the file or computed, keeping each recipe's own checks. Smallest change, keeps every
   reviewed check, matches the parent design.
2. One generic Geostat workbook reader for all topics. Fewer lines long-term, but a rewrite of fourteen reviewed
   recipes and their Python packages; it would duplicate working code (AGENTS.md "Reuse first") and put every
   reviewed check at risk at once.
3. Leave the recipes and write a per-topic refresh checklist instead (as inflation has). Cheapest now, but every
   release still needs code edits, which is what the owner asked to end.

## Decisions (ours; the owner left the how to us)

- **Edition guards** (e.g. "Last update: 19.06.2026" in Economy sectors) stay, but compare the file with its own
  manifest/source-archives row instead of a string in code.
- **Where source facts live.** A topic's `data/methodology/source-archives/<topic>.csv` row (URL, size, SHA-256,
  retrieved date) is what the archive-refresh tool edits; Python packages read their source list from that row instead
  of from code, and regenerate their own manifests. Coverage columns (`year`, e.g. "1999-2025") are rewritten by the
  recipe from what it read. (Agreed with the other two phase-4 threads.)
- **Archive paths stay put.** New files replace old ones at the same repository path (older versions stay in git
  history); public download paths do not change. Trade's dated package folder (`2026-10-07`) keeps its name.
- **Preliminary years** come from the file's markers (`*`, "preliminary" notes), never from a year in code.
- **Energy balance** publishes each year on its own Geostat page. The year → page/file list moves from code into the
  package's data, so a new year is a data edit found by the checker's calendar match, not a code edit.
- **Renamed files** (business demography, housing zip members, energy efficiency): matched to their new names by
  content (same sheet layout and labels) before archiving; a renamed file that does not match is reported, not forced.
- Change-report threshold: parent design (10% or sign flip).

## Left to the builder

Per-recipe details: which headers carry the years, how each check computes its expected count, and how to build the
extra-year fixture for each file family.

## Delivery

One branch (`claude/project-thread-21vusu`), commits per topic. Before any push: screenshots of the affected pages and
the change report to the owner, then their OK. Release in turn through the coordinator; shared files
(`update-schedule.csv`, `source-updates.md`, tests that pin latest years) are redone by whoever merges second.
